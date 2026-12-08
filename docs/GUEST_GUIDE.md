# Booking with Zylo: guest guide

Zylo tickets can only be booked by wallets that hold a **Binance Agent ID**, and each event
has a fixed limit per Agent ID wallet. Tickets stay in the wallet that booked them: they
can't be transferred, sold or approved for anyone else.

Everything a guest does happens in the **Zylo app** (in your phone's browser, or as an Android
app if the organizer shares one), finished by your own wallet. The app never signs a transaction
for you.

## Before you start (one time)

| You need | Where | Notes |
|---|---|---|
| Binance Agentic Wallet | Binance App | Your own wallet; Zylo never sees its keys |
| Agent ID claimed | Binance App | Claim it only inside the Binance App. No website should ask you to sign in to claim one |
| Developer Mode on | Binance App → Agentic Wallet settings | Needed for contract calls; it switches itself off after 7 days |
| A little BNB on BNB Smart Chain | send to your Agentic Wallet address (BEP20) | Gas for one booking is well under ₹1 at today's gas price. For paid events add the ticket price: in BNB, or for a dollar-priced event in USDT, USDC, USD1 or FDUSD, whichever you hold |
| `baw` signed in on your computer, *or* an assistant with the Zylo and Binance Agentic Wallet skills | your computer | You type the pairing code into the Binance App yourself. Never paste it to anyone |
| The Zylo app | the link from the organizer | Opens in any phone browser (Add to Home Screen keeps it one tap away); Android users may also get an APK to install |

Check that your wallet is ready:

```bash
zylo doctor
```

## 1. Add your wallet and link your phone

1. Open the app and go to **Link phone**. There is no address to type: the app creates a
   **check-in key** on the phone right away and keeps it in secure storage. It never leaves the
   phone. Until the phone is linked, the app is browse-only.
2. Approve the key from your wallet, in one of two ways the app shows you:
   - **Ask your assistant** (Share or Copy). It previews the call and only runs it after you
     say yes.
   - **CLI:** `zylo device link <phoneKey> --expires <time>` (copy it from the app).
   Choose how long the link lasts: 7, 30 (default) or 90 days.
3. The app watches the chain, finds the wallet that approved its key, and asks: "Linked to
   0x3300…4c38 · Agent ID holder ✓ — is this your wallet?" Check the address against your
   Agentic Wallet and tap **Yes, that's my wallet**. If it isn't yours, tap **Cancel**: the
   app deletes that key and makes a new one.

Prefer to type the address? **Enter address instead** at the bottom of the screen still works.

The phone key can **only** sign door check-ins for your tickets. It can't book, pay, return
or transfer anything. Lost the phone? Run `zylo device revoke` (or **Unlink** in Profile).
Uninstalling the app also loses the key; link again to get a new one.

## 2. Book

Open an event and choose how many tickets. The app shows every rule first: price, the limit
per Agent ID, "Full refund until X, organizer is paid at Y", and how many more you can book.
Tap **Book**. The app prepares and simulates the booking but **sends nothing**. Finish it in
your wallet:

1. **Ask your assistant.** Share or copy the prompt into Claude (or another assistant with the
   Zylo skill). It shows you the exact price and policy, runs the wallet preview, and only
   executes after you say yes.
2. **Agentic Wallet CLI.** Copy the `zylo book …` command. It simulates the booking, opens the
   `baw` preview, and asks you to type `yes`. If the wallet says `PENDING_CONFIRMATION`,
   approve the request in the Binance App.

The app shows "Waiting for your wallet…" and then your ticket.

**Paying with a stablecoin.** Some events are priced in US dollars, such as "$5". Pick the coin
you hold under **Pay with**: USDT, USDC, USD1 or FDUSD. The app shows your balance of each.
$5 means 5 of whichever coin you pick. The first time, there are two steps:

1. **Allow Zylo to take exactly $5 USDT.** This is a standard token approval for exactly the
   amount of this booking, never more and never "unlimited". Finish it in your wallet like any
   other step.
2. **Book.** The app moves on by itself as soon as the approval is on chain.

From the CLI, `zylo book <eventId> --pay-with USDT` runs both steps and asks before each.
Holding only BNB? Swap to a stablecoin in your own wallet first (for example with the Binance
Agentic Wallet's swap). Zylo never swaps for you.

What the contract checks every time: that you hold an Agent ID, that sales are open, that
seats are left, that you're under the per-wallet limit (counted across the app, assistants
and the CLI), and that you paid the exact price.

**Or just say it.** On the **Agent** tab, type what you want: "book 2 tickets for the
community call with BNB", "free events this weekend", "my tickets". The agent finds the event,
shows each check it ran for your wallet (Agent ID, sale window, seats, your limit, price,
balance, refund terms) and the total, then hands the booking to your wallet like the **Book**
button does. It never books without your approval. Ask it to "book as soon as sales open" and
it keeps checking while the app is open, then shows a banner in the app when you can book.
From a computer: `zylo ask "book 2 tickets for the community call" --from <your wallet>`.
Details: [AGENT.md](AGENT.md).

## 3. Book with friends (rooms)

A room lets 2–6 friends book together, each paying their own share from their own Agent ID
wallet. **All or nothing:** everyone gets a ticket when the last friend joins; otherwise
everyone gets 100% back.

1. On the event, tap **Book with friends**. Add 1–5 friends by wallet address (paste it, or
   scan the address QR on their **Wallet** screen). Zylo never looks wallets up by name.
2. Set when the invite expires (at most 24 hours, and before sales close), then pay your share
   the same way as a booking (for a dollar-priced event, in the stablecoin you pick). The room holds everyone's seats.
3. Share the invite link (`https://<zylo site>/room/<id>`). Each friend opens it and taps
   **Join**, paying their own share from their own wallet, in whichever accepted coin they hold.
4. The friend whose join completes the room gets everyone's tickets issued in that transaction.
   They pay a little more gas for it.

Changed your mind? A friend can **Leave** before the room fills and gets their share back at
once. The host can **Dissolve** an open room at any time; anyone can once it expires or sales
close. After a dissolve, everyone who paid taps **Claim refund** to get 100% back.

CLI equivalents: `zylo room open|join|leave|dissolve|claim|show|list`.

## Your tickets

The **Tickets** tab lists upcoming tickets, waitlist entries and offers, your rooms and past
tickets. Or:

```bash
zylo tickets --address <your wallet>
```

## Can't go?

- **Return it** before the return window closes (shown on the event; it always closes before
  the event starts). You get the price back minus the organizer's published return fee, and
  the seat goes to the next person on the waitlist. Refunds always go back in the coin you
  paid with.

  ```bash
  zylo return <ticketId>
  ```

- **Sold out?** Join the waitlist. When a seat comes back, the first person in line gets an
  exclusive offer for a limited time. Claim it by booking exactly one ticket before the offer
  ends, or decline it so the seat moves on.

  ```bash
  zylo waitlist join <eventId>
  ```

- **Event canceled?** Every unused ticket is refunded in full:

  ```bash
  zylo refund <ticketId>
  ```

**When the organizer is paid:** your money stays in the event's escrow until the time shown as
"organizer is paid at", which is never earlier than 24 hours before the start. Until then, a
cancellation refunds every ticket in full. Once the organizer withdraws, the event can no
longer be canceled, so tickets booked after that have no cancellation refund. The event page
tells you which applies.

## At the door

**With a linked phone (no computer needed):**

1. Staff show a fresh check-in QR on the door screen.
2. In the app, open **Check in** (or the ticket) and scan it. The phone signs with its key and
   shows a QR. It is valid for up to 10 minutes and works once.
3. Staff scan it. The app switches to "You're in" when the ticket is checked in on-chain.

**Without a linked phone,** sign with your wallet instead. Signing is free and sends no
transaction:

```bash
zylo checkin sign <ticketId> --challenge '<scanned zylo-challenge:… text>'
```

It prints a QR code and a `zylo-checkin:` text. If signing doesn't work, there is a fallback:
you post the challenge from your own wallet (`zylo checkin present`, a small gas fee), and
staff redeem it.

A screenshot of someone else's code won't work: each proof is tied to your wallet (or its
linked phone), your ticket and that one challenge.

## Stay safe

- Zylo never asks for your pairing code, seed phrase, password or API keys, and never sends
  a transaction for you. You confirm every action in your own wallet.
- Zylo only ever asks you to approve the exact amount of the step you're on. If anything asks
  you for an "unlimited" token approval, refuse.
- Zylo never asks you to scan a QR code to connect or log in to your Agentic Wallet. QR codes
  in Zylo only carry addresses, invites and check-in proofs.
- Zylo tickets can't be transferred. **Anyone selling you a Zylo ticket is scamming you.**
- Event names and descriptions are written by organizers. Organizers are approved by hand,
  but read what you're paying for before you confirm.
- Bookings are public on BNB Chain: anyone can see which wallet booked which event. No
  names or other personal data go on-chain.
