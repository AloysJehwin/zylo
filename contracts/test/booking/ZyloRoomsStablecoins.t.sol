// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ZyloRoomsBase} from "./ZyloRoomsBase.t.sol";
import {ZyloBooking} from "../../src/booking/ZyloBooking.sol";
import {ZyloRooms} from "../../src/booking/ZyloRooms.sol";
import {TokenPayments} from "../../src/core/TokenPayments.sol";
import {MockERC20} from "../../src/mocks/MockERC20.sol";

/// @notice Rooms paid in ERC-20s: members of an event priced in US dollars may each pay with a
///         different stablecoin, every deposit is refunded in the coin it came in, and a fill
///         moves each coin's total into the booking escrow. Single-ERC-20 events work too.
contract ZyloRoomsStablecoinsTest is ZyloRoomsBase {
    uint256 internal id;

    function setUp() public override {
        super.setUp();
        id = _createAnyUsd(10, 2); // $5, 2 per wallet
    }

    function _assertBooks() internal view {
        _assertRoomSolvent();
        _assertEventBooks(id);
        assertEq(usdt.balanceOf(address(booking)), booking.totalReserved(address(usdt)), "booking usdt");
        assertEq(usdc.balanceOf(address(booking)), booking.totalReserved(address(usdc)), "booking usdc");
    }

    // ------------------------------------------------------------ fill

    function test_membersPayInDifferentCoinsAndTheRoomFills() public {
        uint256 roomId = _openWith(alice, id, _list(bob, carol, dave), address(usdt));
        assertEq(usdt.balanceOf(address(rooms)), USD_PRICE);
        assertEq(usdt.balanceOf(alice), 0, "exactly the price pulled");
        assertEq(rooms.memberToken(roomId, alice), address(usdt));
        assertEq(rooms.memberToken(roomId, bob), NATIVE, "not joined yet");

        _joinRoomWith(bob, roomId, address(usdc));
        _joinRoomWith(carol, roomId, address(usdt));
        assertEq(rooms.memberToken(roomId, bob), address(usdc));
        assertEq(rooms.memberToken(roomId, carol), address(usdt));
        assertEq(usdt.balanceOf(address(rooms)), 2 * USD_PRICE);
        assertEq(usdc.balanceOf(address(rooms)), USD_PRICE);
        _assertBooks();

        uint256 first = booking.nextTicketId();
        _fund(dave, address(usdc), USD_PRICE);
        vm.expectEmit(address(rooms));
        emit ZyloRooms.RoomFilled(roomId, id, first, 4);
        vm.prank(dave);
        rooms.joinRoomWithToken(roomId, address(usdc));

        ZyloRooms.RoomInfo memory r = rooms.getRoom(roomId);
        assertEq(uint8(r.status), uint8(ZyloRooms.RoomStatus.Filled));
        assertEq(r.firstTicketId, first);
        assertEq(r.paymentToken, ANY_USD);
        assertEq(r.tokens.length, 4);
        assertEq(r.tokens[0], address(usdt));
        assertEq(r.tokens[1], address(usdc));
        assertEq(r.tokens[2], address(usdt));
        assertEq(r.tokens[3], address(usdc));
        for (uint256 i; i < 4; ++i) {
            (ZyloBooking.Ticket memory t, address holder) = booking.getTicket(first + i);
            assertEq(holder, r.members[i]);
            assertEq(t.buyer, r.members[i]);
            assertEq(booking.ticketPaymentToken(first + i), r.tokens[i], "ticket in the member's coin");
        }

        assertEq(usdt.balanceOf(address(rooms)), 0, "every deposit moved");
        assertEq(usdc.balanceOf(address(rooms)), 0);
        assertEq(booking.escrowOf(id, address(usdt)), 2 * USD_PRICE);
        assertEq(booking.escrowOf(id, address(usdc)), 2 * USD_PRICE);
        assertEq(booking.activeOf(id, address(usdt)), 2);
        assertEq(booking.activeOf(id, address(usdc)), 2);
        assertEq(_info(id).escrow, 4 * USD_PRICE);
        assertEq(booking.roomHeldSeats(id), 0);
        _assertBooks();

        // The room's tickets behave like any other: returns refund in each ticket's own coin.
        _return(bob, first + 1);
        uint256 fee = (uint256(USD_PRICE) * FEE_BPS) / 10_000;
        assertEq(usdc.balanceOf(bob), USD_PRICE - fee);
        _assertBooks();
    }

    function test_roomOfOneCoinMovesOneTotal() public {
        uint256 roomId = _openWith(alice, id, _list(bob, carol), address(usdc));
        _joinRoomWith(bob, roomId, address(usdc));
        _joinRoomWith(carol, roomId, address(usdc));
        assertEq(booking.escrowOf(id, address(usdc)), 3 * USD_PRICE);
        assertEq(booking.escrowOf(id, address(usdt)), 0);
        assertEq(usdc.balanceOf(address(booking)), 3 * USD_PRICE);
        _assertBooks();
    }

    // ------------------------------------------------------------ coin rules

    function test_anyUsdRoomsNeedAnAcceptedCoin() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.PaymentTokenRequired.selector, id));
        rooms.openRoom(id, _list(bob), 0, ROOM_CHANNEL);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.PaymentTokenNotAccepted.selector, id, NATIVE));
        rooms.openRoomWithToken{value: USD_PRICE}(id, _list(bob), 0, ROOM_CHANNEL, NATIVE);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.PaymentTokenNotAccepted.selector, id, address(usd)));
        rooms.openRoomWithToken(id, _list(bob), 0, ROOM_CHANNEL, address(usd));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.PaymentTokenNotAccepted.selector, id, ANY_USD));
        rooms.openRoomWithToken(id, _list(bob), 0, ROOM_CHANNEL, ANY_USD);

        uint256 roomId = _openWith(alice, id, _list(bob, carol), address(usdt));
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.PaymentTokenRequired.selector, id));
        rooms.joinRoom(roomId);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.PaymentTokenNotAccepted.selector, id, NATIVE));
        rooms.joinRoomWithToken{value: USD_PRICE}(roomId, NATIVE);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.PaymentTokenNotAccepted.selector, id, address(usd)));
        rooms.joinRoomWithToken(roomId, address(usd));
        _assertBooks();
    }

    function test_nativeValueWithErc20Reverts() public {
        _fund(alice, address(usdt), USD_PRICE);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.UnexpectedNativeValue.selector, 1));
        rooms.openRoomWithToken{value: 1}(id, _list(bob), 0, ROOM_CHANNEL, address(usdt));

        uint256 roomId = _openWith(alice, id, _list(bob), address(usdt));
        _fund(bob, address(usdc), USD_PRICE);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.UnexpectedNativeValue.selector, USD_PRICE));
        rooms.joinRoomWithToken{value: USD_PRICE}(roomId, address(usdc));

        // Single-ERC-20 event: the plain entry points refuse BNB as well.
        uint256 usdEvent = _createUsd(10, 2);
        _fund(carol, address(usd), 25e18);
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.UnexpectedNativeValue.selector, 1));
        rooms.openRoom{value: 1}(usdEvent, _list(dave), 0, ROOM_CHANNEL);
        assertEq(address(rooms).balance, 0);
        _assertBooks();
    }

    function test_missingApprovalReverts() public {
        usdt.mint(alice, USD_PRICE);
        vm.prank(alice);
        vm.expectRevert();
        rooms.openRoomWithToken(id, _list(bob), 0, ROOM_CHANNEL, address(usdt));
        assertEq(rooms.roomCount(), 0);
        assertEq(booking.heldBy(id, alice), 0, "hold rolled back");
    }

    // ------------------------------------------------------------ refunds

    function test_leaveRefundsInTheMembersCoin() public {
        uint256 roomId = _openWith(alice, id, _list(bob, carol), address(usdt));
        _joinRoomWith(bob, roomId, address(usdc));

        vm.expectEmit(address(rooms));
        emit ZyloRooms.RoomLeft(roomId, bob, USD_PRICE);
        assertEq(_leaveRoom(bob, roomId), USD_PRICE);
        assertEq(usdc.balanceOf(bob), USD_PRICE, "full deposit back in usdc");
        assertEq(usdt.balanceOf(bob), 0);
        assertEq(rooms.memberToken(roomId, bob), NATIVE, "coin cleared on leave");
        assertEq(booking.heldBy(id, bob), 0);
        _assertBooks();

        // Rejoin with the other coin; the fill records that one.
        _joinRoomWith(bob, roomId, address(usdt));
        assertEq(rooms.memberToken(roomId, bob), address(usdt));
        _joinRoomWith(carol, roomId, address(usdc));
        uint256 first = rooms.getRoom(roomId).firstTicketId;
        assertEq(booking.ticketPaymentToken(first + 1), address(usdt));
        assertEq(booking.ticketPaymentToken(first + 2), address(usdc));
        assertEq(booking.escrowOf(id, address(usdt)), 2 * USD_PRICE);
        assertEq(booking.escrowOf(id, address(usdc)), USD_PRICE);
        _assertBooks();
    }

    function test_dissolveRefundsEachMemberInTheirCoin() public {
        uint256 roomId = _openWith(alice, id, _list(bob, carol), address(usdt));
        _joinRoomWith(bob, roomId, address(usdc));
        _dissolve(alice, roomId);
        _assertBooks();

        vm.expectEmit(address(rooms));
        emit ZyloRooms.RoomRefunded(roomId, bob, USD_PRICE);
        assertEq(_claimRoom(bob, roomId), USD_PRICE);
        assertEq(usdc.balanceOf(bob), USD_PRICE);
        assertEq(_claimRoom(alice, roomId), USD_PRICE);
        assertEq(usdt.balanceOf(alice), USD_PRICE);
        assertEq(rooms.memberToken(roomId, bob), address(usdc), "coin kept for the record");

        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.NotJoined.selector, roomId, bob));
        _claimRoom(bob, roomId);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.NotJoined.selector, roomId, carol));
        _claimRoom(carol, roomId);
        assertEq(usdt.balanceOf(address(rooms)), 0);
        assertEq(usdc.balanceOf(address(rooms)), 0);
        _assertBooks();
    }

    function test_expiredRoomRefundsEachCoin() public {
        uint64 expiresAt = uint64(vm.getBlockTimestamp() + 1 hours);
        uint256 roomId = _openWith(alice, id, _list(bob, carol), address(usdc), expiresAt);
        _joinRoomWith(bob, roomId, address(usdt));
        vm.warp(expiresAt + 1);

        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.RoomExpired.selector, roomId, expiresAt));
        rooms.joinRoomWithToken(roomId, address(usdt));

        _dissolve(stranger, roomId); // anyone, once expired
        assertEq(booking.roomHeldSeats(id), 0);
        assertEq(_claimRoom(alice, roomId), USD_PRICE);
        assertEq(_claimRoom(bob, roomId), USD_PRICE);
        assertEq(usdc.balanceOf(alice), USD_PRICE);
        assertEq(usdt.balanceOf(bob), USD_PRICE);
        _assertBooks();
    }

    function test_canceledEventRoomRefundsEachCoin() public {
        uint256 roomId = _openWith(alice, id, _list(bob, carol), address(usdt));
        _joinRoomWith(bob, roomId, address(usdc));
        _cancel(id);
        _dissolve(stranger, roomId);
        assertEq(_claimRoom(bob, roomId), USD_PRICE);
        assertEq(usdc.balanceOf(bob), USD_PRICE);
        assertEq(_claimRoom(alice, roomId), USD_PRICE);
        assertEq(usdt.balanceOf(alice), USD_PRICE);
        _assertBooks();
    }

    // ------------------------------------------------------------ single-coin events

    function test_singleErc20EventRoom() public {
        uint256 usdEvent = _createUsd(10, 2);
        uint256 price = 25e18;
        uint256 roomId = _open(alice, usdEvent, _list(bob, carol)); // openRoom pulls usd
        assertEq(rooms.memberToken(roomId, alice), address(usd));
        assertEq(rooms.getRoom(roomId).paymentToken, address(usd));

        _fund(bob, address(usdt), price);
        vm.prank(bob);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloRooms.PaymentTokenNotAccepted.selector, usdEvent, address(usdt))
        );
        rooms.joinRoomWithToken(roomId, address(usdt));

        _joinRoom(bob, roomId); // joinRoom pulls usd
        _joinRoomWith(carol, roomId, address(usd)); // the event's own coin, named
        uint256 first = rooms.getRoom(roomId).firstTicketId;
        assertGt(first, 0);
        for (uint256 i; i < 3; ++i) {
            assertEq(booking.ticketPaymentToken(first + i), address(usd));
        }
        assertEq(booking.escrowOf(usdEvent, address(usd)), 3 * price);
        assertEq(usd.balanceOf(address(booking)), 3 * price);
        assertEq(usd.balanceOf(address(rooms)), 0);
        assertEq(booking.totalReserved(address(usd)), 3 * price);
        _assertEventBooks(usdEvent);
        _assertRoomSolvent();
    }

    function test_bnbEventRoomThroughWithTokenEntryPoints() public {
        uint256 bnbEvent = _createEvent();
        vm.prank(alice);
        uint256 roomId = rooms.openRoomWithToken{value: PRICE}(bnbEvent, _list(bob), 0, ROOM_CHANNEL, NATIVE);
        _fund(bob, address(usdt), PRICE);
        vm.prank(bob);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloRooms.PaymentTokenNotAccepted.selector, bnbEvent, address(usdt))
        );
        rooms.joinRoomWithToken(roomId, address(usdt));
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.IncorrectDeposit.selector, PRICE, PRICE - 1));
        rooms.joinRoomWithToken{value: PRICE - 1}(roomId, NATIVE);
        vm.prank(bob);
        rooms.joinRoomWithToken{value: PRICE}(roomId, NATIVE);
        uint256 first = rooms.getRoom(roomId).firstTicketId;
        assertEq(booking.ticketPaymentToken(first), NATIVE);
        assertEq(booking.escrowOf(bnbEvent, NATIVE), 2 * PRICE);
        _assertEventBooks(bnbEvent);
        _assertRoomSolvent();
    }

    function test_feeOnTransferDepositIsRejected() public {
        // Single-ERC-20 event priced in the fee-on-transfer token (allowed by this deployment).
        ZyloBooking.EventParams memory p = _params();
        p.paymentToken = address(feeToken);
        p.price = 10e18;
        uint256 feeEvent = _create(p);
        feeToken.mint(alice, 10e18);
        vm.prank(alice);
        feeToken.approve(address(rooms), 10e18);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.ReceivedAmountMismatch.selector, 10e18, 9.9e18));
        rooms.openRoom(feeEvent, _list(bob), 0, ROOM_CHANNEL);
        assertEq(rooms.roomCount(), 0);
    }

    function test_feeOnTransferStablecoinJoinIsRejected() public {
        // A deployment whose stablecoin list includes a fee-on-transfer token.
        address[] memory none = new address[](0);
        address[] memory coins = _list(address(usdt), address(feeToken));
        address predicted = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        ZyloBooking b2 = new ZyloBooking(address(registry), address(ops), predicted, none, coins);
        ZyloRooms r2 = new ZyloRooms(address(b2));
        ZyloBooking.EventParams memory p = _params();
        p.paymentToken = ANY_USD;
        p.price = 10e18;
        vm.prank(organizer);
        uint256 e = b2.createEvent(p);

        usdt.mint(alice, 10e18);
        vm.prank(alice);
        usdt.approve(address(r2), 10e18);
        vm.prank(alice);
        uint256 roomId = r2.openRoomWithToken(e, _list(bob), 0, ROOM_CHANNEL, address(usdt));

        feeToken.mint(bob, 10e18);
        vm.prank(bob);
        feeToken.approve(address(r2), 10e18);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.ReceivedAmountMismatch.selector, 10e18, 9.9e18));
        r2.joinRoomWithToken(roomId, address(feeToken));
        assertEq(uint8(r2.getRoom(roomId).status), uint8(ZyloRooms.RoomStatus.Open));
        assertEq(b2.heldBy(e, bob), 0, "hold rolled back");
    }

    // ------------------------------------------------------------ booking hooks

    function test_roomHoldReportsTheEventCoin() public {
        vm.prank(address(rooms));
        (uint128 price, uint64 salesEnd, address coin) = booking.roomHold(id, alice, 0);
        assertEq(price, USD_PRICE);
        assertEq(salesEnd, _info(id).salesEnd);
        assertEq(coin, ANY_USD);
    }

    function test_roomFillChecksItsInputs() public {
        _openWith(alice, id, _list(bob), address(usdt)); // holds 2 seats

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotRooms.selector, stranger));
        booking.roomFill(id, _list(alice, bob), _list(address(usdt), address(usdt)), ROOM_CHANNEL);

        vm.startPrank(address(rooms));
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.RoomFillMismatch.selector, 2, 1));
        booking.roomFill(id, _list(alice, bob), _list(address(usdt)), ROOM_CHANNEL);

        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.PaymentTokenNotAccepted.selector, id, NATIVE));
        booking.roomFill(id, _list(alice, bob), _list(NATIVE, address(usdt)), ROOM_CHANNEL);

        // ERC-20 deposits must already be in ZyloBooking (as unreserved surplus).
        vm.expectRevert(
            abi.encodeWithSelector(TokenPayments.InsufficientSurplus.selector, address(usdt), USD_PRICE, 0)
        );
        booking.roomFill(id, _list(alice, bob), _list(address(usdt), address(usdc)), ROOM_CHANNEL);
        vm.stopPrank();

        // BNB must match the BNB-paying members exactly.
        uint256 bnbEvent = _createEvent();
        _open(carol, bnbEvent, _list(dave));
        vm.deal(address(rooms), 1 ether);
        vm.prank(address(rooms));
        vm.expectRevert(abi.encodeWithSelector(TokenPayments.IncorrectNativeValue.selector, 2 * PRICE, PRICE));
        booking.roomFill{value: PRICE}(bnbEvent, _list(carol, dave), _list(NATIVE, NATIVE), ROOM_CHANNEL);
    }
}
