// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {AgentIdGated} from "../core/AgentIdGated.sol";
import {SignedIntents} from "../core/SignedIntents.sol";
import {TokenPayments} from "../core/TokenPayments.sol";
import {OperatorRegistry} from "../core/OperatorRegistry.sol";

/// @title ZyloBooking
/// @notice One canonical, scalping-resistant booking ledger that any number of independent
///         storefronts, apps and AI assistants share. Approved organizers publish events with an
///         immutable policy (price, capacity, per-identity cap, return window). Only Binance
///         Agent ID holders can book, and the cap is enforced here, so buying through several
///         channels cannot exceed it. Tickets cannot be transferred: a holder who cannot attend
///         returns the ticket to the protocol, and the seat is offered to the waitlist at the
///         original price. Venue staff redeem each ticket once, with a fresh wallet proof (or a
///         proof from the phone check-in key the wallet registered). Friends can also book
///         together through the trusted ZyloRooms contract (`ROOMS`). An event is priced in BNB,
///         in one allowlisted ERC-20, or in US dollars (`ANY_USD`), where each guest pays with
///         any of the USD stablecoins fixed at deploy (all 18 decimals, so $5 = 5e18 of any).
/// @dev Identity is per wallet (the registry is not enumerable). Payments are escrowed per event
///      and per coin: nothing is withdrawable before `settlesAt` (after returns close, and at
///      most MAX_EARLY_SETTLEMENT before the start), so until then a cancellation is always fully
///      refundable. Each ticket is refunded in the coin it was paid with. Not audited.
///      Timestamps: every `block.timestamp` comparison guards a window measured in minutes to
///      days (sale window, return deadline, offer expiry, 10-minute check-in proofs), so a few
///      seconds of validator drift cannot change an outcome; those lint hits are silenced inline.
contract ZyloBooking is ERC721, AgentIdGated, SignedIntents, TokenPayments {
    // ---------------------------------------------------------------- constants

    bytes32 public constant SCANNER_ROLE = keccak256("SCANNER");
    string internal constant CHECK_IN_ACTION = "CHECK_IN";
    uint16 public constant MAX_RETURN_FEE_BPS = 2000; // 20 %
    uint32 public constant DEFAULT_OFFER_WINDOW = 30 minutes;
    uint32 public constant MIN_OFFER_WINDOW = 5 minutes;
    uint32 public constant MAX_OFFER_WINDOW = 7 days;
    uint256 public constant MAX_CHECK_IN_TTL = 10 minutes; // signed check-in proofs must be fresh
    uint64 public constant PRESENTATION_TTL = 10 minutes; // on-chain check-in fallback
    uint256 internal constant MAX_WAITLIST_SKIPS = 32;
    uint256 internal constant MAX_NAME_BYTES = 96;
    /// @notice Proceeds unlock when returns close, but never earlier than this before the start.
    uint64 public constant MAX_EARLY_SETTLEMENT = 24 hours;
    uint64 public constant MAX_CHECK_IN_KEY_TTL = 90 days;
    bytes32 public constant KEY_CHECK_IN_TYPEHASH =
        keccak256("KeyCheckIn(uint256 ticketId,bytes32 challenge,uint64 deadline)");
    /// @notice `paymentToken` of an event priced in US dollars (18 decimals, 5e18 = $5): each
    ///         guest pays with any accepted USD stablecoin. "USD" in ASCII; never a real token.
    address public constant ANY_USD = 0x0000000000000000000000000000000000555344;
    uint256 internal constant MAX_USD_STABLECOINS = 8;

    OperatorRegistry public immutable OPERATORS;
    /// @notice The ZyloRooms contract allowed to hold seats and issue tickets for filled rooms.
    address public immutable ROOMS;

    // ---------------------------------------------------------------- types

    enum TicketStatus {
        None,
        Active,
        Returned,
        Redeemed,
        Refunded
    }

    enum WaitState {
        None,
        Queued,
        Offered
    }

    enum RedeemMethod {
        None,
        SignedCheckIn,
        OnChainPresentation,
        CheckInKey
    }

    /// @notice What an organizer chooses when creating an event. Immutable afterwards.
    struct EventParams {
        string name; // short public name, e.g. "Indie Night, Bengaluru"
        string detailsURI; // public details JSON (https://, ipfs:// or data:)
        bytes32 detailsHash; // keccak256 of the details JSON, or zero
        address paymentToken; // NATIVE (address(0)), an allowlisted ERC-20, or ANY_USD
        uint128 price; // per ticket, in token units (US dollars with 18 decimals for ANY_USD); 0 = free
        uint32 capacity;
        uint16 perWalletCap; // max tickets one Agent ID wallet may hold at once
        uint16 returnFeeBps; // kept from voluntary-return refunds, <= MAX_RETURN_FEE_BPS
        uint64 salesStart;
        uint64 salesEnd;
        uint64 returnDeadline; // voluntary returns allowed until (inclusive)
        uint64 startsAt; // event start; proceeds unlock at settlesAt() (<= 24 h before)
        uint32 offerWindow; // seconds a waitlisted wallet has to claim a returned seat; 0 = default
    }

    struct EventInfo {
        address organizer;
        address paymentToken;
        uint128 price;
        uint32 capacity;
        uint16 perWalletCap;
        uint16 returnFeeBps;
        uint32 offerWindow;
        uint64 salesStart;
        uint64 salesEnd;
        uint64 returnDeadline;
        uint64 startsAt;
        // live state
        uint32 held; // seats taken: Active + Redeemed tickets
        uint32 active; // Active (unredeemed) tickets: these are refundable on cancellation (all coins)
        uint32 redeemed;
        uint32 returned;
        uint32 totalBooked; // lifetime bookings, including later returned/refunded
        uint32 reservedOffers; // returned seats currently held for a waitlisted wallet
        bool paused;
        bool canceled;
        uint256 escrow; // funds held for this event and not yet withdrawn (sum over its coins)
        uint256 withdrawn; // sum over its coins
        bytes32 detailsHash;
        string name;
        string detailsURI;
    }

    struct Ticket {
        uint64 eventId;
        address buyer;
        TicketStatus status;
    }

    struct WaitlistEntry {
        WaitState state;
        uint64 offerExpiry;
        uint64 queueIndex;
    }

    struct Presentation {
        bytes32 challenge;
        uint64 expiresAt;
    }

    /// @dev A phone key that may sign door check-ins (and nothing else) for a wallet's tickets.
    struct CheckInKey {
        address key;
        uint64 expiresAt;
    }

    // ---------------------------------------------------------------- storage

    uint256 public nextEventId = 1;
    uint256 public nextTicketId = 1;

    mapping(uint256 eventId => EventInfo) private _events;
    mapping(uint256 ticketId => Ticket) private _tickets;
    mapping(uint256 eventId => mapping(bytes32 identity => uint256)) private _heldBy;
    mapping(uint256 eventId => mapping(bytes32 identity => uint256)) private _bookedBy;
    mapping(uint256 eventId => mapping(bytes32 channel => uint256)) public channelBookings;
    mapping(address wallet => uint256[]) private _walletTickets;
    mapping(uint256 eventId => uint256[]) private _eventTickets;
    mapping(uint256 eventId => address[]) private _queue;
    mapping(uint256 eventId => uint256) private _queueHead;
    mapping(uint256 eventId => mapping(address wallet => WaitlistEntry)) private _waitlist;
    mapping(uint256 ticketId => Presentation) private _presentations;
    /// @notice Seats held by open rooms (excluded from `availableSeats`).
    mapping(uint256 eventId => uint256) public roomHeldSeats;
    /// @notice The wallet's registered phone check-in key and when it expires (inclusive).
    mapping(address wallet => CheckInKey) public checkInKeyOf;
    /// @notice USD stablecoins accepted for ANY_USD events (fixed at deploy).
    mapping(address token => bool) public isUsdStablecoin;
    address[] private _usdStablecoins;
    /// @notice Per event and coin: escrow held, and Active tickets paid in that coin. The event
    ///         totals (`EventInfo.escrow`, `.active`) always equal the sums over its coins.
    mapping(uint256 eventId => mapping(address token => uint256)) public escrowOf;
    mapping(uint256 eventId => mapping(address token => uint256)) public activeOf;
    /// @dev The coin of each ticket of an ANY_USD event (other events: the event's paymentToken).
    mapping(uint256 ticketId => address token) private _ticketToken;

    // ---------------------------------------------------------------- events

    event EventCreated(
        uint256 indexed eventId,
        address indexed organizer,
        address paymentToken,
        uint256 price,
        uint32 capacity,
        uint16 perWalletCap,
        string name
    );
    event EventPaused(uint256 indexed eventId, bool paused);
    event EventCanceled(uint256 indexed eventId, address indexed by);
    event TicketsBooked(
        uint256 indexed eventId,
        address indexed buyer,
        bytes32 indexed channel,
        uint256 firstTicketId,
        uint256 quantity,
        uint256 paid,
        bool viaWaitlistOffer,
        address paymentToken
    );
    event TicketReturned(
        uint256 indexed eventId,
        uint256 indexed ticketId,
        address indexed holder,
        uint256 refund,
        address paymentToken
    );
    event TicketRefunded(
        uint256 indexed eventId,
        uint256 indexed ticketId,
        address indexed holder,
        uint256 amount,
        address paymentToken
    );
    event WaitlistJoined(uint256 indexed eventId, address indexed wallet, uint256 queueIndex);
    event SeatOffered(uint256 indexed eventId, address indexed wallet, uint64 expiresAt);
    event OfferLapsed(uint256 indexed eventId, address indexed wallet, bool declined);
    event SeatReleased(uint256 indexed eventId);
    event TicketPresented(
        uint256 indexed eventId, uint256 indexed ticketId, bytes32 challenge, uint64 expiresAt
    );
    event TicketRedeemed(
        uint256 indexed eventId,
        uint256 indexed ticketId,
        address indexed holder,
        address scanner,
        RedeemMethod method
    );
    event ProceedsWithdrawn(
        uint256 indexed eventId, address indexed organizer, address indexed paymentToken, uint256 amount
    );
    event CheckInKeySet(address indexed wallet, address indexed key, uint64 expiresAt);
    event CheckInKeyRevoked(address indexed wallet);
    /// @dev ERC-5192: every ticket is locked (non-transferable) from mint.
    event Locked(uint256 tokenId);

    // ---------------------------------------------------------------- errors

    error InvalidOperatorRegistry(address registry);
    error NotApprovedOrganizer(address account);
    /// @dev field: 1 name, 2 capacity, 3 perWalletCap, 4 returnFeeBps, 5 sales window,
    ///      6 salesEnd after startsAt, 7 returnDeadline after startsAt, 8 offerWindow,
    ///      9 ANY_USD needs a price above 0 and at least one USD stablecoin in this deployment
    error InvalidEventParams(uint8 field);
    error UnknownEvent(uint256 eventId);
    error UnknownTicket(uint256 ticketId);
    error NotOrganizer(uint256 eventId, address account);
    error NotScanner(uint256 eventId, address account);
    error NotTicketHolder(uint256 ticketId, address account);
    error SalesClosed(uint256 eventId);
    error EventIsPaused(uint256 eventId);
    error EventIsCanceled(uint256 eventId);
    error EventNotCanceled(uint256 eventId);
    error InvalidQuantity(uint256 quantity);
    error WalletCapExceeded(uint256 eventId, uint256 held, uint256 requested, uint256 cap);
    error SoldOut(uint256 eventId, uint256 available, uint256 requested);
    error OfferRequiresQuantityOne();
    error SeatsStillAvailable(uint256 eventId, uint256 available);
    error AlreadyOnWaitlist(uint256 eventId, address wallet);
    error NoLiveOffer(uint256 eventId, address wallet);
    error OfferNotExpired(uint256 eventId, address wallet, uint64 expiresAt);
    error TicketNotActive(uint256 ticketId, TicketStatus status);
    error ReturnWindowClosed(uint256 eventId, uint64 returnDeadline);
    error CannotCancel(uint256 eventId);
    error NothingToWithdraw(uint256 eventId);
    error WrongCheckInScope();
    error CheckInProofTooLong(uint256 deadline, uint256 maxDeadline);
    error NoValidPresentation(uint256 ticketId);
    error TicketsNonTransferable();
    error NotRooms(address caller);
    error InvalidCheckInKey(address key, uint64 expiresAt);
    error NoCheckInKey(address wallet);
    /// @dev The event is priced in US dollars: use `bookWithToken` and pick a stablecoin.
    error PaymentTokenRequired(uint256 eventId);
    error PaymentTokenNotAccepted(uint256 eventId, address token);
    /// @dev Constructor: zero, ANY_USD, no code, not 18 decimals, or listed twice.
    error InvalidUsdStablecoin(address token);
    error TooManyUsdStablecoins(uint256 count);
    error RoomFillMismatch(uint256 members, uint256 tokens);

    // ---------------------------------------------------------------- setup

    /// @param agentIdRegistry the official Agent ID registry (or a mock on test networks)
    /// @param operatorRegistry shared OperatorRegistry: organizer approval + scanner roles
    /// @param rooms the ZyloRooms contract (deployed right after this one, so its address is
    ///        predicted; ZyloRooms checks `ROOMS() == address(this)`). Zero disables rooms.
    /// @param erc20Tokens ERC-20 payment tokens to allow besides native BNB (fixed forever)
    /// @param stablecoins USD stablecoins for ANY_USD events (fixed forever, at most 8). Each
    ///        must have code and 18 decimals, and appear once; it also becomes a payment token
    ///        (it may be listed in `erc20Tokens` as well).
    constructor(
        address agentIdRegistry,
        address operatorRegistry,
        // Zero is allowed on purpose: it deploys ZyloBooking with rooms disabled.
        // forge-lint: disable-next-line(missing-zero-check)
        address rooms,
        address[] memory erc20Tokens,
        address[] memory stablecoins
    ) ERC721("Zylo Ticket", "ZTIX") AgentIdGated(agentIdRegistry) SignedIntents("Zylo Booking", "1") {
        if (operatorRegistry.code.length == 0) revert InvalidOperatorRegistry(operatorRegistry);
        OPERATORS = OperatorRegistry(operatorRegistry);
        ROOMS = rooms;
        _setPaymentToken(NATIVE, true);
        for (uint256 i; i < erc20Tokens.length; ++i) {
            address t = erc20Tokens[i];
            // Deploy-time validation: one bad token must abort the whole deployment.
            // forge-lint: disable-next-line(require-revert-in-loop)
            if (t.code.length == 0 || t == ANY_USD) revert TokenNotAllowed(t);
            _setPaymentToken(t, true);
        }
        uint256 n = stablecoins.length;
        if (n > MAX_USD_STABLECOINS) revert TooManyUsdStablecoins(n);
        for (uint256 i; i < n; ++i) {
            address t = stablecoins[i];
            bool bad = t == NATIVE || t == ANY_USD || t.code.length == 0 || isUsdStablecoin[t];
            // forge-lint: disable-next-line(require-revert-in-loop)
            if (bad || !_has18Decimals(t)) revert InvalidUsdStablecoin(t);
            isUsdStablecoin[t] = true;
            _usdStablecoins.push(t);
            if (!isPaymentToken[t]) _setPaymentToken(t, true);
        }
    }

    // ---------------------------------------------------------------- organizer

    function createEvent(EventParams calldata p) external returns (uint256 eventId) {
        if (!_isActiveOperator(msg.sender)) revert NotApprovedOrganizer(msg.sender);
        _validate(p);

        eventId = nextEventId++;
        EventInfo storage e = _events[eventId];
        e.organizer = msg.sender;
        e.paymentToken = p.paymentToken;
        e.price = p.price;
        e.capacity = p.capacity;
        e.perWalletCap = p.perWalletCap;
        e.returnFeeBps = p.returnFeeBps;
        e.offerWindow = p.offerWindow == 0 ? DEFAULT_OFFER_WINDOW : p.offerWindow;
        e.salesStart = p.salesStart;
        e.salesEnd = p.salesEnd;
        e.returnDeadline = p.returnDeadline;
        e.startsAt = p.startsAt;
        e.detailsHash = p.detailsHash;
        e.name = p.name;
        e.detailsURI = p.detailsURI;

        emit EventCreated(eventId, msg.sender, p.paymentToken, p.price, p.capacity, p.perWalletCap, p.name);
    }

    /// @notice Pause or resume new bookings and waitlist joins. Returns, refunds and check-in
    ///         are never paused.
    function setPaused(uint256 eventId, bool paused) external {
        EventInfo storage e = _event(eventId);
        if (msg.sender != e.organizer) revert NotOrganizer(eventId, msg.sender);
        e.paused = paused;
        emit EventPaused(eventId, paused);
    }

    /// @notice Cancel an event so every active ticket can be refunded in full.
    /// @dev The organizer may cancel; anyone may cancel once the organizer has been revoked by
    ///      the OperatorRegistry. Not possible after any proceeds were withdrawn (they would no
    ///      longer cover the refunds).
    function cancelEvent(uint256 eventId) external {
        EventInfo storage e = _event(eventId);
        if (e.canceled || e.withdrawn != 0) revert CannotCancel(eventId);
        if (msg.sender != e.organizer && _isActiveOperator(e.organizer)) {
            revert NotOrganizer(eventId, msg.sender);
        }
        e.canceled = true;
        e.reservedOffers = 0;
        emit EventCanceled(eventId, msg.sender);
    }

    /// @notice Organizer collects what no buyer can claim back: everything from `settlesAt` on,
    ///         or (after a cancellation) return fees and redeemed tickets' payments. Pays every
    ///         coin of the event that has something withdrawable; `amount` is their sum.
    function withdrawProceeds(uint256 eventId) external nonReentrant returns (uint256 amount) {
        EventInfo storage e = _withdrawingEvent(eventId);
        address[] memory coins = _paymentTokens(e);
        uint256 n = coins.length; // <= MAX_USD_STABLECOINS
        uint256[] memory amounts = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            uint256 a = _withdrawableIn(eventId, e, coins[i]);
            // forge-lint: disable-next-line(block-timestamp)
            if (a == 0) continue;
            amounts[i] = a;
            amount += a;
            _debitProceeds(eventId, e, coins[i], a);
        }
        // forge-lint: disable-next-line(block-timestamp)
        if (amount == 0) revert NothingToWithdraw(eventId);
        for (uint256 i; i < n; ++i) {
            if (amounts[i] != 0) _payoutReserved(coins[i], msg.sender, amounts[i]);
        }
    }

    /// @notice Like `withdrawProceeds`, for one coin only, so a coin that is paused or blocks the
    ///         organizer cannot hold up the others.
    function withdrawProceedsIn(uint256 eventId, address token)
        external
        nonReentrant
        returns (uint256 amount)
    {
        EventInfo storage e = _withdrawingEvent(eventId);
        amount = _withdrawableIn(eventId, e, token);
        // forge-lint: disable-next-line(block-timestamp)
        if (amount == 0) revert NothingToWithdraw(eventId);
        _debitProceeds(eventId, e, token, amount);
        _payoutReserved(token, msg.sender, amount);
    }

    // ---------------------------------------------------------------- buyers

    /// @notice Book `quantity` tickets, paying in the event's coin (BNB as `msg.value`, or an
    ///         ERC-20 approved beforehand). `channel` labels the storefront, app or assistant that
    ///         prepared the call (self-reported, for attribution only). ANY_USD events need
    ///         `bookWithToken`.
    /// @dev A wallet holding a live waitlist offer books exactly one ticket from its reserved seat.
    function book(uint256 eventId, uint256 quantity, bytes32 channel)
        external
        payable
        nonReentrant
        onlyAgentIdHolder
        returns (uint256 firstTicketId)
    {
        EventInfo storage e = _event(eventId);
        address token = e.paymentToken;
        if (token == ANY_USD) revert PaymentTokenRequired(eventId);
        firstTicketId = _book(eventId, e, quantity, channel, token);
    }

    /// @notice `book`, paying with `token`: for an ANY_USD event any accepted USD stablecoin
    ///         (`price * quantity` of it, approved beforehand), otherwise the event's own coin.
    function bookWithToken(uint256 eventId, uint256 quantity, bytes32 channel, address token)
        external
        payable
        nonReentrant
        onlyAgentIdHolder
        returns (uint256 firstTicketId)
    {
        EventInfo storage e = _event(eventId);
        if (!_accepts(e, token)) revert PaymentTokenNotAccepted(eventId, token);
        firstTicketId = _book(eventId, e, quantity, channel, token);
    }

    /// @dev Shared by `book` and `bookWithToken`, including the waitlist offer path.
    function _book(uint256 eventId, EventInfo storage e, uint256 quantity, bytes32 channel, address token)
        private
        returns (uint256 firstTicketId)
    {
        _requireOnSale(eventId, e);
        if (quantity == 0 || quantity > e.perWalletCap) revert InvalidQuantity(quantity);

        bytes32 id = identityKey(msg.sender);
        uint256 heldNow = _heldBy[eventId][id];
        if (heldNow + quantity > e.perWalletCap) {
            revert WalletCapExceeded(eventId, heldNow, quantity, e.perWalletCap);
        }

        WaitlistEntry storage w = _waitlist[eventId][msg.sender];
        // forge-lint: disable-next-line(block-timestamp)
        bool viaOffer = w.state == WaitState.Offered && block.timestamp <= w.offerExpiry;
        if (viaOffer) {
            if (quantity != 1) revert OfferRequiresQuantityOne();
            w.state = WaitState.None;
            w.offerExpiry = 0;
            e.reservedOffers -= 1;
        } else {
            uint256 available = availableSeats(eventId);
            if (quantity > available) revert SoldOut(eventId, available, quantity);
        }

        uint256 total = uint256(e.price) * quantity;
        _heldBy[eventId][id] = heldNow + quantity;
        firstTicketId = _issue(eventId, e, msg.sender, quantity, channel, total, viaOffer, token);

        // Payment last: every check and write above is final before the coin is pulled, so a
        // coin that ever calls back into the payer (e.g. after a proxy upgrade) sees settled
        // state. The pull reverts the whole booking if the exact amount doesn't arrive.
        if (total == 0) {
            if (msg.value != 0) revert UnexpectedNativeValue(msg.value);
        } else {
            _escrowAdd(eventId, e, token, total);
            _collectAndReserve(token, total);
        }
    }

    /// @notice Give an unused ticket back to the protocol before the return deadline. The holder
    ///         is refunded the price minus the published return fee (in the coin the ticket was
    ///         paid with), and the seat is offered to
    ///         the next waitlisted wallet (or released to everyone if the waitlist is empty).
    /// @dev No Agent ID check: a holder who later loses their Agent ID keeps their refund right.
    ///      Returns also close the moment the event starts, even when returnDeadline == startsAt.
    ///      Proceeds unlock only after returns close (`settlesAt`), so a refund never competes
    ///      with a withdrawal for the same escrow.
    function returnTicket(uint256 ticketId) external nonReentrant returns (uint256 refund) {
        Ticket storage t = _activeTicketOf(ticketId, msg.sender);
        uint256 eventId = t.eventId;
        EventInfo storage e = _events[eventId];
        if (e.canceled) revert EventIsCanceled(eventId);
        uint64 deadline = e.returnDeadline;
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp > deadline || block.timestamp >= e.startsAt) {
            revert ReturnWindowClosed(eventId, deadline);
        }

        address coin = _ticketCoin(ticketId, e);
        refund = uint256(e.price) - (uint256(e.price) * e.returnFeeBps) / 10_000;
        t.status = TicketStatus.Returned;
        _releaseHolding(eventId, e, msg.sender, coin);
        e.returned += 1;
        _escrowSub(eventId, e, coin, refund);
        delete _presentations[ticketId];
        _burn(ticketId);
        emit TicketReturned(eventId, ticketId, msg.sender, refund, coin);

        _offerNextSeat(eventId, e);
        _payoutReserved(coin, msg.sender, refund);
    }

    /// @notice Full refund of an active ticket of a canceled event, in the coin it was paid with.
    ///         The holder or the organizer may trigger it; the money always goes to the holder.
    function claimRefund(uint256 ticketId) external nonReentrant returns (uint256 amount) {
        Ticket storage t = _tickets[ticketId];
        if (t.status == TicketStatus.None) revert UnknownTicket(ticketId);
        uint256 eventId = t.eventId;
        EventInfo storage e = _events[eventId];
        if (!e.canceled) revert EventNotCanceled(eventId);
        if (t.status != TicketStatus.Active) revert TicketNotActive(ticketId, t.status);
        address holder = _ownerOf(ticketId);
        if (msg.sender != holder && msg.sender != e.organizer) revert NotTicketHolder(ticketId, msg.sender);

        address coin = _ticketCoin(ticketId, e);
        amount = e.price;
        t.status = TicketStatus.Refunded;
        _releaseHolding(eventId, e, holder, coin);
        _escrowSub(eventId, e, coin, amount);
        delete _presentations[ticketId];
        _burn(ticketId);
        emit TicketRefunded(eventId, ticketId, holder, amount, coin);
        _payoutReserved(coin, holder, amount);
    }

    // ---------------------------------------------------------------- waitlist

    /// @notice Queue for the next returned seat of a sold-out event. One entry per wallet at a
    ///         time; when a seat comes back, the head of the queue gets an exclusive offer.
    function joinWaitlist(uint256 eventId) external onlyAgentIdHolder returns (uint256 position) {
        EventInfo storage e = _event(eventId);
        _requireOnSale(eventId, e);
        uint256 available = availableSeats(eventId);
        if (available != 0) revert SeatsStillAvailable(eventId, available);
        uint256 heldNow = _heldBy[eventId][identityKey(msg.sender)];
        if (heldNow >= e.perWalletCap) revert WalletCapExceeded(eventId, heldNow, 1, e.perWalletCap);
        WaitlistEntry storage w = _waitlist[eventId][msg.sender];
        if (w.state != WaitState.None) revert AlreadyOnWaitlist(eventId, msg.sender);

        uint256 index = _queue[eventId].length;
        _queue[eventId].push(msg.sender);
        w.state = WaitState.Queued;
        // forge-lint: disable-next-line(unsafe-typecast)
        w.queueIndex = uint64(index);
        position = index - _queueHead[eventId] + 1;
        emit WaitlistJoined(eventId, msg.sender, index);
    }

    /// @notice Turn down a live offer so the seat moves on to the next wallet immediately.
    function declineOffer(uint256 eventId) external {
        EventInfo storage e = _event(eventId);
        WaitlistEntry storage w = _waitlist[eventId][msg.sender];
        if (w.state != WaitState.Offered) revert NoLiveOffer(eventId, msg.sender);
        _lapseOffer(eventId, e, msg.sender, w, true);
    }

    /// @notice Anyone may move an expired offer on to the next waitlisted wallet.
    function expireOffer(uint256 eventId, address wallet) external {
        EventInfo storage e = _event(eventId);
        WaitlistEntry storage w = _waitlist[eventId][wallet];
        if (w.state != WaitState.Offered) revert NoLiveOffer(eventId, wallet);
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp <= w.offerExpiry) revert OfferNotExpired(eventId, wallet, w.offerExpiry);
        _lapseOffer(eventId, e, wallet, w, false);
    }

    // ---------------------------------------------------------------- venue check-in

    /// @notice Preferred check-in: the holder signs a fresh EIP-712 `CHECK_IN` intent that binds
    ///         the ticket and the scanner's one-time challenge; an authorized scanner submits it.
    ///         intent.scope = bytes32(eventId), intent.payloadHash = keccak256(abi.encode(ticketId, challenge)).
    function redeemWithSignature(
        uint256 ticketId,
        bytes32 challenge,
        ActionIntent calldata intent,
        bytes calldata signature
    ) external {
        Ticket storage t = _tickets[ticketId];
        uint256 eventId = t.eventId;
        EventInfo storage e = _requireRedeemable(ticketId, t);
        _requireScanner(eventId, e);
        address holder = _ownerOf(ticketId);
        if (intent.signer != holder) revert NotTicketHolder(ticketId, intent.signer);
        if (
            intent.scope != bytes32(eventId)
                || intent.payloadHash != keccak256(abi.encode(ticketId, challenge))
        ) {
            revert WrongCheckInScope();
        }
        uint256 maxDeadline = block.timestamp + MAX_CHECK_IN_TTL;
        // forge-lint: disable-next-line(block-timestamp)
        if (intent.deadline > maxDeadline) revert CheckInProofTooLong(intent.deadline, maxDeadline);
        _consumeActionIntent(intent, CHECK_IN_ACTION, signature);
        _redeem(eventId, e, ticketId, t, holder, RedeemMethod.SignedCheckIn);
    }

    /// @notice Fallback check-in, step 1: the holder posts the scanner's challenge on-chain from
    ///         their own wallet. Valid for PRESENTATION_TTL.
    function presentTicket(uint256 ticketId, bytes32 challenge) external {
        Ticket storage t = _activeTicketOf(ticketId, msg.sender);
        uint256 eventId = t.eventId;
        if (_events[eventId].canceled) revert EventIsCanceled(eventId);
        // forge-lint: disable-next-line(unsafe-typecast)
        uint64 expiresAt = uint64(block.timestamp) + PRESENTATION_TTL;
        _presentations[ticketId] = Presentation({challenge: challenge, expiresAt: expiresAt});
        emit TicketPresented(eventId, ticketId, challenge, expiresAt);
    }

    /// @notice Fallback check-in, step 2: an authorized scanner redeems a ticket whose holder
    ///         has just presented the scanner's challenge.
    function redeemPresented(uint256 ticketId, bytes32 challenge) external {
        Ticket storage t = _tickets[ticketId];
        uint256 eventId = t.eventId;
        EventInfo storage e = _requireRedeemable(ticketId, t);
        _requireScanner(eventId, e);
        Presentation memory p = _presentations[ticketId];
        // forge-lint: disable-next-line(block-timestamp)
        if (p.expiresAt == 0 || block.timestamp > p.expiresAt || p.challenge != challenge) {
            revert NoValidPresentation(ticketId);
        }
        delete _presentations[ticketId];
        _redeem(eventId, e, ticketId, t, _ownerOf(ticketId), RedeemMethod.OnChainPresentation);
    }

    /// @notice Register (or replace) the phone key that may sign door check-ins for the caller's
    ///         tickets. The key can never book, return, pay or move anything.
    function setCheckInKey(address key, uint64 expiresAt) external {
        uint256 maxExpiry = block.timestamp + MAX_CHECK_IN_KEY_TTL;
        // forge-lint: disable-next-line(block-timestamp)
        if (key == address(0) || key == msg.sender || expiresAt <= block.timestamp || expiresAt > maxExpiry) {
            revert InvalidCheckInKey(key, expiresAt);
        }
        checkInKeyOf[msg.sender] = CheckInKey({key: key, expiresAt: expiresAt});
        emit CheckInKeySet(msg.sender, key, expiresAt);
    }

    function revokeCheckInKey() external {
        delete checkInKeyOf[msg.sender];
        emit CheckInKeyRevoked(msg.sender);
    }

    /// @notice Phone check-in: the holder's registered check-in key signs the EIP-712
    ///         `KeyCheckIn(ticketId, challenge, deadline)` for the scanner's fresh challenge; an
    ///         authorized scanner submits it. A ticket redeems once, so a proof cannot be replayed.
    function redeemWithCheckInKey(
        uint256 ticketId,
        bytes32 challenge,
        uint64 deadline,
        bytes calldata keySignature
    ) external {
        Ticket storage t = _tickets[ticketId];
        uint256 eventId = t.eventId;
        EventInfo storage e = _requireRedeemable(ticketId, t);
        _requireScanner(eventId, e);
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp > deadline) revert IntentExpired(deadline);
        uint256 maxDeadline = block.timestamp + MAX_CHECK_IN_TTL;
        // forge-lint: disable-next-line(block-timestamp)
        if (deadline > maxDeadline) revert CheckInProofTooLong(deadline, maxDeadline);
        address holder = _ownerOf(ticketId);
        CheckInKey memory k = checkInKeyOf[holder];
        // forge-lint: disable-next-line(block-timestamp)
        if (k.key == address(0) || block.timestamp > k.expiresAt) revert NoCheckInKey(holder);
        (address signer,,) = ECDSA.tryRecover(hashKeyCheckIn(ticketId, challenge, deadline), keySignature);
        if (signer != k.key) revert InvalidIntentSignature(k.key);
        _redeem(eventId, e, ticketId, t, holder, RedeemMethod.CheckInKey);
    }

    // ---------------------------------------------------------------- rooms (ZyloRooms only)

    /// @notice ZyloRooms: count one pending room seat against `wallet`'s cap and, when a room
    ///         opens (`seats` > 0), hold `seats` seats of the event for it. Returns the event's
    ///         price, sales end and paymentToken (BNB, one ERC-20, or ANY_USD).
    /// @dev Same eligibility as `book` (event on sale, Agent ID). A pending room seat counts in
    ///      `heldBy`, so it limits direct bookings, waitlist offers and other rooms alike.
    function roomHold(uint256 eventId, address wallet, uint256 seats)
        external
        returns (uint128 price, uint64 salesEnd, address paymentToken)
    {
        _onlyRooms();
        EventInfo storage e = _event(eventId);
        _requireOnSale(eventId, e);
        _requireAgentId(wallet);
        bytes32 id = identityKey(wallet);
        uint256 heldNow = _heldBy[eventId][id];
        if (heldNow >= e.perWalletCap) revert WalletCapExceeded(eventId, heldNow, 1, e.perWalletCap);
        _heldBy[eventId][id] = heldNow + 1;
        if (seats != 0) {
            uint256 available = availableSeats(eventId);
            if (seats > available) revert SoldOut(eventId, available, seats);
            roomHeldSeats[eventId] += seats;
        }
        return (e.price, e.salesEnd, e.paymentToken);
    }

    /// @notice ZyloRooms: release the pending seats of `wallets` (a leave or a dissolve) and,
    ///         on dissolve, the room's `seats`, which go to the waitlist like returned tickets.
    function roomRelease(uint256 eventId, address[] calldata wallets, uint256 seats) external {
        _onlyRooms();
        for (uint256 i; i < wallets.length; ++i) {
            --_heldBy[eventId][identityKey(wallets[i])];
        }
        if (seats != 0) {
            roomHeldSeats[eventId] -= seats;
            EventInfo storage e = _events[eventId];
            // Offer each seat in turn; once one is released to everyone, so are the rest.
            for (uint256 i; i < seats; ++i) {
                if (!_offerNextSeat(eventId, e)) break;
            }
        }
    }

    /// @notice ZyloRooms: a room filled. Its held seats become one ticket per member (member
    ///         order, consecutive ids), each paid in `tokens[i]`, and the deposits move into the
    ///         event escrow: BNB as `msg.value` (price per BNB-paying member), each ERC-20 already
    ///         transferred here by ZyloRooms (price per member paying with it).
    /// @dev Called in the same transaction as the completing `roomHold`, which checked the sale.
    ///      Loops are bounded by the room size (<= 6).
    function roomFill(uint256 eventId, address[] calldata members, address[] calldata tokens, bytes32 channel)
        external
        payable
        nonReentrant
        returns (uint256 firstTicketId)
    {
        _onlyRooms();
        EventInfo storage e = _events[eventId];
        uint256 n = members.length;
        if (tokens.length != n) revert RoomFillMismatch(n, tokens.length);
        uint256 price = e.price;
        uint256 nativeTotal;
        roomHeldSeats[eventId] -= n;
        firstTicketId = nextTicketId;
        for (uint256 i; i < n; ++i) {
            address coin = tokens[i];
            // Bounded (<= 6 members): a bad coin must abort the whole fill.
            // forge-lint: disable-next-line(require-revert-in-loop)
            if (!_accepts(e, coin)) revert PaymentTokenNotAccepted(eventId, coin);
            // forge-lint: disable-next-line(uninitialized-local)
            if (coin == NATIVE) nativeTotal += price;
            else _reserveFromSurplus(coin, price); // reverts unless ZyloRooms sent it
            _escrowAdd(eventId, e, coin, price);
            _issue(eventId, e, members[i], 1, channel, price, false, coin);
        }
        if (msg.value != nativeTotal) revert IncorrectNativeValue(nativeTotal, msg.value);
        totalReserved[NATIVE] += nativeTotal;
    }

    // ---------------------------------------------------------------- views

    function eventCount() external view returns (uint256) {
        return nextEventId - 1;
    }

    function getEvent(uint256 eventId) external view returns (EventInfo memory) {
        return _event(eventId);
    }

    /// @notice The USD stablecoins ANY_USD events accept, in deployment order.
    function usdStablecoins() external view returns (address[] memory) {
        return _usdStablecoins;
    }

    /// @notice True when a guest may pay for this event with `token`: a USD stablecoin for
    ///         ANY_USD events, otherwise exactly the event's paymentToken (address(0) for BNB).
    ///         False for unknown events.
    function acceptsPaymentToken(uint256 eventId, address token) external view returns (bool) {
        EventInfo storage e = _events[eventId];
        return e.organizer != address(0) && _accepts(e, token);
    }

    /// @notice The concrete coins this event can hold: the stablecoin list for ANY_USD, else
    ///         [paymentToken].
    function paymentTokensOf(uint256 eventId) external view returns (address[] memory) {
        return _paymentTokens(_event(eventId));
    }

    /// @notice The coin a ticket was paid with (and is refunded in): the event's paymentToken
    ///         unless the event is ANY_USD.
    function ticketPaymentToken(uint256 ticketId) external view returns (address) {
        Ticket storage t = _tickets[ticketId];
        if (t.status == TicketStatus.None) revert UnknownTicket(ticketId);
        return _ticketCoin(ticketId, _events[t.eventId]);
    }

    /// @notice Seats anyone eligible can book right now (excludes seats held for waitlist offers
    ///         and by open rooms).
    function availableSeats(uint256 eventId) public view returns (uint256) {
        EventInfo storage e = _events[eventId];
        if (e.canceled) return 0;
        uint256 taken = uint256(e.held) + e.reservedOffers + roomHeldSeats[eventId];
        return e.capacity > taken ? e.capacity - taken : 0;
    }

    /// @notice Tickets `wallet` holds for `eventId`, plus its pending (paid, unfilled) room seats.
    function heldBy(uint256 eventId, address wallet) public view returns (uint256) {
        return _heldBy[eventId][identityKey(wallet)];
    }

    function bookedBy(uint256 eventId, address wallet) external view returns (uint256) {
        return _bookedBy[eventId][identityKey(wallet)];
    }

    /// @notice How many more tickets `wallet` may book for `eventId` (0 if it holds no Agent ID).
    function remainingAllowance(uint256 eventId, address wallet) external view returns (uint256) {
        if (!isAgentIdHolder(wallet)) return 0;
        uint256 cap = _event(eventId).perWalletCap;
        uint256 h = heldBy(eventId, wallet);
        return cap > h ? cap - h : 0;
    }

    function getTicket(uint256 ticketId) external view returns (Ticket memory ticket, address holder) {
        ticket = _tickets[ticketId];
        if (ticket.status == TicketStatus.None) revert UnknownTicket(ticketId);
        holder = _ownerOf(ticketId); // address(0) once returned or refunded
    }

    function ticketsOf(address wallet) external view returns (uint256[] memory) {
        return _walletTickets[wallet];
    }

    function eventTicketCount(uint256 eventId) external view returns (uint256) {
        return _eventTickets[eventId].length;
    }

    function eventTickets(uint256 eventId, uint256 offset, uint256 limit)
        external
        view
        returns (uint256[] memory page)
    {
        uint256[] storage all = _eventTickets[eventId];
        uint256 len = all.length;
        if (offset >= len) return new uint256[](0);
        // `limit` may be anything up to type(uint256).max ("give me the rest"): never add it.
        uint256 end = limit < len - offset ? offset + limit : len;
        page = new uint256[](end - offset);
        for (uint256 i = offset; i < end; ++i) {
            page[i - offset] = all[i];
        }
    }

    function waitlistLength(uint256 eventId) external view returns (uint256) {
        return _queue[eventId].length - _queueHead[eventId];
    }

    /// @return state None / Queued / Offered
    /// @return position 1-based place in the queue while Queued, else 0
    /// @return offerExpiry when an offer lapses, while Offered
    function waitlistStatus(uint256 eventId, address wallet)
        external
        view
        returns (WaitState state, uint256 position, uint64 offerExpiry)
    {
        WaitlistEntry memory w = _waitlist[eventId][wallet];
        state = w.state;
        if (state == WaitState.Queued) position = uint256(w.queueIndex) - _queueHead[eventId] + 1;
        if (state == WaitState.Offered) offerExpiry = w.offerExpiry;
    }

    function presentationOf(uint256 ticketId) external view returns (Presentation memory) {
        return _presentations[ticketId];
    }

    /// @notice True while `book` would accept this event, seats and caps aside: it exists, is
    ///         not canceled or paused, sales are open and the organizer is still approved.
    function isOnSale(uint256 eventId) external view returns (bool) {
        return _saleBlocker(_events[eventId]) == 0;
    }

    function isScanner(uint256 eventId, address account) public view returns (bool) {
        return _hasScannerRole(_events[eventId].organizer, eventId, account);
    }

    /// @notice When a live event's proceeds unlock:
    ///         max(returnsCloseAt + 1, startsAt - MAX_EARLY_SETTLEMENT), where
    ///         returnsCloseAt = min(returnDeadline, startsAt - 1). Returns are always closed by
    ///         then, and an early return deadline cannot pull the payout more than 24 h forward.
    function settlesAt(uint256 eventId) external view returns (uint64) {
        return _settlesAt(_event(eventId));
    }

    /// @notice Proceeds the organizer can withdraw now, summed over the event's coins (see
    ///         `withdrawableIn`). Nothing before `settlesAt`; after a cancellation, everything
    ///         except the full refunds still owed to active tickets.
    /// @dev Computed on the event totals. That equals the sum of `withdrawableIn` over
    ///      `paymentTokensOf(eventId)`: while a refund can still be owed, every coin's escrow
    ///      covers its own active tickets, so no per-coin term is floored at 0.
    function withdrawable(uint256 eventId) external view returns (uint256) {
        EventInfo storage e = _events[eventId];
        uint256 escrow = e.escrow;
        if (!e.canceled) {
            // forge-lint: disable-next-line(block-timestamp)
            return block.timestamp < _settlesAt(e) ? 0 : escrow;
        }
        uint256 liability = uint256(e.active) * e.price;
        return escrow > liability ? escrow - liability : 0;
    }

    /// @notice Proceeds in `token` the organizer can withdraw now. Nothing before `settlesAt`;
    ///         after a cancellation, everything except the full refunds still owed to active
    ///         tickets paid in `token`.
    function withdrawableIn(uint256 eventId, address token) external view returns (uint256) {
        return _withdrawableIn(eventId, _events[eventId], token);
    }

    /// @notice ERC-5192: tickets are always locked.
    function locked(uint256 ticketId) external view returns (bool) {
        _requireOwned(ticketId);
        return true;
    }

    function tokenURI(uint256 ticketId) public view override returns (string memory) {
        _requireOwned(ticketId);
        return _events[_tickets[ticketId].eventId].detailsURI;
    }

    function supportsInterface(bytes4 interfaceId) public view override returns (bool) {
        return interfaceId == 0xb45a3c0e || super.supportsInterface(interfaceId); // ERC-5192
    }

    /// @notice The EIP-712 digest a check-in key signs (domain "Zylo Booking", version "1").
    function hashKeyCheckIn(uint256 ticketId, bytes32 challenge, uint64 deadline)
        public
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(KEY_CHECK_IN_TYPEHASH, ticketId, challenge, deadline)));
    }

    // ---------------------------------------------------------------- internals

    /// @dev Tickets are locked (ERC-5192): every transfer reverts before any other check. (This
    ///      also keeps ERC721's receiver-callback code out of the deployed bytecode.)
    function transferFrom(address, address, uint256) public pure override {
        revert TicketsNonTransferable();
    }

    /// @dev See `transferFrom`. The 3-argument `safeTransferFrom` forwards here.
    function safeTransferFrom(address, address, uint256, bytes memory) public pure override {
        revert TicketsNonTransferable();
    }

    /// @dev Tickets can only be minted (booking) and burned (return/refund), never transferred.
    function _update(address to, uint256 tokenId, address auth) internal override returns (address) {
        address from = _ownerOf(tokenId);
        // Reached from _issue()'s mint loop only with from == 0, so it never reverts there.
        // forge-lint: disable-next-line(require-revert-in-loop)
        if (from != address(0) && to != address(0)) revert TicketsNonTransferable();
        return super._update(to, tokenId, auth);
    }

    /// @dev Granting an approval for a locked ticket is meaningless and would only mislead
    ///      marketplaces or phishing victims, so it reverts. "Clearing" one (to == 0) is accepted
    ///      for an existing ticket and changes nothing: no ticket ever has an approval.
    function approve(address to, uint256 tokenId) public view override {
        if (to != address(0)) revert TicketsNonTransferable();
        _requireOwned(tokenId);
    }

    /// @dev Same for operator approvals: granting reverts, revoking is a no-op (none exist).
    function setApprovalForAll(address, bool approved) public pure override {
        if (approved) revert TicketsNonTransferable();
    }

    function getApproved(uint256 tokenId) public view override returns (address) {
        _requireOwned(tokenId);
        return address(0);
    }

    function isApprovedForAll(address, address) public pure override returns (bool) {
        return false;
    }

    /// @dev Approvals are never stored. ERC721 only calls this to clear one on burn (nothing
    ///      to clear); anything else reverts.
    function _approve(address to, uint256, address, bool) internal pure override {
        // Never reached from _issue()'s mint loop (mints do not touch approvals).
        // forge-lint: disable-next-line(require-revert-in-loop)
        if (to != address(0)) revert TicketsNonTransferable();
    }

    function _onlyRooms() private view {
        if (msg.sender != ROOMS) revert NotRooms(msg.sender); // msg.sender is never 0
    }

    /// @dev Deploy-time only: does `token` report 18 decimals?
    function _has18Decimals(address token) private view returns (bool) {
        // Constructor loop over at most MAX_USD_STABLECOINS tokens.
        // forge-lint: disable-next-line(calls-loop)
        try IERC20Metadata(token).decimals() returns (uint8 d) {
            return d == 18;
        } catch {
            return false;
        }
    }

    function _accepts(EventInfo storage e, address token) private view returns (bool) {
        address pt = e.paymentToken;
        return pt == ANY_USD ? isUsdStablecoin[token] : token == pt;
    }

    function _paymentTokens(EventInfo storage e) private view returns (address[] memory coins) {
        address pt = e.paymentToken;
        if (pt == ANY_USD) return _usdStablecoins;
        coins = new address[](1);
        coins[0] = pt;
    }

    function _ticketCoin(uint256 ticketId, EventInfo storage e) private view returns (address) {
        address pt = e.paymentToken;
        return pt == ANY_USD ? _ticketToken[ticketId] : pt;
    }

    function _withdrawingEvent(uint256 eventId) private view returns (EventInfo storage e) {
        e = _event(eventId);
        if (msg.sender != e.organizer) revert NotOrganizer(eventId, msg.sender);
        if (!_isActiveOperator(msg.sender)) revert NotApprovedOrganizer(msg.sender);
    }

    /// @dev Book a withdrawal of `amount` in `token` (state and log only; the caller pays).
    function _debitProceeds(uint256 eventId, EventInfo storage e, address token, uint256 amount) private {
        _escrowSub(eventId, e, token, amount);
        e.withdrawn += amount;
        emit ProceedsWithdrawn(eventId, msg.sender, token, amount);
    }

    function _withdrawableIn(uint256 eventId, EventInfo storage e, address token)
        private
        view
        returns (uint256)
    {
        uint256 escrow = escrowOf[eventId][token];
        if (!e.canceled) {
            // forge-lint: disable-next-line(block-timestamp)
            return block.timestamp < _settlesAt(e) ? 0 : escrow;
        }
        uint256 liability = activeOf[eventId][token] * e.price;
        return escrow > liability ? escrow - liability : 0;
    }

    // Every change to an event's escrow or active count goes through these, so the per-coin
    // values always sum to the event totals.

    function _escrowAdd(uint256 eventId, EventInfo storage e, address token, uint256 amount) private {
        e.escrow += amount;
        escrowOf[eventId][token] += amount;
    }

    function _escrowSub(uint256 eventId, EventInfo storage e, address token, uint256 amount) private {
        e.escrow -= amount;
        escrowOf[eventId][token] -= amount;
    }

    function _activeAdd(uint256 eventId, EventInfo storage e, address token, uint32 count) private {
        e.active += count;
        activeOf[eventId][token] += count;
    }

    function _activeSubOne(uint256 eventId, EventInfo storage e, address token) private {
        e.active -= 1;
        activeOf[eventId][token] -= 1;
    }

    /// @dev Unknown events (all zero) settle at 0; their escrow is 0 as well.
    function _settlesAt(EventInfo storage e) private view returns (uint64) {
        uint64 start = e.startsAt;
        uint64 afterReturns = e.returnDeadline < start ? e.returnDeadline + 1 : start;
        uint64 floor = start > MAX_EARLY_SETTLEMENT ? start - MAX_EARLY_SETTLEMENT : 0;
        return afterReturns > floor ? afterReturns : floor;
    }

    function _event(uint256 eventId) private view returns (EventInfo storage e) {
        e = _events[eventId];
        if (e.organizer == address(0)) revert UnknownEvent(eventId);
    }

    function _requireOnSale(uint256 eventId, EventInfo storage e) private view {
        uint256 blocker = _saleBlocker(e);
        if (blocker == 0) return;
        if (blocker == 1) revert EventIsCanceled(eventId);
        if (blocker == 2) revert EventIsPaused(eventId);
        if (blocker == 3) revert SalesClosed(eventId);
        revert NotApprovedOrganizer(e.organizer);
    }

    /// @dev 0 on sale, 1 canceled, 2 paused, 3 outside the sales window (or unknown event),
    ///      4 organizer no longer approved.
    function _saleBlocker(EventInfo storage e) private view returns (uint256) {
        if (e.canceled) return 1;
        if (e.paused) return 2;
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp < e.salesStart || block.timestamp > e.salesEnd) return 3;
        return _isActiveOperator(e.organizer) ? 0 : 4;
    }

    // One call site per OperatorRegistry query keeps the bytecode under the EIP-170 limit.

    function _isActiveOperator(address account) private view returns (bool) {
        return OPERATORS.isActiveOperator(account);
    }

    function _hasScannerRole(address organizer, uint256 eventId, address account)
        private
        view
        returns (bool)
    {
        return OPERATORS.hasRole(organizer, SCANNER_ROLE, bytes32(eventId), account);
    }

    function _requireScanner(uint256 eventId, EventInfo storage e) private view {
        if (!_hasScannerRole(e.organizer, eventId, msg.sender)) {
            revert NotScanner(eventId, msg.sender);
        }
    }

    function _activeTicketOf(uint256 ticketId, address account) private view returns (Ticket storage t) {
        t = _tickets[ticketId];
        if (t.status == TicketStatus.None) revert UnknownTicket(ticketId);
        if (t.status != TicketStatus.Active) revert TicketNotActive(ticketId, t.status);
        if (_ownerOf(ticketId) != account) revert NotTicketHolder(ticketId, account);
    }

    function _requireRedeemable(uint256 ticketId, Ticket storage t)
        private
        view
        returns (EventInfo storage e)
    {
        if (t.status == TicketStatus.None) revert UnknownTicket(ticketId);
        if (t.status != TicketStatus.Active) revert TicketNotActive(ticketId, t.status);
        e = _events[t.eventId];
        if (e.canceled) revert EventIsCanceled(t.eventId);
    }

    function _redeem(
        uint256 eventId,
        EventInfo storage e,
        uint256 ticketId,
        Ticket storage t,
        address holder,
        RedeemMethod method
    ) private {
        t.status = TicketStatus.Redeemed;
        _activeSubOne(eventId, e, _ticketCoin(ticketId, e));
        e.redeemed += 1;
        emit TicketRedeemed(eventId, ticketId, holder, msg.sender, method);
    }

    /// @dev Mints `quantity` locked tickets to `buyer` with consecutive ids and records them,
    ///      paid in `token`. Seat availability, caps and payment are the caller's job.
    function _issue(
        uint256 eventId,
        EventInfo storage e,
        address buyer,
        uint256 quantity,
        bytes32 channel,
        uint256 paid,
        bool viaOffer,
        address token
    ) private returns (uint256 firstTicketId) {
        // forge-lint: disable-next-line(unsafe-typecast)
        uint32 q = uint32(quantity); // quantity <= perWalletCap (uint16)
        e.held += q;
        _activeAdd(eventId, e, token, q);
        e.totalBooked += q;
        _bookedBy[eventId][identityKey(buyer)] += quantity;
        channelBookings[eventId][channel] += quantity;

        firstTicketId = nextTicketId;
        nextTicketId = firstTicketId + quantity;
        // forge-lint: disable-next-line(unsafe-typecast)
        uint64 eventId64 = uint64(eventId); // ids are sequential from 1; existence checked by callers
        bool recordCoin = e.paymentToken == ANY_USD;
        for (uint256 i; i < quantity; ++i) {
            uint256 ticketId = firstTicketId + i;
            _tickets[ticketId] = Ticket({eventId: eventId64, buyer: buyer, status: TicketStatus.Active});
            if (recordCoin) _ticketToken[ticketId] = token;
            _walletTickets[buyer].push(ticketId);
            _eventTickets[eventId].push(ticketId);
            // Deliberately no onERC721Received callback: none is needed for a locked ticket and
            // it would hand control to the buyer in the middle of booking.
            // forge-lint: disable-next-line(unsafe-oz-erc721-mint)
            _mint(buyer, ticketId);
            emit Locked(ticketId);
        }

        emit TicketsBooked(eventId, buyer, channel, firstTicketId, quantity, paid, viaOffer, token);
    }

    function _releaseHolding(uint256 eventId, EventInfo storage e, address holder, address coin) private {
        e.held -= 1;
        _activeSubOne(eventId, e, coin);
        _heldBy[eventId][identityKey(holder)] -= 1;
    }

    function _lapseOffer(
        uint256 eventId,
        EventInfo storage e,
        address wallet,
        WaitlistEntry storage w,
        bool declined
    ) private {
        w.state = WaitState.None;
        w.offerExpiry = 0;
        if (!e.canceled) e.reservedOffers -= 1;
        emit OfferLapsed(eventId, wallet, declined);
        _offerNextSeat(eventId, e);
    }

    /// @dev A seat just came back. Offer it to the next eligible waitlisted wallet, or release it
    ///      to everyone. Wallets that meanwhile reached the cap or no longer hold an Agent ID are
    ///      dropped from the queue (they could not claim the offer); at most MAX_WAITLIST_SKIPS
    ///      entries are examined per seat, so a return can never run out of gas.
    /// @return offered whether the seat went to a waitlisted wallet
    function _offerNextSeat(uint256 eventId, EventInfo storage e) private returns (bool offered) {
        // forge-lint: disable-next-line(block-timestamp)
        if (e.canceled || block.timestamp > e.salesEnd) return false;
        address[] storage q = _queue[eventId];
        uint256 head = _queueHead[eventId];
        uint256 end = q.length;
        for (uint256 examined = 0; head < end && examined < MAX_WAITLIST_SKIPS; ++examined) {
            address wallet = q[head++];
            WaitlistEntry storage w = _waitlist[eventId][wallet];
            if (w.state != WaitState.Queued) continue;
            if (_heldBy[eventId][identityKey(wallet)] >= e.perWalletCap || !isAgentIdHolder(wallet)) {
                w.state = WaitState.None;
                continue;
            }
            // forge-lint: disable-next-line(unsafe-typecast)
            uint64 expiresAt = uint64(block.timestamp) + e.offerWindow;
            w.state = WaitState.Offered;
            w.offerExpiry = expiresAt;
            e.reservedOffers += 1;
            _queueHead[eventId] = head;
            emit SeatOffered(eventId, wallet, expiresAt);
            return true;
        }
        _queueHead[eventId] = head;
        emit SeatReleased(eventId);
    }

    function _validate(EventParams calldata p) private view {
        uint256 nameLen = bytes(p.name).length;
        if (nameLen == 0 || nameLen > MAX_NAME_BYTES) revert InvalidEventParams(1);
        if (p.paymentToken == ANY_USD) {
            if (p.price == 0 || _usdStablecoins.length == 0) revert InvalidEventParams(9);
        } else if (!isPaymentToken[p.paymentToken]) {
            revert TokenNotAllowed(p.paymentToken);
        }
        if (p.capacity == 0) revert InvalidEventParams(2);
        if (p.perWalletCap == 0) revert InvalidEventParams(3);
        if (p.returnFeeBps > MAX_RETURN_FEE_BPS) revert InvalidEventParams(4);
        // forge-lint: disable-next-line(block-timestamp)
        if (p.salesStart >= p.salesEnd || p.salesEnd <= block.timestamp) {
            revert InvalidEventParams(5);
        }
        if (p.salesEnd > p.startsAt) revert InvalidEventParams(6);
        if (p.returnDeadline > p.startsAt) revert InvalidEventParams(7);
        if (p.offerWindow != 0 && (p.offerWindow < MIN_OFFER_WINDOW || p.offerWindow > MAX_OFFER_WINDOW)) {
            revert InvalidEventParams(8);
        }
    }
}
