// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {stdError} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {ZyloRoomsBase} from "./ZyloRoomsBase.t.sol";
import {ZyloBooking} from "../../src/booking/ZyloBooking.sol";
import {ZyloRooms} from "../../src/booking/ZyloRooms.sol";
import {TokenPayments} from "../../src/core/TokenPayments.sol";

/// @dev ERC-777-style sender hook (what an upgraded stablecoin could add).
interface ISenderHook {
    function tokensToSend(address to, uint256 amount) external;
}

/// @dev 18-decimal stablecoin whose issuer controls it the way the real BSC coins' admins can
///      (FDUSD, USD1 and Binance-Peg USDC sit behind upgradeable proxies; FDUSD and USD1 can
///      pause and freeze): pause, per-address blacklist, a switchable 1 % transfer fee, and an
///      ERC-777-style `tokensToSend` hook on the sender (to model a future upgrade).
contract ControlledStable is ERC20 {
    bool public paused;
    bool public feeOn;
    mapping(address => bool) public blacklisted;
    mapping(address => bool) public senderHook;

    constructor() ERC20("Controlled USD", "cUSD") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function setPaused(bool p) external {
        paused = p;
    }

    function setFee(bool f) external {
        feeOn = f;
    }

    function setBlacklisted(address a, bool b) external {
        blacklisted[a] = b;
    }

    function setSenderHook(address a, bool b) external {
        senderHook[a] = b;
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0)) {
            require(!paused, "paused");
            require(!blacklisted[from] && !blacklisted[to], "blacklisted");
            if (senderHook[from]) ISenderHook(from).tokensToSend(to, value);
            if (feeOn) {
                uint256 fee = value / 100;
                super._update(from, address(0), fee);
                value -= fee;
            }
        }
        super._update(from, to, value);
    }
}

/// @dev An Agent ID holding contract wallet that runs one armed call from inside the
///      stablecoin's sender hook, i.e. while ZyloBooking is pulling its payment.
contract HookAttacker is ISenderHook {
    address public target;
    bytes public pending;
    bool public armed;

    function arm(address target_, bytes calldata data) external {
        target = target_;
        pending = data;
        armed = true;
    }

    function tokensToSend(address, uint256) external {
        if (!armed) return;
        armed = false;
        (bool ok, bytes memory ret) = target.call(pending);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    function exec(address to, bytes calldata data) external payable returns (bytes memory ret) {
        bool ok;
        (ok, ret) = to.call{value: msg.value}(data);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    receive() external payable {}
}

/// @title Security review PoCs for the "pay with any USD stablecoin" change.
/// @dev The fixture is the standard rooms/booking fixture, redeployed so the USD stablecoin
///      list is [usdt, usdc, ctl], where `ctl` is an issuer-controlled coin (see above).
///      Tests named `test_POC_*` demonstrate an open finding, `test_F*_fixed_*` prove a fixed one
///      stays fixed, and the others prove a property holds.
contract SecurityReviewTest is ZyloRoomsBase {
    ControlledStable internal ctl;
    bytes32 internal constant CH = keccak256("review");

    function setUp() public override {
        super.setUp();
        ctl = new ControlledStable();
        address[] memory tokens = new address[](2);
        tokens[0] = address(usd);
        tokens[1] = address(feeToken);
        address[] memory coins = new address[](3);
        coins[0] = address(usdt);
        coins[1] = address(usdc);
        coins[2] = address(ctl);
        address predictedRooms = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        booking = new ZyloBooking(address(registry), address(ops), predictedRooms, tokens, coins);
        rooms = new ZyloRooms(address(booking));
        assertEq(address(rooms), predictedRooms, "rooms predicted");
        vm.label(address(booking), "ZyloBooking");
        vm.label(address(rooms), "ZyloRooms");
        vm.label(address(ctl), "CTL");
    }

    // ================================================================ helpers

    function _bal(address coin, address who) internal view returns (uint256) {
        return coin == NATIVE ? who.balance : IERC20(coin).balanceOf(who);
    }

    /// @dev totalReserved[coin] == sum over events of escrowOf(event, coin), and the contract
    ///      holds at least that much of every coin.
    function _assertReservesBacked() internal view {
        address[4] memory coins = [NATIVE, address(usdt), address(usdc), address(ctl)];
        uint256 n = booking.eventCount();
        for (uint256 c; c < coins.length; ++c) {
            uint256 sum;
            for (uint256 id = 1; id <= n; ++id) {
                sum += booking.escrowOf(id, coins[c]);
            }
            assertEq(sum, booking.totalReserved(coins[c]), "totalReserved == sum escrowOf");
            assertGe(_bal(coins[c], address(booking)), booking.totalReserved(coins[c]), "reserve backed");
        }
    }

    function _redeemByOrganizer(address holder, uint256 ticketId) internal {
        bytes32 challenge = keccak256(abi.encode("door", ticketId));
        vm.prank(holder);
        booking.presentTicket(ticketId, challenge);
        vm.prank(organizer);
        booking.redeemPresented(ticketId, challenge);
    }

    function _newAttacker() internal returns (HookAttacker atk) {
        atk = new HookAttacker();
        vm.prank(admin);
        registry.mint(address(atk));
        vm.label(address(atk), "HookAttacker");
    }

    function _five(string memory tag) internal returns (address[] memory l) {
        l = new address[](5);
        for (uint256 i; i < 5; ++i) {
            l[i] = makeAddr(string.concat(tag, vm.toString(i)));
        }
    }

    // ================================================================ findings (PoCs)

    /// F1 (fixed): `_book` used to cache `_heldBy` and check seats BEFORE pulling the ERC-20
    /// payment and write the cached value back AFTER it. A coin that calls back the payer
    /// (ERC-777-style hook, e.g. after a proxy upgrade) could then open a room from inside the
    /// payment and overbook the event past its cap. The payment is now pulled last, so the
    /// reentrant room open sees the settled count and is refused, and the booking reverts.
    function test_F1_fixed_hookCoinReentrancyCannotOverbookOrBreakCap() public {
        uint256 id = _createAnyUsd(3, 2); // 3 seats, 2 per wallet, $5
        HookAttacker atk = _newAttacker();
        ctl.mint(address(atk), 2 * uint256(USD_PRICE));
        usdt.mint(address(atk), USD_PRICE);
        atk.exec(address(ctl), abi.encodeCall(IERC20.approve, (address(booking), type(uint256).max)));
        atk.exec(address(usdt), abi.encodeCall(IERC20.approve, (address(rooms), type(uint256).max)));
        ctl.setSenderHook(address(atk), true);

        // While booking 2 seats pays in ctl, try to open a 2-seat room (paying in usdt).
        atk.arm(
            address(rooms),
            abi.encodeCall(ZyloRooms.openRoomWithToken, (id, _list(carol), 0, CH, address(usdt)))
        );
        vm.expectRevert(
            abi.encodeWithSelector(
                ZyloBooking.WalletCapExceeded.selector, id, uint256(2), uint256(1), uint256(2)
            )
        );
        atk.exec(address(booking), abi.encodeCall(ZyloBooking.bookWithToken, (id, 2, CH, address(ctl))));

        ZyloBooking.EventInfo memory e = _info(id);
        assertEq(e.held, 0, "nothing booked");
        assertEq(booking.roomHeldSeats(id), 0, "no room seats held");
        assertEq(booking.heldBy(id, address(atk)), 0);
        assertEq(rooms.roomCount(), 0, "no room opened");
    }

    /// F1 (fixed, second impact): joining someone else's room from inside the payment used to
    /// leave the attacker's `heldBy` too low, so the victim's expired room could never be
    /// dissolved. With the payment pulled last, the count stays exact and the room dissolves.
    function test_F1_fixed_hookCoinReentrancyCannotLockAVictimRoom() public {
        uint256 id = _createAnyUsd(10, 2);
        HookAttacker atk = _newAttacker();
        uint256 roomId = _openWith(alice, id, _list(address(atk), bob), address(usdt));

        ctl.mint(address(atk), USD_PRICE);
        usdt.mint(address(atk), USD_PRICE);
        atk.exec(address(ctl), abi.encodeCall(IERC20.approve, (address(booking), type(uint256).max)));
        atk.exec(address(usdt), abi.encodeCall(IERC20.approve, (address(rooms), type(uint256).max)));
        ctl.setSenderHook(address(atk), true);
        atk.arm(address(rooms), abi.encodeCall(ZyloRooms.joinRoomWithToken, (roomId, address(usdt))));
        bytes memory ret =
            atk.exec(address(booking), abi.encodeCall(ZyloBooking.bookWithToken, (id, 1, CH, address(ctl))));
        uint256 ticketId = abi.decode(ret, (uint256));
        assertEq(booking.heldBy(id, address(atk)), 2, "1 ticket + 1 room seat, counted as 2");

        atk.exec(address(booking), abi.encodeCall(ZyloBooking.returnTicket, (ticketId)));
        assertEq(booking.heldBy(id, address(atk)), 1, "the pending room seat still counts");

        vm.warp(block.timestamp + 25 hours); // bob never joins; the room expires
        vm.prank(alice);
        rooms.dissolveRoom(roomId);
        assertEq(booking.roomHeldSeats(id), 0, "seats released");
        assertEq(booking.heldBy(id, address(atk)), 0);
        assertEq(booking.heldBy(id, alice), 0);
    }

    /// F2: a coin that is paused (or blacklists ZyloRooms/ZyloBooking) blocks every room in
    /// which ANY member paid with it: the final join reverts even when that joiner pays in a
    /// healthy coin, because `_fill` must move the paused coin. Losses are isolated (others
    /// get refunds after a dissolve; the paused coin's member waits for the unpause).
    function test_POC_F2_pausedCoinBlocksMixedRoomFill() public {
        uint256 id = _createAnyUsd(10, 2);
        uint256 roomId = _openWith(alice, id, _list(bob, carol), address(usdt));
        _joinRoomWith(bob, roomId, address(ctl));

        ctl.setPaused(true);
        _fund(carol, address(usdt), USD_PRICE);
        vm.prank(carol);
        vm.expectRevert(bytes("paused"));
        rooms.joinRoomWithToken(roomId, address(usdt));

        // Direct bookings in other coins are unaffected.
        _bookWith(dave, id, 1, address(usdt));

        _dissolve(alice, roomId);
        uint256 a0 = usdt.balanceOf(alice);
        _claimRoom(alice, roomId);
        assertEq(usdt.balanceOf(alice) - a0, USD_PRICE, "alice refunded in usdt");
        vm.prank(bob);
        vm.expectRevert(bytes("paused"));
        rooms.claimRoomRefund(roomId);

        ctl.setPaused(false);
        _claimRoom(bob, roomId);
        assertEq(ctl.balanceOf(bob), USD_PRICE, "bob refunded in ctl after unpause");
        _assertRoomSolvent();
        assertEq(ctl.balanceOf(address(rooms)), 0);
    }

    /// F2 (booking side): a coin that freezes ZyloBooking (or a frozen holder) only blocks that
    /// coin's refunds and payouts; `withdrawProceeds` (all coins) reverts while
    /// `withdrawProceedsIn` keeps the other coins flowing.
    function test_POC_F2_frozenCoinIsIsolatedPerCoinAndPerHolder() public {
        uint256 id = _createAnyUsd(10, 2);
        uint256 tUsdt = _bookWith(alice, id, 1, address(usdt));
        uint256 tCtl = _bookWith(bob, id, 1, address(ctl));
        uint256 tCtl2 = _bookWith(carol, id, 1, address(ctl));

        // Holder freeze: only bob's refund is blocked.
        ctl.setBlacklisted(bob, true);
        vm.prank(bob);
        vm.expectRevert(bytes("blacklisted"));
        booking.returnTicket(tCtl);
        _return(carol, tCtl2);
        _return(alice, tUsdt);
        ctl.setBlacklisted(bob, false);

        // Contract freeze: ctl bookings and payouts stop, other coins keep working.
        ctl.setBlacklisted(address(booking), true);
        ctl.mint(dave, USD_PRICE);
        vm.startPrank(dave);
        ctl.approve(address(booking), USD_PRICE);
        vm.expectRevert(bytes("blacklisted"));
        booking.bookWithToken(id, 1, CH, address(ctl));
        vm.stopPrank();
        _bookWith(dave, id, 1, address(usdc));

        vm.warp(booking.settlesAt(id));
        vm.prank(organizer);
        vm.expectRevert(bytes("blacklisted"));
        booking.withdrawProceeds(id);
        vm.prank(organizer);
        uint256 got = booking.withdrawProceedsIn(id, address(usdc));
        assertEq(got, USD_PRICE);
        vm.prank(organizer);
        booking.withdrawProceedsIn(id, address(usdt)); // alice's return fee
        assertGt(booking.withdrawableIn(id, address(ctl)), 0, "ctl proceeds wait for the unfreeze");
        _assertReservesBacked();
        _assertEventBooks(id);
    }

    /// F2 (upgrade to a transfer fee): balance-delta checks reject new deposits, and rooms
    /// already holding the coin can never fill (ZyloBooking receives 99 % and
    /// `_reserveFromSurplus` reverts). Refunds still go out (net of the token's fee) and the
    /// reserves stay consistent.
    function test_POC_F2_coinTurnsFeeOnTransferAfterDeposits() public {
        uint256 id = _createAnyUsd(10, 2);
        uint256 t = _bookWith(alice, id, 1, address(ctl));
        uint256 roomId = _openWith(bob, id, _list(carol), address(ctl));

        ctl.setFee(true);
        _fund(carol, address(usdt), USD_PRICE);
        vm.prank(carol);
        vm.expectRevert(); // InsufficientSurplus(ctl, 5e18, 4.95e18)
        rooms.joinRoomWithToken(roomId, address(usdt));

        _fund(dave, address(ctl), USD_PRICE);
        vm.prank(dave);
        vm.expectRevert(); // ReceivedAmountMismatch
        rooms.joinRoomWithToken(roomId, address(ctl));

        uint256 refund = _return(alice, t);
        assertEq(ctl.balanceOf(alice), refund - refund / 100, "holder nets the token's fee");
        _dissolve(bob, roomId);
        _claimRoom(bob, roomId);
        _assertReservesBacked();
        _assertEventBooks(id);
    }

    /// F3 (design): every ANY_USD event accepts every listed coin at par, forever. There is no
    /// per-event opt-out and no way to delist a coin that depegs or whose issuer is compromised;
    /// the organizer's only remedies are pausing or canceling the event.
    function test_POC_F3_depeggedCoinStillBuysAtPar() public {
        uint256 id = _createAnyUsd(4, 2);
        assertTrue(booking.acceptsPaymentToken(id, address(ctl)));
        // ctl "collapses" (anyone can mint it). Two wallets buy the whole event with it.
        _bookWith(alice, id, 2, address(ctl));
        _bookWith(bob, id, 2, address(ctl));
        assertEq(booking.availableSeats(id), 0, "sold out for worthless coin");

        vm.warp(booking.settlesAt(id));
        vm.prank(organizer);
        uint256 paid = booking.withdrawProceeds(id);
        assertEq(paid, 4 * uint256(USD_PRICE));
        assertEq(ctl.balanceOf(organizer), paid, "organizer was paid only in the collapsed coin");
    }

    /// F4 (pre-existing, rooms): one Agent ID holder holds `size` seats for the price of one
    /// refundable deposit, invites wallets that will never join, and can reopen immediately
    /// after dissolving. With k Agent IDs that is 6k seats withheld at no cost.
    function test_POC_F4_roomSeatHoarding() public {
        uint256 id = _createEvent(6, 1); // BNB, 6 seats, 1 per wallet
        (address hoarder,) = _holder("hoarder");
        address[] memory ghosts = _five("ghost");
        vm.prank(hoarder);
        uint256 roomId = rooms.openRoom{value: PRICE}(id, ghosts, 0, CH);
        assertEq(booking.availableSeats(id), 0);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.SoldOut.selector, id, 0, 1));
        booking.book{value: PRICE}(id, 1, CH);

        // Dissolve and re-open in the same block: no waitlist, so the seats never reach anyone.
        vm.startPrank(hoarder);
        rooms.dissolveRoom(roomId);
        rooms.claimRoomRefund(roomId);
        rooms.openRoom{value: PRICE}(id, ghosts, 0, CH);
        vm.stopPrank();
        assertEq(booking.availableSeats(id), 0, "still all held");
    }

    /// F5 (pre-existing, made likelier by per-coin payouts): once anything was withdrawn the
    /// event can no longer be canceled, so if the organizer is revoked after a partial
    /// (per-coin) withdrawal, the remaining coins' proceeds are stuck until re-approval.
    function test_POC_F5_revokedAfterPartialWithdrawStrandsOtherCoins() public {
        uint256 id = _createAnyUsd(10, 2);
        _bookWith(alice, id, 1, address(usdt));
        _bookWith(bob, id, 1, address(ctl));
        vm.warp(booking.settlesAt(id));
        ctl.setPaused(true); // or simply: the organizer withdraws one coin first
        vm.prank(organizer);
        booking.withdrawProceedsIn(id, address(usdt));
        ctl.setPaused(false);

        vm.prank(admin);
        ops.revokeOperator(organizer, bytes32("revoked"));
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotApprovedOrganizer.selector, organizer));
        booking.withdrawProceedsIn(id, address(ctl));
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.CannotCancel.selector, id));
        booking.cancelEvent(id);
        assertEq(booking.escrowOf(id, address(ctl)), USD_PRICE, "ctl proceeds stranded");
    }

    // ================================================================ properties that hold

    /// Mixed coins end to end: direct bookings, a room paid in three coins, a return (fee kept
    /// in the ticket's coin), a redemption, cancellation, refunds and the organizer's payout.
    /// Everyone gets back exactly what they paid in the coin they paid with, the organizer gets
    /// only the fee and the redeemed ticket, and every coin's books close at zero.
    function test_mixedCoinLifecycleClosesEveryCoinAtZero() public {
        uint256 id = _createAnyUsd(20, 3);
        uint256 p = USD_PRICE;
        uint256 fee = p * FEE_BPS / 10_000;

        uint256 a = _bookWith(alice, id, 2, address(usdt));
        uint256 b = _bookWith(bob, id, 1, address(usdc));
        uint256 d = _bookWith(dave, id, 1, address(ctl));
        uint256 roomId = _openWith(carol, id, _list(erin, frank), address(usdt));
        _joinRoomWith(erin, roomId, address(usdc));
        _joinRoomWith(frank, roomId, address(ctl));
        uint256 r = rooms.getRoom(roomId).firstTicketId;
        assertEq(booking.ticketPaymentToken(r), address(usdt));
        assertEq(booking.ticketPaymentToken(r + 1), address(usdc));
        assertEq(booking.ticketPaymentToken(r + 2), address(ctl));
        assertEq(booking.escrowOf(id, address(usdt)), 3 * p);
        assertEq(booking.escrowOf(id, address(usdc)), 2 * p);
        assertEq(booking.escrowOf(id, address(ctl)), 2 * p);
        _assertReservesBacked();
        _assertEventBooks(id);

        assertEq(_return(alice, a), p - fee);
        _redeemByOrganizer(bob, b);
        _cancel(id);

        uint256[4] memory ids = [a + 1, d, r, r + 1];
        address[4] memory holders = [alice, dave, carol, erin];
        address[4] memory coins = [address(usdt), address(ctl), address(usdt), address(usdc)];
        for (uint256 i; i < 4; ++i) {
            uint256 before = _bal(coins[i], holders[i]);
            vm.prank(holders[i]);
            assertEq(booking.claimRefund(ids[i]), p);
            assertEq(_bal(coins[i], holders[i]) - before, p, "refund in the ticket's coin");
        }
        // The organizer may trigger frank's refund; it still goes to frank, in ctl.
        uint256 f0 = ctl.balanceOf(frank);
        vm.prank(organizer);
        booking.claimRefund(r + 2);
        assertEq(ctl.balanceOf(frank) - f0, p);

        // Double refunds are impossible.
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloBooking.TicketNotActive.selector, a, ZyloBooking.TicketStatus.Returned)
        );
        booking.claimRefund(a);
        vm.prank(dave);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloBooking.TicketNotActive.selector, d, ZyloBooking.TicketStatus.Refunded)
        );
        booking.claimRefund(d);
        vm.prank(bob);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloBooking.TicketNotActive.selector, b, ZyloBooking.TicketStatus.Redeemed)
        );
        booking.claimRefund(b);

        assertEq(booking.withdrawableIn(id, address(usdt)), fee);
        assertEq(booking.withdrawableIn(id, address(usdc)), p);
        assertEq(booking.withdrawableIn(id, address(ctl)), 0);
        vm.prank(organizer);
        assertEq(booking.withdrawProceeds(id), fee + p);
        assertEq(usdt.balanceOf(organizer), fee);
        assertEq(usdc.balanceOf(organizer), p);

        address[3] memory all = [address(usdt), address(usdc), address(ctl)];
        for (uint256 i; i < 3; ++i) {
            assertEq(booking.escrowOf(id, all[i]), 0);
            assertEq(booking.activeOf(id, all[i]), 0);
            assertEq(booking.totalReserved(all[i]), 0);
            assertEq(IERC20(all[i]).balanceOf(address(booking)), 0, "nothing left behind");
            assertEq(IERC20(all[i]).balanceOf(address(rooms)), 0);
        }
        _assertEventBooks(id);
    }

    /// Room hooks are ROOMS-only, and even a (hypothetically) buggy ZyloRooms could not mint
    /// tickets without delivering the money: roomFill takes ERC-20s only from fresh surplus
    /// and BNB only as exact msg.value, and checks every coin against the event.
    function test_roomHooksAreGuardedAndRoomFillCannotMintUnfunded() public {
        uint256 id = _createAnyUsd(10, 2);
        address[] memory members = _list(alice, bob);
        address[] memory coins = _list(address(usdt), address(usdt));

        vm.startPrank(stranger);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotRooms.selector, stranger));
        booking.roomHold(id, alice, 2);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotRooms.selector, stranger));
        booking.roomRelease(id, members, 0);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NotRooms.selector, stranger));
        booking.roomFill(id, members, coins, CH);
        vm.stopPrank();

        vm.startPrank(address(rooms));
        booking.roomHold(id, alice, 2);
        booking.roomHold(id, bob, 0);
        vm.expectRevert(
            abi.encodeWithSelector(TokenPayments.InsufficientSurplus.selector, address(usdt), USD_PRICE, 0)
        );
        booking.roomFill(id, members, coins, CH);
        vm.stopPrank();

        usdt.mint(address(booking), USD_PRICE); // only half delivered
        vm.prank(address(rooms));
        vm.expectRevert(
            abi.encodeWithSelector(TokenPayments.InsufficientSurplus.selector, address(usdt), USD_PRICE, 0)
        );
        booking.roomFill(id, members, coins, CH);

        vm.deal(address(rooms), 100 ether);
        vm.prank(address(rooms));
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.PaymentTokenNotAccepted.selector, id, NATIVE));
        booking.roomFill{value: USD_PRICE}(id, members, _list(NATIVE, address(usdt)), CH);

        vm.prank(address(rooms));
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.RoomFillMismatch.selector, 2, 1));
        booking.roomFill(id, members, _list(address(usdt)), CH);

        // BNB event: the value must match the BNB-paying members exactly.
        uint256 bnbId = _createEvent(10, 2);
        vm.startPrank(address(rooms));
        booking.roomHold(bnbId, alice, 2);
        booking.roomHold(bnbId, bob, 0);
        vm.expectRevert(abi.encodeWithSelector(TokenPayments.IncorrectNativeValue.selector, 2 * PRICE, PRICE));
        booking.roomFill{value: PRICE}(bnbId, members, _list(NATIVE, NATIVE), CH);
        vm.expectRevert(
            abi.encodeWithSelector(ZyloBooking.PaymentTokenNotAccepted.selector, bnbId, address(usdt))
        );
        booking.roomFill{value: PRICE}(bnbId, members, _list(NATIVE, address(usdt)), CH);
        vm.stopPrank();
        _assertReservesBacked();
    }

    /// The ANY_USD sentinel never reaches a token call: it is rejected as a coin everywhere.
    function test_anyUsdSentinelIsNeverACoin() public {
        uint256 id = _createAnyUsd(10, 2);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.PaymentTokenNotAccepted.selector, id, ANY_USD));
        booking.bookWithToken(id, 1, CH, ANY_USD);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.PaymentTokenRequired.selector, id));
        booking.book(id, 1, CH);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.PaymentTokenNotAccepted.selector, id, ANY_USD));
        rooms.openRoomWithToken(id, _list(bob), 0, CH, ANY_USD);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.PaymentTokenRequired.selector, id));
        rooms.openRoom(id, _list(bob), 0, CH);
        assertFalse(booking.isPaymentToken(ANY_USD));
        assertFalse(booking.isUsdStablecoin(ANY_USD));

        _bookWith(alice, id, 1, address(usdt));
        vm.warp(booking.settlesAt(id));
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NothingToWithdraw.selector, id));
        booking.withdrawProceedsIn(id, ANY_USD);

        address[] memory bad = _list(ANY_USD);
        vm.expectRevert(abi.encodeWithSelector(TokenPayments.TokenNotAllowed.selector, ANY_USD));
        new ZyloBooking(address(registry), address(ops), address(0), bad, new address[](0));
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.InvalidUsdStablecoin.selector, ANY_USD));
        new ZyloBooking(address(registry), address(ops), address(0), new address[](0), bad);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.InvalidUsdStablecoin.selector, NATIVE));
        new ZyloBooking(address(registry), address(ops), address(0), new address[](0), _list(NATIVE));
    }

    /// The bytecode-saving ERC-721 overrides: tickets never move and no approval can be set;
    /// mint and burn still work.
    function test_ticketsCannotMoveOrBeApproved() public {
        uint256 id = _createAnyUsd(10, 2);
        uint256 t = _bookWith(alice, id, 1, address(usdt));

        vm.startPrank(alice);
        vm.expectRevert(ZyloBooking.TicketsNonTransferable.selector);
        booking.transferFrom(alice, bob, t);
        vm.expectRevert(ZyloBooking.TicketsNonTransferable.selector);
        booking.safeTransferFrom(alice, bob, t);
        vm.expectRevert(ZyloBooking.TicketsNonTransferable.selector);
        booking.safeTransferFrom(alice, bob, t, "");
        vm.expectRevert(ZyloBooking.TicketsNonTransferable.selector);
        booking.approve(bob, t);
        vm.expectRevert(ZyloBooking.TicketsNonTransferable.selector);
        booking.setApprovalForAll(bob, true);
        booking.approve(address(0), t); // no-op
        booking.setApprovalForAll(bob, false); // no-op
        vm.stopPrank();
        vm.prank(stranger);
        booking.approve(address(0), t); // anyone; still a no-op
        assertEq(booking.getApproved(t), address(0));
        assertFalse(booking.isApprovedForAll(alice, bob));
        assertEq(booking.ownerOf(t), alice);
        assertTrue(booking.locked(t));

        _return(alice, t);
        assertEq(booking.balanceOf(alice), 0);
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, t));
        booking.ownerOf(t);
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, t));
        booking.getApproved(t);
    }

    /// One per-wallet cap across book, bookWithToken (any coin), rooms and waitlist offers.
    function test_capIsSharedAcrossEveryPath() public {
        uint256 id = _createAnyUsd(4, 3);
        _bookWith(alice, id, 1, address(usdt));
        _bookWith(alice, id, 1, address(usdc));
        uint256 roomId = _openWith(alice, id, _list(bob), address(ctl)); // holds 2 seats; alice at 3
        assertEq(booking.heldBy(id, alice), 3);
        assertEq(booking.availableSeats(id), 0);

        // Sold out: a returned seat goes to the waitlist; alice cannot even join it.
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.WalletCapExceeded.selector, id, 3, 1, 3));
        booking.joinWaitlist(id);
        _join(carol, id);
        _joinRoomWith(bob, roomId, address(usdt)); // fills
        uint256 bobTicket = rooms.getRoom(roomId).firstTicketId + 1;
        _return(bob, bobTicket);
        (ZyloBooking.WaitState s,,) = booking.waitlistStatus(id, carol);
        assertEq(uint256(s), uint256(ZyloBooking.WaitState.Offered));

        // The offer is claimed with any coin, once.
        uint256 t = _bookWith(carol, id, 1, address(ctl));
        assertEq(booking.ticketPaymentToken(t), address(ctl));
        (s,,) = booking.waitlistStatus(id, carol);
        assertEq(uint256(s), uint256(ZyloBooking.WaitState.None));
        _fund(carol, address(usdt), USD_PRICE);
        usdt.mint(carol, USD_PRICE);
        vm.startPrank(carol);
        usdt.approve(address(booking), USD_PRICE);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.SoldOut.selector, id, 0, 1));
        booking.bookWithToken(id, 1, CH, address(usdt));
        vm.stopPrank();
        _assertEventBooks(id);
        _assertReservesBacked();
    }

    /// Settlement gating per coin: nothing before settlesAt in any coin; any per-coin
    /// withdrawal blocks cancellation; a cancellation before any withdrawal refunds everyone.
    function test_settlementAndCancelGatingPerCoin() public {
        uint256 id = _createAnyUsd(10, 2);
        _bookWith(alice, id, 1, address(usdt));
        _bookWith(bob, id, 1, address(ctl));
        assertEq(booking.withdrawable(id), 0);
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NothingToWithdraw.selector, id));
        booking.withdrawProceedsIn(id, address(ctl));
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.NothingToWithdraw.selector, id));
        booking.withdrawProceeds(id);

        vm.warp(booking.settlesAt(id) - 1);
        assertEq(booking.withdrawableIn(id, address(usdt)), 0);
        vm.warp(booking.settlesAt(id));
        vm.prank(organizer);
        booking.withdrawProceedsIn(id, address(usdt));
        vm.prank(organizer);
        vm.expectRevert(abi.encodeWithSelector(ZyloBooking.CannotCancel.selector, id));
        booking.cancelEvent(id);

        // Second event: cancel after settlement but before any withdrawal -> full refunds.
        uint256 id2 = _createAnyUsd(10, 2);
        uint256 t1 = _bookWith(alice, id2, 1, address(usdc));
        uint256 t2 = _bookWith(bob, id2, 1, address(ctl));
        vm.warp(booking.settlesAt(id2));
        _cancel(id2);
        assertEq(booking.withdrawable(id2), 0);
        vm.prank(alice);
        booking.claimRefund(t1);
        vm.prank(bob);
        booking.claimRefund(t2);
        assertEq(booking.escrowOf(id2, address(usdc)) + booking.escrowOf(id2, address(ctl)), 0);
        _assertReservesBacked();
    }

    /// Room refunds: a member who left cannot also claim after a dissolve, and nobody claims
    /// twice; each refund is in the member's own coin, including after re-joining in another.
    function test_roomRefundsPayOnceInTheMembersCoin() public {
        uint256 id = _createAnyUsd(10, 2);
        uint256 roomId = _openWith(alice, id, _list(bob, carol, dave), address(usdc));
        _joinRoomWith(bob, roomId, address(ctl));
        _leaveRoom(bob, roomId);
        assertEq(ctl.balanceOf(bob), USD_PRICE);
        _joinRoomWith(bob, roomId, address(usdt)); // re-joins in another coin
        _joinRoomWith(carol, roomId, address(ctl));
        _leaveRoom(carol, roomId);

        _dissolve(alice, roomId);
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.NotJoined.selector, roomId, carol));
        rooms.claimRoomRefund(roomId);
        _claimRoom(bob, roomId);
        assertEq(usdt.balanceOf(bob), USD_PRICE, "bob refunded in usdt, his latest coin");
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZyloRooms.NotJoined.selector, roomId, bob));
        rooms.claimRoomRefund(roomId);
        _claimRoom(alice, roomId);
        assertEq(usdc.balanceOf(alice), USD_PRICE);
        assertEq(booking.heldBy(id, alice) + booking.heldBy(id, bob) + booking.heldBy(id, carol), 0);
        assertEq(booking.roomHeldSeats(id), 0);
        assertEq(ctl.balanceOf(address(rooms)), 0);
        _assertRoomSolvent();
    }
}
