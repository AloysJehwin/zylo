// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ZyloTestBase, MockERC1271Wallet} from "./utils/ZyloTestBase.sol";
import {AgentIdGated} from "../src/core/AgentIdGated.sol";
import {SignedIntents} from "../src/core/SignedIntents.sol";
import {AgentIdProbe} from "../src/probe/AgentIdProbe.sol";

contract SignedIntentsTest is ZyloTestBase {
    AgentIdProbe internal probe;
    address internal scanner = makeAddr("scanner");

    // secp256k1 group order, for building a malleable (high-s) signature
    uint256 internal constant N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;

    function setUp() public override {
        super.setUp();
        probe = new AgentIdProbe(address(registry));
    }

    function _intent(address signer, uint256 nonce)
        internal
        view
        returns (SignedIntents.ActionIntent memory)
    {
        return SignedIntents.ActionIntent({
            signer: signer,
            action: "PROBE",
            scope: keccak256("event:demo"),
            payloadHash: keccak256("ticket:1"),
            nonce: nonce,
            deadline: block.timestamp + 5 minutes
        });
    }

    function _sign(uint256 pk, SignedIntents.ActionIntent memory intent, AgentIdProbe target)
        internal
        view
        returns (bytes memory)
    {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, target.hashActionIntent(intent));
        return abi.encodePacked(r, s, v);
    }

    function test_holderSignedIntentCanBeSubmittedByAnyone() public {
        SignedIntents.ActionIntent memory intent = _intent(alice, 42);
        bytes memory sig = _sign(alicePk, intent, probe);

        (bool valid,) = probe.verifyActionIntent(intent, sig);
        assertTrue(valid);

        vm.prank(scanner);
        probe.probeIntent(intent, sig);
        assertTrue(probe.isNonceUsed(alice, 42));

        (valid,) = probe.verifyActionIntent(intent, sig);
        assertFalse(valid, "consumed intent must no longer verify");
    }

    function test_replayRejected() public {
        SignedIntents.ActionIntent memory intent = _intent(alice, 7);
        bytes memory sig = _sign(alicePk, intent, probe);
        probe.probeIntent(intent, sig);
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.IntentNonceUsed.selector, alice, 7));
        probe.probeIntent(intent, sig);
    }

    function test_expiredRejected() public {
        SignedIntents.ActionIntent memory intent = _intent(alice, 1);
        bytes memory sig = _sign(alicePk, intent, probe);
        vm.warp(intent.deadline + 1);
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.IntentExpired.selector, intent.deadline));
        probe.probeIntent(intent, sig);
    }

    function test_tamperedFieldRejected() public {
        SignedIntents.ActionIntent memory intent = _intent(alice, 1);
        bytes memory sig = _sign(alicePk, intent, probe);
        intent.payloadHash = keccak256("ticket:2");
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.InvalidIntentSignature.selector, alice));
        probe.probeIntent(intent, sig);
    }

    function test_signatureFromSomeoneElseRejected() public {
        SignedIntents.ActionIntent memory intent = _intent(alice, 1);
        bytes memory sig = _sign(bobPk, intent, probe);
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.InvalidIntentSignature.selector, alice));
        probe.probeIntent(intent, sig);
    }

    function test_wrongActionRejected() public {
        SignedIntents.ActionIntent memory intent = _intent(alice, 1);
        intent.action = "CHECK_IN";
        bytes memory sig = _sign(alicePk, intent, probe);
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.UnexpectedIntentAction.selector, "CHECK_IN"));
        probe.probeIntent(intent, sig);
    }

    function test_nonHolderSignerRejected() public {
        uint256 malloryPk = 0xBAD;
        address m = vm.addr(malloryPk);
        SignedIntents.ActionIntent memory intent = _intent(m, 1);
        bytes memory sig = _sign(malloryPk, intent, probe);
        vm.expectRevert(abi.encodeWithSelector(AgentIdGated.NotAgentIdHolder.selector, m));
        probe.probeIntent(intent, sig);
    }

    function test_signatureForOtherContractRejected() public {
        AgentIdProbe other = new AgentIdProbe(address(registry));
        SignedIntents.ActionIntent memory intent = _intent(alice, 1);
        bytes memory sigForOther = _sign(alicePk, intent, other);
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.InvalidIntentSignature.selector, alice));
        probe.probeIntent(intent, sigForOther);
    }

    function test_signerCanCancelNonce() public {
        SignedIntents.ActionIntent memory intent = _intent(alice, 9);
        bytes memory sig = _sign(alicePk, intent, probe);
        vm.prank(alice);
        probe.invalidateNonce(9);
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.IntentNonceUsed.selector, alice, 9));
        probe.probeIntent(intent, sig);
    }

    function test_highSMalleableSignatureRejected() public {
        SignedIntents.ActionIntent memory intent = _intent(alice, 1);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(alicePk, probe.hashActionIntent(intent));
        bytes memory malleable = abi.encodePacked(r, bytes32(N - uint256(s)), v == 27 ? uint8(28) : uint8(27));
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.InvalidIntentSignature.selector, alice));
        probe.probeIntent(intent, malleable);
    }

    function test_compact64ByteSignatureRejected() public {
        // The SDK must expand baw's (r||s, recovery) output to 65 bytes before submitting.
        SignedIntents.ActionIntent memory intent = _intent(alice, 1);
        (, bytes32 r, bytes32 s) = vm.sign(alicePk, probe.hashActionIntent(intent));
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.InvalidIntentSignature.selector, alice));
        probe.probeIntent(intent, abi.encodePacked(r, s));
    }

    function test_erc1271WalletSignatureAccepted() public {
        MockERC1271Wallet wallet = new MockERC1271Wallet(alice);
        vm.prank(admin);
        registry.mint(address(wallet));
        SignedIntents.ActionIntent memory intent = _intent(address(wallet), 1);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(alicePk, probe.hashActionIntent(intent));
        probe.probeIntent(intent, abi.encode(v, r, s));
        assertTrue(probe.isNonceUsed(address(wallet), 1));
    }

    function test_typehashMatchesSpec() public view {
        assertEq(
            probe.ACTION_INTENT_TYPEHASH(),
            keccak256(
                "ActionIntent(address signer,string action,bytes32 scope,bytes32 payloadHash,uint256 nonce,uint256 deadline)"
            )
        );
    }
}
