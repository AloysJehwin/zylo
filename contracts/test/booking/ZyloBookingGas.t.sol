// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ZyloBookingBase} from "./ZyloBookingBase.t.sol";
import {SignedIntents} from "../../src/core/SignedIntents.sol";
import {MockERC20} from "../../src/mocks/MockERC20.sol";

/// @notice Happy-path gas of the user-facing calls, one measurement each, with loose ceilings
///         as a regression guard. Execution gas only (add 21k + calldata for a transaction). The
///         first booking of an event and of a wallet is the worst case: ~14 storage slots go
///         from zero to non-zero (ticket, owner, balance, two index arrays, counters, escrow,
///         plus the per-coin escrowOf/activeOf pair).
///         For realistic (cold-storage, per-transaction) numbers run:
///   forge test --match-contract ZyloBookingGasTest --isolate -vv
contract ZyloBookingGasTest is ZyloBookingBase {
    uint256 internal id;

    function setUp() public override {
        super.setUp();
        id = _createEvent(2, 1);
        _grantScanner(bytes32(id));
    }

    function _used(string memory label, uint256 ceiling) internal {
        uint256 used = vm.lastFrameGas().gasTotalUsed;
        emit log_named_uint(label, used);
        assertLt(used, ceiling, label);
    }

    function test_gas_bookNative() public {
        vm.prank(alice);
        booking.book{value: PRICE}(id, 1, SITE_A);
        _used("book (1 ticket, BNB)", 450_000);
    }

    function test_gas_bookTwo() public {
        uint256 e2 = _createEvent();
        vm.prank(alice);
        booking.book{value: 2 * PRICE}(e2, 2, SITE_A);
        _used("book (2 tickets, BNB)", 520_000);
    }

    function test_gas_bookErc20() public {
        uint256 e2 = _createUsd(10, 2);
        usd.mint(alice, 25e18);
        vm.prank(alice);
        usd.approve(address(booking), 25e18);
        vm.prank(alice);
        booking.book(e2, 1, SITE_A);
        _used("book (1 ticket, ERC-20)", 500_000);
    }

    function test_gas_bookWithTokenAnyUsd() public {
        uint256 e2 = _createAnyUsd(10, 2);
        usdt.mint(alice, USD_PRICE);
        vm.prank(alice);
        usdt.approve(address(booking), USD_PRICE);
        vm.prank(alice);
        booking.bookWithToken(e2, 1, SITE_A, address(usdt));
        _used("bookWithToken (1 ticket, ANY_USD in USDT)", 500_000);
    }

    function test_gas_returnTicketAnyUsd() public {
        uint256 e2 = _createAnyUsd(10, 2);
        _bookWith(alice, e2, 1, address(usdc));
        vm.prank(alice);
        booking.returnTicket(1);
        _used("returnTicket (ANY_USD, empty waitlist)", 150_000);
    }

    function test_gas_withdrawProceedsTwoCoins() public {
        uint256 e2 = _createAnyUsd(10, 2);
        _bookWith(alice, e2, 1, address(usdt));
        _bookWith(bob, e2, 1, address(usdc));
        vm.warp(booking.settlesAt(e2));
        vm.prank(organizer);
        booking.withdrawProceeds(e2);
        _used("withdrawProceeds (ANY_USD, 2 coins paid)", 200_000);
    }

    function test_gas_returnTicketReleasesSeat() public {
        _book(alice, id, 1);
        vm.prank(alice);
        booking.returnTicket(1);
        _used("returnTicket (empty waitlist)", 150_000);
    }

    function test_gas_returnTicketOffersSeat() public {
        _book(alice, id, 1);
        _book(bob, id, 1);
        (address w,) = _holder("waiter");
        _join(w, id);
        vm.prank(alice);
        booking.returnTicket(1);
        _used("returnTicket (offer to waitlist)", 170_000);
    }

    function test_gas_joinWaitlist() public {
        _book(alice, id, 1);
        _book(bob, id, 1);
        (address w,) = _holder("waiter");
        vm.prank(w);
        booking.joinWaitlist(id);
        _used("joinWaitlist", 150_000);
    }

    function test_gas_bookViaOffer() public {
        _book(alice, id, 1);
        _book(bob, id, 1);
        (address w,) = _holder("waiter");
        _join(w, id);
        _return(alice, 1);
        vm.prank(w);
        booking.book{value: PRICE}(id, 1, SITE_B);
        _used("book (claim waitlist offer)", 340_000);
    }

    function test_gas_redeemWithSignature() public {
        _book(alice, id, 1);
        bytes32 challenge = keccak256("gate");
        SignedIntents.ActionIntent memory intent = _checkInIntent(alice, id, 1, challenge);
        bytes memory sig = _sign(alicePk, intent);
        vm.prank(scanner);
        booking.redeemWithSignature(1, challenge, intent, sig);
        _used("redeemWithSignature", 120_000);
    }

    function test_gas_presentAndRedeem() public {
        _book(alice, id, 1);
        vm.prank(alice);
        booking.presentTicket(1, bytes32("c"));
        _used("presentTicket", 100_000);
        vm.prank(scanner);
        booking.redeemPresented(1, bytes32("c"));
        _used("redeemPresented", 100_000);
    }

    function test_gas_cancelRefundWithdraw() public {
        _book(alice, id, 1);
        _book(bob, id, 1);
        _return(bob, 2);
        vm.prank(organizer);
        booking.cancelEvent(id);
        _used("cancelEvent", 80_000);
        vm.prank(alice);
        booking.claimRefund(1);
        _used("claimRefund", 120_000);
        vm.prank(organizer);
        booking.withdrawProceeds(id);
        _used("withdrawProceeds (return fee after cancel)", 100_000);
    }

    // ------------------------------------------------------------ phone check-in key

    function test_gas_checkInKey() public {
        _book(alice, id, 1);
        (address phone, uint256 phonePk) = makeAddrAndKey("phone");
        uint64 expiresAt = uint64(block.timestamp + 30 days);
        vm.prank(alice);
        booking.setCheckInKey(phone, expiresAt);
        _used("setCheckInKey", 60_000);

        bytes32 challenge = keccak256("gate");
        uint64 deadline = uint64(block.timestamp + 2 minutes);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(phonePk, booking.hashKeyCheckIn(1, challenge, deadline));
        vm.prank(scanner);
        booking.redeemWithCheckInKey(1, challenge, deadline, abi.encodePacked(r, s, v));
        _used("redeemWithCheckInKey", 100_000);
    }

    // ------------------------------------------------------------ rooms

    function _friends(uint256 n) internal returns (address[] memory f) {
        f = _holders(n);
    }

    function test_gas_roomOfTwo() public {
        uint256 e2 = _createEvent();
        address[] memory f = _friends(1);
        vm.prank(alice);
        uint256 roomId = rooms.openRoom{value: PRICE}(e2, f, 0, SITE_A);
        _used("openRoom (2 seats)", 500_000);
        vm.prank(f[0]);
        rooms.joinRoom{value: PRICE}(roomId);
        _used("joinRoom (completes 2: mints 2)", 700_000);
    }

    function test_gas_roomOfSix() public {
        uint256 e2 = _createEvent(10, 2);
        address[] memory f = _friends(5);
        vm.prank(alice);
        uint256 roomId = rooms.openRoom{value: PRICE}(e2, f, 0, SITE_A);
        _used("openRoom (6 seats)", 850_000);
        for (uint256 i; i < 4; ++i) {
            vm.prank(f[i]);
            rooms.joinRoom{value: PRICE}(roomId);
        }
        _used("joinRoom (not completing)", 150_000);
        vm.prank(f[4]);
        rooms.joinRoom{value: PRICE}(roomId);
        _used("joinRoom (completes 6: mints 6)", 1_450_000);
    }

    function _fundRooms(address who, MockERC20 coin) internal {
        coin.mint(who, USD_PRICE);
        vm.prank(who);
        coin.approve(address(rooms), USD_PRICE);
    }

    function test_gas_roomOfSixMixedCoins() public {
        uint256 e2 = _createAnyUsd(10, 2);
        address[] memory f = _friends(5);
        _fundRooms(alice, usdt);
        vm.prank(alice);
        uint256 roomId = rooms.openRoomWithToken(e2, f, 0, SITE_A, address(usdt));
        _used("openRoomWithToken (6 seats, USDT)", 900_000);
        for (uint256 i; i < 4; ++i) {
            MockERC20 coin = i % 2 == 0 ? usdc : usdt;
            _fundRooms(f[i], coin);
            vm.prank(f[i]);
            rooms.joinRoomWithToken(roomId, address(coin));
        }
        _used("joinRoomWithToken (not completing)", 200_000);
        _fundRooms(f[4], usdc);
        vm.prank(f[4]);
        rooms.joinRoomWithToken(roomId, address(usdc));
        _used("joinRoomWithToken (completes 6 in USDT+USDC: mints 6)", 1_750_000);
    }

    function test_gas_roomLeaveDissolveClaim() public {
        uint256 e2 = _createEvent();
        address[] memory f = _friends(5);
        vm.prank(alice);
        uint256 roomId = rooms.openRoom{value: PRICE}(e2, f, 0, SITE_A);
        for (uint256 i; i < 3; ++i) {
            vm.prank(f[i]);
            rooms.joinRoom{value: PRICE}(roomId);
        }
        vm.prank(f[2]);
        rooms.leaveRoom(roomId);
        _used("leaveRoom", 100_000);
        vm.prank(alice);
        rooms.dissolveRoom(roomId);
        _used("dissolveRoom (6 seats, 3 paid, empty waitlist)", 150_000);
        vm.prank(f[0]);
        rooms.claimRoomRefund(roomId);
        _used("claimRoomRefund", 80_000);
    }
}
