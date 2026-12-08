# @zylo/web — the Zylo organizer console

A static React app for the people who run events: organizers and their door staff. It reads the
`ZyloBooking`, `ZyloRooms` and `OperatorRegistry` contracts straight from the chain through
`@zylo/sdk/browser`. There is no backend and there are no accounts. Every write is prepared and
simulated in the browser, then completed in the user's own wallet. The console never signs for you.

Guests do not use this site. They book through the Zylo app, partner storefronts, the `zylo` CLI or
an assistant with the Zylo skill.

| Route | Who | What it is |
| --- | --- | --- |
| `/` | anyone | Organizer landing for visitors who are not signed in |
| `/signin` | anyone | Sign in by signing a one-time code (see below) |
| `/events` | organizer, door staff | Upcoming and past events, with a preview sheet. Door staff see the events they can scan |
| `/create` | organizer | Create an event: cover theme, dates, price (in BNB, or in US dollars that guests pay with USDT, USDC, USD1 or FDUSD), seats, per-guest limit, refund policy (including the preset "Full refund until N hours before start"), waitlist window. Shows when the payout settles before you publish |
| `/events/:id` | organizer | Manage one event. **Overview**: seats (booked, left, held by open rooms), check-ins, returns, waitlist, escrow and withdrawable amounts (per coin for dollar-priced events, with "Withdraw all" or one coin at a time), a settlement timeline, sales by channel, actions (pause/resume, withdraw, cancel with confirmation), the published policy. **Guests**: ticket ledger from `eventTickets`, with status, the coin each ticket was paid in, check-in method (wallet proof, phone key, posted on-chain), channel, room, search and CSV export. **Rooms**: open, filled and dissolved rooms with members and deposits. **Door staff**: grant or remove the scanner role for this event or all of your events |
| `/door` | organizer, door staff | Venue door: a rotating challenge QR, a reader for `zylo-keycheckin:` (linked phone) and `zylo-checkin:` (wallet) proofs, an Admit / Do not admit verdict with every check listed, and the check-in transaction. Also checks tickets that were presented on-chain |

`/venue` and `/organizer` redirect to `/door` and `/events`.

Every write can be completed in four ways:

- a copyable prompt for an assistant that has the Zylo skill
- the exact `zylo` command for the Binance Agentic Wallet CLI
- an injected browser wallet (EIP-1193 / EIP-6963)
- on a local chain, a `cast send --unlocked` command

Each write is simulated against the chain first, so a call that would revert says why before
anything is signed.

## Sign-in

Sign-in only decides what the console shows. It never moves funds and never replaces the wallet
confirmation on a write.

1. The console makes a one-time code (`XXXX-XXXX-XXXX`) in this browser. The code is valid for
   15 minutes and works only here.
2. The wallet signs an EIP-712 `SignIn` over that code:
   - Agentic Wallet: `zylo signin --nonce <code>`, shown next to the code. Paste the printed
     `zylo-signin:` text, or hold its terminal QR up to the camera. That QR only carries the signed
     text, never a pairing request.
   - Browser wallet: the wallet signs directly.
   - Dev chain: a `cast rpc eth_signTypedData_v4` command for anvil's unlocked accounts.
3. The browser checks the signature, the chain, the code, the expiry (at most 12 hours) and the
   wallet's role on chain. Organizer means approved in the `OperatorRegistry`. Door staff means
   holding the scanner role for at least one event.

The session is stored in `localStorage` until it expires or you sign out from the account menu.

## Run locally

```sh
# 1. start anvil with Zylo deployed and demo events seeded (port 8545)
scripts/dev-chain.sh

# 2. in another terminal, from the repo root
pnpm install
pnpm web:dev            # http://localhost:5173, reads the local chain
```

`pnpm web:dev` runs Vite in development mode, which defaults to the local network. Vite 8 needs
Node 20.19 or newer; the repo is developed on Node 24.

`scripts/dev-chain.sh` rewrites `contracts/deployments/31337.json`. The addresses are deterministic
on a fresh anvil.

Anvil accounts (public test keys, see `scripts/dev-chain.sh`):

| Account | Role |
| --- | --- |
| `#0` | organizer |
| `#1`–`#4` | guests with an Agent ID (mock registry) |
| `#5` | a wallet without an Agent ID |
| `#6` | door staff for all of `#0`'s events |

To sign in on the dev chain, pick **Dev chain** on `/signin`, choose `#0` or `#6`, and run the
printed `cast` command. Every write panel also has a **Dev chain** tab with the matching
`cast send --unlocked` command.

On-demand anvil only mines when a transaction arrives, so the latest block's timestamp can lag
behind the wall clock. The door checks proof and challenge expiry against the browser clock for
this reason. A contract read that depends on time, such as "withdrawable now", may need one more
block (`cast rpc evm_mine`) before it changes.

## Build

```sh
pnpm web:build                     # = pnpm --filter @zylo/web build → apps/web/dist
pnpm --filter @zylo/web typecheck
pnpm --filter @zylo/web preview    # serve dist locally
```

Production builds default to BNB Smart Chain mainnet.

## Environment variables

Set at build time (Vite inlines them):

| Variable | Values | Default |
| --- | --- | --- |
| `VITE_ZYLO_NETWORK` | `local`, `bsc`, `bsc-testnet` | `local` in `vite dev`, `bsc` in `vite build` |
| `VITE_RPC_URL` | any HTTPS (or local) JSON-RPC URL | `http://127.0.0.1:8545`, `https://bsc-dataseed.bnbchain.org`, `https://bsc-testnet-dataseed.bnbchain.org` |

Example: `VITE_ZYLO_NETWORK=bsc-testnet pnpm web:build`.

Contract addresses (`booking`, `operatorRegistry`, `rooms`, `deployedAtBlock`) come from
`contracts/deployments/<chainId>.json` and are bundled at build time. If the file for the selected
network does not exist, every page says "Not deployed on this network yet" instead of showing
placeholder data. If `rooms` is missing, the Rooms tab says so and the rest of the console still
works. Rebuild after a new deployment.

ABIs and all contract logic come from `@zylo/sdk/browser`. If a contract ABI changes, regenerate the
SDK and rebuild this app.

## Deploy as a static site

`apps/web/dist` is a plain static site: HTML, JS, CSS and one favicon. Any static host works.

- Serve `dist/` with a single-page-app fallback so deep links such as `/events/2` or `/door` load
  `index.html`. The build also writes `dist/404.html`, a copy of `index.html`, for hosts that use a
  404 page as the fallback, such as GitHub Pages.
- Netlify: `_redirects` with `/* /index.html 200`. Vercel: a rewrite of `/(.*)` to `/index.html`.
  Nginx: `try_files $uri /index.html;`.
- Serve over HTTPS. Browser wallets and the camera (`getUserMedia`, used by the door reader and the
  sign-in reader) need a secure context.
- The app is served from `/`. To host it under a sub-path, build with Vite's `--base /sub/path/`
  and set the router basename to match.

## Privacy and safety

- Nothing is sent anywhere except JSON-RPC calls to the configured RPC.
- Stored in this browser:
  - `localStorage`: the sign-in session (`zylo:console:session`), the appearance setting and the
    last door event.
  - `sessionStorage`: the pending one-time code and the challenges this door issued.
- Zylo never holds keys. The Agentic Wallet path always ends in `baw` showing a preview that the
  user confirms. The console never asks anyone to scan a code or enter a pairing code to log in a
  wallet. QR codes only carry data: door challenges, check-in proofs and signed sign-in text.
- A door check proves that the person controls the ticket's wallet, or its linked phone, right now.
  It does not prove who they are.

## Known limits

- **Logs on public RPCs.** Public BSC endpoints may rate-limit or refuse wide `eth_getLogs` ranges.
  Three features read logs from the deployment block:
  - the per-ticket channel column in the guest ledger
  - the check-in method column in the guest ledger
  - the door staff list

  Each shows a short note when its logs are unavailable. Everything else uses plain contract reads,
  including the overview's sales by channel, which come from on-chain counters.
- **Organizer as door staff.** The registry lets an active organizer scan their own events. If the
  organizer's approval is revoked, nobody can check guests in for those events until it is
  restored.
- **Door staff lookup.** To find door staff access, the console checks the 300 most recent events
  on the contract, one read each. Staff for an older event cannot sign in.
- **CSV export.** Cells are quoted per RFC 4180. A cell that starts like a spreadsheet formula
  (channel ids are chosen by the booking app) gets a leading `'`, so the export shows that text
  rather than the raw value.
- **Bundle size.** The main chunk is about 760 kB minified (viem and the SDK). Routes are
  lazy-loaded, but the shared chunk is still large.
