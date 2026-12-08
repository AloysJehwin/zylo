// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ZyloBookingBase} from "./ZyloBookingBase.t.sol";
import {MockERC1271Wallet} from "../utils/ZyloTestBase.sol";
import {ZyloBooking} from "../../src/booking/ZyloBooking.sol";
import {AgentIdGated} from "../../src/core/AgentIdGated.sol";
import {TokenPayments} from "../../src/core/TokenPayments.sol";
import {MockERC20} from "../../src/mocks/MockERC20.sol";

/// @notice Event creation (organizer gating, immutable policy) and booking (Agent ID gate,
///         per-wallet cap shared by every channel, inventory, sale window, payments).
contract ZyloBookingCreateTest is ZyloBookingBase {
    function test_approvedOrganizerCreatesEvent() public {
        ZyloBooking.EventParams memory p = _params();
        vm.expectEmit(address(booking));
        emit ZyloBooking.EventCreated(1, organizer, NATIVE, PRICE, 10, 2, p.name);
        uint256 id = _create(p);

        assertEq(id, 1);
        assertEq(booking.eventCount(), 1);
        ZyloBooking.EventInfo memory e = _info(id);
        assertEq(e.organizer, organizer);
        assertEq(e.paymentToken, NATIVE);
        assertEq(e.price, PRICE);
        assertEq(e.capacity, 10);
        assertEq(e.perWalletCap, 2);
        assertEq(e.returnFeeBps, FEE_BPS);
        assertEq(e.offerWindow, booking.DEFAULT_OFFER_WINDOW(), "0 means default window");
        assertEq(e.salesStart, p.salesStart);
        assertEq(e.salesEnd, p.salesEnd);
        assertEq(e.returnDeadline, p.returnDeadline);
        assertEq(e.startsAt, p.startsAt);
        assertEq(e.detailsHash, p.detailsHash);
        assertEq(e.name, p.name);
        assertEq(e.detailsURI, p.detailsURI);
        assertEq(e.held + e.active + e.redeemed + e.returned + e.totalBooked + e.reservedOffers, 0);
        assertFalse(e.paused);
        assertFalse(e.canceled);
        assertEq(booking.availableSeats(id), 10);
    }

    function test_unapprovedOrganizerCannotCreate() public {
        ZyloBooking.EventParams memory p = _params();
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotApprovedOrganizer.selector, stranger));
        booking.createEvent(p);

        // An Agent ID is not organizer approval.
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotApprovedOrganizer.selector, alice));
        booking.createEvent(p);
    }

    function test_revokedOrganizerCannotCreate() public {
        vm.prank(admin);
        ops.revokeOperator(organizer, keccak256("fraud report"));
        ZyloBooking.EventParams memory p = _params();
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotApprovedOrganizer.selector, organizer));
        booking.createEvent(p);
    }

    function test_invalidParamsRejected() public {
        ZyloBooking.EventParams memory p;

        p = _params();
        p.name = "";
        _expectInvalid(p, 1);
        p.name = string(new bytes(97));
        _expectInvalid(p, 1);

        p = _params();
        p.capacity = 0;
        _expectInvalid(p, 2);

        p = _params();
        p.perWalletCap = 0;
        _expectInvalid(p, 3);

        p = _params();
        p.returnFeeBps = 2001;
        _expectInvalid(p, 4);

        p = _params();
        p.salesStart = p.salesEnd;
        _expectInvalid(p, 5);
        p = _params();
        p.salesEnd = uint64(block.timestamp);
        p.salesStart = 0;
        _expectInvalid(p, 5); // sales already over

        p = _params();
        p.salesEnd = p.startsAt + 1;
        _expectInvalid(p, 6);

        p = _params();
        p.returnDeadline = p.startsAt + 1;
        _expectInvalid(p, 7);

        p = _params();
        p.offerWindow = 5 minutes - 1;
        _expectInvalid(p, 8);
        p.offerWindow = 7 days + 1;
        _expectInvalid(p, 8);
    }

    function test_boundaryParamsAccepted() public {
        ZyloBooking.EventParams memory p = _params();
        p.name = string(new bytes(96));
        p.returnFeeBps = 2000;
        p.salesEnd = p.startsAt;
        p.returnDeadline = p.startsAt;
        p.offerWindow = 5 minutes;
        uint256 id = _create(p);
        assertEq(_info(id).offerWindow, 5 minutes);
        p.offerWindow = 7 days;
        _create(p);
    }

    function test_unlistedOrFeeTokenHandling() public {
        MockERC20 other = new MockERC20("Other", "OTH", 6);
        ZyloBooking.EventParams memory p = _params();
        p.paymentToken = address(other);
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(TokenPayments.TokenNotAllowed.selector, address(other)));
        booking.createEvent(p);
    }

    function test_constructorRejectsBadInputs() public {
        address[] memory none = new address[](0);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.InvalidOperatorRegistry.selector, stranger));
        new ZyloBooking(address(registry), stranger, address(0), none, none);

        vm.expectRevert(abi.encodeWithSelector(AgentIdGated.InvalidRegistry.selector, stranger));
        new ZyloBooking(stranger, address(ops), address(0), none, none);

        address[] memory eoaToken = new address[](1);
        eoaToken[0] = stranger;
        vm.expectRevert(abi.encodeWithSelector(TokenPayments.TokenNotAllowed.selector, stranger));
        new ZyloBooking(address(registry), address(ops), address(0), eoaToken, none);
        // The ANY_USD marker is never a token.
        eoaToken[0] = ANY_USD;
        vm.expectRevert(abi.encodeWithSelector(TokenPayments.TokenNotAllowed.selector, ANY_USD));
        new ZyloBooking(address(registry), address(ops), address(0), eoaToken, none);
    }

    function test_onlyOrganizerPauses() public {
        uint256 id = _createEvent();
        vm.prank(rival);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotOrganizer.selector, id, rival));
        booking.setPaused(id, true);

        vm.expectEmit(address(booking));
        emit ZyloBooking.EventPaused(id, true);
        vm.prank(organizer);
        booking.setPaused(id, true);
        assertTrue(_info(id).paused);

        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.UnknownEvent.selector, 99));
        booking.setPaused(99, true);
    }

    /// @dev "Policy/price changes cannot silently alter pending authorization": the only mutable
    ///      organizer setting is the pause flag; pausing does not touch price, cap or deadlines.
    function test_policyIsImmutable() public {
        uint256 id = _createEvent();
        ZyloBooking.EventInfo memory before = _info(id);
        vm.startPrank(organizer);
        booking.setPaused(id, true);
        booking.setPaused(id, false);
        vm.stopPrank();
        ZyloBooking.EventInfo memory afterwards = _info(id);
        assertEq(keccak256(abi.encode(before)), keccak256(abi.encode(afterwards)));
    }

    function _expectInvalid(ZyloBooking.EventParams memory p, uint8 field) internal {
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.InvalidEventParams.selector, field));
        booking.createEvent(p);
    }
}

contract ZyloBookingBookTest is ZyloBookingBase {
    /// @notice The core demo: one Agent ID wallet buys through storefront A and storefront B;
    ///         a third attempt prepared by an AI assistant is rejected by the shared cap.
    function test_capIsSharedAcrossChannels() public {
        uint256 id = _createEvent();

        uint256 first = _bookVia(alice, id, 1, SITE_A);
        uint256 second = _bookVia(alice, id, 1, SITE_B);
        assertEq(second, first + 1);
        assertEq(booking.heldBy(id, alice), 2);
        assertEq(booking.remainingAllowance(id, alice), 0);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.WalletCapExceeded.selector, id, 2, 1, 2));
        booking.book{value: PRICE}(id, 1, ASSISTANT);

        assertEq(booking.channelBookings(id, SITE_A), 1);
        assertEq(booking.channelBookings(id, SITE_B), 1);
        assertEq(booking.channelBookings(id, ASSISTANT), 0);
        assertEq(_info(id).held, 2);
        assertEq(booking.availableSeats(id), 8);
        // Bob is unaffected by Alice's cap.
        _bookVia(bob, id, 2, ASSISTANT);
        assertEq(booking.channelBookings(id, ASSISTANT), 2);
    }

    function test_bookRecordsEverything() public {
        uint256 id = _createEvent();
        vm.expectEmit(address(booking));
        emit ZyloBooking.Locked(1);
        vm.expectEmit(address(booking));
        emit ZyloBooking.Locked(2);
        vm.expectEmit(address(booking));
        emit ZyloBooking.TicketsBooked(id, alice, SITE_A, 1, 2, 2 * PRICE, false, NATIVE);
        vm.prank(alice);
        uint256 first = booking.book{value: 2 * PRICE}(id, 2, SITE_A);

        assertEq(first, 1);
        assertEq(booking.nextTicketId(), 3);
        assertEq(booking.ownerOf(1), alice);
        assertEq(booking.ownerOf(2), alice);
        assertEq(booking.balanceOf(alice), 2);
        (ZyloBooking.Ticket memory t, address holder) = booking.getTicket(2);
        assertEq(t.eventId, id);
        assertEq(t.buyer, alice);
        assertEq(uint8(t.status), uint8(ZyloBooking.TicketStatus.Active));
        assertEq(holder, alice);

        ZyloBooking.EventInfo memory e = _info(id);
        assertEq(e.held, 2);
        assertEq(e.active, 2);
        assertEq(e.totalBooked, 2);
        assertEq(e.escrow, 2 * PRICE);
        assertEq(booking.totalReserved(NATIVE), 2 * PRICE);
        assertEq(address(booking).balance, 2 * PRICE);
        assertEq(booking.bookedBy(id, alice), 2);
        assertEq(booking.withdrawable(id), 0, "nothing withdrawable before the event");
    }

    function test_nonHolderCannotBook() public {
        uint256 id = _createEvent();
        vm.prank(mallory);
        vm.expectRevert(abi.encodeWithSelector(AgentIdGated.NotAgentIdHolder.selector, mallory));
        booking.book{value: PRICE}(id, 1, SITE_A);
        assertEq(booking.remainingAllowance(id, mallory), 0);
    }

    function test_holderWhoLostAgentIdCannotBookButKeepsTickets() public {
        uint256 id = _createEvent();
        _book(alice, id, 1);
        vm.prank(admin);
        registry.burn(1); // alice's Agent ID (minted first in ZyloTestBase)
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(AgentIdGated.NotAgentIdHolder.selector, alice));
        booking.book{value: PRICE}(id, 1, SITE_A);
        assertEq(booking.ownerOf(1), alice);
        assertEq(booking.remainingAllowance(id, alice), 0);
    }

    function test_cannotOversell() public {
        uint256 id = _createEvent(3, 2);
        _book(alice, id, 2);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.SoldOut.selector, id, 1, 2));
        booking.book{value: 2 * PRICE}(id, 2, SITE_A);
        _book(bob, id, 1);
        (address carol,) = _holder("carol");
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.SoldOut.selector, id, 0, 1));
        booking.book{value: PRICE}(id, 1, SITE_A);
        assertEq(_info(id).held, 3);
    }

    /// @dev Many wallets racing for the last seats in one block: exactly `capacity` tickets exist.
    function test_concurrentBuyersNeverExceedCapacity() public {
        uint256 id = _createEvent(5, 1);
        address[] memory buyers = _holders(8);
        uint256 sold;
        for (uint256 i; i < buyers.length; ++i) {
            vm.prank(buyers[i]);
            try booking.book{value: PRICE}(id, 1, SITE_B) {
                ++sold;
            } catch {}
        }
        assertEq(sold, 5);
        assertEq(booking.eventTicketCount(id), 5);
        assertEq(booking.nextTicketId(), 6, "no duplicate or skipped ticket ids");
    }

    function test_quantityRules() public {
        uint256 id = _createEvent(10, 3);
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.InvalidQuantity.selector, 0));
        booking.book(id, 0, SITE_A);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.InvalidQuantity.selector, 4));
        booking.book{value: 4 * PRICE}(id, 4, SITE_A);
        booking.book{value: 2 * PRICE}(id, 2, SITE_A);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.WalletCapExceeded.selector, id, 2, 2, 3));
        booking.book{value: 2 * PRICE}(id, 2, SITE_B);
        vm.stopPrank();
    }

    function test_saleWindow() public {
        ZyloBooking.EventParams memory p = _params();
        p.salesStart = uint64(block.timestamp + 1 days);
        uint256 id = _create(p);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.SalesClosed.selector, id));
        booking.book{value: PRICE}(id, 1, SITE_A);

        vm.warp(p.salesStart); // inclusive start
        _book(alice, id, 1);
        vm.warp(p.salesEnd); // inclusive end
        _book(bob, id, 1);
        vm.warp(p.salesEnd + 1);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.SalesClosed.selector, id));
        booking.book{value: PRICE}(id, 1, SITE_A);
    }

    function test_pauseStopsBookingOnly() public {
        uint256 id = _createEvent();
        _book(alice, id, 1);
        vm.prank(organizer);
        booking.setPaused(id, true);

        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.EventIsPaused.selector, id));
        booking.book{value: PRICE}(id, 1, SITE_A);

        // Returns are never paused.
        _return(alice, 1);

        vm.prank(organizer);
        booking.setPaused(id, false);
        _book(bob, id, 1);
    }

    function test_revokedOrganizerCannotSell() public {
        uint256 id = _createEvent();
        vm.prank(admin);
        ops.revokeOperator(organizer, keccak256("revoked"));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotApprovedOrganizer.selector, organizer));
        booking.book{value: PRICE}(id, 1, SITE_A);
    }

    function test_unknownEvent() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.UnknownEvent.selector, 7));
        booking.book(7, 1, SITE_A);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.UnknownEvent.selector, 7));
        booking.getEvent(7);
        assertEq(booking.availableSeats(7), 0);
    }

    function test_nativePaymentMustBeExact() public {
        uint256 id = _createEvent();
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(TokenPayments.IncorrectNativeValue.selector, PRICE, PRICE - 1));
        booking.book{value: PRICE - 1}(id, 1, SITE_A);
        vm.expectRevert(
            abi.encodeWithSelector(TokenPayments.IncorrectNativeValue.selector, 2 * PRICE, 2 * PRICE + 1)
        );
        booking.book{value: 2 * PRICE + 1}(id, 2, SITE_A);
        vm.stopPrank();
    }

    function test_freeEvent() public {
        uint256 id = _createFree(4, 2);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TokenPayments.UnexpectedNativeValue.selector, 1));
        booking.book{value: 1}(id, 1, SITE_A);

        vm.prank(alice);
        booking.book(id, 2, SITE_A);
        ZyloBooking.EventInfo memory e = _info(id);
        assertEq(e.held, 2);
        assertEq(e.escrow, 0);
        assertEq(booking.totalReserved(NATIVE), 0);

        assertEq(_return(alice, 1), 0, "free return refunds nothing");
        assertEq(booking.heldBy(id, alice), 1);
    }

    function test_erc20Event() public {
        uint256 id = _createUsd(10, 2);
        uint256 price = _info(id).price;

        usd.mint(alice, 10 * price);
        vm.startPrank(alice);
        // No approval -> SafeERC20 bubbles the token's error.
        vm.expectRevert();
        booking.book(id, 1, SITE_A);
        usd.approve(address(booking), type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(TokenPayments.UnexpectedNativeValue.selector, 1));
        booking.book{value: 1}(id, 1, SITE_A);
        booking.book(id, 2, SITE_A);
        vm.stopPrank();

        assertEq(usd.balanceOf(alice), 8 * price, "pulled exactly price * quantity");
        assertEq(usd.balanceOf(address(booking)), 2 * price);
        assertEq(booking.totalReserved(address(usd)), 2 * price);
        assertEq(_info(id).escrow, 2 * price);
        assertEq(booking.totalReserved(NATIVE), 0);
    }

    function test_freeErc20EventRejectsNativeValue() public {
        ZyloBooking.EventParams memory p = _params();
        p.paymentToken = address(usd);
        p.price = 0;
        uint256 id = _create(p);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TokenPayments.UnexpectedNativeValue.selector, 5));
        booking.book{value: 5}(id, 1, SITE_A);
        vm.prank(alice);
        booking.book(id, 1, SITE_A);
    }

    function test_feeOnTransferTokenCannotUnderfundEscrow() public {
        ZyloBooking.EventParams memory p = _params();
        p.paymentToken = address(feeToken);
        p.price = 100e18;
        uint256 id = _create(p);
        feeToken.mint(alice, 1_000e18);
        vm.startPrank(alice);
        feeToken.approve(address(booking), type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(TokenPayments.ReceivedAmountMismatch.selector, 100e18, 99e18));
        booking.book(id, 1, SITE_A);
        vm.stopPrank();
        assertEq(booking.totalReserved(address(feeToken)), 0);
    }

    /// @dev Smart-contract wallets that hold an Agent ID book like EOAs (no onERC721Received
    ///      callback is required because tickets are minted with _mint).
    function test_contractWalletHolderCanBook() public {
        MockERC1271Wallet wallet = new MockERC1271Wallet(alice);
        vm.prank(admin);
        registry.mint(address(wallet));
        vm.deal(address(wallet), 1 ether);
        uint256 id = _createEvent();
        _book(address(wallet), id, 1);
        assertEq(booking.ownerOf(1), address(wallet));
    }

    function test_allowanceViews() public {
        uint256 id = _createEvent(10, 3);
        assertEq(booking.remainingAllowance(id, alice), 3);
        _book(alice, id, 2);
        assertEq(booking.remainingAllowance(id, alice), 1);
        assertEq(booking.heldBy(id, alice), 2);
        _return(alice, 1);
        assertEq(booking.remainingAllowance(id, alice), 2, "a return restores allowance");
        assertEq(booking.bookedBy(id, alice), 2, "lifetime bookings are kept");
        assertEq(booking.identityKey(alice), bytes32(uint256(uint160(alice))));
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.UnknownEvent.selector, 9));
        booking.remainingAllowance(9, alice);
    }
}
