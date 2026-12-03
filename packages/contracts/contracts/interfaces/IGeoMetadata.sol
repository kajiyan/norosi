// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IGeoMetadata {
    /// @dev Parameters for building token metadata
    struct TokenMetadataParams {
        int256 latitude;
        int256 longitude;
        int256 elevation;
        uint256 generation;
        uint256 totalDistance;
        uint256 refCount;
        uint256 uniqueRefCount; // Unique referrer count
        uint256 parentRefCount; // Reference count of parent token
    }

    /// @notice Build description string for token metadata
    /// @param params Token metadata parameters
    /// @return Description string
    function buildDescription(TokenMetadataParams calldata params) external pure returns (string memory);

    /// @notice Build attributes JSON array for token metadata
    /// @param params Token metadata parameters
    /// @return Attributes JSON string
    function buildAttributes(TokenMetadataParams calldata params) external pure returns (string memory);

    /// @notice Build collection-level (contract) metadata per OpenSea's ERC-7572 spec
    /// @dev Royalties are intentionally omitted; handled via the on-chain Royalty Registry
    /// @return Contract URI as a base64-encoded data URI
    function buildContractURI() external pure returns (string memory);
}
