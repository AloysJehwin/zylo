// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ZyloTestBase, RevertingRegistry} from "./utils/ZyloTestBase.sol";
import {AgentIdGated} from "../src/core/AgentIdGated.sol";
import {AgentIdProbe} from "../src/probe/AgentIdProbe.sol";
import {MockAgentIdRegistry} from "../src/mocks/MockAgentIdRegistry.sol";

contract AgentIdGatedTest is ZyloTestBase {
    AgentIdProbe internal probe;

    function setUp() public override {
        super.setUp();
        probe = new AgentIdProbe(address(registry));
    }

    function test_holderCanProbe_andIsCountedOnce() public {
        vm.prank(alice, alice);
        vm.expectEmit(true, true, false, true, address(probe));
        emit AgentIdProbe.Probed(alice, alice, bytes32("hello"), 1);
        probe.probe(bytes32("hello"));

        vm.prank(alice, alice);
        probe.probe(bytes32("again"));
        vm.prank(bob, bob);
        probe.probe(bytes32(0));

        (uint64 firstSeen,, uint32 count) = probe.visits(alice);
        assertEq(count, 2);
        assertEq(firstSeen, block.timestamp);
        assertEq(probe.uniqueHolders(), 2);
    }

    function test_ordinaryWalletRejected() public {
        vm.prank(mallory);
        vm.expectRevert(abi.encodeWithSelector(AgentIdGated.NotAgentIdHolder.selector, mallory));
        probe.probe(bytes32(0));
    }

    function test_revokedIdentityRejected() public {
        vm.prank(admin);
        registry.burn(1); // alice's id
        assertFalse(probe.isAgentIdHolder(alice));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(AgentIdGated.NotAgentIdHolder.selector, alice));
        probe.probe(bytes32(0));
    }

    function test_mockRegistryIsNonTransferable() public {
        vm.prank(alice);
        vm.expectRevert(MockAgentIdRegistry.NonTransferable.selector);
        registry.transferFrom(alice, mallory, 1);
    }

    function test_failsClosedWhenRegistryReverts() public {
        AgentIdProbe broken = new AgentIdProbe(address(new RevertingRegistry()));
        assertFalse(broken.isAgentIdHolder(alice));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(AgentIdGated.NotAgentIdHolder.selector, alice));
        broken.probe(bytes32(0));
    }

    function test_zeroAddressIsNeverHolder() public view {
        assertFalse(probe.isAgentIdHolder(address(0)));
    }

    function test_constructorRejectsRegistryWithoutCode() public {
        vm.expectRevert(abi.encodeWithSelector(AgentIdGated.InvalidRegistry.selector, address(0xdead)));
        new AgentIdProbe(address(0xdead));
    }

    function testFuzz_identityKeyIsInjective(address a, address b) public view {
        vm.assume(a != b);
        assertTrue(probe.identityKey(a) != probe.identityKey(b));
    }
}
