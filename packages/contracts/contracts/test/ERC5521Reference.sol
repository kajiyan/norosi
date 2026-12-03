// SPDX-License-Identifier: CC0-1.0
pragma solidity ^0.8.24;

/* solhint-disable */

import "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import "@openzeppelin/contracts/utils/introspection/IERC165.sol";

// Test-only. The two interfaces and the contract below are the ERC-5521 specification's own
// text and Reference Implementation (https://eips.ethereum.org/EIPS/eip-5521, CC0), used as the
// counterpart in test/ERC5521.interop.test.ts. Changes from the published code are limited to
// what OpenZeppelin v5 requires: `_isApprovedOrOwner` -> `_isAuthorized`, `_exists` ->
// `_ownerOf(...) != address(0)`, and `uint256 memory` -> `uint256` (a typo in the EIP).

interface IERC_5521 is IERC165 {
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

interface TargetContract is IERC165 {
    function setNodeReferredExternal(address _address, uint256 tokenId, uint256[] memory _tokenIds) external;

    function referringOf(
        address _address,
        uint256 tokenId
    ) external view returns (address[] memory, uint256[][] memory);

    function referredOf(address _address, uint256 tokenId) external view returns (address[] memory, uint256[][] memory);

    function createdTimestampOf(address _address, uint256 tokenId) external view returns (uint256);

    function supportsInterface(bytes4 interfaceId) external view returns (bool);
}

contract ERC5521Reference is ERC721, IERC_5521, TargetContract {
    struct Relationship {
        mapping(address => uint256[]) referring;
        mapping(address => uint256[]) referred;
        address[] referringKeys;
        address[] referredKeys;
        uint256 createdTimestamp; // unix timestamp when the rNFT is being created
    }

    mapping(uint256 => Relationship) internal _relationship;
    address contractOwner = address(0);

    constructor(string memory name_, string memory symbol_) ERC721(name_, symbol_) {
        contractOwner = msg.sender;
    }

    function safeMint(uint256 tokenId, address[] memory addresses, uint256[][] memory _tokenIds) public {
        _safeMint(msg.sender, tokenId);
        setNode(tokenId, addresses, _tokenIds);
    }

    function setNode(uint256 tokenId, address[] memory addresses, uint256[][] memory tokenIds) public virtual override {
        require(addresses.length == tokenIds.length, "Addresses and TokenID arrays must have the same length");
        for (uint i = 0; i < tokenIds.length; i++) {
            if (tokenIds[i].length == 0) {
                revert("ERC_5521: the referring list cannot be empty");
            }
        }
        setNodeReferring(addresses, tokenId, tokenIds);
        setNodeReferred(addresses, tokenId, tokenIds);
    }

    function setNodeReferring(address[] memory addresses, uint256 tokenId, uint256[][] memory _tokenIds) private {
        require(
            _isAuthorized(ownerOf(tokenId), msg.sender, tokenId),
            "ERC_5521: transfer caller is not owner nor approved"
        );

        Relationship storage relationship = _relationship[tokenId];

        for (uint i = 0; i < addresses.length; i++) {
            if (relationship.referring[addresses[i]].length == 0) {
                relationship.referringKeys.push(addresses[i]);
            }
            relationship.referring[addresses[i]] = _tokenIds[i];
        }

        relationship.createdTimestamp = block.timestamp;
        emitEvents(tokenId, msg.sender);
    }

    function setNodeReferred(address[] memory addresses, uint256 tokenId, uint256[][] memory _tokenIds) private {
        for (uint i = 0; i < addresses.length; i++) {
            if (addresses[i] == address(this)) {
                for (uint j = 0; j < _tokenIds[i].length; j++) {
                    Relationship storage relationship = _relationship[_tokenIds[i][j]];
                    if (relationship.referred[addresses[i]].length == 0) {
                        relationship.referredKeys.push(addresses[i]);
                    }
                    require(tokenId != _tokenIds[i][j], "ERC_5521: self-reference not allowed");
                    if (relationship.createdTimestamp >= block.timestamp) {
                        revert("ERC_5521: the referred rNFT needs to be a predecessor");
                    }
                    relationship.referred[address(this)].push(tokenId);
                    emitEvents(_tokenIds[i][j], ownerOf(_tokenIds[i][j]));
                }
            } else {
                TargetContract targetContractInstance = TargetContract(addresses[i]);
                bool isSupports = targetContractInstance.supportsInterface(type(TargetContract).interfaceId);
                if (isSupports) {
                    targetContractInstance.setNodeReferredExternal(address(this), tokenId, _tokenIds[i]);
                }
            }
        }
    }

    function setNodeReferredExternal(address _address, uint256 tokenId, uint256[] memory _tokenIds) external {
        for (uint i = 0; i < _tokenIds.length; i++) {
            Relationship storage relationship = _relationship[_tokenIds[i]];
            if (relationship.referred[_address].length == 0) {
                relationship.referredKeys.push(_address);
            }
            require(_address != address(this), "ERC_5521: this must be an external contract address");
            if (relationship.createdTimestamp >= block.timestamp) {
                revert("ERC_5521: the referred rNFT needs to be a predecessor");
            }
            relationship.referred[_address].push(tokenId);
            emitEvents(_tokenIds[i], ownerOf(_tokenIds[i]));
        }
    }

    function referringOf(
        address _address,
        uint256 tokenId
    ) external view virtual override(IERC_5521, TargetContract) returns (address[] memory, uint256[][] memory) {
        address[] memory _referringKeys;
        uint256[][] memory _referringValues;
        if (_address == address(this)) {
            require(_ownerOf(tokenId) != address(0), "ERC_5521: token ID not existed");
            (_referringKeys, _referringValues) = convertMap(tokenId, true);
        } else {
            TargetContract targetContractInstance = TargetContract(_address);
            require(
                targetContractInstance.supportsInterface(type(TargetContract).interfaceId),
                "ERC_5521: target contract not supported"
            );
            (_referringKeys, _referringValues) = targetContractInstance.referringOf(_address, tokenId);
        }
        return (_referringKeys, _referringValues);
    }

    function referredOf(
        address _address,
        uint256 tokenId
    ) external view virtual override(IERC_5521, TargetContract) returns (address[] memory, uint256[][] memory) {
        address[] memory _referredKeys;
        uint256[][] memory _referredValues;
        if (_address == address(this)) {
            require(_ownerOf(tokenId) != address(0), "ERC_5521: token ID not existed");
            (_referredKeys, _referredValues) = convertMap(tokenId, false);
        } else {
            TargetContract targetContractInstance = TargetContract(_address);
            require(
                targetContractInstance.supportsInterface(type(TargetContract).interfaceId),
                "ERC_5521: target contract not supported"
            );
            (_referredKeys, _referredValues) = targetContractInstance.referredOf(_address, tokenId);
        }
        return (_referredKeys, _referredValues);
    }

    function createdTimestampOf(
        address _address,
        uint256 tokenId
    ) external view override(IERC_5521, TargetContract) returns (uint256) {
        uint256 createdTimestamp;
        if (_address == address(this)) {
            require(_ownerOf(tokenId) != address(0), "ERC_5521: token ID not existed");
            Relationship storage relationship = _relationship[tokenId];
            createdTimestamp = relationship.createdTimestamp;
        } else {
            TargetContract targetContractInstance = TargetContract(_address);
            require(
                targetContractInstance.supportsInterface(type(TargetContract).interfaceId),
                "ERC_5521: target contract not supported"
            );
            createdTimestamp = targetContractInstance.createdTimestampOf(_address, tokenId);
        }
        return createdTimestamp;
    }

    function supportsInterface(
        bytes4 interfaceId
    ) public view virtual override(ERC721, IERC_5521, TargetContract) returns (bool) {
        return
            interfaceId == type(IERC_5521).interfaceId ||
            interfaceId == type(TargetContract).interfaceId ||
            super.supportsInterface(interfaceId);
    }

    function emitEvents(uint256 tokenId, address sender) private {
        (address[] memory _referringKeys, uint256[][] memory _referringValues) = convertMap(tokenId, true);
        (address[] memory _referredKeys, uint256[][] memory _referredValues) = convertMap(tokenId, false);
        emit UpdateNode(tokenId, sender, _referringKeys, _referringValues, _referredKeys, _referredValues);
    }

    function convertMap(uint256 tokenId, bool isReferring) private view returns (address[] memory, uint256[][] memory) {
        Relationship storage relationship = _relationship[tokenId];
        address[] memory returnKeys;
        uint256[][] memory returnValues;
        if (isReferring) {
            returnKeys = relationship.referringKeys;
            returnValues = new uint256[][](returnKeys.length);
            for (uint i = 0; i < returnKeys.length; i++) {
                returnValues[i] = relationship.referring[returnKeys[i]];
            }
        } else {
            returnKeys = relationship.referredKeys;
            returnValues = new uint256[][](returnKeys.length);
            for (uint i = 0; i < returnKeys.length; i++) {
                returnValues[i] = relationship.referred[returnKeys[i]];
            }
        }
        return (returnKeys, returnValues);
    }
}
