// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ZyloBooking} from "./ZyloBooking.sol";

/// @title ZyloRooms
/// @notice Friends book together. A host opens a room of 2-6 seats for a ZyloBooking event and
///         invites friends by wallet address. Every member pays their own share from their own
///         Agent ID wallet. The join that completes the room mints one ticket to every member
///         at once; otherwise every member gets their full deposit back.
/// @dev ZyloBooking trusts this contract through its immutable `ROOMS` address (checked in the
///      constructor). The room's seats are held in ZyloBooking from open until fill or dissolve,
///      and each paid member's pending seat counts against that member's per-wallet cap there.
///      Deposits stay here until the fill moves them into the event escrow; after a dissolve
///      every paid member pulls a full refund. BNB-priced and free events only.
///      Calls to BOOKING go to trusted code that never calls back into untrusted contracts; the
///      only untrusted interactions are BNB refunds, made last under `nonReentrant`.
///      Not audited.
contract ZyloRooms is ReentrancyGuard {
    // ---------------------------------------------------------------- types

    enum RoomStatus {
        None,
        Open,
        Filled,
        Dissolved
    }

    enum MemberState {
        None,
        Invited,
        Joined,
        Refunded
    }

    struct RoomInfo {
        uint256 eventId;
        address host;
        uint64 expiresAt; // joins allowed until (inclusive)
        uint8 size; // members.length
        uint8 joined; // members who have paid (host included)
        RoomStatus status;
        bytes32 channel; // label for every ticket of the room
        uint256 firstTicketId; // 0 until filled
        uint256 pricePerSeat; // event price at open
        address[] members; // host first, then friends in the order given
        MemberState[] states; // parallel to members
    }

    // ---------------------------------------------------------------- constants

    uint256 public constant MIN_ROOM_SIZE = 2;
    uint256 public constant MAX_ROOM_SIZE = 6;
    uint64 public constant MAX_ROOM_DURATION = 24 hours;

    ZyloBooking public immutable BOOKING;

    // ---------------------------------------------------------------- storage

    uint256 public roomCount;
    mapping(uint256 roomId => RoomInfo) private _rooms;
    mapping(address wallet => uint256[]) private _roomsOf;
    /// @notice The host's room for the event that is still open (0 = none).
    mapping(uint256 eventId => mapping(address host => uint256 roomId)) public openRoomOf;

    // ---------------------------------------------------------------- events

    event RoomOpened(
        uint256 indexed roomId,
        uint256 indexed eventId,
        address indexed host,
        uint8 size,
        uint64 expiresAt,
        bytes32 channel
    );
    event RoomInvited(uint256 indexed roomId, address indexed member);
    event RoomJoined(uint256 indexed roomId, address indexed member, uint8 joined, uint8 size);
    event RoomLeft(uint256 indexed roomId, address indexed member, uint256 refund);
    event RoomFilled(uint256 indexed roomId, uint256 indexed eventId, uint256 firstTicketId, uint8 size);
    event RoomDissolved(uint256 indexed roomId, address indexed by);
    event RoomRefunded(uint256 indexed roomId, address indexed member, uint256 amount);

    // ---------------------------------------------------------------- errors

    error WrongBooking(address booking);
    error InvalidRoomSize(uint256 size);
    /// @dev Zero, the host, or listed twice.
    error InvalidFriend(address friend);
    error InvalidExpiry(uint64 expiresAt, uint64 maxExpiresAt);
    error HostHasOpenRoom(uint256 eventId, uint256 roomId);
    error IncorrectDeposit(uint256 expected, uint256 received);
    error UnknownRoom(uint256 roomId);
    error RoomNotOpen(uint256 roomId);
    error RoomExpired(uint256 roomId, uint64 expiresAt);
    error NotInvited(uint256 roomId, address wallet);
    error AlreadyJoined(uint256 roomId, address wallet);
    error NotJoined(uint256 roomId, address wallet);
    error HostCannotLeave(uint256 roomId);
    error CannotDissolve(uint256 roomId, address caller);
    error RoomNotDissolved(uint256 roomId);
    error RefundFailed(address to, uint256 amount);

    // ---------------------------------------------------------------- setup

    /// @param booking the ZyloBooking deployed with `ROOMS` = this contract's (predicted) address
    constructor(address booking) {
        if (booking.code.length == 0 || ZyloBooking(booking).ROOMS() != address(this)) {
            revert WrongBooking(booking);
        }
        BOOKING = ZyloBooking(booking);
    }

    // ---------------------------------------------------------------- rooms

    /// @notice Open a room of `1 + friends.length` seats and pay the host's share (the event
    ///         price). All seats are held at once and the host's seat counts against the
    ///         host's cap. `expiresAt` 0 means min(now + 24 h, salesEnd); otherwise
    ///         now < expiresAt <= min(now + 24 h, salesEnd). `channel` labels every ticket.
    /// @dev ZyloBooking checks the sale (same rules as `book`), the host's Agent ID and cap, the
    ///      payment token (BNB or free only) and that enough seats are available.
    function openRoom(uint256 eventId, address[] calldata friends, uint64 expiresAt, bytes32 channel)
        external
        payable
        nonReentrant
        returns (uint256 roomId)
    {
        uint256 n = friends.length;
        uint256 size = n + 1;
        if (size < MIN_ROOM_SIZE || size > MAX_ROOM_SIZE) revert InvalidRoomSize(size);
        for (uint256 i; i < n; ++i) {
            address f = friends[i];
            // Bounded (<= 5 friends): a bad list must abort the whole call.
            // forge-lint: disable-next-line(require-revert-in-loop)
            if (f == address(0) || f == msg.sender) revert InvalidFriend(f);
            for (uint256 j; j < i; ++j) {
                // forge-lint: disable-next-line(require-revert-in-loop)
                if (friends[j] == f) revert InvalidFriend(f);
            }
        }
        uint256 existing = openRoomOf[eventId][msg.sender];
        if (existing != 0) revert HostHasOpenRoom(eventId, existing);

        // BOOKING is trusted and never calls back, so writing the room after this call is safe.
        // forge-lint: disable-next-line(reentrancy-no-eth)
        (uint256 price, uint64 salesEnd) = BOOKING.roomHold(eventId, msg.sender, size);
        if (msg.value != price) revert IncorrectDeposit(price, msg.value);
        // forge-lint: disable-next-line(unsafe-typecast)
        uint64 maxExpiry = uint64(block.timestamp) + MAX_ROOM_DURATION;
        if (salesEnd < maxExpiry) maxExpiry = salesEnd;
        if (expiresAt == 0) {
            expiresAt = maxExpiry;
            // forge-lint: disable-next-line(block-timestamp)
        } else if (expiresAt <= block.timestamp || expiresAt > maxExpiry) {
            revert InvalidExpiry(expiresAt, maxExpiry);
        }

        roomId = ++roomCount;
        RoomInfo storage r = _rooms[roomId];
        r.eventId = eventId;
        r.host = msg.sender;
        r.expiresAt = expiresAt;
        // forge-lint: disable-next-line(unsafe-typecast)
        r.size = uint8(size); // <= MAX_ROOM_SIZE
        r.joined = 1;
        r.status = RoomStatus.Open;
        r.channel = channel;
        r.pricePerSeat = price;
        r.members.push(msg.sender);
        r.states.push(MemberState.Joined);
        _roomsOf[msg.sender].push(roomId);
        openRoomOf[eventId][msg.sender] = roomId;
        // forge-lint: disable-next-line(unsafe-typecast,reentrancy-events)
        emit RoomOpened(roomId, eventId, msg.sender, uint8(size), expiresAt, channel);

        for (uint256 i; i < n; ++i) {
            address f = friends[i];
            r.members.push(f);
            r.states.push(MemberState.Invited);
            _roomsOf[f].push(roomId);
            // forge-lint: disable-next-line(reentrancy-events)
            emit RoomInvited(roomId, f);
        }
    }

    /// @notice Pay your share (the event price) into a room you were invited to. Your pending
    ///         seat counts against your own cap. The join that completes the room fills it: one
    ///         ticket per member, in `members` order with consecutive ids, paid from the deposits.
    function joinRoom(uint256 roomId) external payable nonReentrant {
        RoomInfo storage r = _openRoom(roomId);
        uint64 expiresAt = r.expiresAt;
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp > expiresAt) revert RoomExpired(roomId, expiresAt);
        uint256 i = _memberIndex(r, roomId, msg.sender);
        if (r.states[i] != MemberState.Invited) revert AlreadyJoined(roomId, msg.sender);
        uint256 price = r.pricePerSeat;
        if (msg.value != price) revert IncorrectDeposit(price, msg.value);

        r.states[i] = MemberState.Joined;
        uint8 joined = ++r.joined;
        uint8 size = r.size;
        uint256 eventId = r.eventId;
        emit RoomJoined(roomId, msg.sender, joined, size);

        // Same eligibility as `book`: on sale, Agent ID, cap (this seat included). The price and
        // sales end it returns were fixed when the room opened.
        // forge-lint: disable-next-line(unused-return)
        BOOKING.roomHold(eventId, msg.sender, 0);
        if (joined == size) {
            r.status = RoomStatus.Filled;
            delete openRoomOf[eventId][r.host];
            uint256 first = BOOKING.roomFill{value: price * size}(eventId, r.members, r.channel);
            r.firstTicketId = first;
            // forge-lint: disable-next-line(reentrancy-events)
            emit RoomFilled(roomId, eventId, first, size);
        }
    }

    /// @notice A joined friend (not the host) leaves an open room and gets the full deposit back
    ///         at once. They may join again while the room is open.
    function leaveRoom(uint256 roomId) external nonReentrant returns (uint256 refund) {
        RoomInfo storage r = _openRoom(roomId);
        if (msg.sender == r.host) revert HostCannotLeave(roomId);
        uint256 i = _memberIndex(r, roomId, msg.sender);
        if (r.states[i] != MemberState.Joined) revert NotJoined(roomId, msg.sender);

        r.states[i] = MemberState.Invited;
        --r.joined;
        refund = r.pricePerSeat;
        emit RoomLeft(roomId, msg.sender, refund);

        address[] memory wallet = new address[](1);
        wallet[0] = msg.sender;
        BOOKING.roomRelease(r.eventId, wallet, 0);
        _pay(msg.sender, refund);
    }

    /// @notice Close an open room without tickets. The host may do so at any time; anyone may
    ///         once it expired, or the event is canceled, paused, closed for sales, or its
    ///         organizer was revoked. The held seats go back to the event through the waitlist,
    ///         caps are released, and every paid member can `claimRoomRefund`.
    function dissolveRoom(uint256 roomId) external nonReentrant {
        RoomInfo storage r = _openRoom(roomId);
        if (!_canDissolve(r, msg.sender)) revert CannotDissolve(roomId, msg.sender);

        r.status = RoomStatus.Dissolved;
        uint256 eventId = r.eventId;
        delete openRoomOf[eventId][r.host];
        uint256 n = r.members.length;
        address[] memory paid = new address[](r.joined);
        uint256 k = 0;
        for (uint256 i; i < n; ++i) {
            if (r.states[i] == MemberState.Joined) paid[k++] = r.members[i];
        }
        emit RoomDissolved(roomId, msg.sender);

        BOOKING.roomRelease(eventId, paid, r.size);
    }

    /// @notice After a dissolve, each paid member (host included) pulls their full deposit.
    function claimRoomRefund(uint256 roomId) external nonReentrant returns (uint256 amount) {
        RoomInfo storage r = _rooms[roomId];
        if (r.status != RoomStatus.Dissolved) revert RoomNotDissolved(roomId);
        uint256 i = _memberIndex(r, roomId, msg.sender);
        if (r.states[i] != MemberState.Joined) revert NotJoined(roomId, msg.sender);

        r.states[i] = MemberState.Refunded;
        amount = r.pricePerSeat;
        emit RoomRefunded(roomId, msg.sender, amount);
        _pay(msg.sender, amount);
    }

    // ---------------------------------------------------------------- views

    function getRoom(uint256 roomId) external view returns (RoomInfo memory) {
        RoomInfo storage r = _rooms[roomId];
        if (r.status == RoomStatus.None) revert UnknownRoom(roomId);
        return r;
    }

    /// @notice Rooms `wallet` hosts or was invited to, oldest first.
    function roomsOf(address wallet) external view returns (uint256[] memory) {
        return _roomsOf[wallet];
    }

    function memberState(uint256 roomId, address wallet) external view returns (MemberState) {
        RoomInfo storage r = _rooms[roomId];
        uint256 n = r.members.length;
        for (uint256 i; i < n; ++i) {
            if (r.members[i] == wallet) return r.states[i];
        }
        return MemberState.None;
    }

    function canDissolve(uint256 roomId, address caller) external view returns (bool) {
        RoomInfo storage r = _rooms[roomId];
        return r.status == RoomStatus.Open && _canDissolve(r, caller);
    }

    // ---------------------------------------------------------------- internals

    function _openRoom(uint256 roomId) private view returns (RoomInfo storage r) {
        r = _rooms[roomId];
        if (r.status != RoomStatus.Open) revert RoomNotOpen(roomId);
    }

    function _canDissolve(RoomInfo storage r, address caller) private view returns (bool) {
        // forge-lint: disable-next-line(block-timestamp)
        return caller == r.host || block.timestamp > r.expiresAt || !BOOKING.isOnSale(r.eventId);
    }

    function _memberIndex(RoomInfo storage r, uint256 roomId, address wallet) private view returns (uint256) {
        uint256 n = r.members.length;
        for (uint256 i; i < n; ++i) {
            if (r.members[i] == wallet) return i;
        }
        revert NotInvited(roomId, wallet);
    }

    /// @dev Only ever pays msg.sender its own deposit.
    function _pay(address to, uint256 amount) private {
        if (amount == 0) return;
        // forge-lint: disable-next-line(arbitrary-send-eth)
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert RefundFailed(to, amount);
    }
}
