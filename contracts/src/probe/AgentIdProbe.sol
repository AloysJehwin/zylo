// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AgentIdGated} from "../core/AgentIdGated.sol";
import {SignedIntents} from "../core/SignedIntents.sol";

/// @title AgentIdProbe
/// @notice Harmless validation contract to prove, on BNB Chain mainnet, the two wallet paths
///         every Zylo product depends on:
///         1. `probe`: an Agentic Wallet `contract-call` reaches our contract with
///            msg.sender == the Agent ID holder (not a relayer) and passes the Agent ID gate.
///         2. `probeIntent`: an EIP-712 signature from `baw sign-message` verifies on-chain and
///            can be submitted by someone else (the check-in / acceptance pattern).
/// @dev Holds no funds and has no owner. It is a developer diagnostic, not a product feature,
///      and must not be marketed to users to inflate interaction counts.
contract AgentIdProbe is AgentIdGated, SignedIntents {
    string public constant PROBE_ACTION = "PROBE";

    struct Visit {
        uint64 firstSeen;
        uint64 lastSeen;
        uint32 count;
    }

    mapping(address holder => Visit) public visits;
    uint256 public uniqueHolders;

    /// @param txOrigin Recorded to confirm whether the wallet called directly (txOrigin == holder).
    event Probed(address indexed holder, address indexed txOrigin, bytes32 note, uint32 count);
    event IntentProbed(
        address indexed signer, address indexed submitter, bytes32 indexed scope, bytes32 digest
    );

    constructor(address registry) AgentIdGated(registry) SignedIntents("Zylo AgentIdProbe", "1") {}

    function probe(bytes32 note) external onlyAgentIdHolder {
        Visit storage v = visits[msg.sender];
        if (v.count == 0) {
            // forge-lint: disable-next-line(unsafe-typecast)
            v.firstSeen = uint64(block.timestamp);
            unchecked {
                ++uniqueHolders;
            }
        }
        // forge-lint: disable-next-line(unsafe-typecast)
        v.lastSeen = uint64(block.timestamp);
        unchecked {
            ++v.count;
        }
        emit Probed(msg.sender, tx.origin, note, v.count);
    }

    /// @notice Anyone may submit a holder-signed PROBE intent; the signer must hold an Agent ID.
    function probeIntent(ActionIntent calldata intent, bytes calldata signature)
        external
        returns (bytes32 digest)
    {
        _requireAgentId(intent.signer);
        digest = _consumeActionIntent(intent, PROBE_ACTION, signature);
        emit IntentProbed(intent.signer, msg.sender, intent.scope, digest);
    }
}
