// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/utils/Strings.sol";
import "@openzeppelin/contracts/utils/Base64.sol";
import "../interfaces/IGeoMetadata.sol";
import "../interfaces/IFumi.sol";

/// @title GeoMetadata
/// @notice The renderer behind GeoRelationalNFT.tokenURI / contractURI: builds the whole
///         metadata JSON (description, attributes) and embeds the Fumi SVG
/// @dev GeoRelationalNFT passes raw token state (`TokenView`) and returns this contract's
///      output verbatim. The owner can point the NFT at a different IGeoMetadata until
///      `lockRenderer()` — so everything presentational lives here, not in the token.
/// @author GeoRelationalNFT Team
contract GeoMetadata is IGeoMetadata {
    /// @notice Thrown when the Fumi (SVG) contract address is zero
    error ZeroAddressNotAllowed();

    /// @notice SVG generator
    IFumi public immutable fumi;

    /// @param fumi_ Address of the Fumi contract that draws the token SVG
    constructor(address fumi_) {
        if (fumi_ == address(0)) revert ZeroAddressNotAllowed();
        fumi = IFumi(fumi_);
    }

    // ============================================
    // CONSTANTS: Precision & Conversion
    // ============================================

    /// @dev Coordinate precision: values stored as millionths of degree
    uint256 private constant COORD_PRECISION = 1e6;

    /// @dev Elevation precision: values stored as ten-thousandths of meter
    uint256 private constant ELEVATION_PRECISION = 1e4;

    /// @dev Conversion factor from meters to kilometers
    uint256 private constant METERS_TO_KM = 1000;

    /// @dev Number of decimal places for coordinate formatting
    uint256 private constant COORD_DECIMAL_PLACES = 4;

    // ============================================
    // CONSTANTS: Elevation Thresholds (meters)
    // ============================================

    /// @dev Sea level reference point
    int256 private constant SEA_LEVEL = 0;

    /// @dev Lowland threshold (0-500m)
    int256 private constant LOWLAND_THRESHOLD = 500;

    /// @dev Highland threshold (500-2000m)
    int256 private constant HIGHLAND_THRESHOLD = 2000;

    /// @dev Mountain threshold (2000-5000m)
    int256 private constant MOUNTAIN_THRESHOLD = 5000;

    // ============================================
    // CONSTANTS: Geographic References
    // ============================================

    /// @dev Tropical zone latitude threshold (±23.5°)
    int256 private constant TROPICAL_ZONE_THRESHOLD = 23_500000;

    /// @dev Temperate zone latitude threshold (±66.5°)
    int256 private constant TEMPERATE_ZONE_THRESHOLD = 66_500000;

    // ============================================
    // PUBLIC FUNCTIONS: Main Interface
    // ============================================

    /// @inheritdoc IGeoMetadata
    /// @dev JSON fields: name, description, external_url, background_color, image and
    ///      attributes. The message only ever reaches the SVG, never the JSON; Fumi
    ///      lays it out on its grid and makes it safe to embed, so it is passed as stored.
    function tokenURI(TokenView calldata v) external view override returns (string memory) {
        string memory svg = fumi.tokenSVG(
            IFumi.TokenSVGParams({
                tokenId: v.tokenId,
                colorIndex: v.colorIndex,
                referenceColorIndex: v.referenceColorIndex,
                totalDistance: v.totalDistance,
                createdTimestamp: v.createdTimestamp,
                message: v.message,
                generation: v.generation,
                treeIndex: v.treeIndex,
                refCountValue: v.refCount,
                parentRefCount: v.parentRefCount,
                tree: v.tree
            })
        );

        string memory tokenIdStr = Strings.toString(v.tokenId);
        // solhint-disable quotes
        bytes memory json = abi.encodePacked(
            '{"name":"NOROSI #',
            tokenIdStr,
            '","description":"',
            _buildCompactDescription(v),
            '","external_url":"https://norosi.xyz/item/',
            // Network slug: "polygon" on chain 137 (Polygon mainnet), "amoy" on any other chain.
            block.chainid == 137 ? "polygon" : "amoy",
            "/",
            Strings.toHexString(uint160(v.nft), 20),
            "/",
            tokenIdStr,
            '","background_color":"FFFFFF","image":"data:image/svg+xml;base64,',
            Base64.encode(bytes(svg)),
            '","attributes":[',
            _buildAttributes(v),
            "]}"
        );
        // solhint-enable quotes

        return string(abi.encodePacked("data:application/json;base64,", Base64.encode(json)));
    }

    /// @dev Builds the OpenSea-compatible attributes array. Every attribute states something
    ///      recorded or drawn: where, how far, how many relays, the weather, and how many waves
    ///      of its own smoke the image shows. There is deliberately no rarity tier — a signal is
    ///      not "common" or "rare". What grows with its connections is the smoke, and `Waves`
    ///      is the number Fumi itself draws.
    function _buildAttributes(TokenView calldata params) internal view returns (string memory) {
        uint256 kilometersDistance = params.totalDistance / METERS_TO_KM;

        // Build attributes using optimized concatenation
        return
            string(
                abi.encodePacked(
                    _buildCoreAttributes(params.latitude, params.longitude, params.elevation),
                    ",",
                    _buildNetworkAttributes(
                        params.generation,
                        kilometersDistance,
                        params.refCount,
                        params.uniqueRefCount,
                        params.parentRefCount
                    ),
                    ",",
                    _buildGeographicAttributes(params.latitude, params.elevation),
                    ",",
                    _buildSmokeAttributes(params.refCount, params.colorIndex)
                )
            );
    }

    /// @inheritdoc IGeoMetadata
    /// @dev Generates collection-level metadata for OpenSea (ERC-7572)
    /// @dev Royalties are intentionally omitted; handled via ERC-2981 / the Royalty Registry
    function contractURI() external pure override returns (string memory) {
        /* solhint-disable quotes, max-line-length */
        bytes memory json = abi.encodePacked(
            '{"name":"NOROSI",',
            unicode'"description":"NOROSI (狼煙) is a smoke signal for the present day. A few words are raised from the place where you stand, coloured by that day\'s weather. Only someone near enough to see the smoke can relay it onward, and each relay carries the colour of the signal it answers. Today a message reaches anyone, anywhere, at once. These travel only as far as people carry them. Place, words, weather and every relay are recorded on-chain, and the image is drawn by the contract itself.",',
            '"image":"https://norosi.xyz/collection.png",',
            '"banner_image":"https://norosi.xyz/banner.png",',
            '"featured_image":"https://norosi.xyz/featured.png",',
            '"external_link":"https://norosi.xyz"}'
        );
        /* solhint-enable quotes, max-line-length */

        return string(abi.encodePacked("data:application/json;base64,", Base64.encode(json)));
    }

    // ============================================
    // INTERNAL: Description Builders
    // ============================================

    /// @dev Builds compact description format
    /// @dev Format: "<lat>,<lon> <elevation>m[ G<generation>][ <refCount>r <distance>km]",
    ///      e.g. "35.6789N,139.7454E 40m G2 3r 12.5km"
    /// @param params Token metadata parameters
    /// @return Compact description string
    function _buildCompactDescription(TokenView calldata params) internal pure returns (string memory) {
        bytes memory desc = abi.encodePacked(
            _formatCoordinate(params.latitude, true),
            ",",
            _formatCoordinate(params.longitude, false),
            " ",
            _elevationToMeters(params.elevation),
            "m"
        );

        if (params.generation > 0) {
            desc = abi.encodePacked(desc, " G", Strings.toString(params.generation));
        }

        if (params.refCount > 0) {
            desc = abi.encodePacked(
                desc,
                " ",
                Strings.toString(params.refCount),
                "r ",
                Strings.toString(params.totalDistance / METERS_TO_KM),
                ".",
                Strings.toString((params.totalDistance / 100) % 10),
                "km"
            );
        }

        return string(desc);
    }

    // ============================================
    // INTERNAL: Attribute Builders (Optimized)
    // ============================================

    /// @dev Builds core geographic attributes (Lat, Lon, Elevation)
    /// @param latitude Latitude in millionths of degree
    /// @param longitude Longitude in millionths of degree
    /// @param elevation Elevation as stored (ten-thousandths of a metre)
    /// @return JSON string of core attributes
    function _buildCoreAttributes(
        int256 latitude,
        int256 longitude,
        int256 elevation
    ) internal pure returns (bytes memory) {
        // solhint-disable quotes
        return
            abi.encodePacked(
                '{"trait_type":"Lat","value":"',
                _formatCoordinate(latitude, true),
                '"},{"trait_type":"Lon","value":"',
                _formatCoordinate(longitude, false),
                '"},{"display_type":"number","trait_type":"Elev(m)","value":',
                _elevationToMeters(elevation),
                ',"max_value":8849}'
            );
        // solhint-enable quotes
    }

    /// @dev Builds network-related attributes (Generation, Distance, References, Unique Refs, Parent Refs)
    /// @param generation Generation number
    /// @param kilometersDistance Pre-calculated distance in kilometers
    /// @param refCount Number of references
    /// @param uniqueRefCount Number of unique referrers
    /// @param parentRefCount Number of references on parent token
    /// @return JSON string of network attributes
    function _buildNetworkAttributes(
        uint256 generation,
        uint256 kilometersDistance,
        uint256 refCount,
        uint256 uniqueRefCount,
        uint256 parentRefCount
    ) internal pure returns (bytes memory) {
        // solhint-disable quotes
        return
            abi.encodePacked(
                '{"display_type":"number","trait_type":"Gen","value":',
                Strings.toString(generation),
                '},{"display_type":"boost_number","trait_type":"Dist(km)","value":',
                Strings.toString(kilometersDistance),
                '},{"trait_type":"Refs","value":',
                Strings.toString(refCount),
                '},{"trait_type":"Unique Refs","value":',
                Strings.toString(uniqueRefCount),
                '},{"trait_type":"Parent Refs","value":',
                Strings.toString(parentRefCount),
                "}"
            );
        // solhint-enable quotes
    }

    /// @dev Builds geographic classification attributes (Hemisphere, Terrain, Climate)
    /// @param latitude Latitude in millionths of degree
    /// @param elevation Elevation as stored (ten-thousandths of a metre)
    /// @return JSON string of geographic attributes
    function _buildGeographicAttributes(int256 latitude, int256 elevation) internal pure returns (bytes memory) {
        // solhint-disable quotes
        return
            abi.encodePacked(
                '{"trait_type":"Hemisphere","value":"',
                latitude >= 0 ? "Northern" : "Southern",
                '"},{"trait_type":"Terrain","value":"',
                _getTerrainType(elevation),
                '"},{"trait_type":"Climate","value":"',
                _getClimateZone(latitude),
                '"}'
            );
        // solhint-enable quotes
    }

    /// @dev Builds the attributes that describe the smoke: how many waves of its own smoke the
    ///      image shows for this token, and the weather that gave it its colour.
    ///      `Waves` is asked of Fumi (`ownWaveCount`), the contract that draws them, so the
    ///      attribute cannot disagree with the picture. A token without a recorded weather
    ///      (colour 13) has its smoke and its Waves like any other; it only lacks Weather.
    /// @param refCount   Number of relays that answered this token (decides the wave count)
    /// @param colorIndex Weather index 0–12, or 13 when no weather was recorded
    /// @return JSON string of the Waves attribute, followed by Weather when there is one
    function _buildSmokeAttributes(uint256 refCount, uint256 colorIndex) internal view returns (bytes memory) {
        // solhint-disable quotes
        bytes memory waves = abi.encodePacked(
            '{"display_type":"number","trait_type":"Waves","value":',
            Strings.toString(fumi.ownWaveCount(refCount)),
            "}"
        );
        string memory weather = _weatherName(colorIndex);
        if (bytes(weather).length == 0) return waves;
        return abi.encodePacked(waves, ',{"trait_type":"Weather","value":"', weather, '"}');
        // solhint-enable quotes
    }

    /// @dev English name of the weather behind a colour index. Indices 0–12 group the WMO
    ///      weather codes reported for the place at mint time and are named for what those
    ///      codes mean in practice: 10 is "Heavy Thunderstorm", not WMO's "with hail", as its
    ///      codes mostly mean a strong thunderstorm. 13 means "no weather recorded" and has no
    ///      name. The index is attested at mint by GeoRelationalNFT's authorized signer or
    ///      owner; this contract cannot tell an observed weather from a stand-in and names
    ///      every index 0–12 whatever its source.
    function _weatherName(uint256 colorIndex) internal pure returns (string memory) {
        if (colorIndex == 0) return "Clear Sky";
        if (colorIndex == 1) return "Mainly Clear";
        if (colorIndex == 2) return "Partly Cloudy";
        if (colorIndex == 3) return "Overcast";
        if (colorIndex == 4) return "Drizzle";
        if (colorIndex == 5) return "Slight Rain";
        if (colorIndex == 6) return "Moderate Rain";
        if (colorIndex == 7) return "Freezing Rain";
        if (colorIndex == 8) return "Heavy Rain";
        if (colorIndex == 9) return "Thunderstorm";
        if (colorIndex == 10) return "Heavy Thunderstorm";
        if (colorIndex == 11) return "Snow";
        if (colorIndex == 12) return "Fog";
        return "";
    }

    // ============================================
    // INTERNAL: Coordinate Formatting
    // ============================================

    /// @dev Formats coordinate with directional indicator (N/S/E/W)
    /// @param coord Coordinate in millionths of degree (can be negative)
    /// @param isLatitude True for latitude, false for longitude
    /// @return Formatted coordinate string (e.g., "35.6789N")
    function _formatCoordinate(int256 coord, bool isLatitude) internal pure returns (string memory) {
        bool isPositive = coord >= 0;
        uint256 abs = uint256(coord < 0 ? -coord : coord);
        uint256 degrees = abs / COORD_PRECISION;
        uint256 decimals = (abs % COORD_PRECISION) / 100; // 4 decimal places

        string memory direction;
        if (isLatitude) {
            direction = isPositive ? "N" : "S";
        } else {
            direction = isPositive ? "E" : "W";
        }

        return string(abi.encodePacked(Strings.toString(degrees), ".", _padToFourDigits(decimals), direction));
    }

    /// @dev Pads fractional part to 4 digits with leading zeros
    /// @param value Value to pad (should be 0-9999)
    /// @return 4-character string with leading zeros
    function _padToFourDigits(uint256 value) internal pure returns (string memory) {
        bytes memory buffer = new bytes(COORD_DECIMAL_PLACES);
        for (uint256 i = COORD_DECIMAL_PLACES; i > 0; i--) {
            buffer[i - 1] = bytes1(uint8(48 + (value % 10)));
            value /= 10;
        }
        return string(buffer);
    }

    // ============================================
    // INTERNAL: Numeric Conversion
    // ============================================

    /// @dev Whole metres, rounded DOWN on both sides of zero: 3776.9 m is 3776, -0.4 m is -1.
    ///      The one place an elevation is cut to metres, so the number shown (Elev(m), the
    ///      description) and the terrain label cannot disagree — a token below sea level
    ///      always shows a negative elevation. (Solidity's `/` rounds toward zero, which
    ///      would show -0.4 m as 0.)
    /// @param elevation Elevation as stored (ten-thousandths of a metre)
    function _wholeMeters(int256 elevation) internal pure returns (int256 meters) {
        meters = elevation / int256(ELEVATION_PRECISION);
        if (elevation % int256(ELEVATION_PRECISION) < 0) --meters;
    }

    /// @dev Converts elevation to a whole-metres string, signed
    /// @param elevation Elevation in ten-thousandths of meter
    /// @return Elevation string in whole meters (e.g., "3776" or "-2500"), see `_wholeMeters`
    function _elevationToMeters(int256 elevation) internal pure returns (string memory) {
        return Strings.toStringSigned(_wholeMeters(elevation));
    }

    // ============================================
    // INTERNAL: Geographic Classification
    // ============================================

    /// @dev Determines terrain type based on elevation
    /// @param elevation Elevation as stored (ten-thousandths of a metre)
    /// @return Terrain type name
    function _getTerrainType(int256 elevation) internal pure returns (string memory) {
        // Land below sea level exists (polders, the Dead Sea shore, Tokyo's zero-metre
        // districts), and a signal is raised from where someone stands — so not "Ocean".
        // Rounded down like the number shown beside it: -0.5 m is -1 m, below sea level.
        int256 metersElevation = _wholeMeters(elevation);
        if (metersElevation < SEA_LEVEL) return "Below Sea Level";
        if (metersElevation < LOWLAND_THRESHOLD) return "Lowland";
        if (metersElevation < HIGHLAND_THRESHOLD) return "Hills";
        if (metersElevation < MOUNTAIN_THRESHOLD) return "Mountain";
        return "Peak";
    }

    /// @dev Determines climate zone based on latitude
    /// @param latitude Latitude in millionths of degree
    /// @return Climate zone name
    function _getClimateZone(int256 latitude) internal pure returns (string memory) {
        int256 absLat = latitude < 0 ? -latitude : latitude;

        if (absLat >= TEMPERATE_ZONE_THRESHOLD) return "Polar";
        if (absLat >= TROPICAL_ZONE_THRESHOLD) return "Temperate";
        return "Tropical";
    }
}
