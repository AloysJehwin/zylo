// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {ZyloBookingBase} from "./ZyloBookingBase.t.sol";
import {ZyloBooking} from "../../src/booking/ZyloBooking.sol";
import {SignedIntents} from "../../src/core/SignedIntents.sol";
import {MockERC20} from "../../src/mocks/MockERC20.sol";

/// @dev Drives ZyloBooking through random but *legitimate* user journeys: book (any channel,
///      offers included), return, join/decline/expire waitlist offers, check in (signed or
///      presented), cancel, refund, withdraw (all coins or one), and time passing. ANY_USD
///      events are paid in a random stablecoin, and single-coin events sometimes go through
///      bookWithToken instead of book. Every action is only attempted
///      when its preconditions hold, and the suite runs with fail-on-revert, so a legitimate
///      action that reverts (e.g. an unreachable refund) fails the campaign.
contract BookingHandler is Test {
    ZyloBooking internal immutable booking;
    MockERC20 internal immutable usd;
    address internal immutable organizer;
    address internal constant ANY_USD = 0x0000000000000000000000000000000000555344;

    MockERC20[] internal stablecoins;
    address[] internal actors;
    uint256[] internal keys;
    uint256[] internal eventIds;
    uint256 internal nonce = 1;
    uint256 internal cancelAttempts;
    uint256 internal withdrawAttempts;

    mapping(bytes32 action => uint256 count) public calls;

    constructor(
        ZyloBooking booking_,
        MockERC20 usd_,
        address organizer_,
        address[] memory actors_,
        uint256[] memory keys_,
        uint256[] memory eventIds_,
        MockERC20[] memory stablecoins_
    ) {
        booking = booking_;
        for (uint256 i; i < stablecoins_.length; ++i) {
            stablecoins.push(stablecoins_[i]);
        }
        usd = usd_;
        organizer = organizer_;
        actors = actors_;
        keys = keys_;
        eventIds = eventIds_;
    }

    // ------------------------------------------------------------ actions

    function book(uint256 actorSeed, uint256 eventSeed, uint256 qtySeed, uint8 channelSeed) external {
        address a = actors[actorSeed % actors.length];
        uint256 id = eventIds[eventSeed % eventIds.length];
        ZyloBooking.EventInfo memory e = booking.getEvent(id);
        if (e.canceled || block.timestamp < e.salesStart || block.timestamp > e.salesEnd) return;
        uint256 held = booking.heldBy(id, a);
        if (held >= e.perWalletCap) return;
        uint256 qty = bound(qtySeed, 1, e.perWalletCap - held);
        (ZyloBooking.WaitState s,, uint64 exp) = booking.waitlistStatus(id, a);
        if (s == ZyloBooking.WaitState.Offered && block.timestamp <= exp) {
            qty = 1;
        } else {
            uint256 available = booking.availableSeats(id);
            if (available == 0) return;
            if (qty > available) qty = available;
        }
        _pay(a, id, e, qty, bytes32(uint256(channelSeed % 3)), channelSeed);
        ++calls["book"];
    }

    function returnTicket(uint256 actorSeed, uint256 ticketSeed) external {
        address a = actors[actorSeed % actors.length];
        (uint256 ticketId, uint256 id) = _activeTicket(a, ticketSeed);
        if (ticketId == 0) return;
        ZyloBooking.EventInfo memory e = booking.getEvent(id);
        if (e.canceled || block.timestamp > e.returnDeadline || block.timestamp >= e.startsAt) return;
        vm.prank(a);
        booking.returnTicket(ticketId);
        ++calls["return"];
    }

    function joinWaitlist(uint256 actorSeed, uint256 eventSeed) external {
        address a = actors[actorSeed % actors.length];
        uint256 id = eventIds[eventSeed % eventIds.length];
        ZyloBooking.EventInfo memory e = booking.getEvent(id);
        if (e.canceled || block.timestamp < e.salesStart || block.timestamp > e.salesEnd) return;
        if (booking.availableSeats(id) != 0 || booking.heldBy(id, a) >= e.perWalletCap) return;
        (ZyloBooking.WaitState s,,) = booking.waitlistStatus(id, a);
        if (s != ZyloBooking.WaitState.None) return;
        vm.prank(a);
        booking.joinWaitlist(id);
        ++calls["join"];
    }

    /// @dev Claims (books), declines or expires whichever outstanding offer the seed lands on,
    ///      searching all actor x event pairs so offers do not simply time out unseen.
    function handleOffer(uint256 seed, uint8 choice, uint256 callerSeed) external {
        (address a, uint256 id, uint64 exp, bool found) = _findOffer(seed);
        if (!found) return;
        bool live = block.timestamp <= exp;
        if (!live) {
            vm.prank(actors[callerSeed % actors.length]); // anyone may expire it
            booking.expireOffer(id, a);
            ++calls["expire"];
            return;
        }
        ZyloBooking.EventInfo memory e = booking.getEvent(id);
        bool canClaim = !e.canceled && block.timestamp >= e.salesStart && block.timestamp <= e.salesEnd
            && booking.heldBy(id, a) < e.perWalletCap;
        if (choice % 3 != 0 && canClaim) {
            _pay(a, id, e, 1, bytes32("offer"), uint256(keccak256(abi.encode(seed, choice))));
            ++calls["book:offer"];
        } else {
            vm.prank(a);
            booking.declineOffer(id);
            ++calls["decline"];
        }
    }

    function checkIn(uint256 actorSeed, uint256 ticketSeed, bool signed) external {
        uint256 i = actorSeed % actors.length;
        address a = actors[i];
        (uint256 ticketId, uint256 id) = _activeTicket(a, ticketSeed);
        if (ticketId == 0 || booking.getEvent(id).canceled) return;
        bytes32 challenge = keccak256(abi.encode("challenge", nonce));
        if (signed) {
            SignedIntents.ActionIntent memory intent = SignedIntents.ActionIntent({
                signer: a,
                action: "CHECK_IN",
                scope: bytes32(id),
                payloadHash: keccak256(abi.encode(ticketId, challenge)),
                nonce: nonce++,
                deadline: block.timestamp + 5 minutes
            });
            (uint8 v, bytes32 r, bytes32 sg) = vm.sign(keys[i], booking.hashActionIntent(intent));
            vm.prank(organizer);
            booking.redeemWithSignature(ticketId, challenge, intent, abi.encodePacked(r, sg, v));
            ++calls["checkIn:signed"];
        } else {
            ++nonce;
            vm.prank(a);
            booking.presentTicket(ticketId, challenge);
            vm.prank(organizer);
            booking.redeemPresented(ticketId, challenge);
            ++calls["checkIn:presented"];
        }
    }

    function cancel(uint256 eventSeed) external {
        // Only every 24th attempt goes through (a counter, so the fuzzer cannot steer it), to
        // keep most of each campaign about live events.
        if (++cancelAttempts % 24 != 0) return;
        uint256 id = eventIds[eventSeed % eventIds.length];
        ZyloBooking.EventInfo memory e = booking.getEvent(id);
        if (e.canceled || e.withdrawn != 0) return;
        vm.prank(organizer);
        booking.cancelEvent(id);
        ++calls["cancel"];
    }

    function claimRefund(uint256 actorSeed, uint256 ticketSeed) external {
        address a = actors[actorSeed % actors.length];
        (uint256 ticketId, uint256 id) = _activeTicket(a, ticketSeed);
        if (ticketId == 0 || !booking.getEvent(id).canceled) return;
        vm.prank(a);
        booking.claimRefund(ticketId);
        ++calls["refund"];
    }

    function withdraw(uint256 eventSeed, uint256 coinSeed) external {
        uint256 id = eventIds[eventSeed % eventIds.length];
        if (booking.withdrawable(id) == 0) return;
        // Alternate (a counter, so the fuzzer cannot starve either path) between withdrawing
        // every coin at once and one coin that has something to withdraw.
        if (++withdrawAttempts % 2 == 0) {
            vm.prank(organizer);
            booking.withdrawProceeds(id);
            ++calls["withdraw"];
            return;
        }
        address[] memory coins = booking.paymentTokensOf(id);
        for (uint256 k; k < coins.length; ++k) {
            address coin = coins[(coinSeed + k) % coins.length];
            if (booking.withdrawableIn(id, coin) == 0) continue;
            vm.prank(organizer);
            booking.withdrawProceedsIn(id, coin);
            ++calls["withdraw:coin"];
            return;
        }
    }

    function warp(uint256 secondsSeed) external {
        vm.warp(block.timestamp + bound(secondsSeed, 0, 2 hours));
        ++calls["warp"];
    }

    // ------------------------------------------------------------ helpers

    function _pay(
        address a,
        uint256 id,
        ZyloBooking.EventInfo memory e,
        uint256 qty,
        bytes32 channel,
        uint256 coinSeed
    ) internal {
        uint256 total = uint256(e.price) * qty;
        if (e.paymentToken == address(0)) {
            vm.deal(a, a.balance + total);
            vm.prank(a);
            if (coinSeed % 2 == 0) booking.book{value: total}(id, qty, channel);
            else booking.bookWithToken{value: total}(id, qty, channel, address(0));
            return;
        }
        bool anyUsd = e.paymentToken == ANY_USD;
        MockERC20 coin = anyUsd ? stablecoins[coinSeed % stablecoins.length] : usd;
        coin.mint(a, total);
        vm.startPrank(a);
        coin.approve(address(booking), total);
        if (anyUsd || coinSeed % 2 == 1) booking.bookWithToken(id, qty, channel, address(coin));
        else booking.book(id, qty, channel);
        vm.stopPrank();
    }

    function _findOffer(uint256 seed) internal view returns (address a, uint256 id, uint64 exp, bool found) {
        uint256 pairs = actors.length * eventIds.length;
        uint256 start = seed % pairs;
        for (uint256 k; k < pairs; ++k) {
            uint256 p = (start + k) % pairs;
            a = actors[p % actors.length];
            id = eventIds[p / actors.length];
            ZyloBooking.WaitState s;
            (s,, exp) = booking.waitlistStatus(id, a);
            if (s == ZyloBooking.WaitState.Offered) return (a, id, exp, true);
        }
    }

    /// @dev One of `a`'s Active tickets (any event), starting the search at a random index.
    function _activeTicket(address a, uint256 seed)
        internal
        view
        returns (uint256 ticketId, uint256 eventId)
    {
        uint256[] memory mine = booking.ticketsOf(a);
        uint256 n = mine.length;
        if (n == 0) return (0, 0);
        uint256 start = seed % n;
        for (uint256 k; k < n; ++k) {
            uint256 t = mine[(start + k) % n];
            (ZyloBooking.Ticket memory info,) = booking.getTicket(t);
            if (info.status == ZyloBooking.TicketStatus.Active) return (t, info.eventId);
        }
    }

    function actorList() external view returns (address[] memory) {
        return actors;
    }

    function eventList() external view returns (uint256[] memory) {
        return eventIds;
    }
}

/// @notice Ledger invariants of ZyloBooking under random legitimate usage.
/// forge-config: default.invariant.runs = 96
/// forge-config: default.invariant.depth = 200
/// forge-config: default.invariant.fail-on-revert = true
contract ZyloBookingInvariantTest is ZyloBookingBase {
    BookingHandler internal handler;
    address[] internal actors;
    uint256[] internal events_;

    function setUp() public override {
        super.setUp();

        uint256[] memory keys = new uint256[](6);
        for (uint256 i; i < 6; ++i) {
            (address a, uint256 pk) = _holder(string.concat("actor-", vm.toString(i)));
            actors.push(a);
            keys[i] = pk;
        }

        // Native, paid, 5 % fee.
        ZyloBooking.EventParams memory p = _params();
        p.capacity = 6;
        p.perWalletCap = 2;
        p.salesEnd = uint64(block.timestamp + 36 hours);
        p.returnDeadline = uint64(block.timestamp + 48 hours);
        p.startsAt = uint64(block.timestamp + 60 hours);
        events_.push(_create(p));

        // Stablecoin, 10 % fee, returns allowed right up to the start (edge case).
        p.paymentToken = address(usd);
        p.price = 40e18;
        p.capacity = 5;
        p.returnFeeBps = 1000;
        p.offerWindow = 1 hours;
        p.salesEnd = uint64(block.timestamp + 24 hours);
        p.returnDeadline = uint64(block.timestamp + 48 hours);
        p.startsAt = uint64(block.timestamp + 48 hours);
        events_.push(_create(p));

        // Free, tiny, one per wallet: lots of waitlist traffic.
        p.paymentToken = NATIVE;
        p.price = 0;
        p.capacity = 3;
        p.perWalletCap = 1;
        p.returnFeeBps = 0;
        p.offerWindow = 0;
        p.salesEnd = uint64(block.timestamp + 48 hours);
        p.returnDeadline = uint64(block.timestamp + 48 hours);
        p.startsAt = uint64(block.timestamp + 72 hours);
        events_.push(_create(p));

        // Priced in dollars, paid in usdt or usdc; 2.5 % fee, 30 min offers.
        p.paymentToken = ANY_USD;
        p.price = USD_PRICE;
        p.capacity = 5;
        p.perWalletCap = 2;
        p.returnFeeBps = 250;
        p.offerWindow = 30 minutes;
        p.salesEnd = uint64(block.timestamp + 30 hours);
        p.returnDeadline = uint64(block.timestamp + 40 hours);
        p.startsAt = uint64(block.timestamp + 66 hours);
        events_.push(_create(p));

        MockERC20[] memory coins = new MockERC20[](2);
        coins[0] = usdt;
        coins[1] = usdc;
        handler = new BookingHandler(booking, usd, organizer, actors, keys, events_, coins);

        bytes4[] memory selectors = new bytes4[](9);
        selectors[0] = BookingHandler.book.selector;
        selectors[1] = BookingHandler.returnTicket.selector;
        selectors[2] = BookingHandler.joinWaitlist.selector;
        selectors[3] = BookingHandler.handleOffer.selector;
        selectors[4] = BookingHandler.checkIn.selector;
        selectors[5] = BookingHandler.cancel.selector;
        selectors[6] = BookingHandler.claimRefund.selector;
        selectors[7] = BookingHandler.withdraw.selector;
        selectors[8] = BookingHandler.warp.selector;
        targetSelector(StdInvariant.FuzzSelector({addr: address(handler), selectors: selectors}));
        targetContract(address(handler));
    }

    /// @dev For every coin, sum over events of escrowOf(event, coin) == totalReserved[coin] ==
    ///      the contract's balance: every unit held is attributed to exactly one (event, coin),
    ///      and nothing else. Each event's escrow is the sum of its per-coin escrow.
    function invariant_escrowMatchesReservesAndBalances() public view {
        address[4] memory coins = [NATIVE, address(usd), address(usdt), address(usdc)];
        for (uint256 c; c < coins.length; ++c) {
            uint256 sum;
            for (uint256 i; i < events_.length; ++i) {
                sum += booking.escrowOf(events_[i], coins[c]);
            }
            uint256 bal = coins[c] == NATIVE
                ? address(booking).balance
                : MockERC20(coins[c]).balanceOf(address(booking));
            assertEq(sum, booking.totalReserved(coins[c]), "sum escrowOf == totalReserved");
            assertGe(bal, booking.totalReserved(coins[c]), "solvency");
            assertEq(bal, booking.totalReserved(coins[c]), "no stray funds");
        }
        for (uint256 i; i < events_.length; ++i) {
            _assertCoinBooks(events_[i]);
        }
    }

    /// @dev Seats, caps and status counters agree with each other and with the tickets.
    function invariant_seatAccounting() public view {
        for (uint256 i; i < events_.length; ++i) {
            uint256 id = events_[i];
            ZyloBooking.EventInfo memory e = booking.getEvent(id);
            assertEq(uint256(e.active) + e.redeemed, e.held, "active + redeemed == held");
            assertLe(uint256(e.held) + e.reservedOffers, e.capacity, "held + reserved <= capacity");

            uint256 sumHeld;
            uint256 offered;
            for (uint256 j; j < actors.length; ++j) {
                uint256 h = booking.heldBy(id, actors[j]);
                assertLe(h, e.perWalletCap, "wallet cap");
                sumHeld += h;
                (ZyloBooking.WaitState s, uint256 pos,) = booking.waitlistStatus(id, actors[j]);
                if (s == ZyloBooking.WaitState.Offered) ++offered;
                if (s == ZyloBooking.WaitState.Queued) {
                    assertGe(pos, 1, "queued position");
                    assertLe(pos, booking.waitlistLength(id), "queued within queue");
                }
            }
            assertEq(sumHeld, e.held, "sum of holdings == held");
            if (e.canceled) assertEq(e.reservedOffers, 0, "no reservations after cancel");
            else assertEq(e.reservedOffers, offered, "one reserved seat per outstanding offer");

            uint256[] memory all = booking.eventTickets(id, 0, type(uint256).max);
            uint256[5] memory byStatus;
            address[] memory coins = booking.paymentTokensOf(id);
            uint256[] memory activeByCoin = new uint256[](coins.length);
            for (uint256 k; k < all.length; ++k) {
                (ZyloBooking.Ticket memory t, address holder) = booking.getTicket(all[k]);
                ++byStatus[uint8(t.status)];
                address coin = booking.ticketPaymentToken(all[k]);
                assertTrue(booking.acceptsPaymentToken(id, coin), "ticket paid in an accepted coin");
                if (t.status == ZyloBooking.TicketStatus.Active) {
                    for (uint256 c; c < coins.length; ++c) {
                        if (coins[c] == coin) ++activeByCoin[c];
                    }
                }
                bool live = t.status == ZyloBooking.TicketStatus.Active
                    || t.status == ZyloBooking.TicketStatus.Redeemed;
                assertEq(holder, live ? t.buyer : address(0), "live tickets stay with the buyer");
            }
            assertEq(all.length, e.totalBooked, "one ticket per booking");
            assertEq(byStatus[uint8(ZyloBooking.TicketStatus.Active)], e.active, "active count");
            assertEq(byStatus[uint8(ZyloBooking.TicketStatus.Redeemed)], e.redeemed, "redeemed count");
            assertEq(byStatus[uint8(ZyloBooking.TicketStatus.Returned)], e.returned, "returned count");
            for (uint256 c; c < coins.length; ++c) {
                assertEq(booking.activeOf(id, coins[c]), activeByCoin[c], "activeOf matches tickets");
            }
        }
    }

    /// @dev Refund coverage: before the event settles, or forever after a cancellation, the
    ///      event's escrow covers a full refund of every active ticket; and the ERC-721 balance
    ///      of each wallet equals the seats it holds.
    function invariant_refundsCoveredAndTokensConsistent() public view {
        for (uint256 i; i < events_.length; ++i) {
            ZyloBooking.EventInfo memory e = booking.getEvent(events_[i]);
            uint64 settlesAt = booking.settlesAt(events_[i]);
            assertGt(
                settlesAt, e.returnDeadline < e.startsAt ? e.returnDeadline : e.startsAt - 1, "after returns"
            );
            assertGe(settlesAt + 24 hours, e.startsAt, "at most 24 h early");
            if (e.canceled || block.timestamp < settlesAt) {
                assertGe(e.escrow, uint256(e.active) * e.price, "active tickets fully refundable");
            }
            if (block.timestamp < settlesAt && !e.canceled) {
                assertEq(e.withdrawn, 0, "nothing before settlement");
            }
        }
        for (uint256 j; j < actors.length; ++j) {
            uint256 held;
            for (uint256 i; i < events_.length; ++i) {
                held += booking.heldBy(events_[i], actors[j]);
            }
            assertEq(booking.balanceOf(actors[j]), held, "NFT balance == seats held");
        }
    }

    function afterInvariant() external {
        // Surface coverage when run with -vv; no assertions here.
        string[13] memory names = [
            "book",
            "book:offer",
            "return",
            "join",
            "decline",
            "expire",
            "checkIn:signed",
            "checkIn:presented",
            "cancel",
            "refund",
            "withdraw",
            "withdraw:coin",
            "warp"
        ];
        for (uint256 i; i < names.length; ++i) {
            emit log_named_uint(names[i], handler.calls(bytes32(bytes(names[i]))));
        }
    }
}
