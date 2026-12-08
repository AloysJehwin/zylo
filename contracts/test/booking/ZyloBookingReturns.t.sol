// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ZyloBookingBase, ReentrantHolder} from "./ZyloBookingBase.t.sol";
import {ZyloBooking} from "../../src/booking/ZyloBooking.sol";
import {TokenPayments} from "../../src/core/TokenPayments.sol";
import {AgentIdGated} from "../../src/core/AgentIdGated.sol";

/// @notice Voluntary returns: refund = price - published fee, deadline, seat goes back.
contract ZyloBookingReturnsTest is ZyloBookingBase {
    function test_returnRefundsPriceMinusFee() public {
        uint256 id = _createEvent();
        _book(alice, id, 2);
        uint256 fee = (uint256(PRICE) * FEE_BPS) / 10_000;
        uint256 before = alice.balance;

        vm.expectEmit(address(booking));
        emit ZyloBooking.TicketReturned(id, 1, alice, PRICE - fee, NATIVE);
        vm.expectEmit(address(booking));
        emit ZyloBooking.SeatReleased(id);
        vm.prank(alice);
        uint256 refund = booking.returnTicket(1);

        assertEq(refund, PRICE - fee);
        assertEq(alice.balance, before + refund);
        ZyloBooking.EventInfo memory e = _info(id);
        assertEq(e.escrow, PRICE + fee, "fee stays in escrow");
        assertEq(booking.totalReserved(NATIVE), PRICE + fee);
        assertEq(address(booking).balance, PRICE + fee);
        assertEq(e.held, 1);
        assertEq(e.active, 1);
        assertEq(e.returned, 1);
        assertEq(e.totalBooked, 2);
        assertEq(booking.availableSeats(id), 9);
        assertEq(booking.heldBy(id, alice), 1);

        (ZyloBooking.Ticket memory t, address holder) = booking.getTicket(1);
        assertEq(uint8(t.status), uint8(ZyloBooking.TicketStatus.Returned));
        assertEq(holder, address(0), "burned");
        assertEq(t.buyer, alice, "receipt keeps the buyer");
        assertEq(booking.balanceOf(alice), 1);
        _assertEventBooks(id);
    }

    function test_returnFeeMathAtMaxFeeRoundsForTheHolder() public {
        ZyloBooking.EventParams memory p = _params();
        p.price = 9_999; // fee = 1999.8 -> 1999, refund 8000
        p.returnFeeBps = 2000;
        uint256 id = _create(p);
        _book(alice, id, 1);
        assertEq(_return(alice, 1), 8000);
        assertEq(_info(id).escrow, 1999);
    }

    function test_returnErc20Event() public {
        uint256 id = _createUsd(10, 2);
        _book(alice, id, 1);
        uint256 price = 25e18;
        uint256 refund = _return(alice, 1);
        assertEq(refund, price - (price * FEE_BPS) / 10_000);
        assertEq(usd.balanceOf(alice), refund);
        assertEq(usd.balanceOf(address(booking)), price - refund);
        assertEq(booking.totalReserved(address(usd)), price - refund);
    }

    function test_returnDeadlineIsInclusive() public {
        uint256 id = _createEvent();
        _book(alice, id, 2);
        uint64 deadline = _info(id).returnDeadline;
        vm.warp(deadline);
        _return(alice, 1);
        vm.warp(deadline + 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.ReturnWindowClosed.selector, id, deadline));
        booking.returnTicket(2);
    }

    /// @dev Regression: with returnDeadline == startsAt a return and a withdrawal used to be both
    ///      allowed at t == startsAt; whichever came second failed (the return with an arithmetic
    ///      panic). Returns now close the moment proceeds unlock.
    function test_returnsCloseWhenEventStartsEvenIfDeadlineEqualsStart() public {
        ZyloBooking.EventParams memory p = _params();
        p.returnDeadline = p.startsAt;
        uint256 id = _create(p);
        _book(alice, id, 2);

        vm.warp(p.startsAt - 1);
        _return(alice, 1);

        vm.warp(p.startsAt);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.ReturnWindowClosed.selector, id, p.startsAt));
        booking.returnTicket(2);

        uint256 expected = PRICE + (uint256(PRICE) * FEE_BPS) / 10_000;
        assertEq(booking.withdrawable(id), expected);
        vm.prank(organizer);
        booking.withdrawProceeds(id);
        assertEq(_info(id).escrow, 0);
        assertEq(booking.totalReserved(NATIVE), 0);
    }

    function test_cannotReturnTwiceOrSomeoneElsesTicket() public {
        uint256 id = _createEvent();
        _book(alice, id, 1);

        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotTicketHolder.selector, 1, bob));
        booking.returnTicket(1);

        _return(alice, 1);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloBooking.TicketNotActive.selector, 1, ZyloBooking.TicketStatus.Returned)
        );
        booking.returnTicket(1);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.UnknownTicket.selector, 42));
        booking.returnTicket(42);
    }

    function test_cannotReturnRedeemedTicket() public {
        uint256 id = _createEvent();
        _book(alice, id, 1);
        vm.prank(alice);
        booking.presentTicket(1, bytes32("gate-1"));
        vm.prank(organizer);
        booking.redeemPresented(1, bytes32("gate-1"));
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloBooking.TicketNotActive.selector, 1, ZyloBooking.TicketStatus.Redeemed)
        );
        booking.returnTicket(1);
    }

    function test_cannotReturnOnCanceledEvent() public {
        uint256 id = _createEvent();
        _book(alice, id, 1);
        _cancel(id);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.EventIsCanceled.selector, id));
        booking.returnTicket(1);
    }

    /// @dev Refund rights never depend on still holding an Agent ID.
    function test_holderWhoLostAgentIdCanStillReturn() public {
        uint256 id = _createEvent();
        _book(alice, id, 1);
        vm.prank(admin);
        registry.burn(1);
        assertFalse(booking.isAgentIdHolder(alice));
        assertGt(_return(alice, 1), 0);
    }

    function test_returnAfterSalesEndReleasesSeatWithoutOffer() public {
        uint256 id = _createEvent(2, 1);
        address[] memory buyers = _sellOut(id);
        _join(alice, id);
        vm.warp(_info(id).salesEnd + 1);
        vm.recordLogs();
        _return(buyers[0], 1);
        assertEq(vm.getRecordedLogs().length, 2, "Transfer(burn) + TicketReturned only: no offer");
        (ZyloBooking.WaitState state,,) = booking.waitlistStatus(id, alice);
        assertEq(uint8(state), uint8(ZyloBooking.WaitState.Queued));
        assertEq(_info(id).reservedOffers, 0);
    }

    /// @dev A holder contract re-entering returnTicket from its BNB refund is stopped by the
    ///      reentrancy guard; swallowing that failure cannot return a second ticket either.
    function test_reentrantReturnBlocked() public {
        uint256 id = _createEvent();
        ReentrantHolder attacker = new ReentrantHolder(booking);
        vm.prank(admin);
        registry.mint(address(attacker));
        attacker.book{value: 2 * PRICE}(id, 2);
        uint256 refund = PRICE - (uint256(PRICE) * FEE_BPS) / 10_000;

        attacker.arm(ReentrantHolder.Mode.ReturnAgain, 2, false);
        vm.expectRevert(
            abi.encodeWithSelector(TokenPayments.NativeTransferFailed.selector, address(attacker), refund)
        );
        attacker.returnTicket(1);

        attacker.arm(ReentrantHolder.Mode.ReturnAgain, 2, true);
        attacker.returnTicket(1);
        assertTrue(attacker.innerReverted());
        (ZyloBooking.Ticket memory t,) = booking.getTicket(2);
        assertEq(uint8(t.status), uint8(ZyloBooking.TicketStatus.Active), "second ticket untouched");
        assertEq(_info(id).escrow, PRICE + (PRICE - refund));
        assertEq(address(booking).balance, booking.totalReserved(NATIVE));

        // Re-entering book() from a refund is blocked too.
        attacker.arm(ReentrantHolder.Mode.Book, id, true);
        attacker.returnTicket(2);
        assertTrue(attacker.innerReverted());
        assertEq(booking.heldBy(id, address(attacker)), 0);
    }
}

/// @notice FIFO waitlist with exclusive, expiring offers at the original price.
contract ZyloBookingWaitlistTest is ZyloBookingBase {
    uint256 internal id;
    address[] internal buyers; // hold the whole event (capacity 2, cap 1)
    address[] internal waiters;

    function setUp() public override {
        super.setUp();
        id = _createEvent(2, 1);
        buyers = _sellOut(id);
        waiters = _holders(4);
    }

    function _state(address wallet) internal view returns (ZyloBooking.WaitState s, uint256 pos, uint64 exp) {
        return booking.waitlistStatus(id, wallet);
    }

    function test_joinRules() public {
        assertEq(_join(waiters[0], id), 1);
        assertEq(_join(waiters[1], id), 2);
        assertEq(booking.waitlistLength(id), 2);

        vm.prank(waiters[0]);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.AlreadyOnWaitlist.selector, id, waiters[0]));
        booking.joinWaitlist(id);

        vm.prank(mallory);
        vm.expectRevert(abi.encodeWithSelector(AgentIdGated.NotAgentIdHolder.selector, mallory));
        booking.joinWaitlist(id);

        vm.prank(buyers[0]); // already at the cap of 1
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.WalletCapExceeded.selector, id, 1, 1, 1));
        booking.joinWaitlist(id);

        uint256 open = _createEvent(); // seats still available
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.SeatsStillAvailable.selector, open, 10));
        booking.joinWaitlist(open);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.UnknownEvent.selector, 99));
        booking.joinWaitlist(99);

        vm.prank(organizer);
        booking.setPaused(id, true);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.EventIsPaused.selector, id));
        booking.joinWaitlist(id);
        vm.prank(organizer);
        booking.setPaused(id, false);

        vm.warp(_info(id).salesEnd + 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.SalesClosed.selector, id));
        booking.joinWaitlist(id);
    }

    function test_joinRejectedOnCanceledEvent() public {
        _cancel(id);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.EventIsCanceled.selector, id));
        booking.joinWaitlist(id);
    }

    /// @notice A returned seat is offered to the head of the queue, exclusively, at the
    ///         original price; nobody else can take it; the next return goes to the next wallet.
    function test_fifoOfferAndClaimAtOriginalPrice() public {
        _join(waiters[0], id);
        _join(waiters[1], id);
        _join(waiters[2], id);

        uint64 expiry = uint64(block.timestamp) + booking.DEFAULT_OFFER_WINDOW();
        vm.expectEmit(address(booking));
        emit ZyloBooking.SeatOffered(id, waiters[0], expiry);
        _return(buyers[0], 1);

        (ZyloBooking.WaitState s, uint256 pos, uint64 exp) = _state(waiters[0]);
        assertEq(uint8(s), uint8(ZyloBooking.WaitState.Offered));
        assertEq(pos, 0);
        assertEq(exp, expiry);
        (, pos,) = _state(waiters[1]);
        assertEq(pos, 1, "queue moved up");
        assertEq(booking.waitlistLength(id), 2);
        assertEq(booking.availableSeats(id), 0, "seat is held for the offer");
        assertEq(_info(id).reservedOffers, 1);

        // Nobody else can take the reserved seat: not an outsider, not the next in line.
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.SoldOut.selector, id, 0, 1));
        booking.book{value: PRICE}(id, 1, SITE_A);
        vm.prank(waiters[1]);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.SoldOut.selector, id, 0, 1));
        booking.book{value: PRICE}(id, 1, SITE_A);
        // The offer cannot be paid below or above the published price.
        vm.prank(waiters[0]);
        vm.expectRevert(abi.encodeWithSelector(TokenPayments.IncorrectNativeValue.selector, PRICE, PRICE / 2));
        booking.book{value: PRICE / 2}(id, 1, SITE_A);

        vm.expectEmit(address(booking));
        emit ZyloBooking.TicketsBooked(id, waiters[0], SITE_B, 3, 1, PRICE, true, NATIVE);
        vm.prank(waiters[0]);
        booking.book{value: PRICE}(id, 1, SITE_B);

        (s,,) = _state(waiters[0]);
        assertEq(uint8(s), uint8(ZyloBooking.WaitState.None));
        assertEq(_info(id).reservedOffers, 0);
        assertEq(_info(id).held, 2);

        _return(buyers[1], 2);
        (s,,) = _state(waiters[1]);
        assertEq(uint8(s), uint8(ZyloBooking.WaitState.Offered), "second seat -> second in line");
        (, pos,) = _state(waiters[2]);
        assertEq(pos, 1);
        _assertEventBooks(id);
    }

    function test_offerIsForExactlyOneTicket() public {
        uint256 big = _createEvent(2, 2);
        address[] memory owners = _sellOut(big);
        _join(alice, big);
        _return(owners[0], 3); // tickets 1-2 belong to `id`
        vm.prank(alice);
        vm.expectRevert(ZyloBooking.OfferRequiresQuantityOne.selector);
        booking.book{value: 2 * PRICE}(big, 2, SITE_A);
        vm.prank(alice);
        booking.book{value: PRICE}(big, 1, SITE_A);
    }

    function test_expireOfferMovesSeatOn() public {
        _join(waiters[0], id);
        _join(waiters[1], id);
        _return(buyers[0], 1);
        (,, uint64 expiry) = _state(waiters[0]);

        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.OfferNotExpired.selector, id, waiters[0], expiry));
        booking.expireOffer(id, waiters[0]);

        vm.warp(expiry + 1);
        uint64 nextExpiry = uint64(block.timestamp) + booking.DEFAULT_OFFER_WINDOW();
        // An expired offer cannot be claimed, and the seat is still held until someone expires it.
        vm.prank(waiters[0]);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.SoldOut.selector, id, 0, 1));
        booking.book{value: PRICE}(id, 1, SITE_A);

        vm.expectEmit(address(booking));
        emit ZyloBooking.OfferLapsed(id, waiters[0], false);
        vm.expectEmit(address(booking));
        emit ZyloBooking.SeatOffered(id, waiters[1], nextExpiry);
        vm.prank(stranger); // anyone may do it
        booking.expireOffer(id, waiters[0]);

        (ZyloBooking.WaitState s,,) = _state(waiters[0]);
        assertEq(uint8(s), uint8(ZyloBooking.WaitState.None));
        assertEq(_info(id).reservedOffers, 1);

        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NoLiveOffer.selector, id, waiters[0]));
        booking.expireOffer(id, waiters[0]);
    }

    function test_expiredOfferWithEmptyQueueReleasesSeat() public {
        _join(waiters[0], id);
        _return(buyers[0], 1);
        vm.warp(block.timestamp + booking.DEFAULT_OFFER_WINDOW() + 1);
        vm.expectEmit(address(booking));
        emit ZyloBooking.SeatReleased(id);
        booking.expireOffer(id, waiters[0]);
        assertEq(booking.availableSeats(id), 1);
        _book(alice, id, 1);
    }

    function test_offerCanBeClaimedUntilExpiryInclusive() public {
        _join(waiters[0], id);
        _return(buyers[0], 1);
        (,, uint64 expiry) = _state(waiters[0]);
        vm.warp(expiry);
        _book(waiters[0], id, 1);
        assertEq(booking.heldBy(id, waiters[0]), 1);
    }

    function test_declineOfferMovesSeatOn() public {
        _join(waiters[0], id);
        _join(waiters[1], id);
        _return(buyers[0], 1);

        vm.prank(waiters[1]);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NoLiveOffer.selector, id, waiters[1]));
        booking.declineOffer(id);

        vm.expectEmit(address(booking));
        emit ZyloBooking.OfferLapsed(id, waiters[0], true);
        vm.prank(waiters[0]);
        booking.declineOffer(id);
        (ZyloBooking.WaitState s,,) = _state(waiters[1]);
        assertEq(uint8(s), uint8(ZyloBooking.WaitState.Offered));

        // The decliner can queue again (sold out again) and lands at the back.
        assertEq(_join(waiters[0], id), 1);
        (, uint256 pos,) = _state(waiters[0]);
        assertEq(pos, 1);
        assertEq(booking.waitlistLength(id), 1);
        _assertEventBooks(id);
    }

    function test_customOfferWindow() public {
        ZyloBooking.EventParams memory p = _params();
        p.capacity = 1;
        p.perWalletCap = 1;
        p.offerWindow = 2 hours;
        uint256 e2 = _create(p);
        _book(alice, e2, 1);
        _join(bob, e2);
        uint256 ticket = booking.nextTicketId() - 1;
        _return(alice, ticket);
        (,, uint64 exp) = booking.waitlistStatus(e2, bob);
        assertEq(exp, block.timestamp + 2 hours);
    }

    function test_waitlistedWalletWithoutAgentIdIsSkipped() public {
        (address lapsed,) = makeAddrAndKey("lapsed");
        vm.prank(admin);
        uint256 agentId = registry.mint(lapsed);
        _join(lapsed, id);
        _join(waiters[0], id);
        vm.prank(admin);
        registry.burn(agentId);

        _return(buyers[0], 1);
        (ZyloBooking.WaitState s,,) = _state(lapsed);
        assertEq(uint8(s), uint8(ZyloBooking.WaitState.None), "dropped: could never claim");
        (s,,) = _state(waiters[0]);
        assertEq(uint8(s), uint8(ZyloBooking.WaitState.Offered));
    }

    /// @dev At most 32 queue entries are examined per returned seat; if none of them can take
    ///      it, the seat is released to everyone. Wallets that reached the cap meanwhile are
    ///      dropped when their turn comes.
    function test_skipBoundReleasesSeatAndAtCapWalletIsDropped() public {
        uint256 skips = 32;
        uint256[] memory agentIds = new uint256[](skips);
        for (uint256 i; i < skips; ++i) {
            address w = makeAddr(string.concat("ghost-", vm.toString(i)));
            vm.prank(admin);
            agentIds[i] = registry.mint(w);
            _join(w, id);
        }
        _join(waiters[0], id);
        _join(waiters[1], id);
        vm.startPrank(admin);
        for (uint256 i; i < skips; ++i) {
            registry.burn(agentIds[i]);
        }
        vm.stopPrank();

        vm.expectEmit(address(booking));
        emit ZyloBooking.SeatReleased(id);
        _return(buyers[0], 1);
        assertEq(booking.availableSeats(id), 1, "released after 32 skips");
        assertEq(booking.waitlistLength(id), 2);

        // waiters[0] (still queued) books the released seat directly and reaches the cap of 1.
        _book(waiters[0], id, 1);

        _return(buyers[1], 2);
        (ZyloBooking.WaitState s,,) = _state(waiters[0]);
        assertEq(uint8(s), uint8(ZyloBooking.WaitState.None), "at cap: dropped");
        (s,,) = _state(waiters[1]);
        assertEq(uint8(s), uint8(ZyloBooking.WaitState.Offered));
        assertEq(booking.waitlistLength(id), 0);
        _assertEventBooks(id);
    }

    function test_offerCannotBeClaimedAfterSalesEnd() public {
        _join(waiters[0], id);
        _join(waiters[1], id);
        vm.warp(_info(id).salesEnd - 1 minutes);
        _return(buyers[0], 1);
        vm.warp(_info(id).salesEnd + 1);
        vm.prank(waiters[0]);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.SalesClosed.selector, id));
        booking.book{value: PRICE}(id, 1, SITE_A);

        vm.warp(block.timestamp + booking.DEFAULT_OFFER_WINDOW());
        booking.expireOffer(id, waiters[0]);
        assertEq(_info(id).reservedOffers, 0, "no new offer after sales end");
        (ZyloBooking.WaitState s,,) = _state(waiters[1]);
        assertEq(uint8(s), uint8(ZyloBooking.WaitState.Queued));
    }

    function test_offeredWalletThatLostAgentIdCannotClaim() public {
        (address w,) = makeAddrAndKey("soon-lapsed");
        vm.prank(admin);
        uint256 agentId = registry.mint(w);
        vm.deal(w, 1 ether);
        _join(w, id);
        _return(buyers[0], 1);
        vm.prank(admin);
        registry.burn(agentId);
        vm.prank(w);
        vm.expectRevert(abi.encodeWithSelector(AgentIdGated.NotAgentIdHolder.selector, w));
        booking.book{value: PRICE}(id, 1, SITE_A);
    }

    function test_cancelWithLiveOffers() public {
        _join(waiters[0], id);
        _join(waiters[1], id);
        _return(buyers[0], 1);
        assertEq(_info(id).reservedOffers, 1);

        _cancel(id);
        assertEq(_info(id).reservedOffers, 0);
        assertEq(booking.availableSeats(id), 0);

        vm.prank(waiters[0]);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.EventIsCanceled.selector, id));
        booking.book{value: PRICE}(id, 1, SITE_A);

        // Lapsing a stale offer after cancellation neither underflows nor offers a new seat.
        vm.prank(waiters[0]);
        booking.declineOffer(id);
        (ZyloBooking.WaitState s,,) = _state(waiters[1]);
        assertEq(uint8(s), uint8(ZyloBooking.WaitState.Queued));
        assertEq(_info(id).reservedOffers, 0);

        vm.prank(buyers[1]);
        booking.claimRefund(2);
        _assertEventBooks(id);
        assertEq(_info(id).escrow, PRICE - (uint256(PRICE) - (uint256(PRICE) * FEE_BPS) / 10_000));
    }

    function test_expireOfferAfterCancel() public {
        _join(waiters[0], id);
        _return(buyers[0], 1);
        _cancel(id);
        vm.warp(block.timestamp + 1 days);
        booking.expireOffer(id, waiters[0]);
        assertEq(_info(id).reservedOffers, 0);
    }
}
