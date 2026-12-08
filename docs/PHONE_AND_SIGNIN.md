# Phone check-in key and wallet sign-in (design, v0.3)

Product split:
- **Organizer console (web, `apps/web`):** for organizers, PMs and door staff only. No storefronts and no guest ticket pages.
- **Guest app (Expo, `apps/mobile`):** everything a guest does.

There are no accounts and no server. Identity is the wallet, proven by the wallet's own
signature or transaction. QR codes only carry data (addresses, sign-in text, check-in proofs).
They are never used to pair or log in to a wallet.

## 1. Phone check-in key (change to `ZyloBooking`)

A guest's Agentic Wallet works only through `baw` (their assistant, usually on a computer,
with approval in the Binance App). To let the phone alone handle the door, the wallet registers
a **check-in key** that the phone generated and keeps in secure storage. The key can only sign
door check-ins for that wallet's tickets. It can never book, return, pay or transfer anything.

```solidity
enum RedeemMethod { SignedCheckIn, OnChainPresentation, CheckInKey } // new value appended

function setCheckInKey(address key, uint64 expiresAt) external;
    // msg.sender = the wallet. key != 0 and key != msg.sender.
    // now < expiresAt <= now + 90 days. Replaces any previous key.
function revokeCheckInKey() external;
function checkInKeyOf(address wallet) external view returns (address key, uint64 expiresAt);
function redeemWithCheckInKey(uint256 ticketId, bytes32 challenge, uint64 deadline, bytes calldata keySignature) external;
    // Scanner only (same SCANNER role check as redeemWithSignature). The ticket is active and
    // the event not canceled. holder = ownerOf(ticketId). The signer of the EIP-712
    // KeyCheckIn(ticketId, challenge, deadline) must equal checkInKeyOf(holder).key, and that
    // key must not be expired. now <= deadline <= now + 600. Emits TicketRedeemed with
    // RedeemMethod.CheckInKey.

event CheckInKeySet(address indexed wallet, address indexed key, uint64 expiresAt);
event CheckInKeyRevoked(address indexed wallet);
```

EIP-712: the existing domain (`name "Zylo Booking"`, `version "1"`, chainId, verifyingContract
= booking), type `KeyCheckIn(uint256 ticketId,bytes32 challenge,uint64 deadline)`. A ticket can
be redeemed once, so a proof can't be replayed. The signature binds the ticket and the
scanner's fresh challenge.

Phone proof wire format (shown as a QR by the phone, read by the venue scanner):

```
zylo-keycheckin:{"v":1,"c":<chainId>,"b":"<booking>","e":"<eventId>","t":"<ticketId>","ch":"0x<challenge>","d":<deadline>,"h":"<holder>","k":"<key>","sig":"0x…"}
```

The existing `zylo-challenge:` (scanner → guest) and `zylo-checkin:` (wallet-signed proof)
formats stay valid.

### Linking a phone = signing in on the phone

The guest never types or scans their wallet address. The phone learns the wallet from the
chain: `CheckInKeySet` indexes `key`, so the phone can find the wallet that registered its own
key. It never connects to the wallet, pairs with it, looks a name up or signs for it.

1. On the link screen the app generates a key pair at once: random bytes from `expo-crypto`,
   private key in `expo-secure-store`, never exported or sent anywhere. This **pending** key
   belongs to no wallet yet. The app also notes the latest block (minus a small margin): no
   registration of the key can be older.
2. The app shows "Approve this phone": the `zylo device link <key> --expires <expiry>` command
   with a copy button (no `--from`: the CLI uses the signed-in Agentic Wallet), and "Ask your
   assistant", which opens the usual handoff with the exact `setCheckInKey(<key>, <expiry>)`
   call and no sender in it. The guest picks 7, 30 (default) or 90 days; that changes the
   expiry, not the key.
3. The guest's assistant previews and executes it with `baw`. If required, the guest approves
   in the Binance App.
4. The app polls `eth_getLogs` for `CheckInKeySet` with topic `key` = its key, from the noted
   block, in pages of at most 1,000 blocks (public BSC endpoints cap the range; a page the RPC
   refuses as too large is retried at half the size). Once caught up it re-reads the last few
   blocks each time in case a lagging node missed them. Binance's `bsc-dataseed` endpoints
   refuse `eth_getLogs` at any range, so these reads go to `bsc-rpc.publicnode.com` first
   (10,000-block cap) and fall back to the usual endpoints. For every wallet in a log it reads
   `checkInKeyOf(wallet)` again and keeps only wallets whose current, unexpired key is still
   this one (`watchCheckInKeyRegistrations` in the SDK).
5. The app shows what it found before saving anything: "Linked to 0x3300…4c38 · Agent ID holder
   ✓ — is this your wallet?", with the full address and the `isAgentIdHolder` result. Anyone
   who saw the key on screen could register it from their own wallet, so the guest confirms.
   If more than one wallet holds the key, the app lists them all and warns. **Cancel** deletes
   the pending key from the phone (it can then check in nobody's tickets) and makes a new one.
6. On "Yes, that's my wallet" the pending key becomes that wallet's phone key and the phone is
   linked and signed in (the app keeps checking that `checkInKeyOf(wallet).key` equals its key).
   Until then, the app is browse-only.
7. "Unlink phone" prepares `revokeCheckInKey()` the same way. Uninstalling the app also loses
   the key.

Fallback: "Enter address instead" keeps the older flow (type or scan the address, the phone
makes a key for that wallet, the app waits until `checkInKeyOf(wallet)` shows it). It is also
the only way on deployments that predate phone keys, where the guest continues wallet-only.

## 2. Sign-in for the organizer console (no contract change)

The console has to know which organizer (or door scanner) is at the keyboard. All organizer
writes still go through the wallet, so sign-in only gates the UI.

1. The console shows a sign-in request with a random nonce (one-time code).
2. The organizer signs EIP-712 `SignIn` in one of two ways:
   - **Agentic Wallet:** `zylo signin --nonce <code>` (or their assistant) runs
     `baw sign-message` and prints a `zylo-signin:` text and a terminal QR. They paste it, or
     scan it with the console's camera.
   - **Browser wallet** (for staff whose scanner wallet is a normal wallet):
     `eth_signTypedData_v4`.
3. The console checks it in the browser: the signature recovers the wallet, the nonce matches,
   it hasn't expired, and the wallet is an approved organizer (`isActiveOperator`) or holds the
   scanner role for an event. The session lives in localStorage until `expiresAt` (at most
   12 hours).

```
domain: { name: "Zylo Console", version: "1", chainId }
SignIn(address wallet,bytes32 nonce,uint64 issuedAt,uint64 expiresAt)
wire:   zylo-signin:{"v":1,"c":<chainId>,"w":"<wallet>","n":"0x<nonce>","i":<issuedAt>,"x":<expiresAt>,"sig":"0x…"}
```

The Agentic Wallet returns signatures with a separate recovery byte. The SDK already turns that
into a 65-byte signature (see `checkin.ts`). Reuse it.

## 3. Writes from the phone and the console

Every state change is **prepared** (simulated, decoded, with price, terms and risks), then
completed by the wallet owner:
- **Ask your assistant:** a prompt via the share sheet or copy. Their assistant with the Zylo
  and Binance Agentic Wallet skills previews, gets their "yes" and executes.
- **CLI:** the exact `zylo …` command.
- **Browser wallet:** console only, for staff and scanner wallets.

The app then watches the chain for the matching event (`TicketsBooked`, `RoomJoined`,
`CheckInKeySet`, …) and updates itself. Nothing ever signs for the user.
