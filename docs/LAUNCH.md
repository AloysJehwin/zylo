# Zylo mainnet launch runbook

Who does what, in order. Steps marked **you** need your phone, your Binance account or your
typed confirmation; nothing in this list moves money without you typing it.

| # | Step | Who | Command / place | Cost |
|---|---|---|---|---|
| 1 | Fund the deployer `0x22f5C23B892A28A790feA212Fd5C01D2c224Cbde` with ~0.005 BNB (BNB Smart Chain, BEP20) | you | Binance App → Withdraw | withdrawal fee |
| 2 | Fund your Agentic Wallet `0x3300d14b39a2181476987DaEFa5C8ce181Dd4c38` with ~0.005 BNB | you | Binance App → Withdraw | withdrawal fee |
| 3 | Claim your Agent ID and turn on Developer Mode (lasts 7 days) | you | Binance App | shown in app |
| 4 | Readiness check | Claude | `./bin/zylo doctor` | free |
| 5 | Simulate the deploy against mainnet | Claude | `./scripts/deploy-core.sh bsc --dry-run` | free |
| 6 | Deploy (type `deploy` when asked): registry, probe, booking and rooms, about 12M gas | you | `./scripts/deploy-core.sh bsc` | ≈ ₹25 at 0.05 gwei |
| 7 | Publish source on BscScan: create a free Etherscan API key, put it in `.env` as `BSCSCAN_API_KEY` | you + Claude | `./scripts/verify-bsc.sh` | free |
| 8 | Approve your Agentic Wallet as the first organizer (type `yes`) | you | `./scripts/zylo-admin.sh bsc approve-organizer 0x3300…4c38 "founder, approved 2026-12-08"` | ≈ ₹0.15 |
| 9 | Validate the real wallet path with the harmless probe | you + Claude | `./bin/zylo probe run --note hello` | ≈ ₹0.2 |
| 10 | Rebuild and redeploy both sites **after** step 6 (both read `56.json` at build time). They are hosted on Vercel: console https://zylo-console.vercel.app, guest app https://zylo-guest.vercel.app (room invites `https://zylo-guest.vercel.app/room/<id>`). Optionally build a signed Android APK (make the key once with `scripts/create-android-keystore.sh`, which saves a random password to `.env` and the Keychain) | Claude | `scripts/deploy-web.sh`: builds both for `bsc` (Expo with `--clear`), deploys them to production and checks the live URLs; it refuses to run without `56.json`. Needs the Vercel CLI logged in once (`npx vercel login`, you). APK: `scripts/build-android-apk.sh` (see `apps/mobile/README.md` → Share it) | free tier |
| 11 | Sign in to the console with your Agentic Wallet: it shows a one-time code, you run `zylo signin --nonce <code>` (or ask your assistant) and paste the result | you + Claude | console → Sign in | free (a signature, no transaction) |
| 12 | Create the real event in the console (a genuine event you run; free tickets recommended so guests pay only gas). The console prepares it; your assistant or the CLI sends it | you + Claude | console → Create event | ≈ ₹1 |
| 13 | Add door staff: grant a scanner wallet (or use your own wallet at the door) | you | console → event → Door staff, or `zylo organizer grant-scanner <wallet>` | ≈ ₹0.1 |
| 14 | Invite genuine guests. Each needs an Agent ID, Developer Mode and a little BNB for gas (plus the ticket price in BNB or, for a dollar-priced event, in any accepted stablecoin). They open the guest app link, enter their wallet, book alone or in a room, and can link their phone for door check-in | you | guest app link, `docs/GUEST_GUIDE.md` | guests' gas |
| 15 | Event day: door staff signs in to the console and opens **Door**; guests show their phone's answer to the challenge | you | console → Door | ≈ ₹0.1 per check-in |
| 16 | Submit: website URLs (console + guest app), verified contract addresses, Agent ID usage description, repo | you | hackathon form | free |

Sharing options for the guest app, in `apps/mobile/README.md` → Share it: the web link (any phone,
no install), an Android APK built here (no account), or EAS builds and Expo Go links (needs a free
Expo account you create yourself).

## Decisions already made

- **Admin = deployer wallet.** It only approves and revokes organizers; it has no path to
  anyone's money. Ownership can later move to another wallet with
  `scripts/zylo-admin.sh bsc transfer-admin <wallet>` (two-step: the new owner accepts).
- **Payments:** native BNB, free events, and events priced in US dollars that guests pay with
  USDT, USDC, USD1 or FDUSD (whichever they hold; see `docs/STABLECOINS.md`). The stablecoin
  list is fixed at deploy time (`USD_STABLECOINS`, defaulting to those four on mainnet) and
  can't be changed afterwards. Any other ERC-20 needs `PAYMENT_TOKENS` at deploy time.
- **Identity:** per Agent ID wallet. The registry is not enumerable, so there is no token-id
  based identity to key on.

## Award rules to keep in mind

- Innovation Award: a live product and **at least 30 distinct Agent ID holder addresses**
  calling the submitted contracts from their own wallets before **2026-12-09 08:00 UTC
  (1:30 PM IST)**. Relayed transactions and page views don't count.
- No fake accounts or manufactured volume. Track real bookings separately from tests.
