// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {ZyloRoomsBase} from "./ZyloRoomsBase.t.sol";
import {ZyloBooking} from "../../src/booking/ZyloBooking.sol";
import {ZyloRooms} from "../../src/booking/ZyloRooms.sol";

/// @dev Drives rooms and direct bookings against each other on the same events: open, join,
///      leave, dissolve (every trigger), claim, book (offers included), return, waitlist,
///      cancel, refund, withdraw, time passing. Each action is attempted only when it is
///      legitimate, and the suite fails on any revert.
contract RoomsHandler is Test {
    ZyloBooking internal immutable booking;
    ZyloRooms internal immutable rooms;
    address internal immutable organizer;

    address[] internal actors;
    uint256[] internal eventIds;
    uint256 internal cancelAttempts;
    uint256 internal pauseAttempts;

    // Ghost ledger of BNB flowing through ZyloRooms.
    uint256 public ghostDeposited;
    uint256 public ghostRefunded;
    uint256 public ghostFilled;

    mapping(bytes32 action => uint256 count) public calls;

    constructor(
        ZyloBooking booking_,
        ZyloRooms rooms_,
        address organizer_,
        address[] memory actors_,
        uint256[] memory eventIds_
    ) {
        booking = booking_;
        rooms = rooms_;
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

        vm.deal(host, host.balance + e.price);
        vm.prank(host);
        rooms.openRoom{value: e.price}(id, friends, expiresAt, bytes32(uint256(size)));
        ghostDeposited += e.price;
        ++calls["open"];
    }

    function joinRoom(uint256 roomSeed, uint256 memberSeed) external {
        (uint256 roomId, ZyloRooms.RoomInfo memory r, address m) = _findJoinable(roomSeed, memberSeed);
        if (roomId == 0) return;

        vm.deal(m, m.balance + r.pricePerSeat);
        vm.prank(m);
        rooms.joinRoom{value: r.pricePerSeat}(roomId);
        ghostDeposited += r.pricePerSeat;
        if (r.joined + 1 == r.size) {
            ghostFilled += r.pricePerSeat * r.size;
            ++calls["join:fill"];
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
        vm.prank(m);
        ghostRefunded += rooms.leaveRoom(roomId);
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
        vm.prank(m);
        ghostRefunded += rooms.claimRoomRefund(roomId);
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
        uint256 total = uint256(e.price) * qty;
        vm.deal(a, a.balance + total);
        vm.prank(a);
        booking.book{value: total}(id, qty, bytes32("direct"));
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
                vm.deal(a, a.balance + e.price);
                vm.prank(a);
                booking.book{value: e.price}(id, 1, bytes32("offer"));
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

        handler = new RoomsHandler(booking, rooms, organizer, actors, events_);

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

    /// @dev Every wei ZyloRooms holds is a deposit some member can still get back (or that a
    ///      fill will move to escrow), and nothing else; the ghost ledger agrees.
    function invariant_roomDepositsEqualBalance() public view {
        _assertRoomSolvent();
        assertEq(
            address(rooms).balance,
            handler.ghostDeposited() - handler.ghostRefunded() - handler.ghostFilled(),
            "ghost ledger"
        );
    }

    /// @dev Booking escrow stays exactly backed after fills moved room deposits into it.
    function invariant_bookingEscrowBacked() public view {
        uint256 escrow;
        for (uint256 i; i < events_.length; ++i) {
            escrow += _info(events_[i]).escrow;
        }
        assertEq(escrow, booking.totalReserved(NATIVE), "escrow == reserved");
        assertEq(address(booking).balance, booking.totalReserved(NATIVE), "reserved == balance");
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
            assertEq(r.members[0], r.host);
            assertTrue(r.states[0] != ZyloRooms.MemberState.Invited, "host always paid");
            assertLe(r.expiresAt, _info(r.eventId).salesEnd);
            uint256 paid;
            for (uint256 m; m < r.size; ++m) {
                if (r.states[m] == ZyloRooms.MemberState.Joined) ++paid;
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
        string[18] memory names = [
            "open",
            "join",
            "join:fill",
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
