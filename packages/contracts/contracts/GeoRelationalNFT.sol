// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import "@openzeppelin/contracts/token/ERC721/extensions/ERC721Enumerable.sol";
import "@openzeppelin/contracts/access/Ownable2Step.sol";
import "@openzeppelin/contracts/utils/Base64.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {IERC2981} from "@openzeppelin/contracts/interfaces/IERC2981.sol";
import "@openzeppelin/contracts/utils/Strings.sol";
import {LibString} from "solady/src/utils/LibString.sol";
import "./interfaces/IERC5521.sol";
import "./interfaces/IERC4906.sol";
import "./interfaces/IFumi.sol";
import "./interfaces/IGeoMetadata.sol";
import "./libraries/SSTORE2.sol";
import "./libraries/SafeExternalCall.sol";
import "./interfaces/IGeoMath.sol";

/// @title GeoRelationalNFT: ERC-721 + ERC-5521 Geo-location NFT
/// @notice NFT that encodes geographic coordinates and relationships in tokenId
/// @dev Uses decimal encoding (quadrant × 10^20 + |lat| × 10^10 + |lon|) and ERC-5521 for referential relationships.
/// @dev NOROSI implements an **outbound-only ERC-5521 dialect**. Self-contract
///      references are mint-time immutable (Issue #59). External cross-contract
///      inbound notification (`setNodeReferredExternal`) is intentionally
///      unsupported and always reverts with `ExternalNotificationUnsupported`
///      (Issue #112). External references can still be recorded as outbound
///      edges via `setNodeReferring` / `setNode`.
contract GeoRelationalNFT is
    ERC721,
    ERC721Enumerable,
    IERC5521,
    IERC4906,
    IERC2981,
    Ownable2Step,
    Pausable,
    ReentrancyGuardTransient,
    EIP712
{
    using SafeExternalCall for address;

    // =========================
    // Custom Errors
    // =========================

    // Input validation errors
    error TextTooLong();
    error InvalidLatitude();
    error InvalidLongitude();
    error InvalidColorIndex();
    error TooManyTokensInTree();
    error InvalidAddress();
    error MismatchedLengths();

    // Authorization errors
    error NotOwnerNorApproved();
    error InvalidSignature();
    /// @dev Issue #57: the EIP-712 signature passed its `deadline`. The
    ///      supplied deadline value is included to aid client-side
    ///      debugging / wallet UX (mirrors OpenZeppelin's
    ///      `ERC2612ExpiredSignature(uint256 deadline)` shape).
    error ExpiredSignature(uint256 deadline);

    // ERC-5521 reference errors
    /// @dev Thrown when ANY reference is not self-contract (name kept for ABI compatibility)
    error FirstReferenceMustBeSelf();
    /// @dev Issue #59: mintWithChain requires exactly one self-contract parent
    ///      (refAddresses.length == 1 && refTokenIds.length == 1). Replaces the
    ///      old `NoReferencesProvided` (length == 0 case) and explicitly catches
    ///      multi-parent attempts.
    error MintRefMustBeSingle();
    /// @dev Issue #59: self-contract reference is immutable post-mint. Any
    ///      attempt to add/remove/replace a self-contract entry via
    ///      setNodeReferring/setNodeReferred is rejected. Replaces the old
    ///      `InitialReferenceCannotBeRemoved` semantics with full immutability.
    error SelfContractReferenceImmutable();

    // External contract errors
    error NotAContract();
    error NoERC165Support();
    error ExternalTokenNotFound();
    error TooManyReferences();
    /// @dev Issue #112: NOROSI does not implement ERC-5521 TargetContract
    ///      cross-contract inbound notification. `setNodeReferredExternal`
    ///      remains in the public ABI to satisfy IERC5521's `override`
    ///      contract obligation, but it never accepts any payload.
    ///      External references are recorded as outbound edges only, via
    ///      `setNodeReferring` / `setNode` (Issue #59 codified policy E).
    error ExternalNotificationUnsupported();

    /// @notice Reverted when a zero or invalid address is passed for authorizedSigner.
    /// @dev    Issue #151 — owner and authorizedSigner are physically separate wallets;
    ///         setting authorizedSigner to address(0) would brick all mint signature flow.
    error InvalidAuthorizedSigner();

    /// @notice Reverted when constructor or setAuthorizedSigner is called with a
    ///         contract address (code.length != 0) instead of an EOA. The
    ///         signed-mint check uses ECDSA.recover which can only verify
    ///         signatures from EOAs; setting a contract here (Safe multisig,
    ///         ERC-4337 wallet, etc.) would silently brick mint until owner
    ///         rotates back to an EOA.
    error AuthorizedSignerNotEOA();

    /// @notice Reverted by renounceOwnership(): renouncing is permanently disabled.
    /// @dev    Issue #153 hardening. An ownerless contract would freeze
    ///         setAuthorizedSigner (no warm-key rotation on compromise) and lock
    ///         mint / pause forever. Hand off ownership via the two-step
    ///         Ownable2Step transferOwnership + acceptOwnership flow instead.
    error RenounceDisabled();

    /// @notice Reverted when address(0) is passed as the ERC-2981 royalty receiver.
    /// @dev    Issue #187. The royalty receiver is an explicit treasury/Safe address,
    ///         deliberately NOT defaulted to owner(); a zero receiver is rejected on
    ///         both construction and setDefaultRoyalty.
    error InvalidRoyaltyReceiver();

    /// @notice Reverted when the ERC-2981 royalty fraction exceeds the 10000 bps denominator.
    /// @dev    Issue #187. Basis points, denominator 10000 (so the max is 100%).
    error RoyaltyFractionTooHigh();

    // =========================
    // Events
    // =========================
    /// @notice Emitted when a new GeoRelationalNFT is minted
    /// @param tokenId The minted token ID
    /// @param to The owner of the token
    /// @param from The parent token owner (address(0) for root tokens)
    /// @param text The message stored with the token
    /// @param h3r6 H3 resolution 6 index (city-level discovery, ~3.2km hexagons)
    /// @param h3r8 H3 resolution 8 index (district-level discovery, ~0.5km hexagons)
    /// @param h3r10 H3 resolution 10 index (street-level discovery, ~0.07km hexagons)
    /// @param h3r12 H3 resolution 12 index (building-level discovery, ~0.01km hexagons)
    event FumiMinted(
        uint256 indexed tokenId,
        address indexed to,
        address indexed from,
        string text,
        string h3r6,
        string h3r8,
        string h3r10,
        string h3r12
    );

    /// @notice Emitted when a token's reference count is updated
    /// @param tokenId The token whose refCount was incremented
    /// @param newRefCount The new reference count value
    event RefCountUpdated(uint256 indexed tokenId, uint256 newRefCount);

    /// @notice Emitted when a token's unique referrer count is updated
    /// @param tokenId The token whose uniqueRefCount was incremented
    /// @param newUniqueRefCount The new unique referrer count value
    event UniqueRefCountUpdated(uint256 indexed tokenId, uint256 newUniqueRefCount);

    /// @notice Emitted when a reference relationship is created between tokens
    /// @dev Provides per-token distance data for Subgraph indexing
    /// @param fromTokenId The child token ID (newly minted token)
    /// @param toTokenId The parent token ID (referenced token)
    /// @param distance The distance in meters between the two tokens
    /// @param isInitialReference True if this is the immutable first reference
    event ReferenceCreated(
        uint256 indexed fromTokenId,
        uint256 indexed toTokenId,
        uint256 distance,
        bool isInitialReference
    );

    /// @notice Emitted when the authorized signer (backend warm key) is rotated.
    /// @dev    Issue #151. previousSigner is address(0) on the constructor's
    ///         initial set. Only the contract owner can trigger this event.
    /// @param previousSigner The address that was authorized before this update
    /// @param newSigner      The address authorized to produce mint signatures
    event AuthorizedSignerUpdated(address indexed previousSigner, address indexed newSigner);

    /// @notice Emitted when the ERC-2981 default royalty (receiver + bps) is set or rotated.
    /// @dev    Issue #187. `previousReceiver` is `address(0)` on the constructor's initial
    ///         set — mirroring AuthorizedSignerUpdated(0x0, …) so the prod admin-event
    ///         poller treats the genesis emit as baseline (not a rotation). An owner
    ///         rotation to the identical (receiver, fractionBps) is a silent no-op and
    ///         emits nothing.
    /// @param previousReceiver The royalty payout recipient before this update (0x0 at genesis)
    /// @param newReceiver      The royalty payout recipient after this update
    /// @param fractionBps      The royalty fraction in basis points (denominator 10000)
    event RoyaltyUpdated(address indexed previousReceiver, address indexed newReceiver, uint96 fractionBps);

    // =========================
    // Constants
    // =========================
    // Precision factor for converting floating-point coordinates to integers
    // 6 decimal places of precision. e.g., 35.658584 degrees becomes 35658584
    uint256 private constant PRECISION = 1e6;
    // Elevation precision: 4 decimal places. e.g., 3776.1234m becomes 37761234
    uint256 private constant ELEVATION_PRECISION = 1e4;

    // Geographic coordinate limits, scaled by PRECISION
    int256 private constant MAX_LAT = 90 * int256(PRECISION);
    int256 private constant MIN_LAT = -90 * int256(PRECISION);
    int256 private constant MAX_LON = 180 * int256(PRECISION);
    int256 private constant MIN_LON = -180 * int256(PRECISION);

    // TokenId encoding: quadrant × 10^20 + |latitude| × 10^10 + |longitude|
    uint256 private constant LAT_MULTIPLIER = 1e10;
    uint256 private constant QUADRANT_MULTIPLIER = 1e20;
    uint256 private constant EXTERNAL_CALL_GAS_LIMIT = 15000;
    uint256 private constant MAX_COPY_BYTES = 512;
    uint256 private constant MAX_REFERENCES = 100;
    /// @dev EIP-165 mandates `supportsInterface` returns within 30,000 gas
    ///      (https://eips.ethereum.org/EIPS/eip-165 — "This function must
    ///      return a bool and use at most 30,000 gas"). Setting the spec
    ///      upper bound here eliminates false-negatives on spec-compliant
    ///      heavy implementations (Issue #112).
    uint256 private constant ERC165_CHECK_GAS = 30000;

    /// @dev DoS-hardening cap on untrusted external `ownerOf` probes during
    ///      reference validation. Intentionally kept low — a well-formed
    ///      ERC-721 `ownerOf` is a cheap SLOAD + return, and a low cap
    ///      defuses gas-burn / infinite-loop attackers (Issue #112).
    uint256 private constant EXTERNAL_OWNER_OF_GAS = 5000;

    // =========================
    // EIP-712 Type Hashes
    // =========================
    /// @dev Type hash for signedMint. Issue #57 added the trailing
    ///      `uint256 deadline` field to bound the signature's replay window.
    bytes32 private constant MINT_TYPEHASH =
        keccak256(
            // solhint-disable-next-line max-line-length
            "Mint(address to,int256 latitude,int256 longitude,int256 elevation,uint256 colorIndex,string message,string h3r6,string h3r8,string h3r10,string h3r12,uint256 nonce,uint256 deadline)"
        );
    /// @dev Type hash for signedMintWithChain. Issue #57 added the trailing
    ///      `uint256 deadline` field to bound the signature's replay window.
    bytes32 private constant MINT_WITH_CHAIN_TYPEHASH =
        keccak256(
            // solhint-disable-next-line max-line-length
            "MintWithChain(address to,address[] refAddresses,uint256[] refTokenIds,int256 latitude,int256 longitude,int256 elevation,uint256 colorIndex,string message,string h3r6,string h3r8,string h3r10,string h3r12,uint256 nonce,uint256 deadline)"
        );

    // =========================
    // Structs
    // =========================
    /// @dev Decoded tokenId data structure
    struct DecodedTokenData {
        uint256 quadrant;
        int256 latitude;
        int256 longitude;
        int256 elevation;
        uint256 colorIndex;
        uint256 tree;
        uint256 generation;
    }

    /// @dev Inline packed text structure (≤54 bytes)
    struct Packed54 {
        uint256 w0;
        uint256 w1;
    }

    /// @dev Mint with chain parameters (to avoid stack too deep).
    /// @notice Issue #59 structural rewrite: the previous `(address[] refAddresses,
    ///         uint256[] refTokenIds)` pair is replaced by a single `parentTokenId`,
    ///         reflecting policy E (each minted NOROSI token has exactly one
    ///         self-contract parent — forest of trees). Generic multi-parent
    ///         machinery has been retired from the mint path; external references
    ///         are added post-mint via setNodeReferring (external-only) instead.
    struct MintWithChainParams {
        address to;
        uint256 parentTokenId;
        int256 latitude;
        int256 longitude;
        int256 elevation;
        uint256 colorIndex;
        string message;
    }

    /// @notice H3 geocode parameters at multiple resolutions for geographic discovery
    /// @dev All fields are lowercase hex strings without 0x prefix (15 characters each)
    struct H3Params {
        string h3r6; // Resolution 6: ~3.2km hexagons (city-level, wide area search)
        string h3r8; // Resolution 8: ~0.5km hexagons (district-level, neighborhood search)
        string h3r10; // Resolution 10: ~0.07km hexagons (street-level, block search)
        string h3r12; // Resolution 12: ~0.01km hexagons (building-level, precise location)
    }

    /// @dev Issue #57: EIP-712 verification inputs for `signedMintWithChain`,
    ///      packed into a memory struct so the verification helper takes a
    ///      single memory pointer instead of 10+ individual scalar args. This
    ///      keeps Yul under the 17-slot stack budget when the 11-arg
    ///      `signedMintWithChain` calls it (otherwise compilation fails with
    ///      "too deep in the stack").
    struct _SignedMintWithChainSigInputs {
        address to;
        address[] refAddresses;
        uint256[] refTokenIds;
        int256 latitude;
        int256 longitude;
        int256 elevation;
        uint256 colorIndex;
        string message;
        H3Params h3;
        uint256 deadline;
    }

    // =========================
    // State Variables
    // =========================
    /// @dev Tree counter for tree/generation tracking (packed with reserved slot)
    uint128 private _tree;
    /// @dev Reserved for future use (packed with _tree in same storage slot)
    uint128 private _reserved;

    /// @dev Tree and generation for each token (coordinates are encoded in tokenId)
    mapping(uint256 => uint256) private _tokenTrees;
    mapping(uint256 => uint256) private _tokenGenerations;
    mapping(uint256 => int256) private _tokenElevations;
    mapping(uint256 => uint256) private _tokenColorIndexes;

    /// @dev Initial base tokenId for each token, OFFSET BY +1 (Issue #113).
    ///      Storage encoding: `_initialBaseTokenId[tokenId] = parentTokenId + 1`
    ///      for child tokens minted via `mintWithChain`; the mapping default `0`
    ///      means "no mint-time self edge" (root tokens minted via `mint`).
    ///      This disambiguates the previous collision where `0` could mean
    ///      either "unset" or "parent is tokenId 0" (the legitimate
    ///      (0,0)-coordinate root). The offset is contract-private and not
    ///      exposed in any ABI; readers MUST decode via `stored - 1`.
    mapping(uint256 => uint256) private _initialBaseTokenId;

    /// @dev Maximum distance to any direct child (for SVG display)
    /// Stores the longest distance from this token to any of its direct children
    /// Used to distinguish tokens with descendants vs without (same generation problem)
    mapping(uint256 => uint256) private _maxChildDistance;

    /// @dev ERC-5521 reference relationships
    mapping(address => mapping(uint256 => address[])) private _referringKeys;
    mapping(address => mapping(uint256 => mapping(address => uint256[]))) private _referringValues;
    mapping(address => mapping(uint256 => address[])) private _referredKeys;
    mapping(address => mapping(uint256 => mapping(address => uint256[]))) private _referredValues;
    mapping(address => mapping(uint256 => uint256)) private _createdTimestamps;

    /// @dev Text storage - inline mode (≤54 bytes)
    mapping(uint256 => Packed54) private _textInline;

    /// @dev Text storage - pointer mode (≥55 bytes)
    /// Upper bits = charLen, lower 160 bits = pointer address
    mapping(uint256 => uint256) private _textPtrMeta;

    /// @dev Reference count for each token (how many times it's been referenced)
    mapping(uint256 => uint256) private _refCount;

    /// @dev Unique referrer count for each token (how many unique users have referenced it)
    mapping(uint256 => uint256) private _uniqueRefCount;

    /// @dev Tracks whether a user has already referenced a token
    mapping(uint256 => mapping(address => bool)) private _hasReferenced;

    /// @dev Prevents duplicate entries in _referredValues (tokenId => referringTokenId => bool)
    mapping(uint256 => mapping(uint256 => bool)) private _isReferredBy;

    /// @dev Nonces for EIP-712 signed minting (replay protection)
    mapping(address => uint256) private _nonces;

    /// @dev Tree index tracking
    mapping(uint256 => uint256) private _treeCounter;
    mapping(uint256 => uint256) public tokenTreeIndex;

    /// @dev Fumi contract for SVG generation
    IFumi private immutable fumi;
    /// @dev GeoMath contract for distance calculations
    IGeoMath private immutable geoMath;
    /// @dev GeoMetadata contract for metadata formatting
    IGeoMetadata private immutable geoMetadata;

    /// @dev Pre-computed base URL for external_url (e.g., "https://norosi.xyz/item/amoy/0x776c.../")
    string private _externalUrlBase;

    /// @notice Backend signature server's wallet. Allowed to produce mint signatures.
    /// @dev    Issue #151. Distinct from `owner()` so the warm signing key has no
    ///         admin powers. Owner-only rotation via `setAuthorizedSigner`. Zero
    ///         address rejected on both construction and rotation.
    address public authorizedSigner;

    /// @notice ERC-2981 default royalty recipient (collection-wide). Issue #187.
    /// @dev    Packed with `royaltyFractionBps` into one storage slot
    ///         (address[20B] + uint96[12B] = 32B). SIGNALING only — ERC-2981 does
    ///         not enforce payment (#188). Deliberately NOT defaulted to owner():
    ///         the receiver is an explicit constructor arg (a treasury/Safe).
    address public royaltyReceiver;
    /// @notice ERC-2981 royalty fraction in basis points (250 = 2.5%). Denominator 10000.
    /// @dev    Issue #187. Owner-rotatable via setDefaultRoyalty.
    uint96 public royaltyFractionBps;

    // =========================
    // Constructor
    // =========================
    /// @notice Initialize the GeoRelationalNFT contract with required external contracts
    /// @param _fumi Address of the Fumi contract for SVG generation
    /// @param _geoMath Address of the GeoMath contract for distance calculations
    /// @param _geoMetadata Address of the GeoMetadata contract for metadata formatting
    /// @param chainName_ Chain name for external URL (e.g., "amoy", "polygon")
    /// @param _initialAuthorizedSigner Backend signer wallet (Issue #151). Must be
    ///        distinct from the deployer in production so the warm signing key has no
    ///        owner powers; for tests / Amoy dev, passing the deployer is allowed.
    /// @param _royaltyReceiver ERC-2981 default royalty recipient (Issue #187). An
    ///        explicit treasury/Safe address — NOT owner(). Zero address rejected.
    /// @param _royaltyFractionBps ERC-2981 default royalty in basis points (250 = 2.5%,
    ///        denominator 10000). Must be <= 10000.
    constructor(
        address _fumi,
        address _geoMath,
        address _geoMetadata,
        string memory chainName_,
        address _initialAuthorizedSigner,
        address _royaltyReceiver,
        uint96 _royaltyFractionBps
    ) ERC721("NOROSI", "NOROSI") Ownable(msg.sender) EIP712("NOROSI", "3") {
        if (_fumi == address(0)) revert InvalidAddress();
        if (_geoMath == address(0)) revert InvalidAddress();
        if (_geoMetadata == address(0)) revert InvalidAddress();
        if (_initialAuthorizedSigner == address(0)) revert InvalidAuthorizedSigner();
        if (_initialAuthorizedSigner.code.length != 0) revert AuthorizedSignerNotEOA();
        fumi = IFumi(_fumi);
        geoMath = IGeoMath(_geoMath);
        geoMetadata = IGeoMetadata(_geoMetadata);
        authorizedSigner = _initialAuthorizedSigner;
        emit AuthorizedSignerUpdated(address(0), _initialAuthorizedSigner);
        _externalUrlBase = string(
            abi.encodePacked(
                "https://norosi.xyz/item/",
                chainName_,
                "/",
                Strings.toHexString(uint160(address(this)), 20),
                "/"
            )
        );
        // Issue #187: set the ERC-2981 default royalty (emits RoyaltyUpdated).
        _setDefaultRoyalty(_royaltyReceiver, _royaltyFractionBps);
    }

    /// @notice Rotate the wallet whose EIP-712 signature is accepted for mint authorization.
    /// @dev    Owner-only. Zero address rejected. Emits AuthorizedSignerUpdated. After
    ///         this call, signatures from the previous wallet are rejected on-chain
    ///         immediately (no race window). See packages/infra/DEPLOYMENT.md →
    ///         "Signer rotation" for the full ops runbook.
    /// @param newSigner The new backend signer wallet
    function setAuthorizedSigner(address newSigner) external onlyOwner {
        if (newSigner == address(0)) revert InvalidAuthorizedSigner();
        address previous = authorizedSigner;
        // Idempotent no-op: a rotation to the current value emits no event so
        // subgraph / ops monitors that count AuthorizedSignerUpdated as a
        // rotation signal don't see a phantom rotation. Run this BEFORE the
        // EOA code-length check — the existing authorizedSigner storage value
        // was already EOA-validated at its own set time, so a no-op rotation
        // doesn't need to re-pay EXTCODESIZE.
        if (newSigner == previous) return;
        // Reject contract wallets: ECDSA.recover used in signedMint can only
        // verify EOA signatures. A Safe / ERC-4337 address would silently
        // brick mint until another rotation tx is sent.
        if (newSigner.code.length != 0) revert AuthorizedSignerNotEOA();
        authorizedSigner = newSigner;
        emit AuthorizedSignerUpdated(previous, newSigner);
    }

    /// @notice Renouncing ownership is permanently disabled (Issue #153 hardening).
    /// @dev    Overrides Ownable/Ownable2Step renounceOwnership to always revert.
    ///         An ownerless contract would freeze setAuthorizedSigner (no warm-key
    ///         rotation) and lock mint / pause forever. Hand off ownership via the
    ///         two-step Ownable2Step transferOwnership + acceptOwnership flow.
    ///         `pendingOwner()` / `acceptOwnership()` / the two-step
    ///         `transferOwnership` come from Ownable2Step and are intentionally
    ///         left inherited.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    // =========================
    // Royalty (ERC-2981) — Issue #187
    // =========================
    /// @inheritdoc IERC2981
    /// @dev Collection-wide default only (tokenId ignored). Basis-point math,
    ///      denominator 10000. SIGNALING per ERC-2981 — payment is not enforced
    ///      (#188). OpenSea creator earnings may also be set via the Royalty
    ///      Registry (#186); both sources must agree on recipient/bps.
    function royaltyInfo(uint256, uint256 salePrice) external view override returns (address, uint256) {
        return (royaltyReceiver, (salePrice * royaltyFractionBps) / 10000);
    }

    /// @notice Rotate the ERC-2981 default royalty (owner-only). Issue #187.
    /// @dev Mirrors setAuthorizedSigner: rejects a zero receiver, caps the fraction
    ///      at 10000 bps, and is a silent no-op (no event) when both values are
    ///      unchanged.
    /// @param receiver    New royalty payout recipient (a treasury/Safe, not owner())
    /// @param fractionBps New royalty fraction in basis points (denominator 10000)
    function setDefaultRoyalty(address receiver, uint96 fractionBps) external onlyOwner {
        // Idempotent no-op: no event so subgraph / ops monitors don't see a phantom rotation.
        if (receiver == royaltyReceiver && fractionBps == royaltyFractionBps) return;
        _setDefaultRoyalty(receiver, fractionBps);
    }

    /// @dev Shared validation + write for the constructor and setDefaultRoyalty.
    ///      `previous` is the prior receiver (address(0) at construction), emitted so
    ///      the prod admin-event poller can distinguish the genesis set from a rotation.
    function _setDefaultRoyalty(address receiver, uint96 fractionBps) internal {
        if (receiver == address(0)) revert InvalidRoyaltyReceiver();
        if (fractionBps > 10000) revert RoyaltyFractionTooHigh();
        address previous = royaltyReceiver;
        royaltyReceiver = receiver;
        royaltyFractionBps = fractionBps;
        emit RoyaltyUpdated(previous, receiver, fractionBps);
    }

    // =========================
    // TokenID Data Access
    // =========================

    /// @notice Encode geographic coordinates into a tokenId
    /// @dev TokenId uses decimal encoding: quadrant × 10^20 + |latitude| × 10^10 + |longitude|
    /// This allows coordinates to be easily extracted using division and modulo operations.
    /// Quadrant encoding: 0:(+,+), 1:(-,+), 2:(+,-), 3:(-,-)
    /// @param latitude Latitude scaled by PRECISION (±90 million max)
    /// @param longitude Longitude scaled by PRECISION (±180 million max)
    /// @return tokenId The encoded token ID
    function encodeTokenId(int256 latitude, int256 longitude) public pure returns (uint256) {
        // Calculate quadrant from coordinates
        uint256 quadrant = _getQuadrant(latitude, longitude);

        // Convert signed coordinates to absolute values
        uint256 absLat = uint256(latitude < 0 ? -latitude : latitude);
        uint256 absLon = uint256(longitude < 0 ? -longitude : longitude);

        // Encode: tokenId = quadrant × 10^20 + |latitude| × 10^10 + |longitude|
        return quadrant * QUADRANT_MULTIPLIER + absLat * LAT_MULTIPLIER + absLon;
    }

    /// @notice Get geographic and attribute data for a token
    /// @dev TokenId encodes latitude, longitude, and quadrant.
    /// Tree, generation, elevation, and colorIndex are stored in mappings.
    /// @param tokenId The token ID to query
    /// @return data The token data (latitude, longitude, elevation, colorIndex, tree, generation)
    function decodeTokenId(uint256 tokenId) public view returns (DecodedTokenData memory) {
        // Validate token exists
        _requireOwned(tokenId);

        DecodedTokenData memory data;

        // Extract longitude (last 10 digits)
        uint256 absLon = tokenId % LAT_MULTIPLIER;

        // Extract latitude (middle 10 digits)
        uint256 absLat = (tokenId / LAT_MULTIPLIER) % LAT_MULTIPLIER;

        // Extract quadrant (first digits)
        data.quadrant = tokenId / QUADRANT_MULTIPLIER;

        // Convert back to signed coordinates based on quadrant using bit manipulation
        // Quadrant encoding: Bit 0 = lat<0, Bit 1 = lon<0
        // 0:(+,+), 1:(-,+), 2:(+,-), 3:(-,-)
        data.latitude = (data.quadrant & 1 != 0) ? -int256(absLat) : int256(absLat);
        data.longitude = (data.quadrant & 2 != 0) ? -int256(absLon) : int256(absLon);

        // Read tree, generation, elevation, and colorIndex from mappings
        data.tree = _tokenTrees[tokenId];
        data.generation = _tokenGenerations[tokenId];
        data.elevation = _tokenElevations[tokenId];
        data.colorIndex = _tokenColorIndexes[tokenId];

        return data;
    }

    /// @dev Get quadrant from latitude/longitude signs using bit manipulation
    /// Quadrant encoding: 0:(+,+), 1:(-,+), 2:(+,-), 3:(-,-)
    /// Bit 0 (value 1): set if latitude < 0
    /// Bit 1 (value 2): set if longitude < 0
    function _getQuadrant(int256 latitude, int256 longitude) internal pure returns (uint256) {
        unchecked {
            return (latitude < 0 ? 1 : 0) | (longitude < 0 ? 2 : 0);
        }
    }

    // Helper Getters - REMOVED for contract size optimization
    // Use decodeTokenId() to access individual fields
    // =========================

    // =========================
    // Minting Functions
    // =========================

    /// @notice Mint a new GeoRelationalNFT (owner only)
    /// @param latitude Latitude scaled by PRECISION
    /// @param longitude Longitude scaled by PRECISION
    /// @param elevation Elevation scaled by ELEVATION_PRECISION
    /// @param colorIndex Weather/color index (0-13)
    /// @param message Message text (max 54 code points)
    /// @param h3 H3 geocode parameters at resolutions 6, 8, 10, 12
    /// @return tokenId The newly minted token ID
    function mint(
        int256 latitude,
        int256 longitude,
        int256 elevation,
        uint256 colorIndex,
        string calldata message,
        H3Params calldata h3
    ) external onlyOwner whenNotPaused nonReentrant returns (uint256) {
        return _mintInternal(_msgSender(), latitude, longitude, elevation, colorIndex, message, h3);
    }

    /// @notice Mint a new GeoRelationalNFT with references to existing tokens (owner only)
    /// @param refAddresses Array of contract addresses for referenced tokens
    /// @param refTokenIds Array of token IDs for each contract address
    /// @param latitude Latitude scaled by PRECISION
    /// @param longitude Longitude scaled by PRECISION
    /// @param elevation Elevation scaled by ELEVATION_PRECISION
    /// @param colorIndex Weather/color index (0-13)
    /// @param message Message text (max 54 code points)
    /// @param h3 H3 geocode parameters at resolutions 6, 8, 10, 12
    /// @return tokenId The newly minted token ID
    function mintWithChain(
        address[] calldata refAddresses,
        uint256[] calldata refTokenIds,
        int256 latitude,
        int256 longitude,
        int256 elevation,
        uint256 colorIndex,
        string memory message,
        H3Params calldata h3
    ) external onlyOwner whenNotPaused nonReentrant returns (uint256) {
        uint256 parentTokenId = _extractSingleSelfParent(refAddresses, refTokenIds);

        MintWithChainParams memory params;
        params.to = _msgSender();
        params.parentTokenId = parentTokenId;
        params.latitude = latitude;
        params.longitude = longitude;
        params.elevation = elevation;
        params.colorIndex = colorIndex;
        params.message = message;

        return _mintWithChainInternal(params, h3);
    }

    // =========================
    // Signed Minting (EIP-712)
    // =========================

    /// @notice Get current nonce for an address (for replay protection)
    /// @param owner Address to query
    /// @return Current nonce value
    function nonces(address owner) public view returns (uint256) {
        return _nonces[owner];
    }

    /// @notice Mint a new GeoRelationalNFT using a signature (gasless)
    /// @dev Anyone can submit the transaction, but signature must be from the authorizedSigner
    /// @param to Address to mint the token to (must be the signer)
    /// @param latitude Latitude scaled by PRECISION
    /// @param longitude Longitude scaled by PRECISION
    /// @param elevation Elevation scaled by ELEVATION_PRECISION
    /// @param colorIndex Weather/color index (0-13)
    /// @param message Message text (max 54 code points)
    /// @param h3 H3 geocode parameters at resolutions 6, 8, 10, 12
    /// @param deadline Issue #57: Unix-seconds expiry; reverts
    ///                 `ExpiredSignature(deadline)` if `block.timestamp > deadline`.
    ///                 Server SHOULD set `deadline = now + MINT_SIGNATURE_TTL_SECONDS`
    ///                 (default 300s) to bound the signature's replay window.
    ///                 Boundary is inclusive — a signature with
    ///                 `deadline == block.timestamp` is still valid.
    /// @param signature EIP-712 signature from the authorizedSigner
    /// @return tokenId The newly minted token ID
    function signedMint(
        address to,
        int256 latitude,
        int256 longitude,
        int256 elevation,
        uint256 colorIndex,
        string memory message,
        H3Params calldata h3,
        uint256 deadline,
        bytes calldata signature
    ) external whenNotPaused nonReentrant returns (uint256) {
        // Issue #57: fail fast before any ECDSA work. Per OZ ERC20Permit, the
        // boundary is `>` (not `>=`) so deadline == block.timestamp passes.
        if (block.timestamp > deadline) revert ExpiredSignature(deadline);

        uint256 nonce = _nonces[to];

        // Construct EIP-712 struct hash
        bytes32 structHash = keccak256(
            abi.encode(
                MINT_TYPEHASH,
                to,
                latitude,
                longitude,
                elevation,
                colorIndex,
                keccak256(bytes(message)),
                keccak256(bytes(h3.h3r6)),
                keccak256(bytes(h3.h3r8)),
                keccak256(bytes(h3.h3r10)),
                keccak256(bytes(h3.h3r12)),
                nonce,
                deadline
            )
        );

        // Create typed data hash
        bytes32 digest = _hashTypedDataV4(structHash);

        // Recover signer from signature
        address signer = ECDSA.recover(digest, signature);

        // Verify signer matches the contract authorizedSigner (server)
        if (signer != authorizedSigner) {
            revert InvalidSignature();
        }

        // Increment nonce for replay protection
        _nonces[to]++;

        // Mint the token using internal logic
        return _mintInternal(to, latitude, longitude, elevation, colorIndex, message, h3);
    }

    /// @notice Mint a new GeoRelationalNFT with chain references using a signature (gasless)
    /// @dev Anyone can submit the transaction, but signature must be from the authorizedSigner
    /// @param to Address to mint the token to (must be the signer)
    /// @param refAddresses Array of contract addresses for referenced tokens
    /// @param refTokenIds Array of token IDs for each contract address
    /// @param latitude Latitude scaled by PRECISION
    /// @param longitude Longitude scaled by PRECISION
    /// @param elevation Elevation scaled by ELEVATION_PRECISION
    /// @param colorIndex Weather/color index (0-13)
    /// @param message Message text (max 54 code points)
    /// @param h3 H3 geocode parameters at resolutions 6, 8, 10, 12
    /// @param deadline Issue #57: Unix-seconds expiry; reverts
    ///                 `ExpiredSignature(deadline)` if `block.timestamp > deadline`.
    ///                 Server SHOULD set `deadline = now + MINT_SIGNATURE_TTL_SECONDS`
    ///                 (default 300s) to bound the signature's replay window.
    ///                 Boundary is inclusive — a signature with
    ///                 `deadline == block.timestamp` is still valid.
    /// @param signature EIP-712 signature from the authorizedSigner
    /// @return tokenId The newly minted token ID
    function signedMintWithChain(
        address to,
        address[] calldata refAddresses,
        uint256[] calldata refTokenIds,
        int256 latitude,
        int256 longitude,
        int256 elevation,
        uint256 colorIndex,
        string memory message,
        H3Params calldata h3,
        uint256 deadline,
        bytes calldata signature
    ) external whenNotPaused nonReentrant returns (uint256) {
        // Issue #57: deadline check first (matches signedMint ordering, cheaper
        // revert path than running _extractSingleSelfParent or ECDSA recover).
        if (block.timestamp > deadline) revert ExpiredSignature(deadline);

        uint256 parentTokenId = _extractSingleSelfParent(refAddresses, refTokenIds);

        // Issue #57 stack-budget note: adding `deadline` to the 10-arg function
        // pushed Yul over its 17-slot limit during `abi.encode`. Extracting the
        // EIP-712 verification into a private helper that takes a memory struct
        // pointer (one stack slot instead of N scalars) brings the stack
        // pressure back under budget without changing the public ABI.
        _verifySignedMintWithChainSignature(
            _SignedMintWithChainSigInputs({
                to: to,
                refAddresses: refAddresses,
                refTokenIds: refTokenIds,
                latitude: latitude,
                longitude: longitude,
                elevation: elevation,
                colorIndex: colorIndex,
                message: message,
                h3: h3,
                deadline: deadline
            }),
            signature
        );

        // Increment nonce
        _nonces[to]++;

        // Construct params and mint
        MintWithChainParams memory params;
        params.to = to;
        params.parentTokenId = parentTokenId;
        params.latitude = latitude;
        params.longitude = longitude;
        params.elevation = elevation;
        params.colorIndex = colorIndex;
        params.message = message;

        return _mintWithChainInternal(params, h3);
    }

    /// @dev Internal minting logic for regular mint
    /// @notice Reentrancy hardening (issue #58):
    ///         1. ALL state mutations are completed BEFORE _safeMint() so the
    ///            onERC721Received callback observes a fully-initialized token
    ///            (_initialBaseTokenId, _tokenTrees, _referringValues, etc.).
    ///         2. _emitUpdate(tokenId, ...) is invoked AFTER _safeMint to keep
    ///            subgraph event ordering correct (handleUpdateNode requires
    ///            the Token entity created by handleFumiMinted).
    ///         3. ReentrancyGuardTransient.nonReentrant on mint*/setNode*
    ///            additionally blocks the callback from re-entering any
    ///            mint or reference-edit function (spam-ref injection etc.).
    ///         _mintInternal (regular mint, no chain) was already structured
    ///         this way pre-issue #58; _mintWithChainInternal was reordered
    ///         to match. Optimizer runs lowered 200 -> 100 to fit EIP-170.
    function _mintInternal(
        address to,
        int256 latitude,
        int256 longitude,
        int256 elevation,
        uint256 colorIndex,
        string memory message,
        H3Params memory h3
    ) internal returns (uint256) {
        // Validate coordinates and colorIndex
        _validateCoordinates(latitude, longitude);
        if (colorIndex > 13) revert InvalidColorIndex();

        // Generate tokenId from coordinates
        uint256 tokenId = encodeTokenId(latitude, longitude);

        // Store tree, generation, elevation, and colorIndex in mappings
        _tokenTrees[tokenId] = _tree;
        _tokenGenerations[tokenId] = 0; // Root token starts at generation 0
        _tokenElevations[tokenId] = elevation;
        _tokenColorIndexes[tokenId] = colorIndex;

        // Set tree index
        tokenTreeIndex[tokenId] = _treeCounter[_tree];
        _treeCounter[_tree]++;

        _tree = _tree + 1;

        _safeMint(to, tokenId);

        // Record creation timestamp
        _createdTimestamps[address(this)][tokenId] = block.timestamp;

        // Store text
        _setText(tokenId, message);

        emit FumiMinted(tokenId, to, address(0), message, h3.h3r6, h3.h3r8, h3.h3r10, h3.h3r12);

        return tokenId;
    }

    /// @dev Hash an address array for EIP-712 encoding
    /// @notice EIP-712 requires each address to be encoded as 32 bytes (left-padded)
    /// @param arr Array of addresses to hash
    /// @return bytes32 keccak256 hash of the encoded array
    function _hashAddressArray(address[] calldata arr) private pure returns (bytes32) {
        bytes32[] memory encoded = new bytes32[](arr.length);
        for (uint256 i = 0; i < arr.length; i++) {
            encoded[i] = bytes32(uint256(uint160(arr[i])));
        }
        return keccak256(abi.encodePacked(encoded));
    }

    /// @dev Memory variant of `_hashAddressArray` for use inside the
    ///      `_verifySignedMintWithChainSignature` helper (the struct field
    ///      is `address[] memory`, not calldata).
    function _hashAddressArrayMemory(address[] memory arr) private pure returns (bytes32) {
        bytes32[] memory encoded = new bytes32[](arr.length);
        for (uint256 i = 0; i < arr.length; i++) {
            encoded[i] = bytes32(uint256(uint160(arr[i])));
        }
        return keccak256(abi.encodePacked(encoded));
    }

    /// @dev Issue #57: outlined EIP-712 verification for `signedMintWithChain`.
    ///      The 11-arg public function would exceed Yul's 17-slot stack budget
    ///      during `abi.encode`; packing the inputs into a memory struct lets
    ///      this helper take a single pointer arg + signature and stay in
    ///      budget. The struct hash construction is split into two halves and
    ///      concatenated to keep each `abi.encode` call inside Yul's per-call
    ///      argument-count budget (~13 slots in the encoding routine);
    ///      `keccak256(abi.encodePacked(head, tail))` is byte-equivalent to a
    ///      single 15-arg `abi.encode` because both produce the same
    ///      32-byte-per-slot concatenation. Reverts `ExpiredSignature(deadline)`
    ///      only via the caller (which checks `block.timestamp > deadline`
    ///      first). Reverts `InvalidSignature` if the recovered signer is not
    ///      `authorizedSigner`.
    function _verifySignedMintWithChainSignature(
        _SignedMintWithChainSigInputs memory inputs,
        bytes calldata signature
    ) private view {
        bytes memory head = abi.encode(
            MINT_WITH_CHAIN_TYPEHASH,
            inputs.to,
            _hashAddressArrayMemory(inputs.refAddresses),
            keccak256(abi.encodePacked(inputs.refTokenIds)),
            inputs.latitude,
            inputs.longitude,
            inputs.elevation,
            inputs.colorIndex
        );
        bytes memory tail = abi.encode(
            keccak256(bytes(inputs.message)),
            keccak256(bytes(inputs.h3.h3r6)),
            keccak256(bytes(inputs.h3.h3r8)),
            keccak256(bytes(inputs.h3.h3r10)),
            keccak256(bytes(inputs.h3.h3r12)),
            _nonces[inputs.to],
            inputs.deadline
        );
        bytes32 structHash = keccak256(abi.encodePacked(head, tail));
        bytes32 digest = _hashTypedDataV4(structHash);
        if (ECDSA.recover(digest, signature) != authorizedSigner) {
            revert InvalidSignature();
        }
    }

    /// @dev Issue #59: validate the mint-time reference and extract the single
    ///      self-contract parent tokenId. Replaces the previous
    ///      `_requireSingleSelfReference` + array indexing pattern. Codifies
    ///      policy E (each NOROSI mint has exactly one self-contract parent →
    ///      forest of trees). Also performs the parent existence check
    ///      (ownerOf reverts if the parent does not exist).
    /// @param refAddresses MUST be `[address(this)]` — length 1, self-contract
    /// @param refTokenIds  MUST be `[parentTokenId]` — length 1
    /// @return parentTokenId The single self-contract parent token ID
    function _extractSingleSelfParent(
        address[] calldata refAddresses,
        uint256[] calldata refTokenIds
    ) private view returns (uint256 parentTokenId) {
        if (refAddresses.length != 1 || refTokenIds.length != 1) revert MintRefMustBeSingle();
        if (refAddresses[0] != address(this)) revert FirstReferenceMustBeSelf();
        parentTokenId = refTokenIds[0];
        ownerOf(parentTokenId); // existence check
    }

    /// @dev Issue #59: dedicated writer for the single self-contract edge created
    ///      at mint time. Replaces the generic
    ///      `_setNodeReferringInternal` + `_setNodeReferredInternal` invocation
    ///      pair on the mint path, eliminating the per-address loop, the
    ///      `_arrayContains` membership probe (a freshly-minted token's
    ///      `_referringKeys` is always empty), the cross-tree skip (the
    ///      parent is by construction in the same tree), and the
    ///      `isMintContext` flag branch. This is the only place an
    ///      `address(this)` entry is ever written to `_referringKeys` /
    ///      `_referredKeys` — post-mint setters reject self entries.
    function _initMintSelfEdge(uint256 tokenId, uint256 parentTokenId) private {
        // Issue #113: store parentTokenId + 1 so a legitimate parent of tokenId 0
        // (the (0,0)-coordinate root case) is distinguishable from the mapping
        // default 0 ("no mint-time self edge / root token"). Overflow safety:
        // encodeTokenId's maximum output is ≈ 3*10^20 ≪ 2^256, so +1 cannot wrap.
        unchecked {
            _initialBaseTokenId[tokenId] = parentTokenId + 1;
        }

        // Referring side (this token → parent)
        _referringKeys[address(this)][tokenId].push(address(this));
        _referringValues[address(this)][tokenId][address(this)].push(parentTokenId);

        // Referred-by side (parent ← this token)
        // _referredKeys[self] may already contain `address(this)` from a prior
        // child mint — only push if this is the parent's first inbound edge.
        if (_referredKeys[address(this)][parentTokenId].length == 0) {
            _referredKeys[address(this)][parentTokenId].push(address(this));
        }
        _isReferredBy[parentTokenId][tokenId] = true;
        _referredValues[address(this)][parentTokenId][address(this)].push(tokenId);

        _createdTimestamps[address(this)][tokenId] = block.timestamp;
    }

    /// @dev Internal minting logic for mintWithChain. Issue #59 structural
    ///      rewrite: callers pass a pre-extracted `parentTokenId`; the
    ///      generic multi-parent loop, distances[] array, _setNodeReferring*
    ///      delegation, and per-i ReferenceCreated emit loop are all retired.
    /// @notice Callers MUST invoke `_extractSingleSelfParent` first for
    ///         initial mint validation (length == 1 + self-contract + existence).
    function _mintWithChainInternal(MintWithChainParams memory params, H3Params memory h3) internal returns (uint256) {
        _validateCoordinates(params.latitude, params.longitude);
        if (params.colorIndex > 13) revert InvalidColorIndex();

        // Generate tokenId BEFORE _safeMint so the callback (and our own
        // ReferenceCreated emit) observe a stable id.
        uint256 tokenId = encodeTokenId(params.latitude, params.longitude);

        // Resolve parent metadata once.
        uint256 parentTokenId = params.parentTokenId;
        DecodedTokenData memory parentData = decodeTokenId(parentTokenId);
        uint256 newGeneration = parentData.generation + 1;
        uint256 tree = parentData.tree;
        if (_treeCounter[tree] >= 1000) revert TooManyTokensInTree();

        // refCount / uniqueRefCount snapshot at mint time. Issue #59:
        // post-mint mutations cannot alter these counts because self-contract
        // references are immutable after mint (forest of trees).
        _refCount[parentTokenId]++;
        emit RefCountUpdated(parentTokenId, _refCount[parentTokenId]);
        if (!_hasReferenced[parentTokenId][params.to]) {
            _hasReferenced[parentTokenId][params.to] = true;
            _uniqueRefCount[parentTokenId]++;
            emit UniqueRefCountUpdated(parentTokenId, _uniqueRefCount[parentTokenId]);
        }

        uint256 distance = geoMath.calculateDistance(
            parentData.latitude,
            parentData.longitude,
            params.latitude,
            params.longitude
        );
        if (distance > _maxChildDistance[parentTokenId]) {
            _maxChildDistance[parentTokenId] = distance;
        }

        // === Issue #58 hardening: ALL state mutations BEFORE _safeMint ===
        // Rationale: _safeMint invokes onERC721Received on `to`. A malicious
        // receiver could re-enter setNodeReferring/setNodeReferred. Completing
        // state setup first means the callback observes a fully-initialized
        // token (_initialBaseTokenId, _tokenTrees, _referringValues, etc.),
        // so reentrancy cannot corrupt the initial reference or graph shape.
        // ReentrancyGuardTransient.nonReentrant on mint*/setNode* additionally
        // hard-rejects the re-entry attempts as defense-in-depth.
        _tokenTrees[tokenId] = tree;
        _tokenGenerations[tokenId] = newGeneration;
        _tokenElevations[tokenId] = params.elevation;
        _tokenColorIndexes[tokenId] = params.colorIndex;
        tokenTreeIndex[tokenId] = _treeCounter[tree];
        _treeCounter[tree]++;
        _setText(tokenId, params.message);
        _initMintSelfEdge(tokenId, parentTokenId);

        // === Mint AFTER all state is set; callback is now safe. ===
        _safeMint(params.to, tokenId);

        // Issue #207: UpdateNode is intentionally emitted BEFORE FumiMinted.
        // The subgraph's handleUpdateNode early-returns at mint time (the
        // Token entity is only created by handleFumiMinted), so references
        // are indexed from ReferenceCreated below. Post-mint
        // setNodeReferring/setNode (owner/approved only, external-only) is
        // the path that re-emits UpdateNode with the Token entity present.
        _emitUpdate(tokenId, params.to);
        address from = ownerOf(parentTokenId);
        emit FumiMinted(tokenId, params.to, from, params.message, h3.h3r6, h3.h3r8, h3.h3r10, h3.h3r12);
        emit ReferenceCreated(tokenId, parentTokenId, distance, true);
        // EIP-4906: parent's metadata changed (refCount / referredBy mutated)
        // so wallets and OpenSea should refresh the parent's metadata cache.
        emit MetadataUpdate(parentTokenId);

        return tokenId;
    }

    // =========================
    // ERC-5521 Implementation
    // =========================

    /// @notice Set both referring and referred relationships
    /// @param tokenId Token ID to set relationships for
    /// @param addresses Array of contract addresses
    /// @param tokenIds Array of token ID arrays for each address
    function setNode(
        uint256 tokenId,
        address[] memory addresses,
        uint256[][] memory tokenIds
    ) public override whenNotPaused {
        if (addresses.length != tokenIds.length) revert MismatchedLengths();

        setNodeReferring(addresses, tokenId, tokenIds);
        setNodeReferred(addresses, tokenId, tokenIds);
    }

    /// @notice Set tokens that this token refers to (post-mint).
    /// @dev Issue #59 — codified DAG invariant:
    ///      * The single self-contract parent recorded at mint time is
    ///        IMMUTABLE post-mint. Three call shapes are supported:
    ///        1. Identity write `[address(this)] -> [initialBaseTokenId]` → no-op.
    ///        2. External-only `[ext1, ext2, ...] -> [...]` → overwrite per address.
    ///        3. Any mixed or self-contract-changing call → revert
    ///           SelfContractReferenceImmutable (cycle / re-parent / DAG break).
    ///      Mixed self+external in a single call is rejected to keep the
    ///      logic small (size-bound on EIP-170) — external entries can be
    ///      added in a separate call.
    /// @param addresses Array of contract addresses
    /// @param tokenId   Token ID setting the references
    /// @param tokenIds  Array of token ID arrays for each address
    function setNodeReferring(
        address[] memory addresses,
        uint256 tokenId,
        uint256[][] memory tokenIds
    ) public override whenNotPaused nonReentrant {
        _checkOwnerOrApproved(tokenId);

        if (_isSingleSelfIdentityWrite(tokenId, addresses, tokenIds)) {
            return; // policy E: identity write is a no-op (idempotent).
        }
        _revertIfContainsSelf(addresses);

        _setNodeReferringExternalOnly(addresses, tokenId, tokenIds);
        // Issue #58: _emitUpdate is invoked here (post-mint path). The mint
        // path defers it until AFTER _safeMint via _mintWithChainInternal.
        _emitUpdate(tokenId, msg.sender);
    }

    /// @dev External-only writer for the referring side. All entries are
    ///      validated as external ERC-165 contracts and existence-checked.
    ///      Callers (`setNodeReferring`) MUST reject self-contract entries
    ///      first via `_revertIfContainsSelf`.
    /// @dev Issue #112: `createdTimestampOf` is mint-time only; this writer
    ///      does NOT touch `_createdTimestamps`. EIP-5521 §createdTimestampOf
    ///      mandates that the value "should not be editable anyhow by
    ///      callers", so the previous post-mint re-write here was a spec
    ///      violation that drifted the user-visible mint timestamp into a
    ///      last-outbound-edit timestamp.
    function _setNodeReferringExternalOnly(
        address[] memory addresses,
        uint256 tokenId,
        uint256[][] memory tokenIds
    ) internal {
        if (addresses.length != tokenIds.length) revert MismatchedLengths();

        uint256 addrCount = addresses.length;
        for (uint256 i = 0; i < addrCount; ) {
            _validateExternalContract(addresses[i]);
            _validateExternalTokens(addresses[i], tokenIds[i]);

            if (
                _referringKeys[address(this)][tokenId].length == 0 ||
                !_arrayContains(_referringKeys[address(this)][tokenId], addresses[i])
            ) {
                _referringKeys[address(this)][tokenId].push(addresses[i]);
            }
            _referringValues[address(this)][tokenId][addresses[i]] = tokenIds[i];

            unchecked {
                ++i;
            }
        }
    }

    /// @notice Record tokenId as a referrer in the referred-by lists of target tokens.
    /// @dev NOROSI does not maintain inbound external mirrors; external
    ///      references are outbound-only via `setNodeReferring` / `setNode`.
    ///      Cross-contract notification (`setNodeReferredExternal`) is
    ///      intentionally unsupported (Issue #112).
    /// @dev Issue #59 — self-contract entries are immutable post-mint, with
    ///      one exception (mirrored from `setNodeReferring`): a single
    ///      `[address(this)] -> [initialBaseTokenId]` identity write is
    ///      accepted as a no-op (idempotent reassertion of the mint-time
    ///      inbound edge). Any other self entry is rejected with
    ///      `SelfContractReferenceImmutable`. This symmetry is required so
    ///      the ERC-5521 helper `setNode` — which sequentially invokes
    ///      `setNodeReferring` + `setNodeReferred` with the same arguments —
    ///      does not regress on identity-write callers (e.g. metadata-refresh
    ///      dApps).
    /// @dev Issue #112 — external entries (`addresses[i] != address(this)`)
    ///      are accepted by the wrapper but produce no observable state
    ///      change: `_setNodeReferredExternalOnly` is a no-op. The previous
    ///      implementation discarded `addresses[i]` and wrote to a storage
    ///      key shared across external namespaces, letting any caller forge
    ///      self-inbound edges via a colliding foreign tokenId.
    /// @param addresses Array of contract addresses for target tokens
    /// @param tokenId   Token ID that is referring to others
    /// @param tokenIds  Array of token ID arrays for each address
    function setNodeReferred(
        address[] memory addresses,
        uint256 tokenId,
        uint256[][] memory tokenIds
    ) public override whenNotPaused nonReentrant {
        _checkOwnerOrApproved(tokenId);

        if (_isSingleSelfIdentityWrite(tokenId, addresses, tokenIds)) {
            return; // policy E: identity write is a no-op (mirrors setNodeReferring).
        }
        _revertIfContainsSelf(addresses);

        _setNodeReferredExternalOnly(addresses, tokenId, tokenIds);
    }

    /// @dev Issue #112: post-mint inbound external writer is **intentionally a no-op**.
    ///      The previous implementation wrote to `_referredKeys[self][other]` /
    ///      `_referredValues[self][other][self]` while discarding `addresses[i]`,
    ///      so any caller could fabricate a self-inbound edge on a local tokenId
    ///      by passing a numerically-colliding foreign tokenId (graph integrity
    ///      corruption — `referredOf(self, L)` would return a forged inbound).
    ///      NOROSI does not maintain inbound external mirrors; external
    ///      references are recorded as outbound edges only via
    ///      `setNodeReferring`. Callers (`setNodeReferred`) MUST still reject
    ///      self-contract entries via `_revertIfContainsSelf`.
    ///      The `MismatchedLengths` check remains as defensive symmetry with
    ///      `_setNodeReferringExternalOnly`.
    function _setNodeReferredExternalOnly(
        address[] memory addresses,
        uint256 /* tokenId */,
        uint256[][] memory tokenIds
    ) internal pure {
        if (addresses.length != tokenIds.length) revert MismatchedLengths();
    }

    /// @dev Check msg.sender is owner / approved / approved-for-all of `tokenId`.
    function _checkOwnerOrApproved(uint256 tokenId) private view {
        address tokenOwner = ownerOf(tokenId);
        if (
            msg.sender != tokenOwner && getApproved(tokenId) != msg.sender && !isApprovedForAll(tokenOwner, msg.sender)
        ) {
            revert NotOwnerNorApproved();
        }
    }

    /// @dev Issue #59: detect the no-op identity write of the immutable self
    ///      parent, i.e. `setNodeReferring([address(this)], tokenId, [[initialBaseTokenId]])`.
    ///      Returns true when the call is shape-equivalent to a re-assertion
    ///      of the mint-time self edge — caller treats this as a success no-op.
    /// @dev Root tokens (minted via `mint()`, not `mintWithChain()`) have no
    ///      mint-time self edge, so `_initialBaseTokenId[rootId]` stays at the
    ///      mapping default of 0. We MUST NOT treat `[self], rootId, [[0]]`
    ///      as a valid identity write — there is nothing to reassert. The
    ///      `initialBase == 0` guard rejects that zero-vs-default collision,
    ///      letting `_revertIfContainsSelf` surface `SelfContractReferenceImmutable`
    ///      instead of silently succeeding. Codex review on PR #111 flagged
    ///      this for `setNodeReferred`; the same guard closes the matching
    ///      path in `setNodeReferring` because both wrappers share this helper.
    /// @dev Out of scope: a future child of a tokenId == 0 parent (the known
    ///      (0,0)-coordinate collision tracked separately) would have
    ///      `_initialBaseTokenId[childOfZero] == 0` and lose the identity-write
    ///      no-op path. That edge case is acceptable here because the frontend
    ///      never mints at (0,0) and the proper fix belongs with the tokenId
    ///      collision issue, not the immutability codification.
    function _isSingleSelfIdentityWrite(
        uint256 tokenId,
        address[] memory addresses,
        uint256[][] memory tokenIds
    ) private view returns (bool) {
        if (addresses.length != 1 || tokenIds.length != 1) return false;
        if (addresses[0] != address(this)) return false;
        if (tokenIds[0].length != 1) return false;
        // Issue #113: _initialBaseTokenId stores parentTokenId + 1 (offset
        // encoding). stored == 0 means "no mint-time self edge" (root token).
        // Decode via stored - 1 to recover the real parent tokenId; under
        // the offset encoding a legitimate parent of 0 is stored as 1 and
        // decoded back to 0 — distinguishable from the unset case.
        uint256 stored = _initialBaseTokenId[tokenId];
        if (stored == 0) return false;
        unchecked {
            return tokenIds[0][0] == stored - 1;
        }
    }

    /// @dev Issue #59: hard-reject any self-contract entry in `addresses`.
    ///      Used by post-mint setters AFTER the identity-write check, so a
    ///      self entry at this point is always an attempted mutation.
    function _revertIfContainsSelf(address[] memory addresses) private view {
        uint256 len = addresses.length;
        for (uint256 i = 0; i < len; ) {
            if (addresses[i] == address(this)) revert SelfContractReferenceImmutable();
            unchecked {
                ++i;
            }
        }
    }

    /// @notice ERC-5521 TargetContract cross-contract inbound notification
    ///         entry point — **intentionally unsupported** by NOROSI.
    /// @dev Issue #112: this function remains in the public ABI to satisfy
    ///      IERC5521's `override` contract obligation, but it never accepts
    ///      any payload. All calls revert with `ExternalNotificationUnsupported`.
    ///      The previous implementation was a no-op recursive relay (called
    ///      `target.setNodeReferredExternal(address(this), ...)` without
    ///      recording anything self-side) and used a non-spec `uint256[][]`
    ///      payload shape (EIP-5521 mandates `uint256[]`). Rather than ship
    ///      a half-implementation that silently does nothing, we surface the
    ///      unsupported state explicitly so external indexers and dApps fail
    ///      loudly. NOROSI external references are recorded as outbound edges
    ///      only via `setNodeReferring` / `setNode`.
    function setNodeReferredExternal(address, uint256, uint256[][] calldata) external override {
        revert ExternalNotificationUnsupported();
    }

    /// @notice Get tokens that this token refers to
    /// @param target Target contract address
    /// @param tokenId Token ID to query
    /// @return addresses Array of referred contract addresses
    /// @return tokenIds Array of referred token IDs for each address
    function referringOf(
        address target,
        uint256 tokenId
    ) public view override returns (address[] memory, uint256[][] memory) {
        if (target == address(this)) {
            ownerOf(tokenId); // Existence check
            return _convertMap(tokenId, true);
        } else {
            return _safeExternalReferringOf(target, tokenId);
        }
    }

    /// @notice Get tokens that refer to this token
    /// @param target Target contract address
    /// @param tokenId Token ID to query
    /// @return addresses Array of referring contract addresses
    /// @return tokenIds Array of referring token IDs for each address
    function referredOf(
        address target,
        uint256 tokenId
    ) external view override returns (address[] memory, uint256[][] memory) {
        if (target == address(this)) {
            ownerOf(tokenId); // Existence check
            return _convertMap(tokenId, false);
        } else {
            return _safeExternalReferredOf(target, tokenId);
        }
    }

    /// @notice Get creation timestamp of reference relationship
    /// @dev Issue #59: external calls are wrapped in SafeExternalCall to prevent
    ///      malicious target DoS (revert / OOG / huge return data). Mirrors the
    ///      existing safety pattern used by referringOf / referredOf.
    /// @param target Target contract address
    /// @param tokenId Token ID to query
    /// @return timestamp Block timestamp, or 0 if external call fails
    function createdTimestampOf(address target, uint256 tokenId) external view override returns (uint256) {
        if (target == address(this)) {
            ownerOf(tokenId); // Existence check
            return _createdTimestamps[address(this)][tokenId];
        }
        return _safeExternalTimestampOf(target, tokenId);
    }

    /// @dev Emit UpdateNode event
    function _emitUpdate(uint256 tokenId, address sender) private {
        (address[] memory rK, uint256[][] memory rV) = _convertMap(tokenId, true);
        (address[] memory dK, uint256[][] memory dV) = _convertMap(tokenId, false);

        emit UpdateNode(tokenId, sender, rK, rV, dK, dV);
    }

    /// @dev Convert internal ERC-5521 mapping structure to arrays for external queries
    /// @param tokenId Token ID to query relationships for
    /// @param isReferring True for referring relationships, false for referred relationships
    /// @return addresses Array of contract addresses in the relationship
    /// @return tokenIds 2D array of token IDs for each contract address
    function _convertMap(
        uint256 tokenId,
        bool isReferring
    ) private view returns (address[] memory, uint256[][] memory) {
        address[] memory keys = isReferring
            ? _referringKeys[address(this)][tokenId]
            : _referredKeys[address(this)][tokenId];
        uint256[][] memory vals = new uint256[][](keys.length);

        for (uint256 i = 0; i < keys.length; i++) {
            vals[i] = isReferring
                ? _referringValues[address(this)][tokenId][keys[i]]
                : _referredValues[address(this)][tokenId][keys[i]];
        }

        return (keys, vals);
    }

    /// @dev Linear search for an address in an array (O(n)).
    function _arrayContains(address[] memory array, address element) private pure returns (bool) {
        uint256 len = array.length;
        for (uint256 i = 0; i < len; ) {
            if (array[i] == element) {
                return true;
            }
            unchecked {
                ++i;
            }
        }
        return false;
    }

    // =========================
    // Text Storage (SSTORE2)
    // =========================

    /// @notice Get text stored with token
    /// @param tokenId Token ID to query
    /// @return s The stored text
    function textOf(uint256 tokenId) public view returns (string memory s) {
        _requireOwned(tokenId);
        uint256 meta = _textPtrMeta[tokenId];

        if (meta != 0) {
            // Pointer mode
            address ptr = address(uint160(meta));
            bytes memory data = SSTORE2.read(ptr);
            return string(data);
        }

        Packed54 memory p = _textInline[tokenId];
        uint256 len = p.w1 >> 248; // long: length stored in w1's top byte

        if (len == 0) {
            // short (≤31B): length in w0's top byte
            len = p.w0 >> 248;
            s = new string(len);
            assembly {
                mstore(s, len)
                mstore(add(s, 32), shl(8, mload(add(p, 0))))
            }
        } else {
            // long (32–54B)
            s = new string(len);
            assembly {
                mstore(s, len)
                mstore(add(s, 32), mload(add(p, 0)))
                let rem := sub(len, 32)
                let mask := sub(shl(mul(8, rem), 1), 1)
                let data := and(mload(add(p, 32)), mask)
                let sh := mul(8, sub(32, rem))
                mstore(add(s, 64), shl(sh, data))
            }
        }
    }

    /// @notice Get text metadata for gas-efficient queries
    /// @param tokenId Token ID to query
    /// @return isPtr True if using pointer storage
    /// @return byteLen UTF-8 byte length
    /// @return charLen UTF-8 code point count
    function textMetaOf(uint256 tokenId) public view returns (bool isPtr, uint256 byteLen, uint256 charLen) {
        _requireOwned(tokenId);
        uint256 meta = _textPtrMeta[tokenId];

        if (meta != 0) {
            isPtr = true;
            bytes memory data = SSTORE2.read(address(uint160(meta)));
            byteLen = data.length;
            charLen = meta >> 160;
            return (isPtr, byteLen, charLen);
        }

        // Inline: rebuild and count
        string memory s = textOf(tokenId);
        bytes memory b = bytes(s);
        byteLen = b.length;
        charLen = _utf8CodePointCount(b);
        return (false, byteLen, charLen);
    }

    /// @dev Set text during minting (cannot be updated)
    function _setText(uint256 tokenId, string memory s) internal {
        bytes memory b = bytes(s);
        uint256 charLen = _utf8CodePointCount(b);
        if (charLen > 54) revert TextTooLong();

        if (b.length <= 54) {
            // Inline mode (≤54 bytes)
            uint256 w0;
            uint256 w1;
            assembly {
                let len := mload(b)
                switch lt(len, 32)
                case 1 {
                    // short: w0 = (len<<248) | (data >> 8)
                    w0 := or(shl(248, len), shr(8, mload(add(b, 32))))
                    w1 := 0
                }
                default {
                    // long: w0 = first 32B, w1 = (len<<248) | remaining right-aligned
                    w0 := mload(add(b, 32))
                    let rem := sub(len, 32)
                    let sh := mul(8, sub(32, rem))
                    w1 := or(shl(248, len), shr(sh, mload(add(b, 64))))
                }
            }
            _textInline[tokenId] = Packed54(w0, w1);
            _textPtrMeta[tokenId] = 0;
        } else {
            // Pointer mode (≥55B): store into code via SSTORE2
            address ptr = SSTORE2.write(b);
            _textPtrMeta[tokenId] = (uint256(charLen) << 160) | uint160(ptr);
            delete _textInline[tokenId];
        }
    }

    /// @dev Count UTF-8 code points (fast, non-validating)
    function _utf8CodePointCount(bytes memory b) internal pure returns (uint256 n) {
        uint256 i;
        uint256 len = b.length;
        while (i < len) {
            uint8 c;
            assembly {
                c := byte(0, mload(add(b, add(32, i))))
            }
            unchecked {
                i++;
                n++;
            }
            if (c < 0x80) {
                // 1B
            } else if (c < 0xE0) {
                i += 1; // 2B total
            } else if (c < 0xF0) {
                i += 2; // 3B total
            } else {
                i += 3; // 4B total
            }
        }
    }

    // =========================
    // Helper Functions
    // =========================

    /// @notice Get tree ID from tokenId
    /// @dev Optimized to read directly from mapping instead of full decodeTokenId
    function getTree(uint256 tokenId) public view returns (uint256) {
        _requireOwned(tokenId);
        return _tokenTrees[tokenId];
    }

    /// @notice Get generation from tokenId
    /// @dev Optimized to read directly from mapping instead of full decodeTokenId
    function getGeneration(uint256 tokenId) public view returns (uint256) {
        _requireOwned(tokenId);
        return _tokenGenerations[tokenId];
    }

    /// @notice Get total distance traveled for a token
    /// @dev Returns the maximum distance to any direct child
    /// This allows SVG to distinguish tokens with descendants from those without
    /// For full descendant distance sum, use Subgraph's totalDistance field
    /// @param tokenId Token ID to query
    /// @return Maximum distance in meters to any direct child (0 if no children)
    function totalDistanceOf(uint256 tokenId) public view returns (uint256) {
        // Validation: ensure token exists
        _requireOwned(tokenId);

        // Return max distance to any direct child
        // Tokens with no children will have 0
        // Tokens with children will have > 0
        return _maxChildDistance[tokenId];
    }

    /// @notice Get reference count for a token
    /// @param tokenId Token ID to query
    /// @return Number of tokens referring to this token
    function refCountOf(uint256 tokenId) public view returns (uint256) {
        return _refCount[tokenId];
    }

    /// @notice Get unique referrer count for a token
    /// @param tokenId Token ID to query
    /// @return Number of unique users who have referenced this token
    function uniqueRefCountOf(uint256 tokenId) public view returns (uint256) {
        return _uniqueRefCount[tokenId];
    }

    /// @notice Check if a reference to a token is still valid
    /// @dev Useful for detecting burned or non-existent tokens in reference chains
    /// For self-references, checks if token exists in this contract.
    /// For external references, checks code size first, then uses SafeExternalCall to query ownerOf with gas limits.
    /// @param contractAddr The contract address to check
    /// @param tokenId The token ID to check
    /// @return bool True if the reference is valid (token exists and is not burned)
    function isReferenceValid(address contractAddr, uint256 tokenId) external view returns (bool) {
        if (contractAddr == address(this)) {
            // For self-references, use _ownerOf which returns address(0) for non-existent tokens
            return _ownerOf(tokenId) != address(0);
        } else {
            // For external contracts, first check if there's code at the address
            if (contractAddr.code.length == 0) {
                return false;
            }

            // Use SafeExternalCall to query ownerOf
            bytes memory data = abi.encodeWithSelector(IERC721.ownerOf.selector, tokenId);
            (bool success, ) = contractAddr.safeStaticCall(EXTERNAL_CALL_GAS_LIMIT, MAX_COPY_BYTES, data);
            return success;
        }
    }

    // =========================
    // Metadata
    // =========================

    /// @inheritdoc ERC721
    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);

        // Decode tokenId to get parameters
        DecodedTokenData memory data = decodeTokenId(tokenId);

        // Get stored text message and XML-escape it before embedding into SVG (Issue #56).
        // Fumi.tokenSVG() embeds `message` directly into <tspan>; without escaping a
        // crafted payload (e.g. "</tspan><script>...") would corrupt the SVG and run
        // in unsafe wallet/frontend renderers. Solady's escapeHTML maps <, >, &, ", '
        // to their XML-valid entities (&#39; is a valid XML 1.0 numeric character ref).
        string memory message = LibString.escapeHTML(textOf(tokenId));

        // Get creation timestamp
        uint256 timestamp = _createdTimestamps[address(this)][tokenId];

        // Issue #59 refactor: get parent's colorIndex (or self) and refCount
        // in a single referringOf lookup, replacing the previous two-call
        // composition of _calculateReferenceColorIndex + _getParentRefCount.
        (uint256 referenceColorIndex, uint256 parentRefCount) = _getParentStateForDisplay(tokenId);

        // Get total distance (calculated dynamically from tree)
        uint256 totalDistance = totalDistanceOf(tokenId);

        // Get reference count
        uint256 refCount = _refCount[tokenId];

        // Get unique referrer count
        uint256 uniqueRefCount = _uniqueRefCount[tokenId];

        // Generate SVG via Fumi
        IFumi.TokenSVGParams memory params = IFumi.TokenSVGParams({
            tokenId: tokenId,
            colorIndex: data.colorIndex,
            referenceColorIndex: referenceColorIndex,
            totalDistance: totalDistance,
            createdTimestamp: timestamp,
            message: message,
            generation: data.generation,
            treeIndex: tokenTreeIndex[tokenId],
            refCountValue: refCount,
            parentRefCount: parentRefCount,
            tree: data.tree
        });

        string memory svg = fumi.tokenSVG(params);

        // Build metadata via GeoMetadata contract
        IGeoMetadata.TokenMetadataParams memory metadataParams = IGeoMetadata.TokenMetadataParams({
            latitude: data.latitude,
            longitude: data.longitude,
            elevation: data.elevation,
            generation: data.generation,
            totalDistance: totalDistance,
            refCount: refCount,
            uniqueRefCount: uniqueRefCount,
            parentRefCount: parentRefCount
        });

        // Build JSON metadata
        // solhint-disable quotes
        bytes memory json = abi.encodePacked(
            '{"name":"NOROSI #',
            Strings.toString(tokenId),
            '","description":"',
            geoMetadata.buildDescription(metadataParams),
            '","external_url":"',
            _externalUrlBase,
            Strings.toString(tokenId),
            '","background_color":"FFFFFF","image":"data:image/svg+xml;base64,',
            Base64.encode(bytes(svg)),
            '","attributes":[',
            geoMetadata.buildAttributes(metadataParams),
            "]}"
        );
        // solhint-enable quotes

        // Return as data URI
        return string(abi.encodePacked("data:application/json;base64,", Base64.encode(json)));
    }

    /// @notice Contract-level metadata for OpenSea (ERC-7572)
    function contractURI() public view returns (string memory) {
        return geoMetadata.buildContractURI();
    }

    // =========================
    // Pausable
    // =========================

    /// @notice Pause contract (owner only)
    function pause() external onlyOwner {
        _pause();
    }

    /// @notice Unpause contract (owner only)
    function unpause() external onlyOwner {
        _unpause();
    }

    // =========================
    // Required Overrides
    // =========================

    /// @inheritdoc ERC721
    /// @dev OpenZeppelin ERC721 v5 prevents burning by reverting with ERC721InvalidReceiver
    /// when attempting to transfer to address(0). This behavior is inherited from the base
    /// ERC721 contract and cannot be overridden as transferFrom/safeTransferFrom are not virtual.
    function _update(
        address to,
        uint256 tokenId,
        address auth
    ) internal override(ERC721, ERC721Enumerable) returns (address) {
        return super._update(to, tokenId, auth);
    }

    /// @inheritdoc ERC721
    function _increaseBalance(address account, uint128 value) internal override(ERC721, ERC721Enumerable) {
        super._increaseBalance(account, value);
    }

    /// @inheritdoc IERC165
    function supportsInterface(
        bytes4 interfaceId
    ) public view override(ERC721, ERC721Enumerable, IERC165, IERC5521) returns (bool) {
        return
            interfaceId == 0x9f585a87 || // ERC-5521: Referable NFT
            interfaceId == 0x49064906 || // EIP-4906: Metadata Update Extension
            interfaceId == 0x2a55205a || // ERC-2981: NFT Royalty Standard (Issue #187)
            super.supportsInterface(interfaceId);
    }

    // =========================
    // Input Validation Helpers
    // =========================

    /// @dev Validate coordinate values are within valid geographic bounds
    /// @param latitude Latitude in millionths of degrees (±90 million max)
    /// @param longitude Longitude in millionths of degrees (±180 million max)
    function _validateCoordinates(int256 latitude, int256 longitude) internal pure {
        if (latitude < MIN_LAT || latitude > MAX_LAT) revert InvalidLatitude();
        if (longitude < MIN_LON || longitude > MAX_LON) revert InvalidLongitude();
    }

    // =========================
    // Internal Helpers
    // =========================

    /// @dev Combined accessor for tokenURI: returns the parent's colorIndex
    ///      (or self's if no parent / parent gone) and parent's refCount.
    /// @dev Issue #113: this is now an O(1) read against `_initialBaseTokenId`
    ///      (the immutable self-parent edge truth source under policy E).
    ///      Pre-#113 walked `referringOf(self, tokenId)` and linearly searched
    ///      for the self entry — that loop was O(N) over an address list
    ///      that may include post-mint external entries. The self portion
    ///      is known a priori to be length ≤ 1 and immutable; the offset
    ///      encoding (Issue #113) makes the single SLOAD unambiguous
    ///      between root ("unset") and child-of-tokenId-0 (stored as 1).
    ///      The `_ownerOf(parentTokenId) != address(0)` check is retained
    ///      as defensive parity with the previous implementation (NOROSI
    ///      is non-burnable today, but the check is cheap and explicit).
    /// @param tokenId The token ID to query
    /// @return colorIndex Parent's colorIndex if available, else self's
    /// @return refCount Parent's _refCount if available, else 0
    function _getParentStateForDisplay(uint256 tokenId) internal view returns (uint256 colorIndex, uint256 refCount) {
        DecodedTokenData memory data = decodeTokenId(tokenId);
        colorIndex = data.colorIndex;
        refCount = 0;

        uint256 stored = _initialBaseTokenId[tokenId];
        if (stored == 0) return (colorIndex, refCount); // root, no parent

        uint256 parentTokenId;
        unchecked {
            parentTokenId = stored - 1;
        }
        if (_ownerOf(parentTokenId) == address(0)) return (colorIndex, refCount);

        DecodedTokenData memory parentData = decodeTokenId(parentTokenId);
        colorIndex = parentData.colorIndex;
        refCount = _refCount[parentTokenId];
    }

    // =========================
    // Safe External Reference Retrieval
    // =========================

    /// @dev Safely query external ERC-5521 contract for reference relationships
    /// Implements defensive programming with gas limits and data validation
    /// @param target External contract address to query
    /// @param selector Function selector (referringOf or referredOf)
    /// @param tokenId Token ID to query relationships for
    /// @return addresses Array of contract addresses (empty on failure)
    /// @return tokenIds Array of token ID arrays (empty on failure)
    function _safeExternalQuery(
        address target,
        bytes4 selector,
        uint256 tokenId
    ) private view returns (address[] memory, uint256[][] memory) {
        bytes memory data = abi.encodeWithSelector(selector, address(this), tokenId);

        (bool success, bytes memory returnData) = target.safeStaticCall(EXTERNAL_CALL_GAS_LIMIT, MAX_COPY_BYTES, data);

        if (!success) {
            return (new address[](0), new uint256[][](0));
        }

        try this._decodeReferenceData(returnData) returns (address[] memory addrs, uint256[][] memory ids) {
            if (!_isValidReferenceData(addrs, ids)) {
                return (new address[](0), new uint256[][](0));
            }
            return (addrs, ids);
        } catch {
            return (new address[](0), new uint256[][](0));
        }
    }

    /// @dev Safely retrieve referring relationships from external contract
    /// @param target External contract address
    /// @param tokenId Token ID to query
    /// @return addresses Array of referring contract addresses
    /// @return tokenIds Array of referring token IDs
    function _safeExternalReferringOf(
        address target,
        uint256 tokenId
    ) private view returns (address[] memory, uint256[][] memory) {
        return _safeExternalQuery(target, IERC5521.referringOf.selector, tokenId);
    }

    /// @dev Safely retrieve referred relationships from external contract
    /// @param target External contract address
    /// @param tokenId Token ID to query
    /// @return addresses Array of referred contract addresses
    /// @return tokenIds Array of referred token IDs
    function _safeExternalReferredOf(
        address target,
        uint256 tokenId
    ) private view returns (address[] memory, uint256[][] memory) {
        return _safeExternalQuery(target, IERC5521.referredOf.selector, tokenId);
    }

    /// @dev Safely retrieve creation timestamp from external contract via SafeExternalCall.
    ///      Issue #59: prevents malicious target DoS in `createdTimestampOf` —
    ///      mirrors the safety pattern of `_safeExternalReferringOf` /
    ///      `_safeExternalReferredOf`. Returns 0 on failure or malformed return
    ///      (caller treats this as "timestamp unknown / unavailable").
    /// @param target External contract address to query
    /// @param tokenId Token ID to query
    /// @return timestamp uint256 timestamp on success, 0 on any failure
    function _safeExternalTimestampOf(address target, uint256 tokenId) private view returns (uint256) {
        bytes memory data = abi.encodeWithSelector(IERC5521.createdTimestampOf.selector, address(this), tokenId);
        // Issue #59: cap return-data copy at 32 bytes (a single uint256). A
        // hostile target that returns 1 KiB+ wastes its own memory expansion
        // gas; we never allocate the surplus on our side.
        (bool success, bytes memory returnData) = target.safeStaticCall(EXTERNAL_CALL_GAS_LIMIT, 32, data);
        if (!success || returnData.length < 32) return 0;
        return abi.decode(returnData, (uint256));
    }

    /// @dev Decode reference data from external contract (external for try-catch)
    function _decodeReferenceData(bytes calldata data) external pure returns (address[] memory, uint256[][] memory) {
        return abi.decode(data, (address[], uint256[][]));
    }

    /// @dev Validate reference data structure
    function _isValidReferenceData(address[] memory addrs, uint256[][] memory ids) private pure returns (bool) {
        return addrs.length == ids.length && addrs.length <= MAX_REFERENCES;
    }

    // =========================
    // External NFT Validation
    // =========================

    /// @dev Validate that `target` is a deployed contract that advertises
    ///      ERC-165 support. Reverts otherwise with a specific custom error.
    function _validateExternalContract(address target) private view {
        if (target.code.length == 0) revert NotAContract();

        try IERC165(target).supportsInterface{gas: ERC165_CHECK_GAS}(type(IERC165).interfaceId) returns (
            bool supported
        ) {
            if (!supported) revert NoERC165Support();
        } catch {
            revert NoERC165Support();
        }
    }

    /// @dev Validate that every token in `tokenIdArray` exists on `target`
    ///      (probed via IERC721.ownerOf with a per-call gas cap). Reverts
    ///      ExternalTokenNotFound on first missing token or TooManyReferences
    ///      if the array exceeds MAX_REFERENCES.
    /// @notice Owner identity is intentionally NOT checked — references to
    ///         externally-owned tokens are permitted.
    function _validateExternalTokens(address target, uint256[] memory tokenIdArray) private view {
        if (tokenIdArray.length > MAX_REFERENCES) revert TooManyReferences();

        uint256 len = tokenIdArray.length;
        for (uint256 i = 0; i < len; ) {
            try IERC721(target).ownerOf{gas: EXTERNAL_OWNER_OF_GAS}(tokenIdArray[i]) returns (address) {
                // Token exists, continue
            } catch {
                revert ExternalTokenNotFound();
            }
            unchecked {
                ++i;
            }
        }
    }
}
