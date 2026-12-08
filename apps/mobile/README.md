# Zylo guest app (`@zylo/mobile`)

The guest side of Zylo: discover events, book, book with friends in a room, join waitlists, return tickets and check in at the door. Built with Expo (SDK 58), expo-router and TypeScript. It runs in Expo Go on iOS and Android, and as a static web build.

The organizer console lives in `apps/web`. This app has no organizer features.

## What the app does and doesn't do

- **No accounts, no server.** Your wallet address is your identity. The phone reads the public chain directly through `@zylo/sdk/browser`.
- **The app never signs a transaction.** Every write follows the same three steps:
  1. **Prepare:** the SDK builds the call, simulates it from your wallet (pre-flight), and lists the price, terms and risks.
  2. **Hand off:** the handoff sheet shows the same action four ways. A stablecoin payment that needs an approval first shows two numbered steps and moves on to step 2 by itself once the approval lands:
     - a prompt for your assistant (Share / Copy);
     - the exact `zylo …` CLI command;
     - the `baw contract-call preview` arguments;
     - on the local dev chain only, a `cast send --unlocked` command.
  3. **Watch:** the app polls the chain ("Waiting for your wallet…") and shows the result as soon as it lands.
- **Linking the phone is signing in.**
  - You enter or scan your wallet address. The app shows whether it holds an Agent ID.
  - The phone creates its own check-in key and stores the private key in secure storage.
  - Your wallet approves it with `setCheckInKey(key, expiresAt)`: 7, 30 (default) or 90 days.
  - The phone is linked once `checkInKeyOf(wallet)` returns this phone's key.
  - Unlinking hands off `revokeCheckInKey()`.
  - The phone key can only sign door check-ins. It can't book, pay, return or transfer anything.
- **Not in the app, on purpose:**
  - Agentic Wallet QR or pairing-code login.
  - Server sessions.
  - Automatic transfers.
  - Looking up a wallet by name.
  - Any staking or earn wording.

## Screens

| Route | What it does |
|---|---|
| `/` (Discover) | Events from the chain, upcoming first (soonest start on top), then past events. Pull to refresh. |
| `/event/[id]` | Every policy field, including "Full refund until X, organizer is paid at Y". Also on this screen:<br>• For events priced in US dollars, a **Pay with** picker (USDT, USDC, USD1, FDUSD) with your balance of each; when your allowance is short the handoff has two steps, "1 of 2 · Allow Zylo to take $5 USDT" (exact amount) then "2 of 2 · Book".<br>• Your Agent ID and allowance: "1 seat held in your room · you can book N more".<br>• Book with a quantity.<br>• Book with friends.<br>• Join the waitlist.<br>• Claim or decline a waitlist offer, with a countdown.<br>• "You're no longer on the waitlist" when the wallet was skipped. |
| `/link` | Link this phone (sign in): wallet, Agent ID status, phone key, approval handoff. |
| `/tickets` | Upcoming tickets, a door shortcut for tickets starting within 12 h, waitlist entries with live offers, rooms, past tickets. |
| `/ticket/[id]` | Ticket stub, with the coin it was paid in ("Paid $5 in USDC · refunds go back in USDC"). Returning shows what you get back, the fee and when returns close before the button. Claim a 100% refund if the event was canceled. |
| `/checkin` | Scan the door's `zylo-challenge:` code. The phone signs an EIP-712 `KeyCheckIn` with its key and shows the `zylo-keycheckin:` proof as a large QR code: valid for up to 10 minutes and usable once. It switches to "You're in" when the ticket is redeemed. If the phone isn't linked, it explains how to link, with a "show ticket from your wallet" fallback. |
| `/rooms` | Paste or scan a room invite (`https://<host>/room/<id>` or `zylo://room/<id>`). Your open and past rooms. |
| `/room/new?eventId=` | Book with 1–5 friends (paste or scan their addresses, Agent ID checked), set an expiry, pay your share (for a dollar-priced event, in the coin you pick). |
| `/room/[id]` | Status, countdown, members, invite link and share, join, leave, dissolve, and claim a refund. "All or nothing: everyone gets a ticket when the last friend joins; otherwise everyone gets 100% back." |
| `/profile` | Wallet, link status, phone key (local and on chain, expiry), unlink, revoke another phone's key, remove the wallet from this phone, network info. |
| `/wallet` | An address-only QR code, so friends can add you to a room. |

## Run it

All commands need Node 24. Run `source ~/.nvm/nvm.sh && nvm use 24` first.

### Against the local dev chain

```bash
# 1. Start a chain with Zylo deployed and seeded with demo events.
#    Any free port and deployments folder works.
PORT=8549 ZYLO_DEPLOYMENTS_DIR=$PWD/contracts/deployments/dev-mobile scripts/dev-chain.sh

# 2. In another terminal, start the app. Deployments are read once at start: restart after a redeploy.
cd apps/mobile
ZYLO_DEPLOYMENTS_DIR=$PWD/../../contracts/deployments/dev-mobile \
EXPO_PUBLIC_ZYLO_NETWORK=local \
EXPO_PUBLIC_RPC_URL=http://127.0.0.1:8549 \
npx expo start          # press w for web, or scan the QR code with Expo Go
```

From the repo root, `pnpm mobile:start`, `pnpm mobile:web`, `pnpm mobile:export` and `pnpm mobile:typecheck` do the same through pnpm. Set the same environment variables.

Dev chain accounts (anvil test keys):
- #1–#4 hold mock Agent IDs.
- #5 has no Agent ID.
- #6 is the venue scanner.

On the local chain, the handoff sheet's **Dev chain** tab gives a `cast send … --unlocked` command, so you can approve any step as any anvil account without a key.

### Expo Go on a phone

Scan the QR code from `npx expo start`. When the RPC URL points at `127.0.0.1`, the app swaps in your computer's LAN address (taken from the dev server host), so the phone can reach the dev chain. Anvil must then listen on the LAN: run `anvil --host 0.0.0.0`, or point `EXPO_PUBLIC_RPC_URL` at a reachable host.

**Android over USB (no Wi-Fi needed).** With USB debugging on and the phone authorized, forward
the dev server and the chain, then open the app on `127.0.0.1`. The app keeps `127.0.0.1` as the
RPC host, and the forward carries it to your computer:

```bash
adb reverse tcp:8081 tcp:8081
adb reverse tcp:8549 tcp:8549
adb shell am start -a android.intent.action.VIEW -d "exp://127.0.0.1:8081" host.exp.exponent
```

The forwards drop when the cable reconnects. If Expo Go shows "Failed to download remote update",
run the two `adb reverse` lines again and reload.

### Static web build

```bash
cd apps/mobile
EXPO_PUBLIC_ZYLO_NETWORK=bsc npx expo export -p web --clear     # writes dist/
npx serve dist --single     # any static host works; serve as a single-page app
```

Always export with `--clear` (`pnpm mobile:export` does). Without it, Metro can reuse a cache
from a running dev server, and the build then carries that server's deployment folder instead
of `contracts/deployments`. Network and deployments are read only at build time: rebuild after
deploying.

## Share it (production)

Production builds talk to BNB Smart Chain mainnet and read `contracts/deployments/56.json` at
build time. **Deploy first, then build:** without `56.json` the app opens on "Zylo is getting
ready" and can't book (the build prints a warning).

Three ways to hand it out, from least to most setup:

1. **Web link (every phone, no install).** The guest app is hosted on Vercel at
   https://zylo-guest.vercel.app, next to the organizer console at https://zylo-console.vercel.app.
   After a contract deploy, rebuild and redeploy both with one command:

   ```bash
   scripts/deploy-web.sh
   ```

   It builds both for `bsc` (the guest app with `expo export --clear` and
   `EXPO_PUBLIC_APP_URL=https://zylo-guest.vercel.app`), deploys them to Vercel production and
   checks that every built file comes back unchanged. It uploads each build as a prebuilt output
   because a plain upload drops the `node_modules` paths Expo uses for fonts and icons. It refuses
   to run until `contracts/deployments/56.json` exists, and needs the Vercel CLI logged in once
   (`npx vercel login`, you run it).
   `apps/mobile/vercel.json` and `apps/web/vercel.json` serve `index.html` for every unknown page
   path, so deep links such as `/room/12` open directly; a missing file under `/assets/` or
   `/_expo/` is a plain 404 rather than a page. Any other static host works too: export with
   `EXPO_PUBLIC_ZYLO_NETWORK=bsc pnpm mobile:export` and serve `apps/mobile/dist` as a
   single-page app.

   Room invites from the web build use the site's own address (`https://<host>/room/12`), so
   friends can open them in any browser. Guests can "Add to Home Screen"; the page has an icon and
   manifest. On the web the phone key is kept in the browser's storage, not the phone's secure
   storage, and Profile says so.

2. **Android APK (no Expo account).** Create your signing key once. The script generates a random
   password, never prints it, and saves it to the macOS Keychain and to `.env` (gitignored) next
   to the keystore's path, so builds sign without asking:

   ```bash
   scripts/create-android-keystore.sh
   ```

   ```bash
   EXPO_PUBLIC_APP_URL=https://zylo-guest.vercel.app scripts/build-android-apk.sh
   ```

   The APK lands in `apps/mobile/dist-android/`. Guests install it after allowing installs from
   their browser or file app. Back up `~/.zylo/zylo-upload.jks` together with its password (the
   `ZYLO_ANDROID_KEYSTORE_PASSWORD` line in `.env`, or the Keychain item): every update must be
   signed with the same key. Set `EXPO_PUBLIC_APP_URL` so room invites are web links that also work for
   friends without the APK. Without a keystore the script makes a debug-signed `-test.apk` for
   your own phone only.

3. **EAS (needs a free Expo account you create).** `npx eas-cli login`, then `npx eas-cli init`
   and set `EAS_PROJECT_ID` (and `EXPO_OWNER` for an organization). Then:
   - `npx eas-cli build -p android --profile preview`: an APK built on Expo's servers, which also
     keep the signing key.
   - `--profile production`: an Android App Bundle for Google Play, or an iOS build (needs an
     Apple Developer account).
   - Expo Go links through EAS Update need `npx expo install expo-updates` first, then
     `npx eas-cli update`.

Before each release, bump `version` in `app.config.js` (EAS bumps build numbers itself).

What a production build does differently:
- **Mainnet safety check:** refuses a deployment that uses a mock Agent ID registry, or any
  registry other than Binance's official `0x60B9…022F`.
- **Backup RPC endpoints:** reads fall back from `bsc-dataseed.bnbchain.org` to
  `bsc-dataseed1.binance.org` and `bsc-rpc.publicnode.com`. Setting `EXPO_PUBLIC_RPC_URL` turns
  the backups off.
- **Plain-language errors:** network failures read "Can't reach BNB Smart Chain right now";
  raw RPC messages appear only in development builds.
- **Crash screen:** a "Something went wrong · Try again" screen instead of a blank page.
- **No dev chain shortcuts:** the handoff sheet's Dev chain tab exists only on the local chain.

## Configuration

| Variable | When it's read | Meaning |
|---|---|---|
| `EXPO_PUBLIC_ZYLO_NETWORK` | Build | `local` (chain 31337), `bsc-testnet` (97) or `bsc` (56). Defaults to `local` in development and `bsc` in exported builds. |
| `EXPO_PUBLIC_RPC_URL` | Build | RPC endpoint. Defaults to the network's public endpoint, with public backups on mainnet and testnet. |
| `ZYLO_DEPLOYMENTS_DIR` | Build (`app.config.js`) | Folder containing `<chainId>.json` deployment files. Defaults to `contracts/deployments`. |
| `EXPO_PUBLIC_APP_URL` | Build | Public web address of the guest app, used for room invite links in native builds. The web build uses its own address. Without either, invites are `zylo://room/<id>`. |
| `EAS_PROJECT_ID`, `EXPO_OWNER` | Build (`app.config.js`) | Only for EAS builds and updates (see above). |

If a network has no deployment file, the app still opens and says Zylo isn't live there yet
(developer builds name the missing file).

## How it's built

- `src/chain/`: everything that touches the chain, built on `@zylo/sdk/browser`.
  - `reads.ts`: events, allowance, tickets, waitlist, rooms, check-in key, chain time.
  - `actions.ts`: the prepare → handoff descriptions for every write.
  - `phoneKey.ts`: phone key creation, challenge parsing, `KeyCheckIn` signing with an off-chain self-check.
  - `policy.ts`: refund and settlement wording, including "No refunds: the organizer has been paid" after settlement.
- `src/state/`:
  - Session: linking status, derived from the on-chain key.
  - Live queries: polling with pull to refresh.
  - The handoff sheet controller.
  - A small waitlist memory, so that a silent Queued → None reads as "no longer on the waitlist".
- `src/components/`: UI kit (dark, serif titles, translucent cards, white pill buttons), handoff sheet, QR code, scanner, generated covers.
- `src/polyfills.ts`: fills `crypto.getRandomValues` (through `expo-crypto`) and a minimal `TextDecoder` for Hermes.
- `metro.config.js`: pins `viem`, `react` and `react-native` to this app's copy, so the workspace SDK and the app share one viem.
- **Deadlines use chain time.** Check-in proofs and key expiry are judged by block time, so the app signs with the latest block timestamp. If the chain doesn't answer within 2 s, it falls back to the device clock.
- **Storage:** secrets live in the iOS Keychain or Android Keystore (`expo-secure-store`). The web build falls back to `localStorage`, and the Profile screen says so.

## Checks

```bash
npx tsc --noEmit -p .        # or: pnpm mobile:typecheck
npx expo export -p web --clear       # static build
```
