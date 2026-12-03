// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/utils/Strings.sol";
import "../interfaces/IGeoMetadata.sol";

/// @dev Test-only renderer: echoes what it was given so tests can tell which renderer
///      GeoRelationalNFT is using and that the raw TokenView reaches it intact.
contract MockRenderer is IGeoMetadata {
    function tokenURI(TokenView calldata v) external pure override returns (string memory) {
        return string.concat("mock:", Strings.toString(v.tokenId), ":", v.message);
    }

    function contractURI() external pure override returns (string memory) {
        return "mock:contract";
    }
}

/// @dev Test-only renderer that can draw a blank token but not a minted one — what a dry run
///      with empty input alone would let through.
contract BlankOnlyRenderer is IGeoMetadata {
    error BlankOnly();

    function tokenURI(TokenView calldata v) external pure override returns (string memory) {
        if (v.createdTimestamp != 0) revert BlankOnly();
        return "blank";
    }

    function contractURI() external pure override returns (string memory) {
        return "blank:contract";
    }
}

/// @dev Test-only renderer that answers nobody but the NFT contract it was built for — a
///      renderer that looks at its caller, wrapped around a real one.
contract OnlyNftRenderer is IGeoMetadata {
    address private immutable NFT;
    IGeoMetadata private immutable INNER;

    error NotTheNft(address caller);

    constructor(address nft, IGeoMetadata inner) {
        NFT = nft;
        INNER = inner;
    }

    function tokenURI(TokenView calldata v) external view override returns (string memory) {
        if (msg.sender != NFT) revert NotTheNft(msg.sender);
        return INNER.tokenURI(v);
    }

    function contractURI() external view override returns (string memory) {
        if (msg.sender != NFT) revert NotTheNft(msg.sender);
        return INNER.contractURI();
    }
}

/// @dev Test-only stand-in for a distance contract: answers every question with one number.
contract FixedDistance {
    uint256 private immutable METRES;

    constructor(uint256 metres) {
        METRES = metres;
    }

    function calculateDistance(int256, int256, int256, int256) external view returns (uint256) {
        return METRES;
    }
}
