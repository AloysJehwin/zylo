// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {ZyloRoomsBase} from "./ZyloRoomsBase.t.sol";
import {ZyloBooking} from "../../src/booking/ZyloBooking.sol";
import {ZyloRooms} from "../../src/booking/ZyloRooms.sol";
import {MockERC20} from "../../src/mocks/MockERC20.sol";

/// @dev Drives rooms and direct bookings against each other on the same events: open, join,
///      leave, dissolve (every trigger), claim, book (offers included), return, waitlist,
///      cancel, refund, withdraw, time passing. ANY_USD events are paid in a random stablecoin
///      (members of one room mix coins), BNB rooms sometimes go through the *WithToken entry
///      points. Each action is attempted only when it is legitimate, and the suite fails on
///      any revert.
contract RoomsHandler is Test {
    ZyloBooking internal immutable booking;
    ZyloRooms internal immutable rooms;
    address internal immutable organizer;

    address[] internal actors;
    uint256[] internal eventIds;
    uint256 internal cancelAttempts;
    uint256 internal pauseAttempts;
    address internal constant ANY_USD = 0x0000000000000000000000000000000000555344;
    MockERC20[] internal stablecoins;

    // Ghost ledger of each coin flowing through ZyloRooms (address(0) = BNB).
    mapping(address coin => uint256) public ghostDeposited;
    mapping(address coin => uint256) public ghostRefunded;
    mapping(address coin => uint256) public ghostFilled;

    mapping(bytes32 action => uint256 count) public calls;

    constructor(
        ZyloBooking booking_,
        ZyloRooms rooms_,
        address organizer_,
        address[] memory actors_,
        uint256[] memory eventIds_,
        MockERC20[] memory stablecoins_
    ) {
        booking = booking_;
        rooms = rooms_;
        for (uint256 i; i < stablecoins_.length; ++i) {
            stablecoins.push(stablecoins_[i]);
        }
        organizer = organizer_;
        actors = actors_;
        eventIds = eventIds_;
    }

    // ------------------------------------------------------------ room actions

    function openRoom(
        uint256 hostSeed,
        uint256 eventSeed,
        uint256 sizeSeed,
        uint256 friendSeed,
        uint64 expSeed
    ) external {
        address host = actors[hostSeed % actors.length];
        uint256 id = eventIds[eventSeed % eventIds.length];
        if (!booking.isOnSale(id) || rooms.openRoomOf(id, host) != 0) return;
        ZyloBooking.EventInfo memory e = booking.getEvent(id);
        if (booking.heldBy(id, host) >= e.perWalletCap) return;
        uint256 size = bound(sizeSeed, 2, 6);
        uint256 available = booking.availableSeats(id);
        if (available < 2) return;
        if (size > available) size = available;

        address[] memory friends = new address[](size - 1);
        uint256 k;
        uint256 start = friendSeed % actors.length;
        for (uint256 i; i < actors.length && k < friends.length; ++i) {
            address a = actors[(start + i) % actors.length];
            if (a != host) friends[k++] = a;
        }

        uint64 maxExpiry = uint64(block.timestamp + 24 hours);
        if (e.salesEnd < maxExpiry) maxExpiry = e.salesEnd;
        uint64 expiresAt;
        if (expSeed % 2 == 1 && maxExpiry > block.timestamp) {
            expiresAt = uint64(bound(expSeed, block.timestamp + 1, maxExpiry));
        }

        bytes32 channel = bytes32(uint256(size));
        address coin = _coin(e.paymentToken, friendSeed);
        if (coin == address(0)) {
            vm.deal(host, host.balance + e.price);
            vm.prank(host);
            if (expSeed % 3 == 0) {
                rooms.openRoomWithToken{value: e.price}(id, friends, expiresAt, channel, coin);
            } else {
                rooms.openRoom{value: e.price}(id, friends, expiresAt, channel);
            }
        } else {
            _fund(host, coin, e.price, address(rooms));
            vm.prank(host);
            rooms.openRoomWithToken(id, friends, expiresAt, channel, coin);
        }
        ghostDeposited[coin] += e.price;
        ++calls["open"];
    }

    function joinRoom(uint256 roomSeed, uint256 memberSeed) external {
        (uint256 roomId, ZyloRooms.RoomInfo memory r, address m) = _findJoinable(roomSeed, memberSeed);
        if (roomId == 0) return;

        address coin = _coin(r.paymentToken, roomSeed ^ memberSeed);
        if (coin == address(0)) {
            vm.deal(m, m.balance + r.pricePerSeat);
            vm.prank(m);
            if (memberSeed % 3 == 0) rooms.joinRoomWithToken{value: r.pricePerSeat}(roomId, coin);
            else rooms.joinRoom{value: r.pricePerSeat}(roomId);
        } else {
            _fund(m, coin, r.pricePerSeat, address(rooms));
            vm.prank(m);
            rooms.joinRoomWithToken(roomId, coin);
        }
        ghostDeposited[coin] += r.pricePerSeat;
        if (r.joined + 1 == r.size) {
            for (uint256 i; i < r.size; ++i) {
                ghostFilled[r.members[i] == m ? coin : r.tokens[i]] += r.pricePerSeat;
            }
            ++calls[coin == address(0) ? bytes32("join:fill") : bytes32("join:fill:usd")];
        } else {
            ++calls["join"];
        }
    }

    function leaveRoom(uint256 roomSeed, uint256 memberSeed) external {
        // Leaving is rarer than joining, so rooms do fill (every 3rd try goes through).
        if (memberSeed % 3 != 0) return;
        (uint256 roomId, ZyloRooms.RoomInfo memory r) = _findRoom(roomSeed, ZyloRooms.RoomStatus.Open);
        if (roomId == 0) return;
        (address m, bool found) = _memberIn(r, memberSeed, ZyloRooms.MemberState.Joined);
        if (!found || m == r.host) return;
        address coin = rooms.memberToken(roomId, m);
        vm.prank(m);
        ghostRefunded[coin] += rooms.leaveRoom(roomId);
        ++calls["leave"];
    }

    function dissolveRoom(uint256 roomSeed, uint256 callerSeed, bool asHost) external {
        (uint256 roomId, ZyloRooms.RoomInfo memory r) = _findRoom(roomSeed, ZyloRooms.RoomStatus.Open);
        if (roomId == 0) return;
        // Hosts dissolve rarely on a whim (every 4th try), others only on a trigger.
        address caller = asHost && callerSeed % 4 == 0 ? r.host : actors[callerSeed % actors.length];
        if (!rooms.canDissolve(roomId, caller)) return;
        vm.prank(caller);
        rooms.dissolveRoom(roomId);
        ++calls[caller == r.host ? bytes32("dissolve:host") : bytes32("dissolve:anyone")];
    }

    function claimRoomRefund(uint256 roomSeed, uint256 memberSeed) external {
        uint256 n = rooms.roomCount();
        uint256 roomId;
        address m;
        for (uint256 k; k < n && roomId == 0; ++k) {
            uint256 candidate = (roomSeed % n + k) % n + 1;
            ZyloRooms.RoomInfo memory r = rooms.getRoom(candidate);
            if (r.status != ZyloRooms.RoomStatus.Dissolved) continue;
            bool found;
            (m, found) = _memberIn(r, memberSeed, ZyloRooms.MemberState.Joined);
            if (found) roomId = candidate;
        }
        if (roomId == 0) return;
        address coin = rooms.memberToken(roomId, m);
        vm.prank(m);
        ghostRefunded[coin] += rooms.claimRoomRefund(roomId);
        ++calls["claimRoom"];
    }

    // ------------------------------------------------------------ booking actions

    function book(uint256 actorSeed, uint256 eventSeed, uint256 qtySeed) external {
        address a = actors[actorSeed % actors.length];
        uint256 id = eventIds[eventSeed % eventIds.length];
        if (!booking.isOnSale(id)) return;
        ZyloBooking.EventInfo memory e = booking.getEvent(id);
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
        _bookPaying(a, id, e, qty, bytes32("direct"), qtySeed);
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
        if (!booking.isOnSale(id) || booking.availableSeats(id) != 0) return;
        if (booking.heldBy(id, a) >= booking.getEvent(id).perWalletCap) return;
        (ZyloBooking.WaitState s,,) = booking.waitlistStatus(id, a);
        if (s != ZyloBooking.WaitState.None) return;
        vm.prank(a);
        booking.joinWaitlist(id);
        ++calls["waitlist"];
    }

    function handleOffer(uint256 seed, uint8 choice) external {
        uint256 pairs = actors.length * eventIds.length;
        for (uint256 k; k < pairs; ++k) {
            uint256 p = (seed % pairs + k) % pairs;
            address a = actors[p % actors.length];
            uint256 id = eventIds[p / actors.length];
            (ZyloBooking.WaitState s,, uint64 exp) = booking.waitlistStatus(id, a);
            if (s != ZyloBooking.WaitState.Offered) continue;
            if (block.timestamp > exp) {
                booking.expireOffer(id, a);
                ++calls["offer:expire"];
                return;
            }
            ZyloBooking.EventInfo memory e = booking.getEvent(id);
            if (choice % 3 != 0 && booking.isOnSale(id) && booking.heldBy(id, a) < e.perWalletCap) {
                _bookPaying(a, id, e, 1, bytes32("offer"), seed);
                ++calls["offer:book"];
            } else {
                vm.prank(a);
                booking.declineOffer(id);
                ++calls["offer:decline"];
            }
            return;
        }
    }

    function cancel(uint256 eventSeed) external {
        // A counter (not a seed), so the fuzzer cannot cancel everything at once.
        if (++cancelAttempts % 10 != 0) return;
        uint256 id = eventIds[eventSeed % eventIds.length];
        ZyloBooking.EventInfo memory e = booking.getEvent(id);
        if (e.canceled || e.withdrawn != 0) return;
        vm.prank(organizer);
        booking.cancelEvent(id);
        ++calls["cancel"];
    }

    function pause(uint256 eventSeed) external {
        uint256 id = eventIds[eventSeed % eventIds.length];
        bool paused = !booking.getEvent(id).paused;
        if (paused && ++pauseAttempts % 6 != 0) return; // resume at once, pause rarely
        vm.prank(organizer);
        booking.setPaused(id, paused);
        ++calls["pause"];
    }

    function claimRefund(uint256 actorSeed, uint256 ticketSeed) external {
        address a = actors[actorSeed % actors.length];
        (uint256 ticketId, uint256 id) = _activeTicket(a, ticketSeed);
        if (ticketId == 0 || !booking.getEvent(id).canceled) return;
        vm.prank(a);
        booking.claimRefund(ticketId);
        ++calls["refund"];
    }

    function withdraw(uint256 eventSeed) external {
        uint256 id = eventIds[eventSeed % eventIds.length];
        if (booking.withdrawable(id) == 0) return;
        vm.prank(organizer);
        booking.withdrawProceeds(id);
        ++calls["withdraw"];
    }

    function warp(uint256 secondsSeed) external {
        vm.warp(block.timestamp + bound(secondsSeed, 0, 3 hours));
        ++calls["warp"];
    }

    // ------------------------------------------------------------ helpers

    /// @dev The coin a payer uses: the event's own, or a random stablecoin for ANY_USD.
    function _coin(address eventToken, uint256 seed) internal view returns (address) {
        return eventToken == ANY_USD ? address(stablecoins[seed % stablecoins.length]) : eventToken;
    }

    function _fund(address who, address coin, uint256 amount, address spender) internal {
        MockERC20(coin).mint(who, amount);
        vm.prank(who);
        MockERC20(coin).approve(spender, amount);
    }

    function _bookPaying(
        address a,
        uint256 id,
        ZyloBooking.EventInfo memory e,
        uint256 qty,
        bytes32 channel,
        uint256 seed
    ) internal {
        uint256 total = uint256(e.price) * qty;
        address coin = _coin(e.paymentToken, seed);
        if (coin == address(0)) {
            vm.deal(a, a.balance + total);
            vm.prank(a);
            booking.book{value: total}(id, qty, channel);
            return;
        }
        _fund(a, coin, total, address(booking));
        vm.prank(a);
        booking.bookWithToken(id, qty, channel, coin);
    }

    /// @dev First room with `status`, searching from a random one.
    function _findRoom(uint256 seed, ZyloRooms.RoomStatus status)
        internal
        view
        returns (uint256 roomId, ZyloRooms.RoomInfo memory r)
    {
        uint256 n = rooms.roomCount();
        for (uint256 k; k < n; ++k) {
            uint256 candidate = (seed % n + k) % n + 1;
            r = rooms.getRoom(candidate);
            if (r.status == status) return (candidate, r);
        }
    }

    /// @dev An open, unexpired, on-sale room with an invited member under the cap.
    function _findJoinable(uint256 seed, uint256 memberSeed)
        internal
        view
        returns (uint256 roomId, ZyloRooms.RoomInfo memory r, address member)
    {
        uint256 n = rooms.roomCount();
        for (uint256 k; k < n; ++k) {
            uint256 candidate = (seed % n + k) % n + 1;
            r = rooms.getRoom(candidate);
            if (r.status != ZyloRooms.RoomStatus.Open || block.timestamp > r.expiresAt) continue;
            if (!booking.isOnSale(r.eventId)) continue;
            uint16 cap = booking.getEvent(r.eventId).perWalletCap;
            uint256 size = r.members.length;
            for (uint256 j; j < size; ++j) {
                uint256 i = (memberSeed % size + j) % size;
                if (r.states[i] != ZyloRooms.MemberState.Invited) continue;
                if (booking.heldBy(r.eventId, r.members[i]) >= cap) continue;
                return (candidate, r, r.members[i]);
            }
        }
    }

    function _memberIn(ZyloRooms.RoomInfo memory r, uint256 seed, ZyloRooms.MemberState want)
        internal
        pure
        returns (address, bool)
    {
        uint256 n = r.members.length;
        for (uint256 k; k < n; ++k) {
            uint256 i = (seed % n + k) % n;
            if (r.states[i] == want) return (r.members[i], true);
        }
        return (address(0), false);
    }

    function _activeTicket(address a, uint256 seed)
        internal
        view
        returns (uint256 ticketId, uint256 eventId)
    {
        uint256[] memory mine = booking.ticketsOf(a);
        uint256 n = mine.length;
        if (n == 0) return (0, 0);
        for (uint256 k; k < n; ++k) {
            uint256 t = mine[(seed % n + k) % n];
            (ZyloBooking.Ticket memory info,) = booking.getTicket(t);
            if (info.status == ZyloBooking.TicketStatus.Active) return (t, info.eventId);
        }
    }
}

/// @notice Ledger invariants of ZyloRooms + ZyloBooking under random, interleaved usage.
/// forge-config: default.invariant.runs = 64
/// forge-config: default.invariant.depth = 200
/// forge-config: default.invariant.fail-on-revert = true
contract ZyloRoomsInvariantTest is ZyloRoomsBase {
    RoomsHandler internal handler;
    address[] internal actors;
    uint256[] internal events_;

    function setUp() public override {
        super.setUp();
        actors.push(alice);
        actors.push(bob);
        actors.push(carol);
        actors.push(dave);
        actors.push(erin);
        actors.push(frank);
        uint64 t = uint64(block.timestamp);

        // Paid, sales stay open a day past settlement (returns close at 20 h, settles at 24 h).
        ZyloBooking.EventParams memory p = _params();
        p.capacity = 8;
        p.perWalletCap = 2;
        p.salesEnd = t + 48 hours;
        p.returnDeadline = t + 20 hours;
        p.startsAt = t + 48 hours;
        events_.push(_create(p));

        // Free, one per wallet.
        p.price = 0;
        p.capacity = 5;
        p.perWalletCap = 1;
        p.returnFeeBps = 0;
        p.salesEnd = t + 30 hours;
        p.returnDeadline = t + 30 hours;
        p.startsAt = t + 40 hours;
        events_.push(_create(p));

        // Paid and tight: rooms race direct bookings for 4 seats.
        p.price = PRICE;
        p.capacity = 4;
        p.perWalletCap = 2;
        p.returnFeeBps = 1000;
        p.offerWindow = 1 hours;
        p.salesEnd = t + 40 hours;
        p.returnDeadline = t + 40 hours;
        p.startsAt = t + 40 hours;
        events_.push(_create(p));

        events_.push(_createDollarEvent(t));

        MockERC20[] memory coins = new MockERC20[](2);
        coins[0] = usdt;
        coins[1] = usdc;
        handler = new RoomsHandler(booking, rooms, organizer, actors, events_, coins);

        bytes4[] memory selectors = new bytes4[](14);
        selectors[0] = RoomsHandler.openRoom.selector;
        selectors[1] = RoomsHandler.joinRoom.selector;
        selectors[2] = RoomsHandler.leaveRoom.selector;
        selectors[3] = RoomsHandler.dissolveRoom.selector;
        selectors[4] = RoomsHandler.claimRoomRefund.selector;
        selectors[5] = RoomsHandler.book.selector;
        selectors[6] = RoomsHandler.returnTicket.selector;
        selectors[7] = RoomsHandler.joinWaitlist.selector;
        selectors[8] = RoomsHandler.handleOffer.selector;
        selectors[9] = RoomsHandler.cancel.selector;
        selectors[10] = RoomsHandler.pause.selector;
        selectors[11] = RoomsHandler.claimRefund.selector;
        selectors[12] = RoomsHandler.withdraw.selector;
        selectors[13] = RoomsHandler.warp.selector;
        targetSelector(StdInvariant.FuzzSelector({addr: address(handler), selectors: selectors}));
        targetContract(address(handler));
    }

    /// @dev Priced in dollars: rooms where members pay in usdt and usdc race direct bookings.
    function _createDollarEvent(uint64 t) internal returns (uint256) {
        ZyloBooking.EventParams memory p = _params();
        p.paymentToken = ANY_USD;
        p.price = USD_PRICE;
        p.capacity = 7;
        p.perWalletCap = 2;
        p.returnFeeBps = 300;
        p.offerWindow = 30 minutes;
        p.salesEnd = t + 44 hours;
        p.returnDeadline = t + 30 hours;
        p.startsAt = t + 46 hours;
        return _create(p);
    }

    /// @dev Every unit ZyloRooms holds, per coin, is a deposit some member can still get back
    ///      (or that a fill will move to escrow), and nothing else; the ghost ledger agrees.
    function invariant_roomDepositsEqualBalance() public view {
        _assertRoomSolvent();
        address[3] memory coins = [NATIVE, address(usdt), address(usdc)];
        for (uint256 c; c < coins.length; ++c) {
            address coin = coins[c];
            uint256 bal = coin == NATIVE ? address(rooms).balance : MockERC20(coin).balanceOf(address(rooms));
            assertEq(
                bal,
                handler.ghostDeposited(coin) - handler.ghostRefunded(coin) - handler.ghostFilled(coin),
                "ghost ledger"
            );
        }
    }

    /// @dev Booking escrow stays exactly backed, per coin, after fills moved room deposits
    ///      into it: sum over events of escrowOf == totalReserved == balance.
    function invariant_bookingEscrowBacked() public view {
        address[3] memory coins = [NATIVE, address(usdt), address(usdc)];
        for (uint256 c; c < coins.length; ++c) {
            address coin = coins[c];
            uint256 escrow;
            for (uint256 i; i < events_.length; ++i) {
                escrow += booking.escrowOf(events_[i], coin);
            }
            uint256 bal =
                coin == NATIVE ? address(booking).balance : MockERC20(coin).balanceOf(address(booking));
            assertEq(escrow, booking.totalReserved(coin), "escrow == reserved");
            assertEq(bal, booking.totalReserved(coin), "reserved == balance");
        }
        for (uint256 i; i < events_.length; ++i) {
            _assertEventBooks(events_[i]);
        }
    }

    /// @dev Seats and caps: held seats match open rooms, nothing is oversold, and each
    ///      wallet's `heldBy` is its live tickets plus its paid seats in open rooms (<= cap).
    function invariant_seatsAndCaps() public view {
        uint256 n = rooms.roomCount();
        for (uint256 i; i < events_.length; ++i) {
            uint256 id = events_[i];
            ZyloBooking.EventInfo memory e = _info(id);
            uint256 openSeats;
            uint256 pendingPaid;
            uint256[] memory pendingOf = new uint256[](actors.length);
            for (uint256 r_ = 1; r_ <= n; ++r_) {
                ZyloRooms.RoomInfo memory r = rooms.getRoom(r_);
                if (r.eventId != id || r.status != ZyloRooms.RoomStatus.Open) continue;
                openSeats += r.size;
                for (uint256 m; m < r.members.length; ++m) {
                    if (r.states[m] != ZyloRooms.MemberState.Joined) continue;
                    ++pendingPaid;
                    for (uint256 a; a < actors.length; ++a) {
                        if (actors[a] == r.members[m]) ++pendingOf[a];
                    }
                }
            }
            assertEq(booking.roomHeldSeats(id), openSeats, "held seats == open rooms' sizes");
            assertEq(uint256(e.active) + e.redeemed, e.held, "active + redeemed == held");
            assertLe(uint256(e.held) + e.reservedOffers + openSeats, e.capacity, "never oversold");

            uint256 sumHeld;
            for (uint256 a; a < actors.length; ++a) {
                uint256 h = booking.heldBy(id, actors[a]);
                assertLe(h, e.perWalletCap, "cap across channels and rooms");
                assertEq(h, _liveTickets(actors[a], id) + pendingOf[a], "heldBy == tickets + paid room seats");
                sumHeld += h;
            }
            assertEq(sumHeld, uint256(e.held) + pendingPaid, "sum heldBy == held + pending room seats");
        }
    }

    /// @dev Room records are internally consistent, and a filled room's tickets went to its
    ///      members in order, with consecutive ids, on its channel's event.
    function invariant_roomRecords() public view {
        uint256 n = rooms.roomCount();
        for (uint256 r_ = 1; r_ <= n; ++r_) {
            ZyloRooms.RoomInfo memory r = rooms.getRoom(r_);
            assertEq(r.members.length, r.size);
            assertEq(r.states.length, r.size);
            assertEq(r.tokens.length, r.size);
            assertEq(r.paymentToken, _info(r.eventId).paymentToken, "room records the event's coin");
            assertEq(r.members[0], r.host);
            assertTrue(r.states[0] != ZyloRooms.MemberState.Invited, "host always paid");
            assertLe(r.expiresAt, _info(r.eventId).salesEnd);
            uint256 paid;
            for (uint256 m; m < r.size; ++m) {
                if (r.states[m] == ZyloRooms.MemberState.Joined) {
                    ++paid;
                    assertTrue(
                        booking.acceptsPaymentToken(r.eventId, r.tokens[m]), "paid in an accepted coin"
                    );
                } else if (r.states[m] != ZyloRooms.MemberState.Refunded) {
                    assertEq(r.tokens[m], NATIVE, "no coin recorded for unpaid members");
                }
                assertTrue(r.states[m] != ZyloRooms.MemberState.None);
            }
            bool open = r.status == ZyloRooms.RoomStatus.Open;
            assertEq(rooms.openRoomOf(r.eventId, r.host) == r_, open, "openRoomOf tracks the open room");
            if (open) assertEq(paid, r.joined, "joined == paid members");
            if (r.status == ZyloRooms.RoomStatus.Filled) {
                assertEq(paid, r.size);
                assertGt(r.firstTicketId, 0);
                for (uint256 m; m < r.size; ++m) {
                    (ZyloBooking.Ticket memory t,) = booking.getTicket(r.firstTicketId + m);
                    assertEq(t.buyer, r.members[m], "member order, consecutive ids");
                    assertEq(t.eventId, r.eventId);
                    assertEq(
                        booking.ticketPaymentToken(r.firstTicketId + m),
                        r.tokens[m],
                        "ticket in member's coin"
                    );
                }
            } else {
                assertEq(r.firstTicketId, 0);
            }
        }
    }

    function _liveTickets(address a, uint256 id) internal view returns (uint256 live) {
        uint256[] memory mine = booking.ticketsOf(a);
        for (uint256 k; k < mine.length; ++k) {
            (ZyloBooking.Ticket memory t,) = booking.getTicket(mine[k]);
            if (
                t.eventId == id
                    && (t.status == ZyloBooking.TicketStatus.Active
                        || t.status == ZyloBooking.TicketStatus.Redeemed)
            ) ++live;
        }
    }

    function afterInvariant() external {
        string[19] memory names = [
            "open",
            "join",
            "join:fill",
            "join:fill:usd",
            "leave",
            "dissolve:host",
            "dissolve:anyone",
            "claimRoom",
            "book",
            "return",
            "waitlist",
            "offer:book",
            "offer:decline",
            "offer:expire",
            "cancel",
            "pause",
            "refund",
            "withdraw",
            "warp"
        ];
        for (uint256 i; i < names.length; ++i) {
            emit log_named_uint(names[i], handler.calls(bytes32(bytes(names[i]))));
        }
    }
}
