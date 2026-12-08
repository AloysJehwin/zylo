// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ZyloBookingBase} from "./ZyloBookingBase.t.sol";
import {ZyloBooking} from "../../src/booking/ZyloBooking.sol";
import {ZyloRooms} from "../../src/booking/ZyloRooms.sol";
import {MockERC20} from "../../src/mocks/MockERC20.sol";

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

    /// @dev Opens paying the host's share in the event's coin (usdt for ANY_USD events).
    function _open(address host, uint256 eventId, address[] memory friends, uint64 expiresAt)
        internal
        returns (uint256 roomId)
    {
        address token = _info(eventId).paymentToken;
        if (token == ANY_USD) return _openWith(host, eventId, friends, address(usdt), expiresAt);
        uint256 price = _price(eventId);
        if (token == NATIVE) {
            vm.prank(host);
            return rooms.openRoom{value: price}(eventId, friends, expiresAt, ROOM_CHANNEL);
        }
        _fund(host, token, price);
        vm.prank(host);
        roomId = rooms.openRoom(eventId, friends, expiresAt, ROOM_CHANNEL);
    }

    /// @dev `openRoomWithToken`, paying the host's share in `token`.
    function _openWith(
        address host,
        uint256 eventId,
        address[] memory friends,
        address token,
        uint64 expiresAt
    ) internal returns (uint256 roomId) {
        uint256 price = _price(eventId);
        if (token == NATIVE) {
            vm.prank(host);
            return rooms.openRoomWithToken{value: price}(eventId, friends, expiresAt, ROOM_CHANNEL, token);
        }
        _fund(host, token, price);
        vm.prank(host);
        roomId = rooms.openRoomWithToken(eventId, friends, expiresAt, ROOM_CHANNEL, token);
    }

    function _openWith(address host, uint256 eventId, address[] memory friends, address token)
        internal
        returns (uint256)
    {
        return _openWith(host, eventId, friends, token, 0);
    }

    /// @dev Joins paying in the room's event coin (usdt for ANY_USD rooms).
    function _joinRoom(address who, uint256 roomId) internal {
        ZyloRooms.RoomInfo memory r = rooms.getRoom(roomId);
        if (r.paymentToken == ANY_USD) return _joinRoomWith(who, roomId, address(usdt));
        if (r.paymentToken == NATIVE) {
            vm.prank(who);
            rooms.joinRoom{value: r.pricePerSeat}(roomId);
            return;
        }
        _fund(who, r.paymentToken, r.pricePerSeat);
        vm.prank(who);
        rooms.joinRoom(roomId);
    }

    /// @dev `joinRoomWithToken`, paying in `token`.
    function _joinRoomWith(address who, uint256 roomId, address token) internal {
        uint256 price = rooms.getRoom(roomId).pricePerSeat;
        if (token == NATIVE) {
            vm.prank(who);
            rooms.joinRoomWithToken{value: price}(roomId, token);
            return;
        }
        _fund(who, token, price);
        vm.prank(who);
        rooms.joinRoomWithToken(roomId, token);
    }

    /// @dev Mints `amount` of a mock coin to `who` and approves exactly that to ZyloRooms.
    function _fund(address who, address token, uint256 amount) internal {
        MockERC20(token).mint(who, amount);
        vm.prank(who);
        MockERC20(token).approve(address(rooms), amount);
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

    /// @dev What the rooms contract owes in `coin` (address(0) = BNB): deposits of paid members
    ///      of open rooms, and unclaimed refunds of dissolved rooms, paid in that coin.
    function _roomDepositsOwed(address coin) internal view returns (uint256 owed) {
        uint256 n = rooms.roomCount();
        for (uint256 id_ = 1; id_ <= n; ++id_) {
            ZyloRooms.RoomInfo memory r = rooms.getRoom(id_);
            if (r.status == ZyloRooms.RoomStatus.Filled) continue;
            for (uint256 i; i < r.states.length; ++i) {
                if (r.states[i] == ZyloRooms.MemberState.Joined && r.tokens[i] == coin) {
                    owed += r.pricePerSeat;
                }
            }
        }
    }

    function _roomDepositsOwed() internal view returns (uint256) {
        return _roomDepositsOwed(NATIVE);
    }

    /// @dev Every unit ZyloRooms holds, per coin, is a deposit someone can still get back.
    function _assertRoomSolvent() internal view {
        assertEq(address(rooms).balance, _roomDepositsOwed(NATIVE), "room deposits == ZyloRooms BNB balance");
        assertEq(usd.balanceOf(address(rooms)), _roomDepositsOwed(address(usd)), "room deposits: usd");
        assertEq(usdt.balanceOf(address(rooms)), _roomDepositsOwed(address(usdt)), "room deposits: usdt");
        assertEq(usdc.balanceOf(address(rooms)), _roomDepositsOwed(address(usdc)), "room deposits: usdc");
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
