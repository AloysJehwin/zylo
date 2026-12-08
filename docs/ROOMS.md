# Rooms and settlement (design, v0.3)

Two additions to Zylo:

1. **Rooms.** Friends book together. Each friend joins from their own Agent ID wallet and pays
   their own share. Either everyone gets a ticket at once, or everyone gets their money back.
2. **Settlement before the event.** The organizer can be paid a few hours before the start
   instead of at the start. Until then, every ticket keeps its refund rights.

Nothing here moves anyone's money without that person's own confirmed transaction. No server
holds sessions or places orders, and nobody pays for anyone else.

## 1. Settlement (change to `ZyloBooking`)

Today returns close at `returnsCloseAt = min(returnDeadline, startsAt - 1)` and proceeds
unlock at `startsAt`. New rule:

```
settlesAt(eventId) = max(returnsCloseAt + 1, startsAt - MAX_EARLY_SETTLEMENT)
MAX_EARLY_SETTLEMENT = 24 hours
```

- `withdrawable()` is 0 before `settlesAt` (unless canceled; the canceled branch is unchanged).
  From `settlesAt` on, the organizer may withdraw the escrow.
- The 24-hour floor stops an organizer from setting an early return deadline just to take
  the money weeks ahead. Between returns closing and `settlesAt`, the money stays in escrow
  and a cancellation still refunds every active ticket in full.
- `cancelEvent` is unchanged: it is blocked once anything has been withdrawn.
- New view: `settlesAt(uint256 eventId) returns (uint64)`.
- To get "100% refund until 3 hours before, then the organizer is paid", the organizer sets
  `returnFeeBps = 0` and `returnDeadline = startsAt - 3 hours`. The UI offers this as a
  preset.
- Check-in timing is unchanged. The scannable proof already exists only at the door (a fresh
  challenge, valid 10 minutes, usable once), so there is never a resellable ticket image
  before the event.

## 2. Rooms (new contract `ZyloRooms`)

`ZyloRooms` is a separate contract, deployed with the core, that `ZyloBooking` trusts through
one immutable address. There is no admin setter: the deploy script predicts the address.
`ZyloBooking` exposes minimal hooks callable only by `ROOMS`: hold or release seats, count a
pending room seat against a member's cap, and issue tickets for a filled room. Their exact
shape is an implementation detail. Clients use only the interface below plus booking views.

Rooms support BNB-priced, free, token-priced and dollar-priced events. For a dollar-priced
event each member picks their stablecoin (`openRoomWithToken`, `joinRoomWithToken`), approves
ZyloRooms for exactly their share first, and is refunded in that same coin; see
[STABLECOINS.md](STABLECOINS.md).

### Lifecycle

| Step | Who | Call | Effect |
|---|---|---|---|
| Open | host (Agent ID) | `openRoom(eventId, friends[], expiresAt, channel)` + host's price | Room of `1 + friends.length` (2–6) seats. All seats are held at once, the host's share is paid, and the host's seat counts against the host's cap |
| Join | each invited friend (Agent ID) | `joinRoom(roomId)` + price | Friend's share paid; their pending seat counts against **their** cap. The join that completes the room **fills** it |
| Fill | (inside the last join) | | One ticket minted to every member, in `members` order with consecutive ids. Deposits move into the event escrow. Normal `TicketsBooked` events per member, plus `RoomFilled` |
| Leave | joined friend (not host) | `leaveRoom(roomId)` | Full deposit back immediately; cap released; they may rejoin while the room is open |
| Dissolve | host any time while open; **anyone** once expired, the event is canceled or paused, sales closed, or the organizer revoked | `dissolveRoom(roomId)` | Held seats return to the event (through the waitlist, like a returned ticket); caps released |
| Refund | each joined member (host included) | `claimRoomRefund(roomId)` | Full deposit back (pull) after a dissolve |

Rules:
- `friends`: 1–5 unique, non-zero addresses, not the host. Hosts invite by wallet address;
  Zylo never looks wallets up by name.
- `expiresAt`: `0` means `min(now + 24h, salesEnd)`. Otherwise
  `now < expiresAt <= min(now + 24h, salesEnd)`.
- One open room per host per event. Opening needs the event on sale (same checks as `book`)
  and `availableSeats >= size`.
- Seat and cap accounting: `availableSeats` excludes seats held by open rooms;
  `remainingAllowance` and `heldBy` include a wallet's pending room seat. So a friend can't
  join a room and also book up to the full cap elsewhere.
- Each member gets exactly one ticket. The channel label given at open is used for every ticket.
- The last joiner's transaction mints all the tickets, so it costs more gas (about 6 mints
  at most).

### Interface

```solidity
enum RoomStatus { None, Open, Filled, Dissolved }
enum MemberState { None, Invited, Joined, Refunded }

struct RoomInfo {
    uint256 eventId;
    address host;
    uint64 expiresAt;
    uint8 size;              // members.length
    uint8 joined;            // members who have paid (host included)
    RoomStatus status;
    bytes32 channel;
    uint256 firstTicketId;   // 0 until filled
    uint256 pricePerSeat;    // event price at open
    address[] members;       // host first, then friends in the order given
    MemberState[] states;    // parallel to members
}

function openRoom(uint256 eventId, address[] calldata friends, uint64 expiresAt, bytes32 channel)
    external payable returns (uint256 roomId);
function joinRoom(uint256 roomId) external payable;
function leaveRoom(uint256 roomId) external returns (uint256 refund);
function dissolveRoom(uint256 roomId) external;
function claimRoomRefund(uint256 roomId) external returns (uint256 amount);

function BOOKING() external view returns (address);
function roomCount() external view returns (uint256);
function getRoom(uint256 roomId) external view returns (RoomInfo memory);
function roomsOf(address wallet) external view returns (uint256[] memory); // host or invited
function openRoomOf(uint256 eventId, address host) external view returns (uint256); // 0 = none
function memberState(uint256 roomId, address wallet) external view returns (MemberState);
function canDissolve(uint256 roomId, address caller) external view returns (bool);

event RoomOpened(uint256 indexed roomId, uint256 indexed eventId, address indexed host, uint8 size, uint64 expiresAt, bytes32 channel);
event RoomInvited(uint256 indexed roomId, address indexed member);
event RoomJoined(uint256 indexed roomId, address indexed member, uint8 joined, uint8 size);
event RoomLeft(uint256 indexed roomId, address indexed member, uint256 refund);
event RoomFilled(uint256 indexed roomId, uint256 indexed eventId, uint256 firstTicketId, uint8 size);
event RoomDissolved(uint256 indexed roomId, address indexed by);
event RoomRefunded(uint256 indexed roomId, address indexed member, uint256 amount);
```

`ZyloBooking` additions visible to clients: `ROOMS()`, `settlesAt(eventId)`,
`roomHeldSeats(eventId)`. The constructor gains a `rooms` address. The deployments JSON gains
`"rooms"`.

### Demo data (local / testnet only)

`SeedDemo` adds event 4: a **fictional** exhibition match ("Bengaluru Blazers vs Chennai
Cyclones · demo"), price 0.002 BNB, cap 2, `returnFeeBps = 0`,
`returnDeadline = startsAt - 3 hours`. No real league, team or venue names.

## Not in this version

- Pre-launch orders filled automatically when sales open. Deferred: it needs front-running
  protection between the queue fill and direct bookings.
- An AI chat inside the web app. The assistant path is the Zylo skill and MCP server, which
  prepare the same calls and leave execution to the user's wallet.
