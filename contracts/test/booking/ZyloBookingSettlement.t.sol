// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ZyloBookingBase} from "./ZyloBookingBase.t.sol";
import {ZyloBooking} from "../../src/booking/ZyloBooking.sol";

/// @notice Settlement timing: proceeds unlock at
///         settlesAt = max(returnsCloseAt + 1, startsAt - 24 h), returnsCloseAt = min(returnDeadline, startsAt - 1).
///         Returns are always closed by then, and until then a cancellation refunds everyone in full.
contract ZyloBookingSettlementTest is ZyloBookingBase {
    function _event(uint64 returnDeadline, uint64 startsAt, uint64 salesEnd) internal returns (uint256) {
        ZyloBooking.EventParams memory p = _params();
        p.returnFeeBps = 0;
        p.salesEnd = salesEnd;
        p.returnDeadline = returnDeadline;
        p.startsAt = startsAt;
        return _create(p);
    }

    function test_constantAndUnknownEvent() public {
        assertEq(booking.MAX_EARLY_SETTLEMENT(), 24 hours);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.UnknownEvent.selector, 42));
        booking.settlesAt(42);
        assertEq(booking.withdrawable(42), 0, "unknown event: nothing, no revert");
    }

    /// @dev An organizer cannot set an early return deadline to take the money weeks ahead.
    function test_earlyReturnDeadlineHitsThe24hFloor() public {
        uint64 t = uint64(vm.getBlockTimestamp());
        uint64 startsAt = t + 30 days;
        uint256 id = _event(t + 1 days, startsAt, t + 1 days);
        _book(alice, id, 2);

        uint64 settlesAt = booking.settlesAt(id);
        assertEq(settlesAt, startsAt - 24 hours);

        // Returns are closed for four weeks, but the money stays in escrow.
        vm.warp(t + 1 days + 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.ReturnWindowClosed.selector, id, t + 1 days));
        booking.returnTicket(1);
        vm.warp(settlesAt - 1);
        assertEq(booking.withdrawable(id), 0);
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NothingToWithdraw.selector, id));
        booking.withdrawProceeds(id);

        vm.warp(settlesAt);
        vm.prank(organizer);
        assertEq(booking.withdrawProceeds(id), 2 * PRICE);
    }

    /// @dev The "100 % refund until 3 h before, then the organizer is paid" preset.
    function test_returnsUntilThreeHoursBeforeThenSettle() public {
        uint64 t = uint64(vm.getBlockTimestamp());
        uint64 startsAt = t + 10 days;
        uint64 deadline = startsAt - 3 hours;
        uint256 id = _event(deadline, startsAt, startsAt);
        _book(alice, id, 2);
        assertEq(booking.settlesAt(id), deadline + 1);

        vm.warp(deadline);
        assertEq(_return(alice, 1), PRICE, "full refund at the deadline");
        assertEq(booking.withdrawable(id), 0);

        vm.warp(deadline + 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.ReturnWindowClosed.selector, id, deadline));
        booking.returnTicket(2);
        assertEq(booking.withdrawable(id), PRICE);
        vm.prank(organizer);
        assertEq(booking.withdrawProceeds(id), PRICE);
    }

    function test_returnDeadlineAtStartSettlesAtStart() public {
        uint64 t = uint64(vm.getBlockTimestamp());
        uint256 id = _event(t + 5 days, t + 5 days, t + 4 days);
        assertEq(booking.settlesAt(id), t + 5 days);
    }

    /// @dev Between returns closing and settlement a cancellation still refunds every ticket in full.
    function test_cancelAfterReturnsCloseStillRefundsInFull() public {
        uint64 t = uint64(vm.getBlockTimestamp());
        uint64 startsAt = t + 10 days;
        uint256 id = _event(t + 2 days, startsAt, t + 2 days);
        _book(alice, id, 2);
        _book(bob, id, 1);

        vm.warp(t + 5 days); // returns closed, not settled
        _cancel(id);
        assertEq(booking.withdrawable(id), 0, "nothing for the organizer");
        uint256 before = alice.balance;
        vm.startPrank(alice);
        booking.claimRefund(1);
        booking.claimRefund(2);
        vm.stopPrank();
        vm.prank(bob);
        booking.claimRefund(3);
        assertEq(alice.balance, before + 2 * PRICE);
        assertEq(_info(id).escrow, 0);
    }

    /// @dev Even at settlesAt, until the first withdrawal, cancelling refunds everyone; after
    ///      it, cancelling is impossible.
    function test_cancelAtSettlementUntilFirstWithdrawal() public {
        uint256 id = _createEvent();
        _book(alice, id, 2);
        vm.warp(booking.settlesAt(id));
        assertEq(booking.withdrawable(id), 2 * PRICE);
        _cancel(id);
        assertEq(booking.withdrawable(id), 0, "canceled: active tickets are owed");
        vm.prank(alice);
        booking.claimRefund(1);

        uint256 other = _createEvent();
        _book(bob, other, 1);
        vm.warp(booking.settlesAt(other));
        vm.prank(organizer);
        booking.withdrawProceeds(other);
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.CannotCancel.selector, other));
        booking.cancelEvent(other);
    }

    /// @dev Sales may stay open after settlement; later bookings add to the escrow and become
    ///      withdrawable at once.
    function test_bookingsAfterSettlement() public {
        uint64 t = uint64(vm.getBlockTimestamp());
        uint64 startsAt = t + 10 days;
        uint256 id = _event(t + 1 days, startsAt, startsAt);
        _book(alice, id, 1);
        vm.warp(booking.settlesAt(id));
        vm.prank(organizer);
        booking.withdrawProceeds(id);

        vm.warp(startsAt - 1 hours);
        _book(bob, id, 2);
        assertEq(booking.withdrawable(id), 2 * PRICE);
        vm.prank(organizer);
        booking.withdrawProceeds(id);
        assertEq(_info(id).withdrawn, 3 * PRICE);
        assertEq(booking.totalReserved(NATIVE), 0);
    }

    /// @dev For any valid schedule: settlesAt matches the formula, is after the last moment a
    ///      return is possible, and at most 24 h before the start; withdrawals unlock exactly there.
    function testFuzz_settlesAtBoundaries(uint64 salesFor, uint64 deadlineOffset, uint64 startOffset) public {
        uint64 t = uint64(vm.getBlockTimestamp());
        uint64 salesEnd = t + uint64(bound(salesFor, 1, 60 days));
        uint64 startsAt = salesEnd + uint64(bound(startOffset, 0, 60 days));
        uint64 returnDeadline = uint64(bound(deadlineOffset, t, startsAt));
        uint256 id = _event(returnDeadline, startsAt, salesEnd);
        _book(alice, id, 1);

        uint64 settlesAt = booking.settlesAt(id);
        assertEq(settlesAt, _expectedSettlesAt(returnDeadline, startsAt));
        uint64 returnsClose = returnDeadline < startsAt ? returnDeadline : startsAt - 1;
        assertGt(settlesAt, returnsClose);
        assertGe(uint256(settlesAt) + 24 hours, startsAt);
        assertLe(settlesAt, startsAt);

        if (settlesAt > block.timestamp) {
            vm.warp(settlesAt - 1);
            assertEq(booking.withdrawable(id), 0);
        }
        vm.warp(settlesAt);
        assertEq(booking.withdrawable(id), PRICE);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.ReturnWindowClosed.selector, id, returnDeadline));
        booking.returnTicket(1);
    }
}
