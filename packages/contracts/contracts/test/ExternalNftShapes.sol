// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Test-only stand-ins for what GeoRelationalNFT can meet when it asks another contract
// "do you advertise ERC-165?" and "does this token exist?" (`_supportsERC165`,
// `_externalTokenExists` — used by the write check and by isReferenceValid).
/* solhint-disable one-contract-per-file, no-complex-fallback, payable-fallback */

/// @dev An NFT-like contract whose ownerOf answers but which does not implement ERC-165.
contract NoErc165Nft {
    function ownerOf(uint256) external view returns (address) {
        return address(this);
    }
}

/// @dev Answers every call with success and no data (a bare fallback).
contract SilentContract {
    fallback() external {}
}

/// @dev Advertises ERC-165, but ownerOf comes back with success and no data.
contract SilentOwnerOfNft {
    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0x01ffc9a7;
    }

    fallback() external {}
}

/// @dev Advertises ERC-165, but answers ownerOf with the zero address instead of reverting —
///      what some non-standard NFTs do for a token that does not exist or was burned.
contract ZeroOwnerNft {
    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0x01ffc9a7;
    }

    function ownerOf(uint256) external pure returns (address) {
        return address(0);
    }
}

/// @dev Stands in for an NFT behind a proxy. A proxy reads the same storage (its
///      implementation slot) for every call, so ownerOf is cheap once supportsInterface has
///      run in the same transaction and expensive on its own: here both read the same eight
///      slots — about 17,000 gas cold, more than OWNER_PROBE_GAS_LIMIT, under 1,000 warm.
contract WarmStorageNft {
    uint256[8] private _slots;

    function supportsInterface(bytes4 interfaceId) external view returns (bool) {
        return _read() == 0 && interfaceId == 0x01ffc9a7;
    }

    function ownerOf(uint256) external view returns (address) {
        return _read() == 0 ? address(this) : address(0);
    }

    function _read() private view returns (uint256 sum) {
        for (uint256 i = 0; i < 8; ++i) sum += _slots[i];
    }
}
