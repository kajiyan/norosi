// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import "../interfaces/IGeoMath.sol";

/// @title GeoMath
/// @notice Great-circle distance between two coordinates (the Haversine formula).
/// @dev GeoRelationalNFT holds this contract as an immutable reference and writes its result
///      on-chain for every relay, so it has to be right for ANY two points on the globe:
///      GeoRelationalNFT sets no limit on how far a relay may be from its parent.
///
///      The sphere has the conventional mean Earth radius, R = 6,371,000 m, so a floating-point
///      Haversine on the same sphere reproduces the result: over thousands of pairs — random, a
///      few metres apart, polar, across the antimeridian and around exact antipodes — the two
///      differ by at most 1 m (the result is a whole metre).
///
///      How it is computed (fixed point, 18 decimals). With Δφ, Δλ the latitude / longitude
///      deltas and σ = φ1 + φ2, the Haversine term `a = sin²(c/2)` and its complement
///      `b = cos²(c/2)` are both sums of products, with nothing subtracted:
///
///          a = sin²(Δφ/2)·cos²(Δλ/2) + cos²(σ/2)·sin²(Δλ/2)
///          b = cos²(Δφ/2)·cos²(Δλ/2) + sin²(σ/2)·sin²(Δλ/2)
///
///      (the first line is the usual `sin²(Δφ/2) + cos φ1 cos φ2 sin²(Δλ/2)` rewritten). The
///      half angle c/2 is asin √a when a ≤ b and π/2 − asin √b otherwise, so the smaller of the
///      two is always the one that is used — the result is as exact next to the antipode as it
///      is next to the starting point. sin / cos are Taylor series on [0, π/4], mirrored above
///      that (sin x = cos(π/2 − x)); asin is its power series on [0, 1/√2].
contract GeoMath is IGeoMath {
    uint256 private constant ONE = 1e18;
    uint256 private constant PI = 3_141592653589793238;
    uint256 private constant HALF_PI = 1_570796326794896619;
    uint256 private constant QUARTER_PI = 785398163397448309;

    /// @dev Millionths of a degree in 180°, and in a full turn.
    uint256 private constant HALF_TURN = 180_000000;
    uint256 private constant FULL_TURN = 360_000000;

    /// @dev Mean Earth radius in millimetres (6,371 km).
    uint256 private constant EARTH_RADIUS_MM = 6_371_000_000;

    /// @notice Great-circle distance between two coordinates, in metres
    /// @dev Rounded to the nearest metre, except that two different coordinates are never
    ///      0 m apart: a relay less than half a metre from its parent is recorded as 1 m, so
    ///      "has been relayed" always shows as a distance above zero (GeoRelationalNFT keys
    ///      tokens by coordinates, so a relay never has its parent's coordinates). Reverts
    ///      (arithmetic underflow) when a latitude delta / sum or the longitude delta is
    ///      outside what valid coordinates (±90° / ±180°) can produce.
    /// @param lat1 First latitude in millionths of degrees (scaled by 1e6)
    /// @param lon1 First longitude in millionths of degrees (scaled by 1e6)
    /// @param lat2 Second latitude in millionths of degrees (scaled by 1e6)
    /// @param lon2 Second longitude in millionths of degrees (scaled by 1e6)
    /// @return Distance in metres
    function calculateDistance(
        int256 lat1,
        int256 lon1,
        int256 lat2,
        int256 lon2
    ) external pure override returns (uint256) {
        if (lat1 == lat2 && lon1 == lon2) return 0;

        // Longitude delta, taking the short way round the globe (179.9°E → 179.9°W is 0.2°).
        uint256 dLon = _abs(lon2 - lon1);
        if (dLon > HALF_TURN) dLon = FULL_TURN - dLon;

        // Squared sines / cosines of the three half angles, each scaled by 1e36.
        (uint256 sinLat2, uint256 cosLat2) = _sinCosSquared(_abs(lat2 - lat1));
        (uint256 sinLon2, uint256 cosLon2) = _sinCosSquared(dLon);
        (uint256 sinSum2, uint256 cosSum2) = _sinCosSquared(_abs(lat1 + lat2));

        // a = sin²(c/2) and b = cos²(c/2), scaled by 1e36 (see the contract comment).
        uint256 a = (sinLat2 * cosLon2 + cosSum2 * sinLon2) / (ONE * ONE);
        uint256 b = (cosLat2 * cosLon2 + sinSum2 * sinLon2) / (ONE * ONE);

        // Half the central angle, from whichever of the two is smaller.
        uint256 halfAngle = a <= b ? _asinSmall(Math.sqrt(a)) : HALF_PI - _asinSmall(Math.sqrt(b));

        // distance = R · c
        uint256 metres = ((2 * EARTH_RADIUS_MM * halfAngle) / ONE + 500) / 1000;
        return metres == 0 ? 1 : metres;
    }

    function _abs(int256 x) private pure returns (uint256) {
        return uint256(x >= 0 ? x : -x);
    }

    /// @dev sin² and cos² of HALF the given angle, each scaled by 1e36.
    /// @param millionthsOfDegree The full angle, 0 … 180° in millionths of a degree
    function _sinCosSquared(uint256 millionthsOfDegree) private pure returns (uint256 sin2, uint256 cos2) {
        // Half the angle in radians, 18 decimals: 0 … π/2. (Underflows below for more than 180°.)
        uint256 x = (millionthsOfDegree * PI) / (2 * HALF_TURN);
        uint256 s;
        uint256 c;
        if (x <= QUARTER_PI) {
            s = _sinTaylor(x);
            c = _cosTaylor(x);
        } else {
            // Mirror around π/4, so that a value near zero is computed as a small sine rather
            // than as the difference of large terms.
            uint256 y = HALF_PI - x;
            s = _cosTaylor(y);
            c = _sinTaylor(y);
        }
        return (s * s, c * c);
    }

    /// @dev sin(x) for 0 ≤ x ≤ π/4, 18 decimals. The series is summed until a term rounds to 0.
    function _sinTaylor(uint256 x) private pure returns (uint256 sum) {
        uint256 x2 = (x * x) / ONE;
        uint256 term = x;
        sum = x;
        for (uint256 n = 1; term != 0; ++n) {
            term = (term * x2) / ONE / ((2 * n) * (2 * n + 1));
            sum = n % 2 == 1 ? sum - term : sum + term;
        }
    }

    /// @dev cos(x) for 0 ≤ x ≤ π/4, 18 decimals. The series is summed until a term rounds to 0.
    function _cosTaylor(uint256 x) private pure returns (uint256 sum) {
        uint256 x2 = (x * x) / ONE;
        uint256 term = ONE;
        sum = ONE;
        for (uint256 n = 1; term != 0; ++n) {
            term = (term * x2) / ONE / ((2 * n - 1) * (2 * n));
            sum = n % 2 == 1 ? sum - term : sum + term;
        }
    }

    /// @dev asin(s) for s² ≤ 1/2 (s scaled by 1e18): Σ (2n)! / (4ⁿ (n!)² (2n+1)) · s^(2n+1).
    ///      Each term is the previous one times s² (2n+1)² / ((2n+2)(2n+3)); the loop ends
    ///      when a term rounds to zero (about 50 terms at s² = 1/2; one or two for a short hop).
    function _asinSmall(uint256 s) private pure returns (uint256 sum) {
        uint256 s2 = (s * s) / ONE;
        uint256 term = s;
        sum = s;
        for (uint256 n = 0; term != 0; ++n) {
            term = (((term * s2) / ONE) * (2 * n + 1) * (2 * n + 1)) / ((2 * n + 2) * (2 * n + 3));
            sum += term;
        }
    }
}
