// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ZyloBookingBase} from "./ZyloBookingBase.t.sol";
import {ZyloBooking} from "../../src/booking/ZyloBooking.sol";
import {SignedIntents} from "../../src/core/SignedIntents.sol";

contract ZyloBookingFuzzTest is ZyloBookingBase {
    /// @dev Refund = price - floor(price * bps / 10_000); the fee stays in escrow; the contract's
    ///      balance always equals what it owes.
    function testFuzz_returnFeeMath(uint128 price, uint16 bps, bool erc20) public {
        price = uint128(bound(price, 1, 1e30));
        bps = uint16(bound(bps, 0, 2000));
        ZyloBooking.EventParams memory p = _params();
        p.price = price;
        p.returnFeeBps = bps;
        if (erc20) p.paymentToken = address(usd);
        uint256 id = _create(p);
        vm.deal(alice, price);
        _book(alice, id, 1);

        uint256 fee = (uint256(price) * bps) / 10_000;
        uint256 refund = _return(alice, 1);
        assertEq(refund, uint256(price) - fee);
        assertEq(_info(id).escrow, fee);
        address token = p.paymentToken;
        assertEq(booking.totalReserved(token), fee);
        uint256 bal = erc20 ? usd.balanceOf(address(booking)) : address(booking).balance;
        assertEq(bal, fee);
        assertEq(erc20 ? usd.balanceOf(alice) : alice.balance, refund);
    }

    /// @dev Whatever mix of quantities and channels a wallet tries, it never holds more than
    ///      the cap, and every rejected attempt is rejected for the right reason.
    function testFuzz_capHoldsAcrossChannels(uint8 cap, uint8[8] memory quantities, uint8 returnMask) public {
        cap = uint8(bound(cap, 1, 6));
        uint256 id = _createEvent(200, cap);
        bytes32[3] memory channels = [SITE_A, SITE_B, ASSISTANT];
        for (uint256 i; i < quantities.length; ++i) {
            uint256 q = bound(quantities[i], 1, cap);
            uint256 held = booking.heldBy(id, alice);
            vm.prank(alice);
            if (held + q > cap) {
                vm.expectRevert(
                    abi.encodeWithSelector(ZyloBooking.WalletCapExceeded.selector, id, held, q, cap)
                );
                booking.book{value: q * PRICE}(id, q, channels[i % 3]);
            } else {
                booking.book{value: q * PRICE}(id, q, channels[i % 3]);
            }
            assertLe(booking.heldBy(id, alice), cap);
            // Sometimes give a ticket back, which frees allowance.
            if (returnMask & (1 << i) != 0 && booking.heldBy(id, alice) > 0) {
                uint256[] memory mine = booking.ticketsOf(alice);
                for (uint256 j = mine.length; j > 0; --j) {
                    (ZyloBooking.Ticket memory t,) = booking.getTicket(mine[j - 1]);
                    if (t.status == ZyloBooking.TicketStatus.Active) {
                        _return(alice, mine[j - 1]);
                        break;
                    }
                }
            }
        }
        ZyloBooking.EventInfo memory e = _info(id);
        assertEq(e.held, booking.heldBy(id, alice));
        assertEq(
            booking.channelBookings(id, SITE_A) + booking.channelBookings(id, SITE_B)
                + booking.channelBookings(id, ASSISTANT),
            e.totalBooked
        );
        assertEq(e.totalBooked, booking.bookedBy(id, alice));
        _assertEventBooks(id);
    }

    /// @dev Many buyers, random quantities: tickets sold == min(demand, capacity), never more.
    function testFuzz_neverOversells(uint16 capacity, uint8[12] memory wants) public {
        capacity = uint16(bound(capacity, 1, 40));
        uint256 id = _createFree(capacity, 4);
        address[] memory buyers = _holders(wants.length);
        uint256 sold;
        for (uint256 i; i < buyers.length; ++i) {
            uint256 q = bound(wants[i], 1, 4);
            uint256 available = booking.availableSeats(id);
            vm.prank(buyers[i]);
            if (q > available) {
                vm.expectRevert(abi.encodeWithSelector(ZyloBooking.SoldOut.selector, id, available, q));
                booking.book(id, q, SITE_A);
            } else {
                booking.book(id, q, SITE_A);
                sold += q;
            }
        }
        assertEq(_info(id).held, sold);
        assertLe(sold, capacity);
        assertEq(booking.eventTicketCount(id), sold);
        assertEq(booking.availableSeats(id), capacity - sold);
    }

    function testFuzz_eventTicketsPagination(uint8 n, uint256 offset, uint256 limit) public {
        n = uint8(bound(n, 0, 30));
        uint256 id = _createFree(100, 30);
        if (n > 0) {
            vm.prank(alice);
            booking.book(id, n, SITE_A);
        }
        uint256[] memory page = booking.eventTickets(id, offset, limit);
        uint256 expected = offset >= n ? 0 : (limit < n - offset ? limit : n - offset);
        assertEq(page.length, expected);
        for (uint256 i; i < page.length; ++i) {
            assertEq(page[i], offset + i + 1);
        }
    }

    /// @dev Signed check-in proofs are accepted only when they expire within 10 minutes.
    function testFuzz_checkInDeadlineWindow(uint256 ttl) public {
        ttl = bound(ttl, 0, 30 days);
        uint256 id = _createEvent();
        _book(alice, id, 1);
        SignedIntents.ActionIntent memory intent = _checkInIntent(alice, id, 1, bytes32("c"));
        intent.deadline = block.timestamp + ttl;
        bytes memory sig = _sign(alicePk, intent);
        uint256 maxTtl = booking.MAX_CHECK_IN_TTL();
        uint256 max = block.timestamp + maxTtl;
        if (ttl > maxTtl) {
            vm.expectRevert(
                abi.encodeWithSelector(ZyloBooking.CheckInProofTooLong.selector, intent.deadline, max)
            );
        }
        vm.prank(organizer);
        booking.redeemWithSignature(1, bytes32("c"), intent, sig);
        (ZyloBooking.Ticket memory t,) = booking.getTicket(1);
        assertEq(t.status == ZyloBooking.TicketStatus.Redeemed, ttl <= maxTtl);
    }

    /// @dev After a cancellation, however the event got there (returns, redemptions, an early
    ///      partial withdrawal), every remaining active ticket is refundable in full and the
    ///      escrow ends at exactly zero.
    function testFuzz_cancelAlwaysCoversRefunds(
        uint8 buyers,
        uint8 nReturns,
        uint8 nRedeems,
        bool withdrawFirst
    ) public {
        buyers = uint8(bound(buyers, 1, 8));
        uint256 id = _createEvent(20, 2);
        address[] memory people = _holders(buyers);
        for (uint256 i; i < people.length; ++i) {
            _book(people[i], id, 2);
        }
        uint256 n = uint256(buyers) * 2;
        uint256 returns_ = bound(nReturns, 0, n);
        uint256 redeems = bound(nRedeems, 0, n - returns_);
        for (uint256 t = 1; t <= returns_; ++t) {
            _return(people[(t - 1) / 2], t);
        }
        for (uint256 t = returns_ + 1; t <= returns_ + redeems; ++t) {
            address holder = people[(t - 1) / 2];
            vm.prank(holder);
            booking.presentTicket(t, bytes32(t));
            vm.prank(organizer);
            booking.redeemPresented(t, bytes32(t));
        }
        _cancel(id);
        if (withdrawFirst && booking.withdrawable(id) > 0) {
            vm.prank(organizer);
            booking.withdrawProceeds(id);
        }
        for (uint256 t = returns_ + redeems + 1; t <= n; ++t) {
            address holder = people[(t - 1) / 2];
            uint256 before = holder.balance;
            vm.prank(holder);
            booking.claimRefund(t);
            assertEq(holder.balance, before + PRICE);
        }
        assertEq(_info(id).active, 0);
        if (withdrawFirst) assertEq(_info(id).escrow, 0);
        assertEq(address(booking).balance, booking.totalReserved(NATIVE));
        assertEq(_info(id).escrow, booking.totalReserved(NATIVE));
    }
}
