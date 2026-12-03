// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IFumi {
    struct TokenSVGParams {
        uint256 tokenId;
        uint256 colorIndex;
        uint256 referenceColorIndex;
        uint256 totalDistance;
        uint256 createdTimestamp;
        string message; // as stored; the implementation lays it out and escapes it
        uint256 generation;
        uint256 treeIndex;
        uint256 refCountValue;
        uint256 parentRefCount; // Parent token reference count
        uint256 tree; // Tree ID (which tree the token belongs to)
    }

    /// @notice Generates SVG for token metadata with gas-optimized calldata parameter
    /// @param params Token SVG parameters (uses calldata to avoid memory copy)
    /// @return Generated SVG string
    function tokenSVG(TokenSVGParams calldata params) external view returns (string memory);

    /// @notice How many waves of its OWN smoke `tokenSVG` shows for a token (the main group;
    ///         the group below it is the smoke inherited from the token it relays).
    /// @dev    The renderer reports this as the `Waves` attribute, so the number and the
    ///         picture come from the same contract and cannot drift apart.
    /// @param refCount Number of relays that answered the token
    /// @return Main waves drawn: 3–12, whatever the weather (a token without a recorded
    ///         weather, colorIndex 13, has its smoke too)
    function ownWaveCount(uint256 refCount) external view returns (uint256);
}
