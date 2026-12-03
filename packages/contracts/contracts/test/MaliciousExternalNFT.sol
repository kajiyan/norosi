// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

/// @title MaliciousExternalNFT
/// @notice Test-only mock that simulates hostile external ERC-5521 targets for
///         GeoRelationalNFT.createdTimestampOf (issue #59 DoS hardening).
///         Modes cover the three attack vectors the SafeExternalCall wrapper
///         is designed to defuse: a revert, an out-of-gas loop, and a
///         return-data flood that would otherwise OOM the caller.
contract MaliciousExternalNFT is IERC165 {
    enum Mode {
        Normal,
        Revert,
        OOG,
        HugeReturn
    }

    Mode public mode;
    uint256 public storedTimestamp;

    /// @notice Configure attack mode and the timestamp returned in Normal mode.
    function setMode(Mode _mode, uint256 _timestamp) external {
        mode = _mode;
        storedTimestamp = _timestamp;
    }

    /// @notice ERC-5521 `createdTimestampOf` mock. Behavior depends on mode.
    function createdTimestampOf(address, uint256) external view returns (uint256) {
        if (mode == Mode.Revert) revert("malicious revert");
        if (mode == Mode.OOG) {
            // Consume all forwarded gas with a deliberate infinite loop.
            // SafeExternalCall caps gas, so the parent should observe a
            // failed call and recover gracefully.
            uint256 i;
            while (true) {
                unchecked {
                    i++;
                }
            }
        }
        if (mode == Mode.HugeReturn) {
            // Return ~1 KiB of 0xff to exceed the SafeExternalCall copy cap.
            // The wrapper truncates / rejects oversized payloads so the
            // caller never allocates the full payload.
            assembly {
                let ptr := mload(0x40)
                for {
                    let j := 0
                } lt(j, 32) {
                    j := add(j, 1)
                } {
                    mstore(add(ptr, mul(j, 32)), not(0))
                }
                return(ptr, 1024)
            }
        }
        return storedTimestamp;
    }

    /// @inheritdoc IERC165
    function supportsInterface(bytes4) external pure returns (bool) {
        return true;
    }
}
