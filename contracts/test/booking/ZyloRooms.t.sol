// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ZyloRoomsBase, ReentrantMember} from "./ZyloRoomsBase.t.sol";
import {ZyloBooking} from "../../src/booking/ZyloBooking.sol";
import {ZyloRooms} from "../../src/booking/ZyloRooms.sol";
import {AgentIdGated} from "../../src/core/AgentIdGated.sol";
import {TokenPayments} from "../../src/core/TokenPayments.sol";

/// @notice Friends' rooms: all members get a ticket at once, or everyone gets their money back.
contract ZyloRoomsTest is ZyloRoomsBase {
    uint256 internal id;

    function setUp() public override {
        super.setUp();
        id = _createEvent(); // 10 seats, 2 per wallet, 0.01 BNB
    }

    // ------------------------------------------------------------ wiring

    function test_wiring() public {
        assertEq(address(rooms.BOOKING()), address(booking));
        assertEq(booking.ROOMS(), address(rooms));
        assertEq(rooms.roomCount(), 0);

        // A ZyloRooms that ZyloBooking does not trust cannot be deployed.
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.WrongBooking.selector, address(booking)));
        new ZyloRooms(address(booking));
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.WrongBooking.selector, stranger));
        new ZyloRooms(stranger);
    }

    function test_hooksOnlyForRooms() public {
        vm.startPrank(stranger);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotRooms.selector, stranger));
        booking.roomHold(id, stranger, 2);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotRooms.selector, stranger));
        booking.roomRelease(id, _list(alice), 0);
        vm.deal(stranger, 1 ether);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotRooms.selector, stranger));
        booking.roomFill{value: PRICE}(id, _list(stranger), _list(NATIVE), SITE_A);
        vm.stopPrank();

        // A booking deployed with rooms disabled accepts no hooks at all.
        ZyloBooking plain =
            new ZyloBooking(address(registry), address(ops), address(0), new address[](0), new address[](0));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotRooms.selector, alice));
        plain.roomHold(1, alice, 2);
    }

    // ------------------------------------------------------------ open

    function test_openHoldsSeatsAndCountsHostCap() public {
        uint64 expectedExpiry = uint64(block.timestamp + 24 hours);
        vm.expectEmit(address(rooms));
        emit ZyloRooms.RoomOpened(1, id, alice, 3, expectedExpiry, ROOM_CHANNEL);
        vm.expectEmit(address(rooms));
        emit ZyloRooms.RoomInvited(1, bob);
        vm.expectEmit(address(rooms));
        emit ZyloRooms.RoomInvited(1, carol);
        uint256 roomId = _open(alice, id, _list(bob, carol));
        assertEq(roomId, 1);
        assertEq(rooms.roomCount(), 1);

        ZyloRooms.RoomInfo memory r = rooms.getRoom(roomId);
        assertEq(r.eventId, id);
        assertEq(r.host, alice);
        assertEq(r.expiresAt, expectedExpiry);
        assertEq(r.size, 3);
        assertEq(r.joined, 1);
        assertEq(uint8(r.status), uint8(ZyloRooms.RoomStatus.Open));
        assertEq(r.channel, ROOM_CHANNEL);
        assertEq(r.firstTicketId, 0);
        assertEq(r.pricePerSeat, PRICE);
        assertEq(r.members.length, 3);
        assertEq(r.members[0], alice);
        assertEq(r.members[1], bob);
        assertEq(r.members[2], carol);
        assertEq(uint8(r.states[0]), uint8(ZyloRooms.MemberState.Joined));
        assertEq(uint8(r.states[1]), uint8(ZyloRooms.MemberState.Invited));
        assertEq(uint8(r.states[2]), uint8(ZyloRooms.MemberState.Invited));

        assertEq(booking.roomHeldSeats(id), 3);
        assertEq(booking.availableSeats(id), 7, "held seats are not for sale");
        assertEq(booking.heldBy(id, alice), 1, "host's pending seat counts");
        assertEq(booking.remainingAllowance(id, alice), 1);
        assertEq(booking.heldBy(id, bob), 0, "invited is not paid");
        assertEq(address(rooms).balance, PRICE);
        assertEq(address(booking).balance, 0, "deposits stay in ZyloRooms until fill");
        assertEq(rooms.openRoomOf(id, alice), roomId);
        assertEq(rooms.roomsOf(alice)[0], roomId);
        assertEq(rooms.roomsOf(bob)[0], roomId);
        assertEq(rooms.roomsOf(carol)[0], roomId);
        assertEq(rooms.roomsOf(dave).length, 0);
        assertEq(uint8(rooms.memberState(roomId, alice)), uint8(ZyloRooms.MemberState.Joined));
        assertEq(uint8(rooms.memberState(roomId, carol)), uint8(ZyloRooms.MemberState.Invited));
        assertEq(uint8(rooms.memberState(roomId, dave)), uint8(ZyloRooms.MemberState.None));
        _assertEventBooks(id);
        _assertRoomSolvent();
    }

    function test_openValidatesFriendsAndSize() public {
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.InvalidRoomSize.selector, 1));
        rooms.openRoom{value: PRICE}(id, new address[](0), 0, ROOM_CHANNEL);

        address[] memory six = new address[](6);
        for (uint256 i; i < 6; ++i) {
            six[i] = makeAddr(string.concat("f", vm.toString(i)));
        }
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.InvalidRoomSize.selector, 7));
        rooms.openRoom{value: PRICE}(id, six, 0, ROOM_CHANNEL);

        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.InvalidFriend.selector, address(0)));
        rooms.openRoom{value: PRICE}(id, _list(bob, address(0)), 0, ROOM_CHANNEL);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.InvalidFriend.selector, alice));
        rooms.openRoom{value: PRICE}(id, _list(alice), 0, ROOM_CHANNEL);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.InvalidFriend.selector, bob));
        rooms.openRoom{value: PRICE}(id, _list(bob, carol, bob), 0, ROOM_CHANNEL);

        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.IncorrectDeposit.selector, PRICE, 0));
        rooms.openRoom(id, _list(bob), 0, ROOM_CHANNEL);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.IncorrectDeposit.selector, PRICE, PRICE + 1));
        rooms.openRoom{value: PRICE + 1}(id, _list(bob), 0, ROOM_CHANNEL);

        // The largest room: host + 5.
        address[] memory five = new address[](5);
        for (uint256 i; i < 5; ++i) {
            five[i] = six[i];
        }
        uint256 big = rooms.openRoom{value: PRICE}(id, five, 0, ROOM_CHANNEL);
        assertEq(rooms.getRoom(big).size, 6);

        // One open room per host per event.
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.HostHasOpenRoom.selector, id, big));
        rooms.openRoom{value: PRICE}(id, _list(bob), 0, ROOM_CHANNEL);
        vm.stopPrank();

        // Another event is fine; so is a new room once the first one is closed.
        uint256 other = _createEvent();
        _open(alice, other, _list(bob));
        _dissolve(alice, big);
        assertEq(rooms.openRoomOf(id, alice), 0);
        uint256 again = _open(alice, id, _list(bob));
        assertEq(rooms.openRoomOf(id, alice), again);
    }

    function test_openExpiryRules() public {
        uint64 nowTs = uint64(block.timestamp);
        uint64 maxExpiry = nowTs + 24 hours;
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.InvalidExpiry.selector, nowTs, maxExpiry));
        rooms.openRoom{value: PRICE}(id, _list(bob), nowTs, ROOM_CHANNEL);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.InvalidExpiry.selector, maxExpiry + 1, maxExpiry));
        rooms.openRoom{value: PRICE}(id, _list(bob), maxExpiry + 1, ROOM_CHANNEL);
        uint256 r1 = rooms.openRoom{value: PRICE}(id, _list(bob), maxExpiry, ROOM_CHANNEL);
        assertEq(rooms.getRoom(r1).expiresAt, maxExpiry);
        vm.stopPrank();
        _open(bob, id, _list(alice), nowTs + 1); // the shortest

        // Sales ending sooner cap the expiry (and the default).
        ZyloBooking.EventParams memory p = _params();
        p.salesEnd = nowTs + 5 hours;
        uint256 soon = _create(p);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloRooms.InvalidExpiry.selector, nowTs + 6 hours, nowTs + 5 hours)
        );
        rooms.openRoom{value: PRICE}(soon, _list(bob), nowTs + 6 hours, ROOM_CHANNEL);
        uint256 r2 = _open(alice, soon, _list(bob));
        assertEq(rooms.getRoom(r2).expiresAt, nowTs + 5 hours);
    }

    function test_openNeedsTheEventOnSaleAndAnEligibleHost() public {
        // Not an Agent ID holder.
        vm.deal(mallory, 1 ether);
        vm.prank(mallory);
        vm.expectRevert(abi.encodeWithSelector(AgentIdGated.NotAgentIdHolder.selector, mallory));
        rooms.openRoom{value: PRICE}(id, _list(bob), 0, ROOM_CHANNEL);

        // A token-priced event's room takes its token, never BNB; a dollar-priced event's room
        // needs a coin picked (openRoomWithToken). Both are covered in ZyloRoomsStablecoins.
        uint256 usdEvent = _createUsd(10, 2);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.UnexpectedNativeValue.selector, 25e18));
        rooms.openRoom{value: 25e18}(usdEvent, _list(bob), 0, ROOM_CHANNEL);
        uint256 dollarEvent = _createAnyUsd(10, 2);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.PaymentTokenRequired.selector, dollarEvent));
        rooms.openRoom(dollarEvent, _list(bob), 0, ROOM_CHANNEL);

        // Not enough seats for the whole room.
        uint256 small = _createEvent(3, 2);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.SoldOut.selector, small, 3, 4));
        rooms.openRoom{value: PRICE}(small, _list(bob, carol, dave), 0, ROOM_CHANNEL);

        // Host already at the cap.
        _book(alice, id, 2);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.WalletCapExceeded.selector, id, 2, 1, 2));
        rooms.openRoom{value: PRICE}(id, _list(bob), 0, ROOM_CHANNEL);

        // Paused, canceled, revoked organizer, outside the sales window, unknown event.
        vm.prank(organizer);
        booking.setPaused(id, true);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.EventIsPaused.selector, id));
        rooms.openRoom{value: PRICE}(id, _list(carol), 0, ROOM_CHANNEL);

        _cancel(small);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.EventIsCanceled.selector, small));
        rooms.openRoom{value: PRICE}(small, _list(carol), 0, ROOM_CHANNEL);

        uint256 later = _createEvent();
        vm.prank(admin);
        ops.revokeOperator(organizer, bytes32(0));
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotApprovedOrganizer.selector, organizer));
        rooms.openRoom{value: PRICE}(later, _list(carol), 0, ROOM_CHANNEL);
        vm.prank(admin);
        ops.approveOperator(organizer, bytes32("back"));

        vm.warp(_info(later).salesEnd + 1);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.SalesClosed.selector, later));
        rooms.openRoom{value: PRICE}(later, _list(carol), 0, ROOM_CHANNEL);

        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.UnknownEvent.selector, 99));
        rooms.openRoom{value: PRICE}(99, _list(carol), 0, ROOM_CHANNEL);
    }

    // ------------------------------------------------------------ join and fill

    function test_fillMintsToEveryMemberWithConsecutiveIds() public {
        _book(erin, id, 1); // ticket 1: room tickets will not start at 1
        uint256 roomId = _open(alice, id, _list(bob, carol, dave));

        vm.expectEmit(address(rooms));
        emit ZyloRooms.RoomJoined(roomId, bob, 2, 4);
        _joinRoom(bob, roomId);
        _joinRoom(carol, roomId);
        assertEq(booking.heldBy(id, bob), 1);
        assertEq(booking.heldBy(id, carol), 1);
        assertEq(address(rooms).balance, 3 * PRICE);
        assertEq(rooms.getRoom(roomId).joined, 3);

        ZyloBooking.EventInfo memory before = _info(id);
        uint256 first = booking.nextTicketId();
        assertEq(first, 2);
        address[4] memory members = [alice, bob, carol, dave];
        vm.expectEmit(address(rooms));
        emit ZyloRooms.RoomJoined(roomId, dave, 4, 4);
        for (uint256 i; i < 4; ++i) {
            vm.expectEmit(address(booking));
            emit ZyloBooking.TicketsBooked(id, members[i], ROOM_CHANNEL, first + i, 1, PRICE, false, NATIVE);
        }
        vm.expectEmit(address(rooms));
        emit ZyloRooms.RoomFilled(roomId, id, first, 4);
        _joinRoom(dave, roomId);

        for (uint256 i; i < 4; ++i) {
            assertEq(booking.ownerOf(first + i), members[i], "member order, consecutive ids");
            (ZyloBooking.Ticket memory t,) = booking.getTicket(first + i);
            assertEq(t.eventId, id);
            assertEq(t.buyer, members[i]);
            assertEq(uint8(t.status), uint8(ZyloBooking.TicketStatus.Active));
            assertEq(booking.heldBy(id, members[i]), 1, "pending seat became the ticket");
            assertEq(booking.bookedBy(id, members[i]), 1);
            assertTrue(booking.locked(first + i));
        }
        ZyloRooms.RoomInfo memory r = rooms.getRoom(roomId);
        assertEq(uint8(r.status), uint8(ZyloRooms.RoomStatus.Filled));
        assertEq(r.firstTicketId, first);
        assertEq(rooms.openRoomOf(id, alice), 0);

        ZyloBooking.EventInfo memory e = _info(id);
        assertEq(e.held, before.held + 4);
        assertEq(e.active, before.active + 4);
        assertEq(e.totalBooked, before.totalBooked + 4);
        assertEq(e.escrow, before.escrow + 4 * PRICE, "deposits moved into the event escrow");
        assertEq(booking.roomHeldSeats(id), 0);
        assertEq(booking.availableSeats(id), 5);
        assertEq(booking.channelBookings(id, ROOM_CHANNEL), 4);
        assertEq(booking.totalReserved(NATIVE), 5 * PRICE);
        assertEq(address(booking).balance, 5 * PRICE);
        assertEq(address(rooms).balance, 0);
        _assertEventBooks(id);
        _assertRoomSolvent();

        // Room tickets are ordinary tickets: returnable under the event's policy.
        uint256 refund = _return(bob, first + 1);
        assertEq(refund, PRICE - (PRICE * FEE_BPS) / 10_000);
    }

    function test_freeEventRoom() public {
        uint256 free = _createFree(10, 1);
        uint256 roomId = _open(alice, free, _list(bob));
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.IncorrectDeposit.selector, 0, 1));
        rooms.joinRoom{value: 1}(roomId);
        _joinRoom(bob, roomId);
        assertEq(booking.ownerOf(1), alice);
        assertEq(booking.ownerOf(2), bob);
        assertEq(_info(free).escrow, 0);
        assertEq(address(rooms).balance, 0);

        // Leave, dissolve and refunds of a free room move no money but still work.
        uint256 r3 = _open(erin, free, _list(frank, mallory));
        _joinRoom(frank, r3);
        assertEq(_leaveRoom(frank, r3), 0);
        _dissolve(erin, r3);
        assertEq(_claimRoom(erin, r3), 0);
        assertEq(uint8(rooms.memberState(r3, erin)), uint8(ZyloRooms.MemberState.Refunded));
        assertEq(booking.heldBy(free, frank), 0);
        assertEq(booking.roomHeldSeats(free), 0);
    }

    function test_joinRejections() public {
        uint256 roomId = _open(alice, id, _list(bob, mallory, carol));
        vm.deal(mallory, 1 ether);

        // Uninvited wallet.
        vm.prank(dave);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.NotInvited.selector, roomId, dave));
        rooms.joinRoom{value: PRICE}(roomId);
        // The host has already paid.
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.AlreadyJoined.selector, roomId, alice));
        rooms.joinRoom{value: PRICE}(roomId);
        // Wrong amount.
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.IncorrectDeposit.selector, PRICE, PRICE - 1));
        rooms.joinRoom{value: PRICE - 1}(roomId);
        // Invited but no Agent ID.
        vm.prank(mallory);
        vm.expectRevert(abi.encodeWithSelector(AgentIdGated.NotAgentIdHolder.selector, mallory));
        rooms.joinRoom{value: PRICE}(roomId);

        _joinRoom(bob, roomId);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.AlreadyJoined.selector, roomId, bob));
        rooms.joinRoom{value: PRICE}(roomId);

        // Unknown room.
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.RoomNotOpen.selector, 99));
        rooms.joinRoom{value: PRICE}(99);

        // Paused event: joins stop.
        vm.prank(organizer);
        booking.setPaused(id, true);
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.EventIsPaused.selector, id));
        rooms.joinRoom{value: PRICE}(roomId);
        vm.prank(organizer);
        booking.setPaused(id, false);

        // Expired: joinable through expiresAt, not after.
        uint64 expiresAt = rooms.getRoom(roomId).expiresAt;
        vm.warp(expiresAt + 1);
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.RoomExpired.selector, roomId, expiresAt));
        rooms.joinRoom{value: PRICE}(roomId);
        vm.warp(expiresAt);
        _joinRoom(carol, roomId);

        // Dissolved room.
        _dissolve(alice, roomId);
        vm.prank(dave);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.RoomNotOpen.selector, roomId));
        rooms.joinRoom{value: PRICE}(roomId);
        _assertRoomSolvent();
    }

    function test_joinAfterFillRejected() public {
        uint256 roomId = _open(alice, id, _list(bob));
        _joinRoom(bob, roomId);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.RoomNotOpen.selector, roomId));
        rooms.joinRoom{value: PRICE}(roomId);
    }

    /// @dev A pending room seat counts against the cap everywhere: direct bookings on any
    ///      channel, other rooms and the waitlist.
    function test_capCountsPendingRoomSeatsAcrossChannels() public {
        uint256 roomA = _open(alice, id, _list(bob, carol));
        uint256 roomB = _open(dave, id, _list(bob));
        _joinRoom(bob, roomA);
        assertEq(booking.heldBy(id, bob), 1);
        assertEq(booking.remainingAllowance(id, bob), 1);

        // Booking the full cap elsewhere is impossible.
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.WalletCapExceeded.selector, id, 1, 2, 2));
        booking.book{value: 2 * PRICE}(id, 2, SITE_B);
        _bookVia(bob, id, 1, ASSISTANT);
        assertEq(booking.heldBy(id, bob), 2);
        assertEq(booking.remainingAllowance(id, bob), 0);

        // ...and so is joining a second room.
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.WalletCapExceeded.selector, id, 2, 1, 2));
        rooms.joinRoom{value: PRICE}(roomB);

        // Leaving the first room frees the cap for the second.
        _leaveRoom(bob, roomA);
        assertEq(booking.heldBy(id, bob), 1);
        _joinRoom(bob, roomB); // fills roomB (dave + bob)
        assertEq(booking.heldBy(id, bob), 2);
        assertEq(booking.balanceOf(bob), 2);

        // A friend at the cap through direct bookings cannot join.
        _book(carol, id, 2);
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.WalletCapExceeded.selector, id, 2, 1, 2));
        rooms.joinRoom{value: PRICE}(roomA);
    }

    function test_pendingRoomSeatBlocksWaitlistAtCap() public {
        uint256 tiny = _createEvent(4, 1);
        uint256 roomId = _open(alice, tiny, _list(bob));
        _book(carol, tiny, 1);
        _book(dave, tiny, 1);
        assertEq(booking.availableSeats(tiny), 0, "room-held seats count as taken");
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.WalletCapExceeded.selector, tiny, 1, 1, 1));
        booking.joinWaitlist(tiny);
        _join(erin, tiny);
        assertEq(rooms.getRoom(roomId).joined, 1);
    }

    // ------------------------------------------------------------ leave

    function test_leaveRefundsAtOnceAndReleasesCap() public {
        uint256 roomId = _open(alice, id, _list(bob, carol));
        _joinRoom(bob, roomId);
        uint256 before = bob.balance;

        vm.expectEmit(address(rooms));
        emit ZyloRooms.RoomLeft(roomId, bob, PRICE);
        assertEq(_leaveRoom(bob, roomId), PRICE);
        assertEq(bob.balance, before + PRICE);
        assertEq(booking.heldBy(id, bob), 0);
        assertEq(uint8(rooms.memberState(roomId, bob)), uint8(ZyloRooms.MemberState.Invited));
        assertEq(rooms.getRoom(roomId).joined, 1);
        assertEq(booking.roomHeldSeats(id), 3, "the room keeps its seats");
        _assertRoomSolvent();

        // May rejoin while open; leaving still works after expiry (the room is open until
        // someone dissolves it).
        _joinRoom(bob, roomId);
        vm.warp(rooms.getRoom(roomId).expiresAt + 1);
        _leaveRoom(bob, roomId);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.HostCannotLeave.selector, roomId));
        rooms.leaveRoom(roomId);
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.NotJoined.selector, roomId, carol));
        rooms.leaveRoom(roomId);
        vm.prank(dave);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.NotInvited.selector, roomId, dave));
        rooms.leaveRoom(roomId);
        _assertRoomSolvent();
    }

    function test_noLeaveAfterFill() public {
        uint256 roomId = _open(alice, id, _list(bob));
        _joinRoom(bob, roomId);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.RoomNotOpen.selector, roomId));
        rooms.leaveRoom(roomId);
    }

    // ------------------------------------------------------------ dissolve and refunds

    function test_hostDissolvesAnyTimeAndMembersPullRefunds() public {
        uint256 roomId = _open(alice, id, _list(bob, carol));
        _joinRoom(bob, roomId);
        assertTrue(rooms.canDissolve(roomId, alice));
        assertFalse(rooms.canDissolve(roomId, bob));

        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.RoomNotDissolved.selector, roomId));
        rooms.claimRoomRefund(roomId);

        vm.expectEmit(address(rooms));
        emit ZyloRooms.RoomDissolved(roomId, alice);
        vm.expectEmit(address(booking));
        emit ZyloBooking.SeatReleased(id);
        _dissolve(alice, roomId);

        assertEq(uint8(rooms.getRoom(roomId).status), uint8(ZyloRooms.RoomStatus.Dissolved));
        assertEq(booking.roomHeldSeats(id), 0);
        assertEq(booking.availableSeats(id), 10);
        assertEq(booking.heldBy(id, alice), 0, "caps released at dissolve");
        assertEq(booking.heldBy(id, bob), 0);
        assertEq(rooms.openRoomOf(id, alice), 0);
        assertFalse(rooms.canDissolve(roomId, alice));
        _assertRoomSolvent();

        uint256 aliceBefore = alice.balance;
        vm.expectEmit(address(rooms));
        emit ZyloRooms.RoomRefunded(roomId, alice, PRICE);
        assertEq(_claimRoom(alice, roomId), PRICE);
        assertEq(alice.balance, aliceBefore + PRICE);
        _claimRoom(bob, roomId);
        assertEq(address(rooms).balance, 0);

        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.NotJoined.selector, roomId, bob));
        rooms.claimRoomRefund(roomId);
        vm.prank(carol); // never paid
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.NotJoined.selector, roomId, carol));
        rooms.claimRoomRefund(roomId);
        vm.prank(dave);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.NotInvited.selector, roomId, dave));
        rooms.claimRoomRefund(roomId);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.RoomNotOpen.selector, roomId));
        rooms.dissolveRoom(roomId);
        _assertRoomSolvent();
    }

    function test_noOneDissolvesALiveRoomButTheHost() public {
        uint256 roomId = _open(alice, id, _list(bob));
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.CannotDissolve.selector, roomId, bob));
        rooms.dissolveRoom(roomId);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.CannotDissolve.selector, roomId, stranger));
        rooms.dissolveRoom(roomId);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.RoomNotOpen.selector, 99));
        rooms.dissolveRoom(99);
        assertFalse(rooms.canDissolve(99, stranger));

        // Filled rooms cannot be dissolved by anyone.
        _joinRoom(bob, roomId);
        assertFalse(rooms.canDissolve(roomId, alice));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.RoomNotOpen.selector, roomId));
        rooms.dissolveRoom(roomId);
    }

    function _assertAnyoneDissolves(uint256 roomId) internal {
        assertTrue(rooms.canDissolve(roomId, stranger));
        _dissolve(stranger, roomId);
        _claimRoom(rooms.getRoom(roomId).host, roomId);
        _claimRoom(bob, roomId);
        _assertRoomSolvent();
    }

    function test_anyoneDissolvesOnceExpired() public {
        uint256 roomId = _open(alice, id, _list(bob, carol));
        _joinRoom(bob, roomId);
        vm.warp(rooms.getRoom(roomId).expiresAt);
        assertFalse(rooms.canDissolve(roomId, stranger));
        vm.warp(rooms.getRoom(roomId).expiresAt + 1);
        _assertAnyoneDissolves(roomId);
    }

    function test_anyoneDissolvesOnceCanceled() public {
        uint256 roomId = _open(alice, id, _list(bob, carol));
        _joinRoom(bob, roomId);
        _cancel(id);
        _assertAnyoneDissolves(roomId);
        assertEq(booking.availableSeats(id), 0, "canceled events stay closed");
    }

    function test_anyoneDissolvesWhilePaused() public {
        uint256 roomId = _open(alice, id, _list(bob, carol));
        _joinRoom(bob, roomId);
        vm.prank(organizer);
        booking.setPaused(id, true);
        _assertAnyoneDissolves(roomId);
    }

    function test_anyoneDissolvesOnceSalesClose() public {
        ZyloBooking.EventParams memory p = _params();
        p.salesEnd = uint64(block.timestamp + 2 hours);
        uint256 soon = _create(p);
        uint256 roomId = _open(alice, soon, _list(bob, carol));
        _joinRoom(bob, roomId);
        vm.warp(p.salesEnd + 1);
        _assertAnyoneDissolves(roomId);
    }

    function test_anyoneDissolvesOnceOrganizerRevoked() public {
        uint256 roomId = _open(alice, id, _list(bob, carol));
        _joinRoom(bob, roomId);
        vm.prank(admin);
        ops.revokeOperator(organizer, bytes32(0));
        // The last join now fails, so the room can never fill.
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotApprovedOrganizer.selector, organizer));
        rooms.joinRoom{value: PRICE}(roomId);
        _assertAnyoneDissolves(roomId);
    }

    /// @dev Seats freed by a dissolve go through the waitlist exactly like returned tickets.
    function test_dissolvedSeatsGoToTheWaitlist() public {
        uint256 small = _createEvent(4, 2);
        uint256 roomId = _open(alice, small, _list(bob, carol));
        _book(dave, small, 1);
        assertEq(booking.availableSeats(small), 0);
        _join(erin, small);
        _join(frank, small);

        uint64 offerExpiry = uint64(block.timestamp) + booking.DEFAULT_OFFER_WINDOW();
        vm.expectEmit(address(booking));
        emit ZyloBooking.SeatOffered(small, erin, offerExpiry);
        vm.expectEmit(address(booking));
        emit ZyloBooking.SeatOffered(small, frank, offerExpiry);
        vm.expectEmit(address(booking));
        emit ZyloBooking.SeatReleased(small);
        _dissolve(alice, roomId);

        ZyloBooking.EventInfo memory e = _info(small);
        assertEq(e.reservedOffers, 2);
        assertEq(booking.availableSeats(small), 1, "the third seat is open to everyone");
        _book(erin, small, 1); // via her offer
        _book(alice, small, 1); // the released seat
        _assertEventBooks(small);
    }

    // ------------------------------------------------------------ races and reentrancy

    /// @dev Direct bookings can never take a room's held seats; the room still fills.
    function test_roomFillRacesDirectBookings() public {
        uint256 small = _createEvent(5, 2);
        uint256 roomId = _open(alice, small, _list(bob, carol));
        _book(dave, small, 2);
        assertEq(booking.availableSeats(small), 0);
        vm.prank(erin);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.SoldOut.selector, small, 0, 1));
        booking.book{value: PRICE}(small, 1, SITE_A);

        _joinRoom(bob, roomId);
        _joinRoom(carol, roomId);
        assertEq(_info(small).held, 5);
        assertEq(booking.roomHeldSeats(small), 0);

        // And a room cannot open on fewer free seats than its size.
        uint256 other = _createEvent(3, 2);
        _book(dave, other, 2);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.SoldOut.selector, other, 1, 2));
        rooms.openRoom{value: PRICE}(other, _list(bob), 0, ROOM_CHANNEL);
    }

    function _reentrantMember() internal returns (ReentrantMember m) {
        m = new ReentrantMember(rooms);
        vm.prank(admin);
        registry.mint(address(m));
        vm.deal(address(m), 1 ether);
    }

    function test_leaveRefundCannotReenter() public {
        ReentrantMember m = _reentrantMember();
        uint256 roomId = _open(alice, id, _list(address(m), bob));
        m.join{value: PRICE}(roomId);

        // Leave again from the refund callback: the guard blocks it, so the refund fails and
        // the whole leave is undone.
        m.arm(ReentrantMember.Mode.LeaveAgain, roomId, false);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.RefundFailed.selector, address(m), PRICE));
        m.leave(roomId);
        assertEq(uint8(rooms.memberState(roomId, address(m))), uint8(ZyloRooms.MemberState.Joined));

        // Rejoining from the callback is blocked too; swallowing that, the leave completes once.
        m.arm(ReentrantMember.Mode.JoinAgain, roomId, true);
        uint256 before = address(m).balance;
        m.leave(roomId);
        assertTrue(m.innerReverted());
        assertEq(
            m.innerError(), abi.encodeWithSelector(ReentrancyGuard.ReentrancyGuardReentrantCall.selector)
        );
        assertEq(address(m).balance, before + PRICE, "refunded exactly once");
        assertEq(uint8(rooms.memberState(roomId, address(m))), uint8(ZyloRooms.MemberState.Invited));
        assertEq(booking.heldBy(id, address(m)), 0);
        _assertRoomSolvent();
    }

    function test_claimRefundCannotReenter() public {
        ReentrantMember m = _reentrantMember();
        uint256 roomId = _open(alice, id, _list(address(m), bob));
        m.join{value: PRICE}(roomId);
        _dissolve(alice, roomId);

        m.arm(ReentrantMember.Mode.ClaimAgain, roomId, false);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.RefundFailed.selector, address(m), PRICE));
        m.claim(roomId);

        m.arm(ReentrantMember.Mode.ClaimAgain, roomId, true);
        uint256 before = address(m).balance;
        m.claim(roomId);
        assertEq(
            m.innerError(), abi.encodeWithSelector(ReentrancyGuard.ReentrancyGuardReentrantCall.selector)
        );
        assertEq(address(m).balance, before + PRICE, "paid once");
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.NotJoined.selector, roomId, address(m)));
        m.claim(roomId);
        _claimRoom(alice, roomId);
        _assertRoomSolvent();
    }

    /// @dev Booking directly from a room refund callback sees the room seat already released.
    function test_reenteringBookingFromARefundSeesConsistentState() public {
        ReentrantMember m = _reentrantMember();
        uint256 tiny = _createEvent(3, 1);
        uint256 roomId = _open(alice, tiny, _list(address(m), bob));
        m.join{value: PRICE}(roomId);

        // The room still holds all 3 seats, so a booking from the callback finds none.
        m.arm(ReentrantMember.Mode.Book, tiny, true);
        m.leave(roomId);
        assertEq(m.innerError(), abi.encodeWithSelector(ZyloBooking.SoldOut.selector, tiny, 0, 1));
        assertEq(booking.heldBy(tiny, address(m)), 0);

        // With seats free, the callback books within the cap the leave just released.
        uint256 other = _createEvent(5, 1);
        uint256 r3 = _open(carol, other, _list(address(m), dave));
        m.join{value: PRICE}(r3);
        m.arm(ReentrantMember.Mode.Book, other, false);
        m.leave(r3);
        assertEq(booking.heldBy(other, address(m)), 1, "booked one ticket, room seat released");
        assertEq(booking.balanceOf(address(m)), 1);
        _assertEventBooks(other);
        _assertRoomSolvent();
    }

    // ------------------------------------------------------------ settlement

    function test_filledRoomFundsSettleWithTheEvent() public {
        uint256 roomId = _open(alice, id, _list(bob));
        _joinRoom(bob, roomId);
        assertEq(booking.withdrawable(id), 0);
        vm.warp(booking.settlesAt(id));
        vm.prank(organizer);
        assertEq(booking.withdrawProceeds(id), 2 * PRICE);
    }

    // ------------------------------------------------------------ views

    function test_views() public {
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.UnknownRoom.selector, 1));
        rooms.getRoom(1);
        assertEq(uint8(rooms.memberState(1, alice)), 0);
        assertEq(rooms.openRoomOf(id, alice), 0);

        uint256 r1 = _open(alice, id, _list(bob));
        uint256 r2 = _open(bob, id, _list(alice, carol));
        uint256[] memory mine = rooms.roomsOf(alice);
        assertEq(mine.length, 2);
        assertEq(mine[0], r1);
        assertEq(mine[1], r2);
        assertEq(rooms.roomsOf(carol).length, 1);
        assertTrue(booking.isOnSale(id));
        assertFalse(booking.isOnSale(99));
        assertEq(rooms.MAX_ROOM_SIZE(), 6);
        assertEq(rooms.MIN_ROOM_SIZE(), 2);
        assertEq(rooms.MAX_ROOM_DURATION(), 24 hours);
    }

    // ------------------------------------------------------------ fuzz

    /// @dev Random room sizes and join/leave orders end in exactly one of two outcomes: every
    ///      member holds one ticket and paid once, or every member got their full deposit back.
    function testFuzz_roomOutcome(uint8 sizeSeed, uint256 actionsSeed, bool dissolveEarly) public {
        uint256 size = bound(sizeSeed, 2, 6);
        address[] memory friends = new address[](size - 1);
        for (uint256 i; i < friends.length; ++i) {
            (friends[i],) = _holder(string.concat("friend-", vm.toString(i)));
        }
        uint256[] memory start = new uint256[](size);
        start[0] = alice.balance;
        for (uint256 i; i < friends.length; ++i) {
            start[i + 1] = friends[i].balance;
        }

        uint256 roomId = _open(alice, id, friends);
        // Random joins and leaves by friends, never completing the room on the way.
        for (uint256 step; step < 12; ++step) {
            uint256 k = uint256(keccak256(abi.encode(actionsSeed, step))) % friends.length;
            address f = friends[k];
            ZyloRooms.MemberState s = rooms.memberState(roomId, f);
            ZyloRooms.RoomInfo memory r = rooms.getRoom(roomId);
            if (s == ZyloRooms.MemberState.Invited && r.joined + 1 < r.size) _joinRoom(f, roomId);
            else if (s == ZyloRooms.MemberState.Joined) _leaveRoom(f, roomId);
            _assertRoomSolvent();
            assertLe(uint256(_info(id).held) + booking.roomHeldSeats(id), _info(id).capacity);
        }

        uint256 first = booking.nextTicketId();
        if (dissolveEarly) {
            _dissolve(alice, roomId);
            ZyloRooms.RoomInfo memory r = rooms.getRoom(roomId);
            for (uint256 i; i < size; ++i) {
                if (r.states[i] == ZyloRooms.MemberState.Joined) _claimRoom(r.members[i], roomId);
            }
            assertEq(alice.balance, start[0]);
            for (uint256 i; i < friends.length; ++i) {
                assertEq(friends[i].balance, start[i + 1], "full refund");
                assertEq(booking.heldBy(id, friends[i]), 0);
            }
            assertEq(booking.roomHeldSeats(id), 0);
            assertEq(_info(id).held, 0);
        } else {
            for (uint256 i; i < friends.length; ++i) {
                if (rooms.memberState(roomId, friends[i]) == ZyloRooms.MemberState.Invited) {
                    _joinRoom(friends[i], roomId);
                }
            }
            assertEq(uint8(rooms.getRoom(roomId).status), uint8(ZyloRooms.RoomStatus.Filled));
            assertEq(booking.ownerOf(first), alice);
            assertEq(alice.balance, start[0] - PRICE);
            for (uint256 i; i < friends.length; ++i) {
                assertEq(booking.ownerOf(first + 1 + i), friends[i], "member order");
                assertEq(friends[i].balance, start[i + 1] - PRICE, "paid exactly once");
            }
            assertEq(_info(id).escrow, size * PRICE);
        }
        assertEq(address(rooms).balance, 0);
        _assertEventBooks(id);
    }
}
