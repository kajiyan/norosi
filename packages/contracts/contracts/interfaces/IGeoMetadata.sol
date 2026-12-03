// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IGeoMetadata — the swappable renderer behind GeoRelationalNFT.tokenURI / contractURI
/// @notice GeoRelationalNFT hands the renderer a snapshot of a token's raw state (`TokenView`)
///         and returns whatever the renderer builds. The token contract owns the state; the
///         renderer owns every byte of presentation (SVG, JSON, escaping, URLs).
interface IGeoMetadata {
    /// @dev Raw, un-escaped token state. Built by `GeoRelationalNFT.tokenView(tokenId)`, which is
    ///      public so a candidate renderer can be exercised against every live token BEFORE the
    ///      owner switches to it.
    struct TokenView {
        address nft; // the GeoRelationalNFT contract (for external_url)
        uint256 tokenId;
        int256 latitude; // millionths of a degree
        int256 longitude; // millionths of a degree
        int256 elevation; // ten-thousandths of a meter
        uint256 colorIndex; // weather at mint, 0-13
        uint256 tree;
        uint256 generation;
        uint256 treeIndex; // 0-999 within the tree
        uint256 createdTimestamp;
        string message; // as stored — NOT escaped; the renderer must sanitise + escape
        uint256 refCount;
        uint256 uniqueRefCount;
        uint256 totalDistance; // meters, max distance to a direct child
        uint256 referenceColorIndex; // parent's colorIndex, or own when there is no parent
        uint256 parentRefCount; // parent's refCount, or 0 when there is no parent
    }

    /// @notice Build the full ERC-721 metadata URI for a token
    /// @param v Raw token state
    /// @return `data:application/json;base64,…` metadata with an embedded SVG image
    function tokenURI(TokenView calldata v) external view returns (string memory);

    /// @notice Build collection-level (contract) metadata per ERC-7572
    /// @dev Royalties are intentionally omitted; handled via ERC-2981 / the Royalty Registry
    /// @return Contract URI as a base64-encoded data URI
    function contractURI() external view returns (string memory);
}
