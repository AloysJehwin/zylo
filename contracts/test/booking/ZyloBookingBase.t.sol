// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ZyloTestBase} from "../utils/ZyloTestBase.sol";
import {OperatorRegistry} from "../../src/core/OperatorRegistry.sol";
import {SignedIntents} from "../../src/core/SignedIntents.sol";
import {ZyloBooking} from "../../src/booking/ZyloBooking.sol";
import {ZyloRooms} from "../../src/booking/ZyloRooms.sol";
import {MockERC20, FeeOnTransferERC20} from "../../src/mocks/MockERC20.sol";

/// @dev Shared fixture for every ZyloBooking test: a mock Agent ID registry (alice and bob hold
///      an Agent ID, mallory does not), an OperatorRegistry with one approved organizer, a
///      booking contract that accepts BNB, a plain test stablecoin and a fee-on-transfer token
///      (single-token events), two 18-decimal USD stablecoins for ANY_USD events (usdt, usdc),
///      and the ZyloRooms contract it trusts (deployed right after it, at a predicted address).
abstract contract ZyloBookingBase is ZyloTestBase {
    OperatorRegistry internal ops;
    ZyloBooking internal booking;
    ZyloRooms internal rooms;
    MockERC20 internal usd;
    FeeOnTransferERC20 internal feeToken;
    MockERC20 internal usdt; // ANY_USD stablecoin
    MockERC20 internal usdc; // ANY_USD stablecoin

    address internal organizer = makeAddr("organizer");
    address internal rival = makeAddr("rivalOrganizer"); // approved, but not this event's organizer
    address internal scanner = makeAddr("scanner");
    address internal stranger = makeAddr("stranger");

    // Three independent sales channels sharing one canonical event (the core demo).
    bytes32 internal constant SITE_A = keccak256("storefront-a.example");
    bytes32 internal constant SITE_B = keccak256("storefront-b.example");
    bytes32 internal constant ASSISTANT = keccak256("claude-mcp");

    address internal constant NATIVE = address(0);
    address internal constant ANY_USD = 0x0000000000000000000000000000000000555344;
    uint128 internal constant USD_PRICE = 5e18; // $5
    uint128 internal constant PRICE = 0.01 ether;
    uint16 internal constant FEE_BPS = 500; // 5 %
    bytes32 internal constant SCANNER_ROLE = keccak256("SCANNER");
    bytes32 internal constant ANY_SCOPE = bytes32(0);
    uint256 internal constant START = 1_800_000_000;

    uint256 internal nonceSeed = 1;

    function setUp() public virtual override {
        super.setUp();
        vm.warp(START);

        ops = new OperatorRegistry(admin);
        usd = new MockERC20("Test USD", "tUSD", 18);
        feeToken = new FeeOnTransferERC20();
        usdt = new MockERC20("Test USDT", "USDT", 18);
        usdc = new MockERC20("Test USDC", "USDC", 18);
        address[] memory tokens = new address[](2);
        tokens[0] = address(usd);
        tokens[1] = address(feeToken);
        address[] memory coins = new address[](2);
        coins[0] = address(usdt);
        coins[1] = address(usdc);
        address predictedRooms = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        booking = new ZyloBooking(address(registry), address(ops), predictedRooms, tokens, coins);
        rooms = new ZyloRooms(address(booking));
        assertEq(address(rooms), predictedRooms, "rooms address predicted");

        vm.startPrank(admin);
        ops.approveOperator(organizer, keccak256("kyb:organizer"));
        ops.approveOperator(rival, keccak256("kyb:rival"));
        vm.stopPrank();

        vm.deal(alice, 100 ether);
        vm.deal(bob, 100 ether);
        vm.deal(mallory, 100 ether);
        vm.label(address(booking), "ZyloBooking");
        vm.label(address(rooms), "ZyloRooms");
        vm.label(address(ops), "OperatorRegistry");
        vm.label(address(usdt), "USDT");
        vm.label(address(usdc), "USDC");
    }

    // ------------------------------------------------------------ event helpers

    /// @dev Native-BNB event: 10 seats, 2 per wallet, 5 % return fee, sales for 10 days,
    ///      returns until day 12, event starts on day 14 (so it settles on day 13: the 24 h floor).
    function _params() internal view returns (ZyloBooking.EventParams memory p) {
        p.name = "Indie Night, Bengaluru";
        p.detailsURI = "ipfs://bafy-details";
        p.detailsHash = keccak256("details");
        p.paymentToken = NATIVE;
        p.price = PRICE;
        p.capacity = 10;
        p.perWalletCap = 2;
        p.returnFeeBps = FEE_BPS;
        // vm.getBlockTimestamp(): callers may have warped earlier in the same test (via-IR can
        // otherwise reuse a stale block.timestamp).
        uint256 t = vm.getBlockTimestamp();
        p.salesStart = uint64(t);
        p.salesEnd = uint64(t + 10 days);
        p.returnDeadline = uint64(t + 12 days);
        p.startsAt = uint64(t + 14 days);
        p.offerWindow = 0;
    }

    function _create(ZyloBooking.EventParams memory p) internal returns (uint256 eventId) {
        vm.prank(organizer);
        eventId = booking.createEvent(p);
    }

    function _createEvent() internal returns (uint256) {
        return _create(_params());
    }

    function _createEvent(uint32 capacity, uint16 cap) internal returns (uint256) {
        ZyloBooking.EventParams memory p = _params();
        p.capacity = capacity;
        p.perWalletCap = cap;
        return _create(p);
    }

    function _createFree(uint32 capacity, uint16 cap) internal returns (uint256) {
        ZyloBooking.EventParams memory p = _params();
        p.price = 0;
        p.capacity = capacity;
        p.perWalletCap = cap;
        return _create(p);
    }

    function _createUsd(uint32 capacity, uint16 cap) internal returns (uint256) {
        ZyloBooking.EventParams memory p = _params();
        p.paymentToken = address(usd);
        p.price = 25e18;
        p.capacity = capacity;
        p.perWalletCap = cap;
        return _create(p);
    }

    /// @dev Priced in US dollars ($5): guests pick usdt or usdc.
    function _createAnyUsd(uint32 capacity, uint16 cap) internal returns (uint256) {
        ZyloBooking.EventParams memory p = _params();
        p.paymentToken = ANY_USD;
        p.price = USD_PRICE;
        p.capacity = capacity;
        p.perWalletCap = cap;
        return _create(p);
    }

    function _info(uint256 eventId) internal view returns (ZyloBooking.EventInfo memory) {
        return booking.getEvent(eventId);
    }

    // ------------------------------------------------------------ people

    /// @dev A fresh wallet that holds an Agent ID and some BNB.
    function _holder(string memory name) internal returns (address wallet, uint256 pk) {
        (wallet, pk) = makeAddrAndKey(name);
        vm.prank(admin);
        registry.mint(wallet);
        vm.deal(wallet, 100 ether);
    }

    function _holders(uint256 n) internal returns (address[] memory wallets) {
        wallets = new address[](n);
        for (uint256 i; i < n; ++i) {
            (wallets[i],) = _holder(string.concat("holder-", vm.toString(i)));
        }
    }

    function _grantScanner(bytes32 scope) internal {
        vm.prank(organizer);
        ops.grantRole(SCANNER_ROLE, scope, scanner);
    }

    // ------------------------------------------------------------ actions

    function _cost(uint256 eventId, uint256 quantity) internal view returns (uint256) {
        return uint256(_info(eventId).price) * quantity;
    }

    function _book(address who, uint256 eventId, uint256 quantity) internal returns (uint256) {
        return _bookVia(who, eventId, quantity, SITE_A);
    }

    /// @dev Books paying exactly the price, in BNB or (after approving) in the event's ERC-20;
    ///      ANY_USD events are paid in usdt.
    function _bookVia(address who, uint256 eventId, uint256 quantity, bytes32 channel)
        internal
        returns (uint256 firstTicketId)
    {
        ZyloBooking.EventInfo memory e = _info(eventId);
        if (e.paymentToken == ANY_USD) return _bookWith(who, eventId, quantity, address(usdt), channel);
        uint256 total = uint256(e.price) * quantity;
        if (e.paymentToken == NATIVE) {
            vm.prank(who);
            return booking.book{value: total}(eventId, quantity, channel);
        }
        MockERC20(e.paymentToken).mint(who, total);
        vm.startPrank(who);
        MockERC20(e.paymentToken).approve(address(booking), total);
        firstTicketId = booking.book(eventId, quantity, channel);
        vm.stopPrank();
    }

    /// @dev `bookWithToken`, paying exactly the price in `token` (minted and approved first; BNB
    ///      as value).
    function _bookWith(address who, uint256 eventId, uint256 quantity, address token, bytes32 channel)
        internal
        returns (uint256 firstTicketId)
    {
        uint256 total = uint256(_info(eventId).price) * quantity;
        if (token == NATIVE) {
            vm.prank(who);
            return booking.bookWithToken{value: total}(eventId, quantity, channel, token);
        }
        MockERC20(token).mint(who, total);
        vm.startPrank(who);
        MockERC20(token).approve(address(booking), total);
        firstTicketId = booking.bookWithToken(eventId, quantity, channel, token);
        vm.stopPrank();
    }

    function _bookWith(address who, uint256 eventId, uint256 quantity, address token)
        internal
        returns (uint256)
    {
        return _bookWith(who, eventId, quantity, token, SITE_A);
    }

    function _return(address who, uint256 ticketId) internal returns (uint256 refund) {
        vm.prank(who);
        refund = booking.returnTicket(ticketId);
    }

    function _cancel(uint256 eventId) internal {
        vm.prank(organizer);
        booking.cancelEvent(eventId);
    }

    function _join(address who, uint256 eventId) internal returns (uint256 position) {
        vm.prank(who);
        position = booking.joinWaitlist(eventId);
    }

    /// @dev Sells out `eventId` (capacity / cap must divide evenly) to fresh holders.
    function _sellOut(uint256 eventId) internal returns (address[] memory buyers) {
        ZyloBooking.EventInfo memory e = _info(eventId);
        uint256 n = (e.capacity - e.held) / e.perWalletCap;
        buyers = new address[](n);
        for (uint256 i; i < n; ++i) {
            (buyers[i],) = _holder(string.concat("buyer-", vm.toString(eventId), "-", vm.toString(i)));
            _book(buyers[i], eventId, e.perWalletCap);
        }
        assertEq(booking.availableSeats(eventId), 0, "sold out");
    }

    // ------------------------------------------------------------ check-in helpers

    function _checkInIntent(address signer, uint256 eventId, uint256 ticketId, bytes32 challenge)
        internal
        returns (SignedIntents.ActionIntent memory)
    {
        return SignedIntents.ActionIntent({
            signer: signer,
            action: "CHECK_IN",
            scope: bytes32(eventId),
            payloadHash: keccak256(abi.encode(ticketId, challenge)),
            nonce: uint256(keccak256(abi.encode("nonce", nonceSeed++))),
            deadline: block.timestamp + 2 minutes
        });
    }

    function _sign(uint256 pk, SignedIntents.ActionIntent memory intent)
        internal
        view
        returns (bytes memory)
    {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, booking.hashActionIntent(intent));
        return abi.encodePacked(r, s, v);
    }

    // ------------------------------------------------------------ accounting checks

    /// @dev Per-event bookkeeping that must hold after any sequence of calls.
    function _assertEventBooks(uint256 eventId) internal view {
        ZyloBooking.EventInfo memory e = _info(eventId);
        assertEq(uint256(e.held), uint256(e.active) + e.redeemed, "held == active + redeemed");
        assertLe(
            uint256(e.held) + e.reservedOffers + booking.roomHeldSeats(eventId),
            e.capacity,
            "held + reserved + room seats <= capacity"
        );
        _assertCoinBooks(eventId);
    }

    /// @dev The per-coin escrow and active counts add up to the event totals, and the event's
    ///      withdrawable total is the sum of its per-coin amounts.
    function _assertCoinBooks(uint256 eventId) internal view {
        ZyloBooking.EventInfo memory e = _info(eventId);
        address[] memory coins = booking.paymentTokensOf(eventId);
        uint256 escrow;
        uint256 active;
        uint256 withdrawable;
        for (uint256 i; i < coins.length; ++i) {
            escrow += booking.escrowOf(eventId, coins[i]);
            active += booking.activeOf(eventId, coins[i]);
            withdrawable += booking.withdrawableIn(eventId, coins[i]);
            if (e.canceled || block.timestamp < booking.settlesAt(eventId)) {
                assertGe(
                    booking.escrowOf(eventId, coins[i]),
                    booking.activeOf(eventId, coins[i]) * e.price,
                    "each coin covers its own refunds"
                );
            }
        }
        assertEq(escrow, e.escrow, "sum escrowOf == escrow");
        assertEq(active, e.active, "sum activeOf == active");
        assertEq(withdrawable, booking.withdrawable(eventId), "withdrawable == sum withdrawableIn");
    }

    /// @dev When the event's proceeds unlock (mirror of ZyloBooking.settlesAt, for assertions).
    function _expectedSettlesAt(uint64 returnDeadline, uint64 startsAt) internal pure returns (uint64) {
        uint64 returnsClose = returnDeadline < startsAt ? returnDeadline : startsAt - 1;
        uint64 floor = startsAt > 24 hours ? startsAt - 24 hours : 0;
        return returnsClose + 1 > floor ? returnsClose + 1 : floor;
    }
}

/// @dev Contract wallet that holds an Agent ID and tries to re-enter ZyloBooking while it is
///      being paid a BNB refund.
contract ReentrantHolder {
    enum Mode {
        None,
        ReturnAgain,
        RefundAgain,
        Book
    }

    ZyloBooking internal immutable booking;
    Mode public mode;
    uint256 public target;
    bool public swallow; // catch the inner revert instead of bubbling it up
    bool public innerReverted;

    constructor(ZyloBooking booking_) {
        booking = booking_;
    }

    function arm(Mode mode_, uint256 target_, bool swallow_) external {
        mode = mode_;
        target = target_;
        swallow = swallow_;
    }

    function book(uint256 eventId, uint256 quantity) external payable returns (uint256) {
        return booking.book{value: msg.value}(eventId, quantity, bytes32("contract-wallet"));
    }

    function returnTicket(uint256 ticketId) external returns (uint256) {
        return booking.returnTicket(ticketId);
    }

    function claimRefund(uint256 ticketId) external returns (uint256) {
        return booking.claimRefund(ticketId);
    }

    receive() external payable {
        Mode m = mode;
        if (m == Mode.None) return;
        mode = Mode.None;
        bytes memory call;
        if (m == Mode.ReturnAgain) call = abi.encodeCall(ZyloBooking.returnTicket, (target));
        else if (m == Mode.RefundAgain) call = abi.encodeCall(ZyloBooking.claimRefund, (target));
        else call = abi.encodeCall(ZyloBooking.book, (target, 1, bytes32(0)));
        (bool ok, bytes memory ret) = address(booking).call(call);
        if (!ok) {
            innerReverted = true;
            if (!swallow) {
                assembly {
                    revert(add(ret, 32), mload(ret))
                }
            }
        }
    }
}
