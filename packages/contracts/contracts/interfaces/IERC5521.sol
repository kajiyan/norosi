// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/utils/introspection/IERC165.sol";

/// @title ERC-5521: Referable NFT — the `IERC_5521` interface, exactly as the specification
///        declares it (https://eips.ethereum.org/EIPS/eip-5521).
/// @dev   Kept identical to the spec — same five functions, same event, nothing added — so that
///        `type(IERC5521).interfaceId` is the spec's ERC-165 id, 0x74342b55. (The spec re-declares
///        `supportsInterface` inside the interface, and so does this file: it is part of the id.)
///
///        The spec's second interface, `TargetContract` (cross-contract inbound notification via
///        `setNodeReferredExternal`), is deliberately NOT implemented by NOROSI — see
///        GeoRelationalNFT.
interface IERC5521 is IERC165 {
    /// @notice Emitted when the `node` (i.e., an rNFT) is changed.
    event UpdateNode(
        uint256 indexed tokenId,
        address indexed owner,
        address[] _address_referringList,
        uint256[][] _tokenIds_referringList,
        address[] _address_referredList,
        uint256[][] _tokenIds_referredList
    );

    function setNode(uint256 tokenId, address[] memory addresses, uint256[][] memory tokenIds) external;

    function referringOf(
        address _address,
        uint256 tokenId
    ) external view returns (address[] memory, uint256[][] memory);

    function referredOf(address _address, uint256 tokenId) external view returns (address[] memory, uint256[][] memory);

    function createdTimestampOf(address _address, uint256 tokenId) external view returns (uint256);

    function supportsInterface(bytes4 interfaceId) external view returns (bool);
}
