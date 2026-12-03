// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @dev Minimal ERC-165 + ownerOf stub used by the Issue #207 deployment
///      runbook to exercise setNodeReferring's external-reference path on
///      testnet. ownerOf is storage-free, so it answers within any gas budget:
///      V2's 15,000 (OWNER_PROBE_GAS_LIMIT in _validateExternalTokens, see test
///      D4b) as well as the 5,000 of the contracts deployed before V2.
contract MinimalExternal721Mock {
    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0x01ffc9a7; // IERC165
    }

    function ownerOf(uint256) external view returns (address) {
        return address(this); // every tokenId "exists"; no storage reads
    }
}
