// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ZyloBookingBase} from "./ZyloBookingBase.t.sol";
import {MockERC1271Wallet} from "../utils/ZyloTestBase.sol";
import {ZyloBooking} from "../../src/booking/ZyloBooking.sol";
import {SignedIntents} from "../../src/core/SignedIntents.sol";

/// @notice Venue redemption: once per ticket, by an authorized scanner, with a fresh proof of
///         wallet control (signed CHECK_IN intent, or the on-chain presentation fallback).
contract ZyloBookingCheckInTest is ZyloBookingBase {
    uint256 internal id;
    uint256 internal other;
    bytes32 internal constant CHALLENGE = keccak256("gate-3/0001");

    function setUp() public override {
        super.setUp();
        id = _createEvent();
        other = _createEvent();
        _book(alice, id, 2); // tickets 1, 2
        _book(bob, id, 1); // ticket 3
        _grantScanner(bytes32(id));
    }

    function _redeem(SignedIntents.ActionIntent memory intent, bytes memory sig, uint256 ticketId) internal {
        vm.prank(scanner);
        booking.redeemWithSignature(ticketId, CHALLENGE, intent, sig);
    }

    // ------------------------------------------------------------ signed check-in

    function test_signedCheckInHappyPath() public {
        SignedIntents.ActionIntent memory intent = _checkInIntent(alice, id, 1, CHALLENGE);
        bytes memory sig = _sign(alicePk, intent);
        (bool valid,) = booking.verifyActionIntent(intent, sig);
        assertTrue(valid, "an app can pre-check the proof for free");
        bytes32 digest = booking.hashActionIntent(intent);

        vm.expectEmit(address(booking));
        emit SignedIntents.IntentConsumed(alice, intent.nonce, digest);
        vm.expectEmit(address(booking));
        emit ZyloBooking.TicketRedeemed(id, 1, alice, scanner, ZyloBooking.RedeemMethod.SignedCheckIn);
        _redeem(intent, sig, 1);

        (ZyloBooking.Ticket memory t, address holder) = booking.getTicket(1);
        assertEq(uint8(t.status), uint8(ZyloBooking.TicketStatus.Redeemed));
        assertEq(holder, alice, "redeemed tickets stay with the holder as a receipt");
        ZyloBooking.EventInfo memory e = _info(id);
        assertEq(e.redeemed, 1);
        assertEq(e.active, 2);
        assertEq(e.held, 3, "a redeemed ticket still counts toward the cap");
        assertEq(booking.heldBy(id, alice), 2);
        assertTrue(booking.isNonceUsed(alice, intent.nonce));
        (valid,) = booking.verifyActionIntent(intent, sig);
        assertFalse(valid);
        _assertEventBooks(id);
    }

    function test_replayRejected() public {
        SignedIntents.ActionIntent memory intent = _checkInIntent(alice, id, 1, CHALLENGE);
        bytes memory sig = _sign(alicePk, intent);
        _redeem(intent, sig, 1);

        // Same proof again (e.g. a copied QR code).
        vm.prank(scanner);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloBooking.TicketNotActive.selector, 1, ZyloBooking.TicketStatus.Redeemed)
        );
        booking.redeemWithSignature(1, CHALLENGE, intent, sig);

        // A fresh, valid proof for the same ticket: still only once.
        SignedIntents.ActionIntent memory again = _checkInIntent(alice, id, 1, keccak256("gate-1"));
        bytes memory sig2 = _sign(alicePk, again);
        vm.prank(scanner);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloBooking.TicketNotActive.selector, 1, ZyloBooking.TicketStatus.Redeemed)
        );
        booking.redeemWithSignature(1, keccak256("gate-1"), again, sig2);

        // The consumed nonce cannot be reused for another ticket.
        SignedIntents.ActionIntent memory reuse = _checkInIntent(alice, id, 2, CHALLENGE);
        reuse.nonce = intent.nonce;
        bytes memory sig3 = _sign(alicePk, reuse);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.IntentNonceUsed.selector, alice, intent.nonce));
        booking.redeemWithSignature(2, CHALLENGE, reuse, sig3);
    }

    function test_wrongScopeOrPayloadRejected() public {
        // Signed for another event.
        SignedIntents.ActionIntent memory intent = _checkInIntent(alice, other, 1, CHALLENGE);
        bytes memory sig = _sign(alicePk, intent);
        vm.prank(scanner);
        vm.expectRevert(ZyloBooking.WrongCheckInScope.selector);
        booking.redeemWithSignature(1, CHALLENGE, intent, sig);

        // Signed for ticket 2, presented for ticket 1.
        intent = _checkInIntent(alice, id, 2, CHALLENGE);
        sig = _sign(alicePk, intent);
        vm.prank(scanner);
        vm.expectRevert(ZyloBooking.WrongCheckInScope.selector);
        booking.redeemWithSignature(1, CHALLENGE, intent, sig);

        // Signed over a stale challenge.
        intent = _checkInIntent(alice, id, 1, keccak256("yesterday"));
        sig = _sign(alicePk, intent);
        vm.prank(scanner);
        vm.expectRevert(ZyloBooking.WrongCheckInScope.selector);
        booking.redeemWithSignature(1, CHALLENGE, intent, sig);
    }

    function test_expiredProofRejected() public {
        SignedIntents.ActionIntent memory intent = _checkInIntent(alice, id, 1, CHALLENGE);
        bytes memory sig = _sign(alicePk, intent);
        vm.warp(intent.deadline + 1);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.IntentExpired.selector, intent.deadline));
        booking.redeemWithSignature(1, CHALLENGE, intent, sig);
    }

    function test_longLivedProofRejected() public {
        SignedIntents.ActionIntent memory intent = _checkInIntent(alice, id, 1, CHALLENGE);
        uint256 max = block.timestamp + booking.MAX_CHECK_IN_TTL();
        intent.deadline = max + 1;
        bytes memory sig = _sign(alicePk, intent);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.CheckInProofTooLong.selector, max + 1, max));
        booking.redeemWithSignature(1, CHALLENGE, intent, sig);

        intent.deadline = max; // exactly 10 minutes is fine
        sig = _sign(alicePk, intent);
        _redeem(intent, sig, 1);
    }

    function test_onlyAuthorizedScannersRedeem() public {
        SignedIntents.ActionIntent memory intent = _checkInIntent(alice, id, 1, CHALLENGE);
        bytes memory sig = _sign(alicePk, intent);

        address[3] memory outsiders = [stranger, rival, alice];
        for (uint256 i; i < outsiders.length; ++i) {
            vm.prank(outsiders[i]);
            vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotScanner.selector, id, outsiders[i]));
            booking.redeemWithSignature(1, CHALLENGE, intent, sig);
        }

        // A scanner scoped to another event cannot redeem here.
        address otherScanner = makeAddr("otherScanner");
        vm.prank(organizer);
        ops.grantRole(SCANNER_ROLE, bytes32(other), otherScanner);
        assertFalse(booking.isScanner(id, otherScanner));
        vm.prank(otherScanner);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotScanner.selector, id, otherScanner));
        booking.redeemWithSignature(1, CHALLENGE, intent, sig);

        // A rival organizer's scanner (ANY_SCOPE of the rival) is not this organizer's scanner.
        address rivalScanner = makeAddr("rivalScanner");
        vm.prank(rival);
        ops.grantRole(SCANNER_ROLE, ANY_SCOPE, rivalScanner);
        vm.prank(rivalScanner);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotScanner.selector, id, rivalScanner));
        booking.redeemWithSignature(1, CHALLENGE, intent, sig);

        // A revoked scanner role stops working immediately.
        vm.prank(organizer);
        ops.revokeRole(SCANNER_ROLE, bytes32(id), scanner);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotScanner.selector, id, scanner));
        booking.redeemWithSignature(1, CHALLENGE, intent, sig);

        // The organizer itself holds every role on its events.
        assertTrue(booking.isScanner(id, organizer));
        vm.prank(organizer);
        booking.redeemWithSignature(1, CHALLENGE, intent, sig);
    }

    function test_anyScopeScannerCoversAllOrganizerEvents() public {
        address gate = makeAddr("gate");
        vm.prank(organizer);
        ops.grantRole(SCANNER_ROLE, ANY_SCOPE, gate);
        assertTrue(booking.isScanner(id, gate));
        assertTrue(booking.isScanner(other, gate));
        SignedIntents.ActionIntent memory intent = _checkInIntent(alice, id, 1, CHALLENGE);
        bytes memory sig = _sign(alicePk, intent);
        vm.prank(gate);
        booking.redeemWithSignature(1, CHALLENGE, intent, sig);
    }

    function test_revokedOrganizerDisablesItsScanners() public {
        vm.prank(admin);
        ops.revokeOperator(organizer, bytes32(0));
        SignedIntents.ActionIntent memory intent = _checkInIntent(alice, id, 1, CHALLENGE);
        bytes memory sig = _sign(alicePk, intent);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotScanner.selector, id, scanner));
        booking.redeemWithSignature(1, CHALLENGE, intent, sig);
    }

    function test_wrongSignerRejected() public {
        // Bob signs a proof that claims to come from Alice.
        SignedIntents.ActionIntent memory intent = _checkInIntent(alice, id, 1, CHALLENGE);
        bytes memory sig = _sign(bobPk, intent);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.InvalidIntentSignature.selector, alice));
        booking.redeemWithSignature(1, CHALLENGE, intent, sig);

        // Bob honestly signs for Alice's ticket: he is not its holder.
        intent = _checkInIntent(bob, id, 1, CHALLENGE);
        sig = _sign(bobPk, intent);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotTicketHolder.selector, 1, bob));
        booking.redeemWithSignature(1, CHALLENGE, intent, sig);

        // Garbage signature.
        intent = _checkInIntent(alice, id, 1, CHALLENGE);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.InvalidIntentSignature.selector, alice));
        booking.redeemWithSignature(1, CHALLENGE, intent, hex"1234");
    }

    function test_otherActionVerbRejected() public {
        SignedIntents.ActionIntent memory intent = _checkInIntent(alice, id, 1, CHALLENGE);
        intent.action = "ACCEPT";
        bytes memory sig = _sign(alicePk, intent);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.UnexpectedIntentAction.selector, "ACCEPT"));
        booking.redeemWithSignature(1, CHALLENGE, intent, sig);
    }

    function test_holderCanCancelAnUnsubmittedProof() public {
        SignedIntents.ActionIntent memory intent = _checkInIntent(alice, id, 1, CHALLENGE);
        bytes memory sig = _sign(alicePk, intent);
        vm.prank(alice);
        booking.invalidateNonce(intent.nonce);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(SignedIntents.IntentNonceUsed.selector, alice, intent.nonce));
        booking.redeemWithSignature(1, CHALLENGE, intent, sig);
    }

    function test_erc1271HolderChecksIn() public {
        MockERC1271Wallet wallet = new MockERC1271Wallet(alice);
        vm.prank(admin);
        registry.mint(address(wallet));
        vm.deal(address(wallet), 1 ether);
        uint256 ticket = _book(address(wallet), id, 1);

        SignedIntents.ActionIntent memory intent = _checkInIntent(address(wallet), id, ticket, CHALLENGE);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(alicePk, booking.hashActionIntent(intent));
        bytes memory sig = abi.encode(v, r, s);
        _redeem(intent, sig, ticket);
        (ZyloBooking.Ticket memory t,) = booking.getTicket(ticket);
        assertEq(uint8(t.status), uint8(ZyloBooking.TicketStatus.Redeemed));

        // The wallet's owner key cannot sign as the wallet for a different (EOA) holder.
        intent = _checkInIntent(address(wallet), id, 1, CHALLENGE);
        (v, r, s) = vm.sign(alicePk, booking.hashActionIntent(intent));
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotTicketHolder.selector, 1, address(wallet)));
        booking.redeemWithSignature(1, CHALLENGE, intent, abi.encode(v, r, s));
    }

    function test_returnedOrUnknownTicketCannotBeRedeemed() public {
        _return(alice, 2);
        SignedIntents.ActionIntent memory intent = _checkInIntent(alice, id, 2, CHALLENGE);
        bytes memory sig = _sign(alicePk, intent);
        vm.prank(scanner);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloBooking.TicketNotActive.selector, 2, ZyloBooking.TicketStatus.Returned)
        );
        booking.redeemWithSignature(2, CHALLENGE, intent, sig);

        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.UnknownTicket.selector, 50));
        booking.redeemWithSignature(50, CHALLENGE, intent, sig);
    }

    function test_canceledEventTicketsCannotBeRedeemed() public {
        SignedIntents.ActionIntent memory intent = _checkInIntent(alice, id, 1, CHALLENGE);
        bytes memory sig = _sign(alicePk, intent);
        _cancel(id);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.EventIsCanceled.selector, id));
        booking.redeemWithSignature(1, CHALLENGE, intent, sig);

        vm.prank(alice);
        booking.claimRefund(1);
        vm.prank(scanner);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloBooking.TicketNotActive.selector, 1, ZyloBooking.TicketStatus.Refunded)
        );
        booking.redeemWithSignature(1, CHALLENGE, intent, sig);
    }

    /// @dev Entry rights do not depend on still holding an Agent ID.
    function test_holderWhoLostAgentIdCanStillEnter() public {
        vm.prank(admin);
        registry.burn(1);
        SignedIntents.ActionIntent memory intent = _checkInIntent(alice, id, 1, CHALLENGE);
        _redeem(intent, _sign(alicePk, intent), 1);
    }

    // ------------------------------------------------------------ on-chain presentation fallback

    function test_presentationHappyPath() public {
        uint64 expiresAt = uint64(block.timestamp) + booking.PRESENTATION_TTL();
        vm.expectEmit(address(booking));
        emit ZyloBooking.TicketPresented(id, 1, CHALLENGE, expiresAt);
        vm.prank(alice);
        booking.presentTicket(1, CHALLENGE);
        ZyloBooking.Presentation memory p = booking.presentationOf(1);
        assertEq(p.challenge, CHALLENGE);
        assertEq(p.expiresAt, expiresAt);

        vm.warp(expiresAt); // inclusive
        vm.expectEmit(address(booking));
        emit ZyloBooking.TicketRedeemed(id, 1, alice, scanner, ZyloBooking.RedeemMethod.OnChainPresentation);
        vm.prank(scanner);
        booking.redeemPresented(1, CHALLENGE);

        assertEq(booking.presentationOf(1).expiresAt, 0, "presentation consumed");
        vm.prank(scanner);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloBooking.TicketNotActive.selector, 1, ZyloBooking.TicketStatus.Redeemed)
        );
        booking.redeemPresented(1, CHALLENGE);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloBooking.TicketNotActive.selector, 1, ZyloBooking.TicketStatus.Redeemed)
        );
        booking.presentTicket(1, CHALLENGE);
    }

    function test_presentationExpires() public {
        vm.prank(alice);
        booking.presentTicket(1, CHALLENGE);
        vm.warp(block.timestamp + booking.PRESENTATION_TTL() + 1);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NoValidPresentation.selector, 1));
        booking.redeemPresented(1, CHALLENGE);
    }

    function test_presentationWrongOrMissingChallenge() public {
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NoValidPresentation.selector, 1));
        booking.redeemPresented(1, CHALLENGE);

        vm.prank(alice);
        booking.presentTicket(1, CHALLENGE);
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NoValidPresentation.selector, 1));
        booking.redeemPresented(1, keccak256("other gate"));

        // Presenting again replaces the earlier challenge.
        vm.prank(alice);
        booking.presentTicket(1, keccak256("other gate"));
        vm.prank(scanner);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NoValidPresentation.selector, 1));
        booking.redeemPresented(1, CHALLENGE);
        vm.prank(scanner);
        booking.redeemPresented(1, keccak256("other gate"));
    }

    function test_onlyHolderPresentsAndOnlyScannerRedeems() public {
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotTicketHolder.selector, 1, bob));
        booking.presentTicket(1, CHALLENGE);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.UnknownTicket.selector, 40));
        booking.presentTicket(40, CHALLENGE);

        vm.prank(alice);
        booking.presentTicket(1, CHALLENGE);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotScanner.selector, id, stranger));
        booking.redeemPresented(1, CHALLENGE);
        vm.prank(alice); // holders cannot check themselves in
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotScanner.selector, id, alice));
        booking.redeemPresented(1, CHALLENGE);
    }

    function test_returnClearsPresentation() public {
        vm.prank(alice);
        booking.presentTicket(2, CHALLENGE);
        _return(alice, 2);
        assertEq(booking.presentationOf(2).expiresAt, 0);
        vm.prank(scanner);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloBooking.TicketNotActive.selector, 2, ZyloBooking.TicketStatus.Returned)
        );
        booking.redeemPresented(2, CHALLENGE);
    }
}
