// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ZyloBookingBase, ReentrantHolder} from "./ZyloBookingBase.t.sol";
import {ZyloBooking} from "../../src/booking/ZyloBooking.sol";
import {TokenPayments} from "../../src/core/TokenPayments.sol";

/// @notice Cancellation, full refunds and organizer withdrawals: nothing owed to a buyer can
///         ever be withdrawn, and every legitimate refund stays reachable.
contract ZyloBookingCancelTest is ZyloBookingBase {
    uint256 internal id;

    function setUp() public override {
        super.setUp();
        id = _createEvent();
        _book(alice, id, 2); // tickets 1, 2
        _book(bob, id, 1); // ticket 3
    }

    function _redeem(address holder, uint256 ticketId) internal {
        vm.prank(holder);
        booking.presentTicket(ticketId, bytes32(ticketId));
        vm.prank(organizer);
        booking.redeemPresented(ticketId, bytes32(ticketId));
    }

    function test_organizerCancelsAndEveryHolderGetsFullRefund() public {
        vm.expectEmit(address(booking));
        emit ZyloBooking.EventCanceled(id, organizer);
        _cancel(id);
        assertTrue(_info(id).canceled);
        assertEq(booking.availableSeats(id), 0);

        uint256 aliceBefore = alice.balance;
        vm.expectEmit(address(booking));
        emit ZyloBooking.TicketRefunded(id, 1, alice, PRICE, NATIVE);
        vm.prank(alice);
        assertEq(booking.claimRefund(1), PRICE, "full price, no fee");
        assertEq(alice.balance, aliceBefore + PRICE);

        // The organizer may push a refund, but the money always goes to the holder.
        uint256 bobBefore = bob.balance;
        uint256 orgBefore = organizer.balance;
        vm.prank(organizer);
        booking.claimRefund(3);
        assertEq(bob.balance, bobBefore + PRICE);
        assertEq(organizer.balance, orgBefore);

        vm.prank(alice);
        booking.claimRefund(2);

        ZyloBooking.EventInfo memory e = _info(id);
        assertEq(e.escrow, 0);
        assertEq(e.held, 0);
        assertEq(e.active, 0);
        assertEq(booking.totalReserved(NATIVE), 0);
        assertEq(address(booking).balance, 0);
        (ZyloBooking.Ticket memory t, address holder) = booking.getTicket(1);
        assertEq(uint8(t.status), uint8(ZyloBooking.TicketStatus.Refunded));
        assertEq(holder, address(0));
        assertEq(booking.heldBy(id, alice), 0);
    }

    function test_onlyOrganizerCancelsWhileApproved() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotOrganizer.selector, id, stranger));
        booking.cancelEvent(id);
        vm.prank(rival);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotOrganizer.selector, id, rival));
        booking.cancelEvent(id);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotOrganizer.selector, id, alice));
        booking.cancelEvent(id);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.UnknownEvent.selector, 77));
        booking.cancelEvent(77);
    }

    function test_anyoneCanCancelOnceOrganizerIsRevoked() public {
        vm.prank(admin);
        ops.revokeOperator(organizer, keccak256("fake event"));

        vm.expectEmit(address(booking));
        emit ZyloBooking.EventCanceled(id, stranger);
        vm.prank(stranger);
        booking.cancelEvent(id);

        // Refunds stay reachable even for a holder who has meanwhile lost the Agent ID.
        vm.prank(admin);
        registry.burn(1);
        vm.prank(alice);
        booking.claimRefund(1);
        vm.prank(bob);
        booking.claimRefund(3);

        // The revoked organizer cannot withdraw anything, not even surplus.
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotApprovedOrganizer.selector, organizer));
        booking.withdrawProceeds(id);
    }

    function test_cannotCancelTwice() public {
        _cancel(id);
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.CannotCancel.selector, id));
        booking.cancelEvent(id);
    }

    function test_noCancelAfterAnyWithdrawal() public {
        vm.warp(booking.settlesAt(id)); // the first moment anything can be withdrawn
        vm.prank(organizer);
        booking.withdrawProceeds(id);
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.CannotCancel.selector, id));
        booking.cancelEvent(id);

        vm.prank(admin);
        ops.revokeOperator(organizer, bytes32(0));
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.CannotCancel.selector, id));
        booking.cancelEvent(id);
    }

    function test_refundRules() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.EventNotCanceled.selector, id));
        booking.claimRefund(1);

        _return(alice, 2);
        _redeem(bob, 3);
        _cancel(id);

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotTicketHolder.selector, 1, stranger));
        booking.claimRefund(1);
        vm.prank(bob); // another holder of the same event
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotTicketHolder.selector, 1, bob));
        booking.claimRefund(1);

        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloBooking.TicketNotActive.selector, 2, ZyloBooking.TicketStatus.Returned)
        );
        booking.claimRefund(2);

        vm.prank(bob);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloBooking.TicketNotActive.selector, 3, ZyloBooking.TicketStatus.Redeemed)
        );
        booking.claimRefund(3);

        vm.prank(alice);
        booking.claimRefund(1);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloBooking.TicketNotActive.selector, 1, ZyloBooking.TicketStatus.Refunded)
        );
        booking.claimRefund(1);

        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.UnknownTicket.selector, 99));
        booking.claimRefund(99);
    }

    function test_withdrawLockedUntilSettlement() public {
        assertEq(booking.withdrawable(id), 0);
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NothingToWithdraw.selector, id));
        booking.withdrawProceeds(id);

        // Returns close on day 12, so the 24 h floor applies: proceeds unlock on day 13.
        uint64 settlesAt = booking.settlesAt(id);
        assertEq(settlesAt, _info(id).startsAt - 24 hours, "24 h before the start");
        vm.warp(settlesAt - 1);
        assertEq(booking.withdrawable(id), 0);
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NothingToWithdraw.selector, id));
        booking.withdrawProceeds(id);

        vm.warp(settlesAt);
        assertEq(booking.withdrawable(id), 3 * PRICE);
        uint256 before = organizer.balance;
        vm.expectEmit(address(booking));
        emit ZyloBooking.ProceedsWithdrawn(id, organizer, NATIVE, 3 * PRICE);
        vm.prank(organizer);
        assertEq(booking.withdrawProceeds(id), 3 * PRICE);
        assertEq(organizer.balance, before + 3 * PRICE);

        ZyloBooking.EventInfo memory e = _info(id);
        assertEq(e.escrow, 0);
        assertEq(e.withdrawn, 3 * PRICE);
        assertEq(booking.totalReserved(NATIVE), 0);
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NothingToWithdraw.selector, id));
        booking.withdrawProceeds(id);
    }

    function test_onlyApprovedOrganizerWithdraws() public {
        vm.warp(_info(id).startsAt);
        vm.prank(rival);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotOrganizer.selector, id, rival));
        booking.withdrawProceeds(id);
        vm.prank(admin); // the registry owner has no path to funds either
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotOrganizer.selector, id, admin));
        booking.withdrawProceeds(id);

        vm.prank(admin);
        ops.revokeOperator(organizer, bytes32(0));
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotApprovedOrganizer.selector, organizer));
        booking.withdrawProceeds(id);

        // Re-approval restores access to the proceeds.
        vm.prank(admin);
        ops.approveOperator(organizer, keccak256("appeal accepted"));
        vm.prank(organizer);
        booking.withdrawProceeds(id);
    }

    /// @notice After a cancellation the organizer may take only what no buyer can claim back:
    ///         return fees and redeemed tickets' payments. Active tickets stay fully covered.
    function test_partialWithdrawAfterCancel() public {
        uint256 refund = _return(alice, 2);
        uint256 fee = PRICE - refund;
        _redeem(bob, 3);
        _cancel(id);

        assertEq(booking.withdrawable(id), fee + PRICE);
        vm.prank(organizer);
        booking.withdrawProceeds(id);
        assertEq(_info(id).escrow, PRICE, "exactly ticket 1's refund is left");
        assertEq(booking.withdrawable(id), 0);

        // Still nothing extra once the event date passes: the liability is permanent.
        vm.warp(_info(id).startsAt + 1);
        assertEq(booking.withdrawable(id), 0);

        uint256 before = alice.balance;
        vm.prank(alice);
        booking.claimRefund(1);
        assertEq(alice.balance, before + PRICE);
        assertEq(_info(id).escrow, 0);
        assertEq(address(booking).balance, 0);
        assertEq(booking.totalReserved(NATIVE), 0);
    }

    function test_canceledEventBlocksBookingAndCheckIn() public {
        _cancel(id);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.EventIsCanceled.selector, id));
        booking.book{value: PRICE}(id, 1, SITE_A);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.EventIsCanceled.selector, id));
        booking.presentTicket(1, bytes32("c"));
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.EventIsCanceled.selector, id));
        booking.redeemPresented(1, bytes32("c"));
    }

    /// @dev Presented before the cancellation, redeemed after: still rejected, so a scanner
    ///      cannot convert refundable tickets into withdrawable revenue.
    function test_presentedTicketCannotBeRedeemedAfterCancel() public {
        vm.prank(alice);
        booking.presentTicket(1, bytes32("c"));
        _cancel(id);
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.EventIsCanceled.selector, id));
        booking.redeemPresented(1, bytes32("c"));
    }

    function test_erc20CancelRefund() public {
        uint256 e2 = _createUsd(5, 2);
        _book(alice, e2, 2);
        uint256 price = _info(e2).price;
        _cancel(e2);
        uint256 t = booking.nextTicketId() - 1;
        vm.prank(alice);
        booking.claimRefund(t);
        assertEq(usd.balanceOf(alice), price);
        assertEq(booking.totalReserved(address(usd)), price);
        assertEq(usd.balanceOf(address(booking)), price);
    }

    /// @dev Two events in the same token: one event's withdrawal can never reach the other's
    ///      escrow, and sum(escrow) == totalReserved throughout.
    function test_escrowIsIsolatedPerEvent() public {
        ZyloBooking.EventParams memory p = _params();
        p.startsAt = uint64(block.timestamp + 30 days); // starts much later
        p.returnDeadline = p.startsAt - 1;
        uint256 later = _create(p);
        _book(alice, later, 2);

        vm.warp(_info(id).startsAt);
        vm.prank(organizer);
        booking.withdrawProceeds(id);
        assertEq(_info(later).escrow, 2 * PRICE);
        assertEq(booking.totalReserved(NATIVE), 2 * PRICE);
        assertEq(booking.withdrawable(later), 0);

        _cancel(later);
        uint256 t = booking.nextTicketId() - 1;
        vm.prank(alice);
        booking.claimRefund(t);
        vm.prank(alice);
        booking.claimRefund(t - 1);
        assertEq(address(booking).balance, 0);
    }

    function test_revokedOrganizerAfterEventStartedNoShowsRefunded() public {
        _redeem(bob, 3);
        vm.warp(_info(id).startsAt + 1 hours);
        vm.prank(admin);
        ops.revokeOperator(organizer, keccak256("post-event fraud"));
        vm.prank(stranger);
        booking.cancelEvent(id);
        vm.prank(alice);
        booking.claimRefund(1);
        vm.prank(alice);
        booking.claimRefund(2);
        assertEq(_info(id).escrow, PRICE, "only the redeemed ticket's payment remains");
        assertEq(booking.withdrawable(id), PRICE);
    }

    function test_reentrantRefundBlocked() public {
        ReentrantHolder attacker = new ReentrantHolder(booking);
        vm.prank(admin);
        registry.mint(address(attacker));
        attacker.book{value: 2 * PRICE}(id, 2); // tickets 4, 5
        _cancel(id);

        attacker.arm(ReentrantHolder.Mode.RefundAgain, 5, false);
        vm.expectRevert(
            abi.encodeWithSelector(TokenPayments.NativeTransferFailed.selector, address(attacker), PRICE)
        );
        attacker.claimRefund(4);

        attacker.arm(ReentrantHolder.Mode.RefundAgain, 4, true); // try the same ticket twice
        attacker.claimRefund(4);
        assertTrue(attacker.innerReverted());
        assertEq(address(attacker).balance, PRICE);
        attacker.arm(ReentrantHolder.Mode.None, 0, false);
        attacker.claimRefund(5);
        assertEq(address(attacker).balance, 2 * PRICE);
        assertEq(_info(id).escrow, 3 * PRICE);
        assertEq(address(booking).balance, booking.totalReserved(NATIVE));
    }
}
