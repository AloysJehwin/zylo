# @zylo/mcp: Zylo booking tools for AI assistants

A stdio [MCP](https://modelcontextprotocol.io) server that lets an assistant (Claude Code,
Claude Desktop, any MCP client) discover Zylo events, check a wallet's booking allowance and
**prepare** bookings, returns, waitlist joins, rooms (group bookings where each friend pays
their own share), phone links for door check-in, check-ins and event creation.

It does **reads and call preparation only**. It never signs, never sends, never asks for or
holds keys. Each `prepare*` result contains:

- `summary`: one line saying what the call does
- `details` and `risks`: price, escrow until settlement, the effective return deadline and
  refund, cap, waitlist and room terms, and so on
- `call`: `{ to, value, data }` and `preflight`, an `eth_call` simulation with the revert
  decoded into plain words
- `baw`: the exact `baw contract-call preview` arguments for the user's own Binance Agentic
  Wallet (BSC mainnet only; `null` on testnet/local)
- `next`: preview, then show terms and risks, then get an explicit "yes", then execute, then
  check the receipt

All inputs are validated with zod. Event names, details and other chain text are returned as
untrusted data.

## Tools

| Tool | Kind | What it does |
| --- | --- | --- |
| `listEvents` | read | Events, newest first: price, seats left, cap, sale state |
| `getEvent` | read | Full policy, return terms (`returns.openUntil`), `settlement.settlesAt` (= max(returns close + 1 s, start − 24 h): when the organizer is paid), the `policy` sentence to show users, seats held by open rooms, channel stats, details JSON |
| `getAvailability` | read | Seats bookable now, seats reserved for offers, waitlist length |
| `getBookingAllowance` | read | Agent ID check, how many tickets this wallet holds, how many more it may book, waitlist state |
| `planBooking` | read | The booking agent: the user's words (`request`) and optional `wallet` → what it understood, the matching event(s), every check the contract will enforce for that wallet (Agent ID, sale, seats, limit, price, balance, refund, details) with ok / warn / fail / unknown, adjustments, a verdict (ready / watch / blocked) and the `prepareBookTicket` arguments (channel `zylo-agent`). Same JSON as `zylo ask --json`; see [docs/AGENT.md](../../docs/AGENT.md) |
| `prepareBookTicket` | prepare | `book(eventId, qty, channel)` with the exact `msg.value`; optional `maxTotal` budget; default channel `claude` |
| `getBookingReceipt` | read | Decoded Zylo events of a transaction; report success only on `status: "success"` |
| `listTickets` | read | A wallet's tickets, with `returnsOpenUntil` = min(returnDeadline, start − 1 s) |
| `prepareReturnTicket` | prepare | `returnTicket` with the refund amount and fee |
| `prepareJoinWaitlist` | prepare | `joinWaitlist` (only works when the event is sold out) |
| `getWaitlistStatus` | read | Queued / Offered / None. `None` after `Queued` is normal (the wallet was skipped); pass `previousState` to get a description of the change |
| `prepareCheckIn` | prepare | Step 1: the EIP-712 `CHECK_IN` typed data and `baw sign-message preview` arguments. Step 2: pass the baw signature to get the `zylo-checkin:` proof |
| `verifyTicket` | read | Checks a door proof: `zylo-checkin:` (wallet signature: holder, nonce, contract `verifyActionIntent`) or `zylo-keycheckin:` (linked phone key: key registered by the holder and unexpired). Both: signature, challenge, freshness, ticket active, scanner role, and a simulated redeem |
| `prepareRedeemTicket` | prepare | Scanner: `redeemWithSignature` (`zylo-checkin:`), `redeemWithCheckInKey` (`zylo-keycheckin:`) or `redeemPresented` (ticketId + challenge) |
| `prepareCreateEvent` | prepare | Approved organizer: `createEvent`, with the policy validated like the contract does |
| `getOrganizerStatus` | read | Whether the wallet is an approved organizer in the OperatorRegistry |
| `getRoom` | read | A room: members and their state, who still has to join, countdown, price per seat, tickets once filled, `zylo://room/<id>` link, invite text, and (with `wallet`) the actions open to that wallet |
| `listRooms` | read | A wallet's rooms (host or invited), newest first |
| `prepareOpenRoom` | prepare | Host: `openRoom(eventId, friends, expiresAt, channel)` paying only the host's share; friends by wallet address only (1–5); optional `maxTotal` |
| `prepareJoinRoom` | prepare | Invited friend: `joinRoom(roomId)` paying their own share (`msg.value` = price per seat); refused if not invited or the room is closed |
| `prepareLeaveRoom` | prepare | Friend: `leaveRoom` before the room fills; the share comes back at once and they may rejoin |
| `prepareDissolveRoom` | prepare | `dissolveRoom`: host while open; anyone once expired, paused, canceled, sales closed or organizer revoked |
| `prepareClaimRoomRefund` | prepare | `claimRoomRefund` after a dissolve (each member who paid, once) |
| `prepareLinkDevice` | prepare | `setCheckInKey(phoneKey, expiresAt)`: lets the phone's key sign door check-ins only (1–90 days, default 30); takes the key **address** from the Zylo app, never a private key |
| `prepareUnlinkDevice` | prepare | `revokeCheckInKey()`: the phone can no longer check in this wallet's tickets |

Console sign-in (`zylo-signin:`) has no MCP tool: it is a wallet signature, done with
`zylo signin --nonce <code>` and `baw sign-message`.

## Configuration

| Env | Default | Meaning |
| --- | --- | --- |
| `ZYLO_NETWORK` | `bsc` | `bsc`, `bsc-testnet` or `local` |
| `BSC_RPC_URL` / `BSC_TESTNET_RPC_URL` / `LOCAL_RPC_URL` | public RPCs / `http://127.0.0.1:8545` | RPC overrides |
| `ZYLO_DEPLOYMENTS_DIR` | `contracts/deployments` | Directory holding `<chainId>.json`, which must contain `booking` |

## Claude Code

From the repository root:

```bash
claude mcp add zylo --env ZYLO_NETWORK=bsc -- "$PWD/packages/mcp/bin/zylo-mcp"
```

For a local dev chain (`scripts/dev-chain.sh`):

```bash
claude mcp add zylo-local \
  --env ZYLO_NETWORK=local \
  --env LOCAL_RPC_URL=http://127.0.0.1:8545 \
  --env ZYLO_DEPLOYMENTS_DIR="$PWD/contracts/deployments" \
  -- "$PWD/packages/mcp/bin/zylo-mcp"
```

## Claude Desktop

Add this to `claude_desktop_config.json` (absolute paths; the wrapper runs the repo's own `tsx`,
so nothing is downloaded at launch):

```json
{
  "mcpServers": {
    "zylo": {
      "command": "/absolute/path/to/Zylo/packages/mcp/bin/zylo-mcp",
      "env": {
        "ZYLO_NETWORK": "bsc",
        "ZYLO_DEPLOYMENTS_DIR": "/absolute/path/to/Zylo/contracts/deployments"
      }
    }
  }
}
```

Use it together with the `skills/zylo` skill and the official `binance-agentic-wallet` skill.
The assistant runs `baw` with the user's explicit confirmation; this server never does.

## Development

```bash
pnpm mcp                    # run over stdio (diagnostics on stderr)
pnpm vitest run packages/mcp
pnpm typecheck
```
