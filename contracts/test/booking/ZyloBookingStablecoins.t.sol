// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ZyloBookingBase} from "./ZyloBookingBase.t.sol";
import {ZyloBooking} from "../../src/booking/ZyloBooking.sol";
import {TokenPayments} from "../../src/core/TokenPayments.sol";
import {MockERC20} from "../../src/mocks/MockERC20.sol";

/// @notice Events priced in US dollars (paymentToken = ANY_USD): guests pay with any of the
///         deployment's USD stablecoins (here usdt and usdc), every ticket remembers its coin,
///         refunds go back in that coin, and the organizer is paid per coin. Plus the
///         constructor's stablecoin checks.
contract ZyloBookingStablecoinsTest is ZyloBookingBase {
    uint256 internal id;
    uint256 internal fee;

    function setUp() public override {
        super.setUp();
        id = _createAnyUsd(10, 2);
        fee = (uint256(USD_PRICE) * FEE_BPS) / 10_000;
    }

    function _redeem(address holder, uint256 ticketId) internal {
        vm.prank(holder);
        booking.presentTicket(ticketId, bytes32(ticketId));
        vm.prank(organizer);
        booking.redeemPresented(ticketId, bytes32(ticketId));
    }

    function _deploy(address[] memory erc20Tokens, address[] memory coins) internal returns (ZyloBooking) {
        return new ZyloBooking(address(registry), address(ops), address(0), erc20Tokens, coins);
    }

    function _addrs(address a) internal pure returns (address[] memory l) {
        l = new address[](1);
        l[0] = a;
    }

    function _addrs(address a, address b) internal pure returns (address[] memory l) {
        l = new address[](2);
        (l[0], l[1]) = (a, b);
    }

    // ------------------------------------------------------------ views

    function test_viewsDescribeTheCoins() public {
        assertEq(booking.ANY_USD(), ANY_USD);
        address[] memory coins = booking.usdStablecoins();
        assertEq(coins.length, 2);
        assertEq(coins[0], address(usdt));
        assertEq(coins[1], address(usdc));
        assertTrue(booking.isUsdStablecoin(address(usdt)));
        assertTrue(booking.isUsdStablecoin(address(usdc)));
        assertFalse(booking.isUsdStablecoin(address(usd)), "single-event token is not a USD stablecoin");
        assertTrue(booking.isPaymentToken(address(usdt)), "stablecoins are payment tokens too");
        assertFalse(booking.isPaymentToken(ANY_USD), "the marker is not a token");

        assertTrue(booking.acceptsPaymentToken(id, address(usdt)));
        assertTrue(booking.acceptsPaymentToken(id, address(usdc)));
        assertFalse(booking.acceptsPaymentToken(id, NATIVE));
        assertFalse(booking.acceptsPaymentToken(id, address(usd)));
        assertFalse(booking.acceptsPaymentToken(id, ANY_USD));
        assertFalse(booking.acceptsPaymentToken(99, address(usdt)), "unknown event accepts nothing");

        uint256 bnbEvent = _createEvent();
        uint256 usdEvent = _createUsd(10, 2);
        assertTrue(booking.acceptsPaymentToken(bnbEvent, NATIVE));
        assertFalse(booking.acceptsPaymentToken(bnbEvent, address(usdt)));
        assertTrue(booking.acceptsPaymentToken(usdEvent, address(usd)));
        assertFalse(booking.acceptsPaymentToken(usdEvent, address(usdt)));
        assertFalse(booking.acceptsPaymentToken(99, NATIVE), "unknown event accepts nothing, BNB included");

        coins = booking.paymentTokensOf(id);
        assertEq(coins.length, 2);
        assertEq(coins[0], address(usdt));
        assertEq(coins[1], address(usdc));
        coins = booking.paymentTokensOf(bnbEvent);
        assertEq(coins.length, 1);
        assertEq(coins[0], NATIVE);
        coins = booking.paymentTokensOf(usdEvent);
        assertEq(coins.length, 1);
        assertEq(coins[0], address(usd));
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.UnknownEvent.selector, 99));
        booking.paymentTokensOf(99);

        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.UnknownTicket.selector, 1));
        booking.ticketPaymentToken(1);
    }

    function test_singleCoinEventsReportTheirCoinPerTicket() public {
        uint256 bnbEvent = _createEvent();
        uint256 usdEvent = _createUsd(10, 2);
        uint256 t1 = _book(alice, bnbEvent, 1);
        uint256 t2 = _book(alice, usdEvent, 1);
        uint256 t3 = _bookWith(bob, usdEvent, 1, address(usd)); // bookWithToken, event's own coin
        uint256 t4 = _bookWith(bob, bnbEvent, 1, NATIVE);
        assertEq(booking.ticketPaymentToken(t1), NATIVE);
        assertEq(booking.ticketPaymentToken(t2), address(usd));
        assertEq(booking.ticketPaymentToken(t3), address(usd));
        assertEq(booking.ticketPaymentToken(t4), NATIVE);
        assertEq(booking.escrowOf(usdEvent, address(usd)), 2 * 25e18);
        assertEq(booking.activeOf(usdEvent, address(usd)), 2);
        assertEq(booking.escrowOf(bnbEvent, NATIVE), 2 * PRICE);
        assertEq(booking.activeOf(bnbEvent, NATIVE), 2);
        _assertEventBooks(bnbEvent);
        _assertEventBooks(usdEvent);
    }

    // ------------------------------------------------------------ booking

    function test_bookWithTwoCoinsInOneEvent() public {
        usdt.mint(alice, 2 * USD_PRICE);
        vm.prank(alice);
        usdt.approve(address(booking), 2 * USD_PRICE);
        vm.expectEmit(address(booking));
        emit ZyloBooking.TicketsBooked(id, alice, SITE_A, 1, 2, 2 * USD_PRICE, false, address(usdt));
        vm.prank(alice);
        assertEq(booking.bookWithToken(id, 2, SITE_A, address(usdt)), 1);
        assertEq(usdt.balanceOf(alice), 0, "exactly price * quantity pulled");

        usdc.mint(bob, USD_PRICE);
        vm.prank(bob);
        usdc.approve(address(booking), USD_PRICE);
        vm.expectEmit(address(booking));
        emit ZyloBooking.TicketsBooked(id, bob, SITE_B, 3, 1, USD_PRICE, false, address(usdc));
        vm.prank(bob);
        booking.bookWithToken(id, 1, SITE_B, address(usdc));

        ZyloBooking.EventInfo memory e = _info(id);
        assertEq(e.escrow, 3 * USD_PRICE);
        assertEq(e.active, 3);
        assertEq(booking.escrowOf(id, address(usdt)), 2 * USD_PRICE);
        assertEq(booking.escrowOf(id, address(usdc)), USD_PRICE);
        assertEq(booking.activeOf(id, address(usdt)), 2);
        assertEq(booking.activeOf(id, address(usdc)), 1);
        assertEq(booking.totalReserved(address(usdt)), 2 * USD_PRICE);
        assertEq(booking.totalReserved(address(usdc)), USD_PRICE);
        assertEq(usdt.balanceOf(address(booking)), 2 * USD_PRICE);
        assertEq(usdc.balanceOf(address(booking)), USD_PRICE);
        assertEq(booking.ticketPaymentToken(1), address(usdt));
        assertEq(booking.ticketPaymentToken(2), address(usdt));
        assertEq(booking.ticketPaymentToken(3), address(usdc));
        assertEq(booking.heldBy(id, alice), 2);
        _assertEventBooks(id);
    }

    function test_bookWithoutCoinOrWithWrongCoinReverts() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.PaymentTokenRequired.selector, id));
        booking.book(id, 1, SITE_A);

        address[4] memory wrong = [NATIVE, address(usd), ANY_USD, makeAddr("notAToken")];
        for (uint256 i; i < wrong.length; ++i) {
            vm.prank(alice);
            vm.expectRevert(
                abi.encodeWithSelector(ZyloBooking.PaymentTokenNotAccepted.selector, id, wrong[i])
            );
            booking.bookWithToken(id, 1, SITE_A, wrong[i]);
        }
        // BNB with a value does not sneak in either.
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.PaymentTokenNotAccepted.selector, id, NATIVE));
        booking.bookWithToken{value: USD_PRICE}(id, 1, SITE_A, NATIVE);

        // Single-coin events only take their own coin through bookWithToken.
        uint256 bnbEvent = _createEvent();
        uint256 usdEvent = _createUsd(10, 2);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloBooking.PaymentTokenNotAccepted.selector, bnbEvent, address(usdt))
        );
        booking.bookWithToken(bnbEvent, 1, SITE_A, address(usdt));
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloBooking.PaymentTokenNotAccepted.selector, usdEvent, address(usdc))
        );
        booking.bookWithToken(usdEvent, 1, SITE_A, address(usdc));
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloBooking.PaymentTokenNotAccepted.selector, usdEvent, NATIVE)
        );
        booking.bookWithToken{value: 1}(usdEvent, 1, SITE_A, NATIVE);

        // Unknown events and wallets without an Agent ID fail as with `book`.
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.UnknownEvent.selector, 99));
        booking.bookWithToken(99, 1, SITE_A, address(usdt));
        vm.prank(mallory);
        vm.expectRevert();
        booking.bookWithToken(id, 1, SITE_A, address(usdt));

        assertEq(_info(id).active, 0);
    }

    function test_nativeValueWithErc20Reverts() public {
        usdt.mint(alice, USD_PRICE);
        vm.prank(alice);
        usdt.approve(address(booking), USD_PRICE);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TokenPayments.UnexpectedNativeValue.selector, 1));
        booking.bookWithToken{value: 1}(id, 1, SITE_A, address(usdt));

        uint256 usdEvent = _createUsd(10, 2);
        usd.mint(alice, 25e18);
        vm.prank(alice);
        usd.approve(address(booking), 25e18);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TokenPayments.UnexpectedNativeValue.selector, 1 ether));
        booking.book{value: 1 ether}(usdEvent, 1, SITE_A);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TokenPayments.UnexpectedNativeValue.selector, 1));
        booking.bookWithToken{value: 1}(usdEvent, 1, SITE_A, address(usd));

        // Free event through bookWithToken: no value either.
        uint256 free = _createFree(5, 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TokenPayments.UnexpectedNativeValue.selector, 1));
        booking.bookWithToken{value: 1}(free, 1, SITE_A, NATIVE);
        vm.prank(alice);
        booking.bookWithToken(free, 1, SITE_A, NATIVE);
    }

    function test_missingApprovalReverts() public {
        usdt.mint(alice, USD_PRICE);
        vm.prank(alice);
        vm.expectRevert();
        booking.bookWithToken(id, 1, SITE_A, address(usdt));
        assertEq(usdt.balanceOf(alice), USD_PRICE);
    }

    // ------------------------------------------------------------ returns and refunds

    function test_returnRefundsInTheTicketsCoin() public {
        _bookWith(alice, id, 1, address(usdt)); // 1
        _bookWith(bob, id, 1, address(usdc)); // 2

        vm.expectEmit(address(booking));
        emit ZyloBooking.TicketReturned(id, 2, bob, USD_PRICE - fee, address(usdc));
        assertEq(_return(bob, 2), USD_PRICE - fee);
        assertEq(usdc.balanceOf(bob), USD_PRICE - fee, "refund in usdc");
        assertEq(usdt.balanceOf(bob), 0);
        assertEq(booking.escrowOf(id, address(usdc)), fee, "fee stays in usdc");
        assertEq(booking.activeOf(id, address(usdc)), 0);
        assertEq(booking.escrowOf(id, address(usdt)), USD_PRICE, "usdt untouched");
        assertEq(booking.ticketPaymentToken(2), address(usdc), "coin kept after return");

        vm.expectEmit(address(booking));
        emit ZyloBooking.TicketReturned(id, 1, alice, USD_PRICE - fee, address(usdt));
        _return(alice, 1);
        assertEq(usdt.balanceOf(alice), USD_PRICE - fee, "refund in usdt");
        assertEq(usdc.balanceOf(alice), 0);
        assertEq(booking.escrowOf(id, address(usdt)), fee);
        assertEq(booking.totalReserved(address(usdt)), fee);
        assertEq(booking.totalReserved(address(usdc)), fee);
        assertEq(usdt.balanceOf(address(booking)), fee);
        assertEq(usdc.balanceOf(address(booking)), fee);
        _assertEventBooks(id);
    }

    function test_cancelRefundsInTheTicketsCoin() public {
        _bookWith(alice, id, 2, address(usdt)); // 1, 2
        _bookWith(bob, id, 1, address(usdc)); // 3
        _cancel(id);

        vm.expectEmit(address(booking));
        emit ZyloBooking.TicketRefunded(id, 3, bob, USD_PRICE, address(usdc));
        vm.prank(organizer); // the organizer may push the refund; it goes to the holder
        assertEq(booking.claimRefund(3), USD_PRICE);
        assertEq(usdc.balanceOf(bob), USD_PRICE);
        assertEq(usdc.balanceOf(organizer), 0);

        vm.expectEmit(address(booking));
        emit ZyloBooking.TicketRefunded(id, 1, alice, USD_PRICE, address(usdt));
        vm.prank(alice);
        booking.claimRefund(1);
        vm.prank(alice);
        booking.claimRefund(2);
        assertEq(usdt.balanceOf(alice), 2 * USD_PRICE);
        assertEq(_info(id).escrow, 0);
        assertEq(booking.totalReserved(address(usdt)), 0);
        assertEq(booking.totalReserved(address(usdc)), 0);
        _assertEventBooks(id);
    }

    // ------------------------------------------------------------ organizer proceeds

    function test_withdrawAfterSettlementPaysEveryCoin() public {
        _bookWith(alice, id, 2, address(usdt)); // 1, 2
        _bookWith(bob, id, 1, address(usdc)); // 3
        _bookWith(bob, id, 1, address(usdt)); // 4
        _return(bob, 3); // fee stays in usdc

        assertEq(booking.withdrawable(id), 0, "nothing before settlement");
        assertEq(booking.withdrawableIn(id, address(usdt)), 0);
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NothingToWithdraw.selector, id));
        booking.withdrawProceeds(id);

        vm.warp(booking.settlesAt(id));
        assertEq(booking.withdrawableIn(id, address(usdt)), 3 * USD_PRICE);
        assertEq(booking.withdrawableIn(id, address(usdc)), fee);
        assertEq(booking.withdrawableIn(id, address(usd)), 0, "not one of the event's coins");
        assertEq(booking.withdrawable(id), 3 * USD_PRICE + fee);
        _assertEventBooks(id);

        vm.prank(rival);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotOrganizer.selector, id, rival));
        booking.withdrawProceeds(id);

        vm.expectEmit(address(booking));
        emit ZyloBooking.ProceedsWithdrawn(id, organizer, address(usdt), 3 * USD_PRICE);
        vm.expectEmit(address(booking));
        emit ZyloBooking.ProceedsWithdrawn(id, organizer, address(usdc), fee);
        vm.prank(organizer);
        assertEq(booking.withdrawProceeds(id), 3 * USD_PRICE + fee, "sum over coins");

        assertEq(usdt.balanceOf(organizer), 3 * USD_PRICE);
        assertEq(usdc.balanceOf(organizer), fee);
        ZyloBooking.EventInfo memory e = _info(id);
        assertEq(e.escrow, 0);
        assertEq(e.withdrawn, 3 * USD_PRICE + fee);
        assertEq(booking.totalReserved(address(usdt)), 0);
        assertEq(booking.totalReserved(address(usdc)), 0);
        assertEq(usdt.balanceOf(address(booking)), 0);
        assertEq(usdc.balanceOf(address(booking)), 0);

        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NothingToWithdraw.selector, id));
        booking.withdrawProceeds(id);
        _assertEventBooks(id);
    }

    function test_withdrawProceedsInOneCoin() public {
        _bookWith(alice, id, 1, address(usdt));
        _bookWith(bob, id, 2, address(usdc));

        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NothingToWithdraw.selector, id));
        booking.withdrawProceedsIn(id, address(usdc));

        vm.warp(booking.settlesAt(id));
        vm.prank(rival);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotOrganizer.selector, id, rival));
        booking.withdrawProceedsIn(id, address(usdc));

        vm.expectEmit(address(booking));
        emit ZyloBooking.ProceedsWithdrawn(id, organizer, address(usdc), 2 * USD_PRICE);
        vm.prank(organizer);
        assertEq(booking.withdrawProceedsIn(id, address(usdc)), 2 * USD_PRICE);
        assertEq(usdc.balanceOf(organizer), 2 * USD_PRICE);
        assertEq(usdt.balanceOf(organizer), 0, "other coins untouched");
        assertEq(booking.escrowOf(id, address(usdt)), USD_PRICE);
        assertEq(booking.withdrawable(id), USD_PRICE);
        _assertEventBooks(id);

        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NothingToWithdraw.selector, id));
        booking.withdrawProceedsIn(id, address(usdc));
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NothingToWithdraw.selector, id));
        booking.withdrawProceedsIn(id, address(usd));

        // Withdrawing proceeds rules out a later cancellation, as before.
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.CannotCancel.selector, id));
        booking.cancelEvent(id);

        // The rest comes through withdrawProceeds, one coin only.
        vm.recordLogs();
        vm.prank(organizer);
        assertEq(booking.withdrawProceeds(id), USD_PRICE);
        assertEq(vm.getRecordedLogs().length, 2, "one ProceedsWithdrawn + one usdt Transfer");
        assertEq(usdt.balanceOf(organizer), USD_PRICE);
        assertEq(_info(id).withdrawn, 3 * USD_PRICE);
        _assertEventBooks(id);
    }

    function test_withdrawAfterCancelLeavesActiveTimesPricePerCoin() public {
        (address carol,) = _holder("carol");
        _bookWith(alice, id, 2, address(usdt)); // 1, 2
        _bookWith(bob, id, 1, address(usdc)); // 3
        _bookWith(bob, id, 1, address(usdt)); // 4
        _bookWith(carol, id, 2, address(usdc)); // 5, 6
        _return(bob, 4); // usdt keeps a fee
        _grantScanner(bytes32(id));
        _redeem(alice, 1); // a redeemed usdt ticket is the organizer's even after a cancel
        _return(carol, 6); // usdc keeps a fee
        _cancel(id);

        // usdt: escrow = 2 tickets (1 redeemed, 2 active) + fee; liability = 1 * price
        assertEq(booking.escrowOf(id, address(usdt)), 2 * USD_PRICE + fee);
        assertEq(booking.activeOf(id, address(usdt)), 1);
        assertEq(booking.withdrawableIn(id, address(usdt)), USD_PRICE + fee);
        // usdc: escrow = 2 active tickets + fee; liability = 2 * price
        assertEq(booking.escrowOf(id, address(usdc)), 2 * USD_PRICE + fee);
        assertEq(booking.activeOf(id, address(usdc)), 2);
        assertEq(booking.withdrawableIn(id, address(usdc)), fee);
        assertEq(booking.withdrawable(id), USD_PRICE + 2 * fee);
        _assertEventBooks(id);

        vm.prank(organizer);
        assertEq(booking.withdrawProceeds(id), USD_PRICE + 2 * fee);
        assertEq(usdt.balanceOf(organizer), USD_PRICE + fee);
        assertEq(usdc.balanceOf(organizer), fee);
        assertEq(booking.escrowOf(id, address(usdt)), USD_PRICE, "exactly active * price left in usdt");
        assertEq(booking.escrowOf(id, address(usdc)), 2 * USD_PRICE, "exactly active * price left in usdc");
        assertEq(booking.withdrawable(id), 0);
        _assertEventBooks(id);

        // Every remaining refund is still payable, each in its own coin.
        uint256 bobUsdc = usdc.balanceOf(bob);
        vm.prank(alice);
        booking.claimRefund(2);
        vm.prank(bob);
        booking.claimRefund(3);
        vm.prank(carol);
        booking.claimRefund(5);
        assertEq(usdc.balanceOf(bob), bobUsdc + USD_PRICE);
        assertEq(usdc.balanceOf(carol), (USD_PRICE - fee) + USD_PRICE);
        assertEq(_info(id).escrow, 0);
        assertEq(booking.totalReserved(address(usdt)), 0);
        assertEq(booking.totalReserved(address(usdc)), 0);
        assertEq(usdt.balanceOf(address(booking)), 0);
        assertEq(usdc.balanceOf(address(booking)), 0);
        _assertEventBooks(id);
    }

    // ------------------------------------------------------------ waitlist

    function test_waitlistOfferClaimedWithBookWithToken() public {
        uint256 small = _createAnyUsd(2, 1);
        address[] memory buyers = _sellOut(small); // both paid in usdt
        (address w,) = _holder("waiter");
        _join(w, small);
        _return(buyers[0], booking.ticketsOf(buyers[0])[0]);
        (ZyloBooking.WaitState s,,) = booking.waitlistStatus(small, w);
        assertEq(uint8(s), uint8(ZyloBooking.WaitState.Offered));

        vm.prank(w);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.PaymentTokenRequired.selector, small));
        booking.book(small, 1, SITE_B);

        uint256 next = booking.nextTicketId();
        usdc.mint(w, USD_PRICE);
        vm.prank(w);
        usdc.approve(address(booking), USD_PRICE);
        vm.expectEmit(address(booking));
        emit ZyloBooking.TicketsBooked(small, w, SITE_B, next, 1, USD_PRICE, true, address(usdc));
        vm.prank(w);
        booking.bookWithToken(small, 1, SITE_B, address(usdc));

        assertEq(booking.ticketPaymentToken(next), address(usdc));
        assertEq(_info(small).reservedOffers, 0);
        assertEq(booking.activeOf(small, address(usdc)), 1);
        assertEq(booking.activeOf(small, address(usdt)), 1);
        _assertEventBooks(small);
    }

    // ------------------------------------------------------------ event creation

    function test_anyUsdEventNeedsAPrice() public {
        ZyloBooking.EventParams memory p = _params();
        p.paymentToken = ANY_USD;
        p.price = 0;
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.InvalidEventParams.selector, uint8(9)));
        booking.createEvent(p);
    }

    function test_anyUsdEventNeedsStablecoinsInTheDeployment() public {
        address[] memory none = new address[](0);
        ZyloBooking plain = _deploy(_addrs(address(usd)), none);
        assertEq(plain.usdStablecoins().length, 0);
        ZyloBooking.EventParams memory p = _params();
        p.paymentToken = ANY_USD;
        p.price = USD_PRICE;
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.InvalidEventParams.selector, uint8(9)));
        plain.createEvent(p);

        // Single-coin events still work there.
        p.paymentToken = address(usd);
        vm.prank(organizer);
        plain.createEvent(p);
    }

    function test_eventCanBePricedInOneStablecoin() public {
        ZyloBooking.EventParams memory p = _params();
        p.paymentToken = address(usdc);
        p.price = 7e18;
        uint256 only = _create(p);
        assertFalse(booking.acceptsPaymentToken(only, address(usdt)));
        uint256 t = _book(alice, only, 1); // plain book() pulls usdc
        assertEq(booking.ticketPaymentToken(t), address(usdc));
        assertEq(booking.escrowOf(only, address(usdc)), 7e18);
        _assertEventBooks(only);
    }

    // ------------------------------------------------------------ deployment checks

    function test_constructorRejectsBadStablecoins() public {
        address[] memory none = new address[](0);
        MockERC20 six = new MockERC20("Six", "SIX", 6);
        address eoa = makeAddr("eoa");

        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.InvalidUsdStablecoin.selector, address(six)));
        _deploy(none, _addrs(address(usdt), address(six)));

        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.InvalidUsdStablecoin.selector, address(usdt)));
        _deploy(none, _addrs(address(usdt), address(usdt)));

        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.InvalidUsdStablecoin.selector, eoa));
        _deploy(none, _addrs(eoa));

        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.InvalidUsdStablecoin.selector, address(0)));
        _deploy(none, _addrs(address(0)));

        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.InvalidUsdStablecoin.selector, ANY_USD));
        _deploy(none, _addrs(ANY_USD));

        // A contract without decimals() is not a stablecoin.
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.InvalidUsdStablecoin.selector, address(ops)));
        _deploy(none, _addrs(address(ops)));

        // The marker cannot be smuggled in as a plain ERC-20 either.
        vm.expectRevert(abi.encodeWithSelector(TokenPayments.TokenNotAllowed.selector, ANY_USD));
        _deploy(_addrs(ANY_USD), none);
    }

    function test_constructorCapsTheStablecoinList() public {
        address[] memory none = new address[](0);
        address[] memory nine = new address[](9);
        for (uint256 i; i < 9; ++i) {
            nine[i] = address(new MockERC20("Coin", "C", 18));
        }
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.TooManyUsdStablecoins.selector, 9));
        _deploy(none, nine);

        address[] memory eight = new address[](8);
        for (uint256 i; i < 8; ++i) {
            eight[i] = nine[i];
        }
        ZyloBooking full = _deploy(none, eight);
        assertEq(full.usdStablecoins().length, 8);
    }

    function test_stablecoinMayAlsoBeAPlainPaymentToken() public {
        ZyloBooking both = _deploy(_addrs(address(usdt)), _addrs(address(usdt), address(usdc)));
        assertTrue(both.isPaymentToken(address(usdt)));
        assertTrue(both.isPaymentToken(address(usdc)));
        assertTrue(both.isUsdStablecoin(address(usdt)));
        assertEq(both.usdStablecoins().length, 2);

        ZyloBooking.EventParams memory p = _params();
        p.paymentToken = address(usdt);
        p.price = USD_PRICE;
        vm.prank(organizer);
        both.createEvent(p);
        p.paymentToken = ANY_USD;
        vm.prank(organizer);
        both.createEvent(p);
    }

    function test_feeOnTransferStablecoinIsRejectedAtPayment() public {
        address[] memory none = new address[](0);
        ZyloBooking fot = _deploy(none, _addrs(address(feeToken)));
        ZyloBooking.EventParams memory p = _params();
        p.paymentToken = ANY_USD;
        p.price = 10e18;
        vm.prank(organizer);
        uint256 e = fot.createEvent(p);

        feeToken.mint(alice, 10e18);
        vm.prank(alice);
        feeToken.approve(address(fot), 10e18);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TokenPayments.ReceivedAmountMismatch.selector, 10e18, 9.9e18));
        fot.bookWithToken(e, 1, SITE_A, address(feeToken));
        assertEq(fot.getEvent(e).active, 0);
    }
}
