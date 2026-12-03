// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";

/// @dev Minimal interface for the GeoRelationalNFT reference-edit functions
///      this attacker tries to invoke during the onERC721Received callback.
interface IGeoRelationalNFTReentrant {
    function setNodeReferring(address[] memory, uint256, uint256[][] memory) external;

    function setNodeReferred(address[] memory, uint256, uint256[][] memory) external;
}

/// @notice Test-only ERC-721 receiver that re-enters the minting contract
///         to verify issue #58 reentrancy hardening. Different `mode` values
///         exercise different attack payloads inside onERC721Received.
contract MaliciousReceiver is IERC721Receiver {
    enum Mode {
        Passthrough,
        RemoveInitial,
        AddSpamRefs,
        CallReferred
    }

    Mode public mode;
    address public target;
    uint256[] public payloadTokenIds;
    bool public callAttempted;
    bool public callReverted;

    function configure(Mode m, address t, uint256[] memory ids) external {
        mode = m;
        target = t;
        delete payloadTokenIds;
        for (uint256 i = 0; i < ids.length; i++) {
            payloadTokenIds.push(ids[i]);
        }
        callAttempted = false;
        callReverted = false;
    }

    function onERC721Received(address, address, uint256 tokenId, bytes calldata) external returns (bytes4) {
        if (mode == Mode.Passthrough) {
            return IERC721Receiver.onERC721Received.selector;
        }

        callAttempted = true;
        address[] memory addrs = new address[](1);
        addrs[0] = target;
        uint256[][] memory ids = new uint256[][](1);
        ids[0] = payloadTokenIds;

        if (mode == Mode.RemoveInitial || mode == Mode.AddSpamRefs) {
            try IGeoRelationalNFTReentrant(target).setNodeReferring(addrs, tokenId, ids) {
                // Attack succeeded — fix is broken
            } catch {
                // Expected: nonReentrant guard or initial-reference protection rejected
                callReverted = true;
            }
        } else if (mode == Mode.CallReferred) {
            try IGeoRelationalNFTReentrant(target).setNodeReferred(addrs, tokenId, ids) {
                // Attack succeeded — fix is broken
            } catch {
                callReverted = true;
            }
        }

        return IERC721Receiver.onERC721Received.selector;
    }
}
