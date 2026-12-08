# Zylo: fair booking for Agent ID holders on BNB Chain

**Try it on BNB Smart Chain mainnet:**
- **Android app:** [download zylo-1.1.0-bsc.apk](https://github.com/AloysJehwin/zylo/releases/latest/download/zylo-1.1.0-bsc.apk) ([release notes](https://github.com/AloysJehwin/zylo/releases/latest))
- **Guest web app** (iPhone and desktop): https://zylo-guest.vercel.app
- **Organizer console:** https://zylo-console.vercel.app

Zylo is a shared, scalping-resistant **booking protocol**. One canonical contract holds the
inventory and the rules. The guest app, AI assistants, the CLI and any other channel all book
from it. Only **Binance Agent ID** holders can book. The per-identity cap is enforced on-chain,
so booking through several channels cannot get around it.

> Alice books 1 seat in the Zylo app and 1 through her assistant. When she tries a third from
> the CLI, the contract rejects it: the cap is 2 per Agent ID, whichever channel asks.

Three products sit on the same contracts:

- **Zylo console** (`apps/web`): the web app for organizers, PMs and door staff. Create
  events, watch sales, rooms and settlement, run the door. It has no guest pages.
- **Zylo guest app** (`apps/mobile`, Expo): everything a guest does. Discover, book, book with
  friends in a room, waitlist, return, link the phone and check in at the door.
- **Assistant and CLI** (`skills/zylo`, `packages/mcp`, `bin/zylo`): the same actions from
  Claude or any MCP client, completed with the guest's own Agentic Wallet.

All three include the **booking agent**: say "book 2 tickets for the community call with BNB"
and it finds the event, checks everything the contract will enforce for your wallet, and hands
one booking to your wallet for approval. It never signs or sends. See
[docs/AGENT.md](docs/AGENT.md).

There are no accounts and no server. A wallet proves who it is by its own signature or
transaction.

## How it works

| Step | What happens | Where |
|---|---|---|
| Organizer approval | The registry owner approves an organizer wallet and records only a hash of the off-chain approval evidence | `OperatorRegistry` |
| Publish | The organizer creates one canonical event: price (BNB, US dollars, or free; a dollar price is paid in any accepted stablecoin: USDT, USDC, USD1 or FDUSD), capacity, cap per Agent ID, sale window, return deadline and fee. The policy is immutable | `ZyloBooking.createEvent` |
| Book | Any channel prepares the call; the buyer's own wallet sends it. The contract checks Agent ID, sale window, inventory and cap, takes exact payment into escrow (BNB, or the stablecoin the buyer picked after an exact-amount approval), and mints a non-transferable ticket | `book`, `bookWithToken` |
| Book with friends | A host opens a room of 2–6 and pays their share; each invited friend joins from their own Agent ID wallet and pays their own share, each in the coin they choose. The last join issues everyone's ticket at once. If the room doesn't fill, everyone gets 100% back | `ZyloRooms` |
| Can't go? | Return the ticket to the protocol before the deadline for the price minus the published fee. The seat goes to the waitlist first (exclusive, time-limited offer), so no one can hand it to a buyer they picked | `returnTicket`, `joinWaitlist` |
| Entry | The door shows a fresh challenge. The guest's linked phone answers it with its check-in key, or the holder's wallet signs it. An authorized scanner redeems the ticket once. The proof is valid for at most 10 minutes | `redeemWithCheckInKey`, `redeemWithSignature` |
| Money | Payments stay in per-event escrow until `settlesAt`: when returns close, and never earlier than 24 hours before the start. Until then a cancellation refunds every active ticket in full. Refunds go back in the coin each ticket was paid with; the organizer is paid out per coin. See [docs/STABLECOINS.md](docs/STABLECOINS.md) | `settlesAt`, `withdrawProceeds`, `cancelEvent`, `claimRefund` |

Zylo never signs and never holds keys. Every state change is prepared and simulated first,
then completed by the wallet owner: through their assistant, the `zylo` CLI, or (console only)
a browser wallet. The apps then watch the chain for the result.

Details: [docs/ROOMS.md](docs/ROOMS.md) (rooms and settlement) and
[docs/PHONE_AND_SIGNIN.md](docs/PHONE_AND_SIGNIN.md) (phone check-in key and console sign-in).

## What's in the repo

| Piece | Path |
|---|---|
| Booking contract (ERC-721 tickets locked per ERC-5192, escrow, settlement, waitlist, check-in, phone keys) | `contracts/src/booking/ZyloBooking.sol` |
| Rooms contract (book with friends, all or nothing) | `contracts/src/booking/ZyloRooms.sol` |
| Shared core: Agent ID gate, EIP-712 intents, operator registry, token payments | `contracts/src/core/` |
| Wallet-path probe (harmless contract to validate the real Agentic Wallet path) | `contracts/src/probe/AgentIdProbe.sol` |
| Foundry tests (unit, fuzz, invariant) and fork tests against the real registry | `contracts/test/` |
| Deploy and demo seed scripts | `contracts/script/` |
| TypeScript SDK: reads, call preparation, rooms, check-in and sign-in codecs, `baw` bridge | `packages/sdk` |
| Booking agent: request in plain words → event → checks → plan (no server, no model) | `packages/sdk/src/bookingAgent.ts`, [docs/AGENT.md](docs/AGENT.md) |
| `zylo` CLI | `packages/cli`, `bin/zylo` |
| MCP server (read and prepare tools for any assistant) | `packages/mcp` |
| Claude skill | `skills/zylo/SKILL.md` |
| Organizer console (React, Vite) | `apps/web` |
| Guest app (Expo, expo-router) | `apps/mobile` |
| Wallet, deploy and admin scripts | `scripts/` |

## Run it locally (no wallet, no BNB)

Needs Node 22.13+ (pnpm 11, Vite 8 and Expo need it; the app docs use Node 24) and Foundry.

```bash
pnpm install
scripts/dev-chain.sh          # anvil + full deploy + 4 demo events (keep it running)
pnpm web:dev                  # organizer console against the local chain
pnpm mobile:start             # guest app: press w for web, or scan the QR with Expo Go
./bin/zylo events --network local
pnpm test:contracts           # Foundry tests
pnpm test:ts                  # SDK / CLI / MCP tests
pnpm e2e:local                # scripted end-to-end: probe, booking, rooms, settlement, phone key
```

The dev chain uses anvil's public test accounts: #0 is admin and an approved organizer, #1–#4
hold mock Agent IDs, #5 has none, and #6 is a scanner for every demo event. On the local chain
both apps offer a **Dev chain** option that prints a `cast send --unlocked` command, so any
step can be approved as any test account without a key. The option doesn't exist on BSC.

Running the guest app against its own chain, Expo Go on a phone (over Wi-Fi or USB) and
sharing it after the mainnet deploy (web link, Android APK, EAS) are covered in
[apps/mobile/README.md](apps/mobile/README.md). The console's pages are in
[apps/web/README.md](apps/web/README.md). Guest instructions:
[docs/GUEST_GUIDE.md](docs/GUEST_GUIDE.md).

## Use it from an assistant

The `zylo` skill (`skills/zylo/SKILL.md`) drives the CLI together with the official Binance
Agentic Wallet skill. It starts each booking request with the booking agent:

```bash
./bin/zylo ask "book 2 tickets for the community call with bnb" --from <wallet>
./bin/zylo ask "free events this weekend" --json
```

Any MCP client can use the read-and-prepare server instead (its `planBooking` tool is the same
agent):

```bash
claude mcp add zylo --env ZYLO_NETWORK=bsc -- /absolute/path/to/Zylo/packages/mcp/bin/zylo-mcp
```

Tools and the Claude Desktop config are listed in [packages/mcp/README.md](packages/mcp/README.md).
The server never signs or sends; each `prepare*` result carries the decoded pre-flight
simulation, the risks and the exact `baw` preview arguments.

## Deploy to BNB Chain

The Agentic Wallet can call contracts but not create them, so deploys come from a separate
deployer wallet:

```bash
./scripts/create-deployer.sh                  # once: encrypted keystore, password saved to .env
./scripts/deploy-core.sh bsc --dry-run        # free simulation against mainnet
./scripts/deploy-core.sh bsc                  # real deploy, asks you to type 'deploy'
./scripts/verify-bsc.sh                       # publish source on BscScan (BSCSCAN_API_KEY)
./scripts/zylo-admin.sh bsc approve-organizer <wallet> "<how they were approved>"
```

The deploy creates the operator registry, the probe, `ZyloBooking` and `ZyloRooms` (about 12M
gas). On mainnet the deploy script uses the official Agent ID registry and refuses any other.
The password sits in plaintext in `.env`: fine for a deploy-only key holding a few dollars of
BNB, never for a wallet with real funds. Back up the keystore file and the password together.
The full order of steps is in [docs/LAUNCH.md](docs/LAUNCH.md).

## Facts verified on 2026-12-07

- Agent ID registry `0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F` (BSC, chain 56): "SPACE ID Agent ID",
  ERC-721 + Metadata, **not enumerable**, not a proxy, no code on BSC testnet. Zylo therefore uses
  the **wallet address as the identity key**.
- The Agentic Wallet is an **EOA**, supports **mainnets only**, supports EIP-712 signing but not
  personal_sign, and needs **Developer Mode** for custom contract calls. Calls arrive with
  `msg.sender` = the holder, which is what the hackathon counts.
- The Agentic Wallet is driven through `baw` (the user's assistant), with approval in the
  Binance App. There is no QR or WalletConnect login for it, so neither app offers one.
- `baw sign-message` returns the signature plus a separate recovery byte; the SDK rebuilds the
  65-byte low-s form. Still to confirm with a real wallet signature.

## Honest limits

- **Scalping-resistant, not scalping-proof.** Agent ID makes extra identities expensive; it does
  not stop collusion, wallet lending or off-chain side deals. Caps are per Agent ID wallet.
- Organizer approval is a disclosed manual process, not automated KYB.
- The cap only covers channels that use the shared contract.
- A check-in proof shows control of the wallet or its linked phone, not who is holding the
  phone. Anyone with the unlocked phone can check in its tickets; unlinking revokes the key.
- **No cancellation refund after payout.** Once the organizer withdraws (possible from
  `settlesAt`), the event can no longer be canceled, so later problems are settled off-chain.
  The console and the app both say so.
- In a room, the friend whose join fills it pays the gas for everyone's tickets (up to 6 mints).
  Each member gets exactly one ticket.
- The phone key is lost if the app is uninstalled; link the phone again from the wallet.
- Public chain data shows which wallet booked what. No personal data goes on-chain.
- Developer Mode lasts 7 days and each user must enable it.
- Revoking an organizer freezes their payouts and lets anyone cancel their events, so unused
  tickets get full refunds. The frozen money (used tickets, return fees) is released only if
  the registry owner approves the organizer again after review.
- An expired waitlist offer keeps its seat reserved until someone calls `expireOffer` (any
  wallet can; the CLI has `zylo waitlist expire`). There is no keeper.
- A wallet claiming a waitlist offer books exactly one ticket.
- Not audited.
