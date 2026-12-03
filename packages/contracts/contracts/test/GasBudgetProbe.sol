// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

/// @title GasBudgetProbe — test-only probe for Issue #112 gas-cap split.
/// @notice Burns a configurable, precise amount of gas inside
///         `supportsInterface` and `ownerOf` so tests can verify that
///         NOROSI's external validation enforces `ERC165_CHECK_GAS = 30000`
///         for the former and `OWNER_PROBE_GAS_LIMIT = 15000` for the latter.
/// @dev Uses a `gasleft()`-gated `keccak256` loop. The target burn amount
///      is expressed in gas units (not iteration counts), giving robust
///      per-cap calibration that does not depend on optimizer / viaIR / fork
///      version sensitivity of opcode pricing.
contract GasBudgetProbe is IERC165 {
    /// @notice Approximate gas to consume inside `supportsInterface`.
    uint256 public siGasBurn;

    /// @notice Approximate gas to consume inside `ownerOf`.
    uint256 public ownerOfGasBurn;

    function setBudgets(uint256 si, uint256 oo) external {
        siGasBurn = si;
        ownerOfGasBurn = oo;
    }

    /// @inheritdoc IERC165
    function supportsInterface(bytes4) external view override returns (bool) {
        _burnGas(siGasBurn);
        return true;
    }

    /// @notice Mock IERC721 ownerOf for `_validateExternalTokens` probe.
    function ownerOf(uint256) external view returns (address) {
        _burnGas(ownerOfGasBurn);
        return address(this);
    }

    /// @dev Burns approximately `targetBurn` gas by hashing in a tight loop
    ///      until `gasleft()` drops to the computed stop point. If the caller
    ///      forwarded LESS than `targetBurn`, the loop simply runs out of gas
    ///      (caller observes OOG via the try/catch — which is the intended
    ///      behavior for testing the validator's catch path). Returning the
    ///      hash via `mstore(0x00, x)` defeats dead-code elimination.
    function _burnGas(uint256 targetBurn) private view {
        if (targetBurn == 0) return;
        uint256 currentGas = gasleft();
        // If the caller forwarded less gas than the target burn, set
        // stopAt = 0 so the loop drains all available gas (caller catches).
        uint256 stopAt = currentGas > targetBurn ? currentGas - targetBurn : 0;
        bytes32 x;
        while (gasleft() > stopAt) {
            x = keccak256(abi.encode(x));
        }
        assembly {
            mstore(0x00, x)
        }
    }
}
