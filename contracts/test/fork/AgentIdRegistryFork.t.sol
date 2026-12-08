// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AgentIdGated} from "../../src/core/AgentIdGated.sol";
import {AgentIdProbe} from "../../src/probe/AgentIdProbe.sol";

interface IERC721Meta {
    function name() external view returns (string memory);
    function supportsInterface(bytes4) external view returns (bool);
}

/// @notice Runs against a local fork of BNB Chain mainnet, using the REAL Agent ID registry.
///         Skipped unless BSC_RPC_URL is set. Set AGENT_ID_HOLDER to your own claimed Agentic
///         Wallet address to also exercise the positive path.
///   BSC_RPC_URL=https://bsc-dataseed.bnbchain.org forge test --match-path 'contracts/test/fork/*' -vv
contract AgentIdRegistryForkTest is Test {
    address internal constant AGENT_ID_REGISTRY = 0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F;

    AgentIdProbe internal probe;
    bool internal forked;

    function setUp() public {
        string memory rpc = vm.envOr("BSC_RPC_URL", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc);
        forked = true;
        probe = new AgentIdProbe(AGENT_ID_REGISTRY);
    }

    function test_fork_registryIsTheExpectedContract() public {
        if (!forked) return vm.skip(true);
        assertEq(block.chainid, 56);
        IERC721Meta reg = IERC721Meta(AGENT_ID_REGISTRY);
        assertEq(reg.name(), "SPACE ID Agent ID");
        assertTrue(reg.supportsInterface(0x80ac58cd), "ERC-721");
        assertFalse(reg.supportsInterface(0x780e9d63), "not enumerable: identity key must be the address");
    }

    function test_fork_freshWalletIsNotHolder() public {
        if (!forked) return vm.skip(true);
        address fresh = makeAddr("fresh-wallet-with-no-agent-id");
        assertFalse(probe.isAgentIdHolder(fresh));
        vm.prank(fresh);
        vm.expectRevert(abi.encodeWithSelector(AgentIdGated.NotAgentIdHolder.selector, fresh));
        probe.probe(bytes32(0));
    }

    function test_fork_claimedHolderPasses() public {
        if (!forked) return vm.skip(true);
        address holder = vm.envOr("AGENT_ID_HOLDER", address(0));
        if (holder == address(0) || !probe.isAgentIdHolder(holder)) return vm.skip(true);
        vm.prank(holder, holder);
        probe.probe(bytes32("fork"));
        assertEq(probe.uniqueHolders(), 1);
    }
}
