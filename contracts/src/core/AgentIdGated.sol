// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAgentIdRegistry} from "../interfaces/IAgentIdRegistry.sol";

/// @title AgentIdGated
/// @notice Shared eligibility gate: an action is allowed only when the acting wallet currently
///         holds a Binance Agent ID.
/// @dev Fails closed: if the registry call reverts or returns malformed data, the account is
///      treated as NOT a holder. Product contracts should check eligibility when an identity
///      enters a new obligation (funding, booking, accepting), and must never make an existing
///      refund or payout depend on the identity still being held later.
abstract contract AgentIdGated {
    IAgentIdRegistry public immutable AGENT_ID_REGISTRY;

    error NotAgentIdHolder(address account);
    error InvalidRegistry(address registry);

    constructor(address registry) {
        if (registry.code.length == 0) revert InvalidRegistry(registry);
        AGENT_ID_REGISTRY = IAgentIdRegistry(registry);
    }

    modifier onlyAgentIdHolder() {
        _requireAgentId(msg.sender);
        _;
    }

    /// @notice True when `account` currently holds at least one Agent ID.
    function isAgentIdHolder(address account) public view returns (bool) {
        if (account == address(0)) return false;
        // Callers may loop over a bounded set (ZyloBooking's waitlist: <= 32 entries per seat);
        // the registry is immutable and a failing call is caught, so it cannot block them.
        // forge-lint: disable-next-line(calls-loop)
        try AGENT_ID_REGISTRY.balanceOf(account) returns (uint256 balance) {
            return balance > 0;
        } catch {
            return false;
        }
    }

    /// @notice The key used for per-identity accounting (purchase caps, allowances, bindings).
    /// @dev The registry is not enumerable, so the wallet address is the identity key. Agent IDs
    ///      are one per user and non-transferable per Binance, which makes this a per-person key
    ///      in practice; it is NOT proof of a unique human.
    function identityKey(address account) public pure returns (bytes32) {
        return bytes32(uint256(uint160(account)));
    }

    function _requireAgentId(address account) internal view {
        if (!isAgentIdHolder(account)) revert NotAgentIdHolder(account);
    }
}
