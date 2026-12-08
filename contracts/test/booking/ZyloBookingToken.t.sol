// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ZyloBookingBase} from "./ZyloBookingBase.t.sol";
import {ZyloBooking} from "../../src/booking/ZyloBooking.sol";
import {IERC721Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";

/// @notice Tickets are locked ERC-721s (ERC-5192): no transfers, no approvals; plus the read
///         API the SDK, storefronts and assistants rely on.
contract ZyloBookingTokenTest is ZyloBookingBase {
    uint256 internal id;

    function setUp() public override {
        super.setUp();
        id = _createEvent();
        _book(alice, id, 2); // tickets 1, 2
        _book(bob, id, 1); // ticket 3
    }

    function test_transfersRevert() public {
        vm.startPrank(alice);
        vm.expectRevert(ZyloBooking.TicketsNonTransferable.selector);
        booking.transferFrom(alice, bob, 1);
        vm.expectRevert(ZyloBooking.TicketsNonTransferable.selector);
        booking.safeTransferFrom(alice, bob, 1);
        vm.expectRevert(ZyloBooking.TicketsNonTransferable.selector);
        booking.safeTransferFrom(alice, bob, 1, "");
        vm.expectRevert(ZyloBooking.TicketsNonTransferable.selector);
        booking.transferFrom(alice, alice, 1);
        vm.stopPrank();

        // A third party gets nowhere either.
        vm.prank(bob);
        vm.expectRevert(ZyloBooking.TicketsNonTransferable.selector);
        booking.transferFrom(alice, bob, 1);

        // Burning through transfer-to-zero is not a backdoor around the return flow.
        vm.prank(alice);
        vm.expectRevert(ZyloBooking.TicketsNonTransferable.selector);
        booking.transferFrom(alice, address(0), 1);

        assertEq(booking.ownerOf(1), alice);
        assertEq(booking.balanceOf(alice), 2);
    }

    function test_approvalsRevert() public {
        vm.startPrank(alice);
        vm.expectRevert(ZyloBooking.TicketsNonTransferable.selector);
        booking.approve(bob, 1);
        vm.expectRevert(ZyloBooking.TicketsNonTransferable.selector);
        booking.setApprovalForAll(bob, true);
        // Clearing is harmless and allowed.
        booking.approve(address(0), 1);
        booking.setApprovalForAll(bob, false);
        vm.stopPrank();
        assertEq(booking.getApproved(1), address(0));
        assertFalse(booking.isApprovedForAll(alice, bob));
        // Unknown tickets still read as unknown.
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, 99));
        booking.getApproved(99);
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, 99));
        booking.approve(address(0), 99);
    }

    function test_lockedAndInterfaces() public {
        assertTrue(booking.locked(1));
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, 99));
        booking.locked(99);
        _return(alice, 2);
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, 2));
        booking.locked(2);

        assertTrue(booking.supportsInterface(0xb45a3c0e), "ERC-5192");
        assertTrue(booking.supportsInterface(0x80ac58cd), "ERC-721");
        assertTrue(booking.supportsInterface(0x5b5e139f), "ERC-721 metadata");
        assertTrue(booking.supportsInterface(0x01ffc9a7), "ERC-165");
        assertFalse(booking.supportsInterface(0x780e9d63), "not enumerable");
        assertFalse(booking.supportsInterface(0xffffffff));
    }

    function test_metadata() public {
        assertEq(booking.name(), "Zylo Ticket");
        assertEq(booking.symbol(), "ZTIX");
        assertEq(booking.tokenURI(1), "ipfs://bafy-details");
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, 99));
        booking.tokenURI(99);
    }

    function test_ticketViews() public {
        uint256 e2 = _createFree(5, 2);
        _book(alice, e2, 1); // ticket 4
        _return(alice, 2);

        uint256[] memory mine = booking.ticketsOf(alice);
        assertEq(mine.length, 3, "history includes returned tickets");
        assertEq(mine[0], 1);
        assertEq(mine[1], 2);
        assertEq(mine[2], 4);
        assertEq(booking.ticketsOf(mallory).length, 0);

        (ZyloBooking.Ticket memory t, address holder) = booking.getTicket(4);
        assertEq(t.eventId, e2);
        assertEq(holder, alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.UnknownTicket.selector, 0));
        booking.getTicket(0);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.UnknownTicket.selector, 5));
        booking.getTicket(5);
    }

    function test_eventTicketsPagination() public view {
        assertEq(booking.eventTicketCount(id), 3);
        uint256[] memory page = booking.eventTickets(id, 0, 2);
        assertEq(page.length, 2);
        assertEq(page[0], 1);
        assertEq(page[1], 2);
        page = booking.eventTickets(id, 2, 10);
        assertEq(page.length, 1);
        assertEq(page[0], 3);
        assertEq(booking.eventTickets(id, 3, 10).length, 0);
        assertEq(booking.eventTickets(id, 0, 0).length, 0);
        assertEq(booking.eventTickets(99, 0, 10).length, 0);
        // Regression: "the rest" (limit = max) used to overflow for any offset > 0.
        page = booking.eventTickets(id, 1, type(uint256).max);
        assertEq(page.length, 2);
        assertEq(page[0], 2);
        assertEq(booking.eventTickets(id, type(uint256).max, type(uint256).max).length, 0);
    }

    function test_misc() public view {
        assertEq(booking.eventCount(), 1);
        assertEq(booking.nextEventId(), 2);
        assertEq(address(booking.OPERATORS()), address(ops));
        assertEq(address(booking.AGENT_ID_REGISTRY()), address(registry));
        assertEq(booking.SCANNER_ROLE(), SCANNER_ROLE);
        assertTrue(booking.isPaymentToken(NATIVE));
        assertTrue(booking.isPaymentToken(address(usd)));
        assertEq(booking.waitlistLength(id), 0);
        (ZyloBooking.WaitState s, uint256 pos, uint64 exp) = booking.waitlistStatus(id, alice);
        assertEq(uint8(s), uint8(ZyloBooking.WaitState.None));
        assertEq(pos + exp, 0);
        assertEq(booking.surplus(NATIVE), 0, "every wei held is owed to an event");
    }
}
