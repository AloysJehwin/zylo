// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ZyloBookingBase} from "./ZyloBookingBase.t.sol";
import {ZyloBooking} from "../../src/booking/ZyloBooking.sol";
import {ZyloRooms} from "../../src/booking/ZyloRooms.sol";

/// @dev Room helpers on top of the booking fixture. carol, dave, erin and frank hold Agent IDs
///      (like alice and bob); mallory does not.
abstract contract ZyloRoomsBase is ZyloBookingBase {
    address internal carol;
    address internal dave;
    address internal erin;
    address internal frank;
    bytes32 internal constant ROOM_CHANNEL = keccak256("friends-room");

    function setUp() public virtual override {
        super.setUp();
        (carol,) = _holder("carol");
        (dave,) = _holder("dave");
        (erin,) = _holder("erin");
        (frank,) = _holder("frank");
    }

    function _list(address a) internal pure returns (address[] memory l) {
        l = new address[](1);
        l[0] = a;
    }

    function _list(address a, address b) internal pure returns (address[] memory l) {
        l = new address[](2);
        (l[0], l[1]) = (a, b);
    }

    function _list(address a, address b, address c) internal pure returns (address[] memory l) {
        l = new address[](3);
        (l[0], l[1], l[2]) = (a, b, c);
    }

    function _price(uint256 eventId) internal view returns (uint256) {
        return _info(eventId).price;
    }

    function _open(address host, uint256 eventId, address[] memory friends) internal returns (uint256) {
        return _open(host, eventId, friends, 0);
    }

    function _open(address host, uint256 eventId, address[] memory friends, uint64 expiresAt)
        internal
        returns (uint256 roomId)
    {
        uint256 price = _price(eventId);
        vm.prank(host);
        roomId = rooms.openRoom{value: price}(eventId, friends, expiresAt, ROOM_CHANNEL);
    }

    function _joinRoom(address who, uint256 roomId) internal {
        uint256 price = rooms.getRoom(roomId).pricePerSeat;
        vm.prank(who);
        rooms.joinRoom{value: price}(roomId);
    }

    function _leaveRoom(address who, uint256 roomId) internal returns (uint256 refund) {
        vm.prank(who);
        refund = rooms.leaveRoom(roomId);
    }

    function _dissolve(address who, uint256 roomId) internal {
        vm.prank(who);
        rooms.dissolveRoom(roomId);
    }

    function _claimRoom(address who, uint256 roomId) internal returns (uint256 amount) {
        vm.prank(who);
        amount = rooms.claimRoomRefund(roomId);
    }

    /// @dev BNB the rooms contract owes: deposits of paid members of open rooms, and unclaimed
    ///      refunds of dissolved rooms.
    function _roomDepositsOwed() internal view returns (uint256 owed) {
        uint256 n = rooms.roomCount();
        for (uint256 id_ = 1; id_ <= n; ++id_) {
            ZyloRooms.RoomInfo memory r = rooms.getRoom(id_);
            if (r.status == ZyloRooms.RoomStatus.Filled) continue;
            for (uint256 i; i < r.states.length; ++i) {
                if (r.states[i] == ZyloRooms.MemberState.Joined) owed += r.pricePerSeat;
            }
        }
    }

    function _assertRoomSolvent() internal view {
        assertEq(address(rooms).balance, _roomDepositsOwed(), "room deposits == ZyloRooms balance");
    }
}

/// @dev Contract wallet holding an Agent ID that re-enters ZyloRooms (or ZyloBooking) while it
///      is being paid a room refund.
contract ReentrantMember {
    enum Mode {
        None,
        LeaveAgain,
        ClaimAgain,
        JoinAgain,
        Book
    }

    ZyloRooms internal immutable rooms;
    ZyloBooking internal immutable booking;
    Mode public mode;
    uint256 public target;
    bool public swallow;
    bool public innerReverted;
    bytes public innerError;

    constructor(ZyloRooms rooms_) {
        rooms = rooms_;
        booking = rooms_.BOOKING();
    }

    function arm(Mode mode_, uint256 target_, bool swallow_) external {
        mode = mode_;
        target = target_;
        swallow = swallow_;
    }

    function join(uint256 roomId) external payable {
        rooms.joinRoom{value: msg.value}(roomId);
    }

    function open(uint256 eventId, address[] calldata friends) external payable returns (uint256) {
        return rooms.openRoom{value: msg.value}(eventId, friends, 0, bytes32("contract"));
    }

    function leave(uint256 roomId) external returns (uint256) {
        return rooms.leaveRoom(roomId);
    }

    function claim(uint256 roomId) external returns (uint256) {
        return rooms.claimRoomRefund(roomId);
    }

    function dissolve(uint256 roomId) external {
        rooms.dissolveRoom(roomId);
    }

    receive() external payable {
        Mode m = mode;
        if (m == Mode.None) return;
        mode = Mode.None;
        address to = address(rooms);
        bytes memory call;
        uint256 value;
        if (m == Mode.LeaveAgain) {
            call = abi.encodeCall(ZyloRooms.leaveRoom, (target));
        } else if (m == Mode.ClaimAgain) {
            call = abi.encodeCall(ZyloRooms.claimRoomRefund, (target));
        } else if (m == Mode.JoinAgain) {
            call = abi.encodeCall(ZyloRooms.joinRoom, (target));
            value = msg.value;
        } else {
            to = address(booking);
            call = abi.encodeCall(ZyloBooking.book, (target, 1, bytes32("reentrant")));
            value = msg.value;
        }
        (bool ok, bytes memory ret) = to.call{value: value}(call);
        if (!ok) {
            innerReverted = true;
            innerError = ret;
            if (!swallow) {
                assembly {
                    revert(add(ret, 32), mload(ret))
                }
            }
        }
    }
}
