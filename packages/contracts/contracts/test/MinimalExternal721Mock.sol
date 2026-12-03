// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @dev Minimal ERC-165 + ownerOf stub used by the Issue #207 deployment
///      runbook to exercise setNodeReferring's external-reference path on
///      testnet. ownerOf is storage-free so the call fits the 5000-gas
///      EXTERNAL_OWNER_OF_GAS probe in _validateExternalTokens. Note that
///      real GeoRelationalNFT deployments do NOT fit that probe from cold
///      (~6.8k gas measured on Amoy) and revert ExternalTokenNotFound — the
///      tight cap is the intentional Issue #59 DoS guard (see test D4b), so
///      cross-deployment references are effectively unsupported.
contract MinimalExternal721Mock {
    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0x01ffc9a7; // IERC165
    }

    function ownerOf(uint256) external view returns (address) {
        return address(this); // every tokenId "exists"; no storage reads
    }
}
