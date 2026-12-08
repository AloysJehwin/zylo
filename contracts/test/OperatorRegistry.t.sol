// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {OperatorRegistry} from "../src/core/OperatorRegistry.sol";

contract OperatorRegistryTest is Test {
    OperatorRegistry internal ops;
    address internal admin = makeAddr("admin");
    address internal organizer = makeAddr("organizer");
    address internal scanner = makeAddr("scanner");
    address internal stranger = makeAddr("stranger");

    bytes32 internal constant SCANNER = keccak256("SCANNER");
    bytes32 internal constant EVENT_1 = keccak256("event:1");
    bytes32 internal constant EVENT_2 = keccak256("event:2");

    function setUp() public {
        ops = new OperatorRegistry(admin);
    }

    function _approve() internal {
        vm.prank(admin);
        ops.approveOperator(organizer, keccak256("kyb-evidence-v1"));
    }

    function test_onlyOwnerApproves() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        ops.approveOperator(organizer, bytes32(0));
    }

    function test_approveRecordsAttestation() public {
        _approve();
        OperatorRegistry.Operator memory o = ops.getOperator(organizer);
        assertTrue(o.active);
        assertEq(o.attestationRef, keccak256("kyb-evidence-v1"));
        assertEq(o.approvedAt, block.timestamp);
    }

    function test_operatorHoldsAllRolesOnItsScopes() public {
        _approve();
        assertTrue(ops.hasRole(organizer, SCANNER, EVENT_1, organizer));
    }

    function test_scopedGrantIsScoped() public {
        _approve();
        vm.prank(organizer);
        ops.grantRole(SCANNER, EVENT_1, scanner);
        assertTrue(ops.hasRole(organizer, SCANNER, EVENT_1, scanner));
        assertFalse(ops.hasRole(organizer, SCANNER, EVENT_2, scanner));
        assertFalse(ops.hasRole(organizer, keccak256("REFUNDER"), EVENT_1, scanner));
    }

    function test_anyScopeGrantCoversAllScopes() public {
        _approve();
        bytes32 anyScope = ops.ANY_SCOPE();
        vm.prank(organizer);
        ops.grantRole(SCANNER, anyScope, scanner);
        assertTrue(ops.hasRole(organizer, SCANNER, EVENT_1, scanner));
        assertTrue(ops.hasRole(organizer, SCANNER, EVENT_2, scanner));
    }

    function test_grantsAreNamespacedPerOperator() public {
        _approve();
        address other = makeAddr("otherOrganizer");
        vm.prank(admin);
        ops.approveOperator(other, bytes32(0));
        vm.prank(organizer);
        ops.grantRole(SCANNER, EVENT_1, scanner);
        assertFalse(ops.hasRole(other, SCANNER, EVENT_1, scanner));
    }

    function test_unapprovedCannotGrant() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(OperatorRegistry.NotActiveOperator.selector, stranger));
        ops.grantRole(SCANNER, EVENT_1, scanner);
    }

    function test_revokingOperatorDisablesDelegatedRoles() public {
        _approve();
        vm.prank(organizer);
        ops.grantRole(SCANNER, EVENT_1, scanner);
        vm.prank(admin);
        ops.revokeOperator(organizer, keccak256("fraud-report"));
        assertFalse(ops.isActiveOperator(organizer));
        assertFalse(ops.hasRole(organizer, SCANNER, EVENT_1, scanner));
        assertFalse(ops.hasRole(organizer, SCANNER, EVENT_1, organizer));
    }

    function test_revokeRole() public {
        _approve();
        vm.startPrank(organizer);
        ops.grantRole(SCANNER, EVENT_1, scanner);
        ops.revokeRole(SCANNER, EVENT_1, scanner);
        vm.stopPrank();
        assertFalse(ops.hasRole(organizer, SCANNER, EVENT_1, scanner));
    }

    function test_ownershipTransferIsTwoStep() public {
        address newAdmin = makeAddr("newAdmin");
        vm.prank(admin);
        ops.transferOwnership(newAdmin);
        assertEq(ops.owner(), admin);
        vm.prank(newAdmin);
        ops.acceptOwnership();
        assertEq(ops.owner(), newAdmin);
    }
}
