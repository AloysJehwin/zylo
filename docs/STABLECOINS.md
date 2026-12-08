# Pay with any USD stablecoin

Guests pay for a ticket, or their seat in a room, with the stablecoin they already hold. Zylo
deploys no token of its own: it accepts the big USD stablecoins that already live on BNB Smart
Chain, and the money stays on chain in Zylo's escrow like BNB does today.

## Coins

| Coin | BSC address | Decimals |
|---|---|---|
| USDT (Tether, "BSC-USD") | `0x55d398326f99059fF775485246999027B3197955` | 18 |
| USDC | `0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d` | 18 |
| USD1 | `0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d` | 18 |
| FDUSD | `0xc5f0f7b66764F6ec8C8Dff7BA683102295E16409` | 18 |

All four use 18 decimals on BSC, so one USD amount means the same number of units in each
coin. The list is fixed when ZyloBooking is deployed (constructor), like the existing
ERC-20 allowlist; there is no admin setter. Local and testnet deployments use mock 18-decimal
coins named USDT, USDC and FDUSD.

## How an event is priced

An event's `paymentToken` is one of:

- `address(0)`: BNB (unchanged). Free events stay BNB with price 0.
- a single allowlisted ERC-20 (unchanged): guests pay in that token only.
- **`ANY_USD = 0x0000000000000000000000000000000000555344`** ("USD" in ASCII): the price is in
  US dollars with 18 decimals (`5e18` = $5), and each guest picks which accepted stablecoin
  to pay with. ANY_USD needs a price above 0 and at least one stablecoin in the deployment.

Each ticket remembers the coin it was paid with. Returns and cancellation refunds go back in
that coin. The organizer is paid out in every coin the event took.

## Contract changes

### ZyloBooking

Constructor: `(address agentIdRegistry, address operatorRegistry, address rooms, address[] erc20Tokens, address[] usdStablecoins)`.
Each stablecoin must have code, `decimals() == 18`, appear once, and not be `address(0)` or
`ANY_USD`; at most 8. Each becomes `isPaymentToken[t] = true` and `isUsdStablecoin[t] = true`.
`isPaymentToken[ANY_USD]` stays false; `_validate` accepts ANY_USD when the stablecoin list is
not empty and the price is above 0 (new `InvalidEventParams` code).

New constant and views:

```solidity
address public constant ANY_USD = 0x0000000000000000000000000000000000555344;
mapping(address => bool) public isUsdStablecoin;
function usdStablecoins() external view returns (address[] memory);
/// true when a guest may pay for this event with `token`: a USD stablecoin for ANY_USD
/// events, otherwise exactly the event's paymentToken (address(0) for BNB events).
function acceptsPaymentToken(uint256 eventId, address token) external view returns (bool);
/// the concrete coins this event can hold: the stablecoin list for ANY_USD, else [paymentToken]
function paymentTokensOf(uint256 eventId) external view returns (address[] memory);
/// the coin a ticket was paid with (the event's paymentToken unless the event is ANY_USD)
function ticketPaymentToken(uint256 ticketId) external view returns (address);
function escrowOf(uint256 eventId, address token) external view returns (uint256);
function activeOf(uint256 eventId, address token) external view returns (uint256);
function withdrawableIn(uint256 eventId, address token) external view returns (uint256);
// withdrawable(eventId) stays and returns the sum over paymentTokensOf(eventId)
```

Accounting. `EventInfo.escrow`, `withdrawn` and `active` stay as event totals. Next to them,
per event and per coin: `escrowOf`, `activeOf`. Every change to escrow or active goes through one
helper that updates both the total and the per-coin value, so the sum over coins always equals
the total. `withdrawableIn(eventId, token)` is the old rule applied per coin: before `settlesAt`
0; after it `escrowOf`; after a cancellation `escrowOf - activeOf * price` (floored at 0).
`TokenPayments.totalReserved[token]` must equal the sum of `escrowOf(*, token)` over all events.

Buying:

```solidity
function book(uint256 eventId, uint256 quantity, bytes32 channel) external payable returns (uint256);
// unchanged for BNB and single-token events; reverts PaymentTokenRequired(eventId) for ANY_USD
function bookWithToken(uint256 eventId, uint256 quantity, bytes32 channel, address token)
    external payable returns (uint256 firstTicketId);
// any event; reverts PaymentTokenNotAccepted(eventId, token) unless acceptsPaymentToken
```

Both share one internal `_book`, including the waitlist offer path. ERC-20 payment needs a
prior `approve(ZyloBooking, price * quantity)`; `msg.value` must be 0 for ERC-20.

Refunds and payouts:
- `returnTicket` and `claimRefund` pay in `ticketPaymentToken(ticketId)` and reduce that coin.
- `withdrawProceeds(eventId)` pays every coin with something withdrawable (reverts
  `NothingToWithdraw` if none). New `withdrawProceedsIn(eventId, token)` pays a single coin, so
  a coin that is paused or blocks the organizer can't hold up the others.
- `cancelEvent` stays blocked once anything was withdrawn (total `withdrawn`).

Events gain the coin (all are new deployments, so old logs don't matter):

```solidity
event TicketsBooked(uint256 indexed eventId, address indexed buyer, bytes32 indexed channel,
    uint256 firstTicketId, uint256 quantity, uint256 paid, bool viaWaitlistOffer, address paymentToken);
event TicketReturned(uint256 indexed eventId, uint256 indexed ticketId, address indexed holder, uint256 refund, address paymentToken);
event TicketRefunded(uint256 indexed eventId, uint256 indexed ticketId, address indexed holder, uint256 amount, address paymentToken);
event ProceedsWithdrawn(uint256 indexed eventId, address indexed organizer, address indexed paymentToken, uint256 amount);
```

(Keep the existing indexed fields; only append the coin, except ProceedsWithdrawn where the
coin is indexed.)

Room hooks (only ZyloRooms calls them):

```solidity
function roomHold(uint256 eventId, address wallet, uint256 seats)
    external returns (uint128 price, uint64 salesEnd, address paymentToken); // no BNB-only check any more
function roomFill(uint256 eventId, address[] calldata members, address[] calldata tokens, bytes32 channel)
    external payable;
```

`roomFill`: `tokens.length == members.length`; each token passes `acceptsPaymentToken`;
`msg.value == price * (members paying BNB)`; for each ERC-20, ZyloRooms has already transferred
`price * (members paying it)` to ZyloBooking, and roomFill takes it with
`_reserveFromSurplus(token, amount)`. Each member's ticket records their coin.

### ZyloRooms

- `RoomInfo` gains `address paymentToken` (the event's: BNB, a single ERC-20, or ANY_USD) and
  `address[] tokens`, the coin each member paid with (address(0) for BNB and for members who
  haven't joined).
- `openRoom(eventId, friends, expiresAt, channel)` and `joinRoom(roomId)` keep working for BNB
  and single-token events (they pay in the event's coin) and revert
  `PaymentTokenRequired(eventId)` for ANY_USD.
- New `openRoomWithToken(eventId, friends, expiresAt, channel, token)` and
  `joinRoomWithToken(roomId, token)`: token must pass `BOOKING.acceptsPaymentToken`.
- Collecting: BNB needs `msg.value == pricePerSeat`; an ERC-20 needs `msg.value == 0`, a prior
  `approve(ZyloRooms, pricePerSeat)`, SafeERC20 `transferFrom` and a balance-delta check.
- `leaveRoom`, `dissolveRoom` refunds and `claimRoomRefund` pay each member back in their coin.
- On the last join: send each ERC-20's total to ZyloBooking, then
  `BOOKING.roomFill{value: bnbTotal}(eventId, members, tokens, channel)`.
- New view `memberToken(roomId, wallet)`; `getRoom` returns the new fields.

### Scripts

- `DeployCore.s.sol`: new env `USD_STABLECOINS` (comma list). Chain 56 defaults to the four
  coins above. Other chains default to three new `MockERC20` coins (USDT, USDC, FDUSD, 18
  decimals). The deployment JSON gains `usdStablecoins` (address list) and `mockStablecoins`.
- `SeedDemo.s.sol`: on mock coins, mint 1,000 of each to the dev accounts (anvil #0 to #5) and
  seed one ANY_USD event at $5 next to the BNB events.

## SDK (`@zylo/sdk`, browser-safe parts in `@zylo/sdk/browser`)

```ts
export const ANY_USD: Address;                 // 0x…555344
export const USD_PRICE: TokenInfo;             // { address: ANY_USD, symbol: 'USD', decimals: 18, native: false }
export const KNOWN_STABLECOINS: Record<number, { address: Address; symbol: string; name: string }[]>; // 56 → the four
export function isAnyUsd(token: Address): boolean;
export function formatUsd(amount: bigint): string;           // 5e18 → "$5", 5.5e18 → "$5.50"
export function formatPrice(event: Pick<BookingEvent, 'price' | 'paymentToken' | 'token'>): string; // "$5" / "0.01 BNB" / "Free"
export async function getUsdStablecoins(client, booking): Promise<TokenInfo[]>;   // contract list, symbols from KNOWN_STABLECOINS or on chain
export async function paymentOptions(client, booking, event): Promise<TokenInfo[]>; // BNB → [BNB]; single token → [it]; ANY_USD → stablecoins
export interface PaymentReadiness { token: TokenInfo; balance: bigint; allowance: bigint; amount: bigint; enough: boolean; needsApproval: boolean }
export async function paymentReadiness(client, p: { wallet: Address; token: TokenInfo; spender: Address; amount: bigint }): Promise<PaymentReadiness>; // BNB: allowance = max, needsApproval false
export function prepareApprove(t, p: { token: TokenInfo; spender: Address; amount: bigint; purpose: string }): PreparedCall; // exact amount, never unlimited
export function prepareBook(t, p: { event: BookQuote; quantity; channel; token?: TokenInfo }): PreparedCall; // bookWithToken when the event is ANY_USD or a token is given
export function bookingCost(event, quantity, token?): { total; value; native };
export function prepareOpenRoom(t, p: {...existing, token?: TokenInfo}): PreparedCall;   // openRoomWithToken when needed
export function prepareJoinRoom(t, room, token?: TokenInfo): PreparedCall;
export function prepareWithdraw(t, eventId, token?: Address): PreparedCall;               // withdrawProceedsIn when token given
export async function getWithdrawableByToken(client, booking, eventId): Promise<{ token: TokenInfo; amount: bigint; escrow: bigint }[]>;
```

- `BookingEvent` gains `anyUsd: boolean`; its `token` is `USD_PRICE` for ANY_USD events.
- `TicketInfo` gains `paymentToken: Address` and `paidToken: TokenInfo`.
- `Room` gains `paymentToken` and a `token` per member.
- `describeZyloEvent` names the coin; `decodeBookingError` / `bookingErrorMessage` explain the
  new errors in plain words ("Pick which stablecoin to pay with", "This event doesn't accept …").
- `bookingRisks` / `roomRisks`: "Approve exactly $5 USDT first", and the refund coin.
- `prepareCreateEvent` accepts ANY_USD (price in dollars, 18 decimals).

## Apps

**Guest app (Expo).** Event screen: price reads "$5". A "Pay with" picker shows the event's
coins with the wallet's balance of each ("USDT · 12.40 in your wallet"); BNB-only events show
no picker. When the allowance is short, the handoff becomes two steps: "1 of 2 · Allow Zylo to
take $5 USDT" (approve, exact amount), then "2 of 2 · Book". The app watches the chain and moves
on by itself once the approval lands. Rooms (open and join) use the same picker and steps, with
ZyloRooms as the spender. Tickets show "Paid $5 in USDT · refunds go back in USDT".

**Organizer console (web).** Create event: "Price in" BNB, or US dollars ("Guests pay with
USDT, USDC, USD1 or FDUSD"). Event page: sales and escrow per coin, withdraw per coin or all.

**CLI / MCP.** `zylo book <id> --pay-with USDT` (symbol or address) prints the approve step and
the book step; same for `room open` / `room join`. `zylo stablecoins [--wallet <addr>]` lists the
accepted coins and balances. Creating an event takes `--currency usd|bnb|<token>`. MCP tools take
`payWith` and there is a `list_payment_options` tool.

## What doesn't change

- No new token, no swaps, no price oracle: $5 is 5 units of whichever stablecoin the guest picks.
- No unlimited approvals: every approve is for the exact amount of the next step.
- Zylo still never signs for anyone. The approve step is one more handoff to the guest's wallet.
- A guest holding only BNB swaps in their own wallet first (for example `baw market-order swap`
  in the Binance Agentic Wallet).

## Risks and how they're contained

An independent review (PoC tests in `contracts/test/booking/SecurityReview.t.sol`) found no way
for anyone to take out more than they paid in, in any coin. What remains is the nature of
accepting several third-party coins:

- **A coin loses its peg.** A dollar-priced event accepts every listed coin at $1, for good.
  If one depegs, buyers can pay with the cheap coin; the loss falls on organizers of
  dollar-priced events (refunds stay in each ticket's own coin, so no other coin is drained).
  Organizers who don't want that risk price in BNB or in a single coin. Watch the pegs; pause or
  cancel an event if a coin breaks.
- **A coin is paused, freezes an address, or adds a transfer fee.** USDC, USD1 and FDUSD are
  upgradeable proxies whose issuers can do this; USDT on BSC is not a proxy. Effects stay
  inside that coin: its refunds and payouts wait for the issuer, a room in which any member paid
  with it can't fill until it moves again (the room can still be dissolved and everyone else
  refunded), and the organizer withdraws the other coins with "Withdraw USDT only" etc.
- **Withdraw everything at once when you can.** After any withdrawal an event can no longer be
  canceled, so leaving one coin behind and then losing organizer approval strands that coin
  until the approval is restored. The console's main action is "Withdraw all".
- **Coin callbacks.** ZyloBooking finishes every check and write before it pulls a payment, so
  even a coin upgraded to call back into the payer sees settled state (regression tests
  `test_F1_fixed_*`).
