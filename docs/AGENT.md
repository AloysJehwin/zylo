# The booking agent

You tell Zylo what you want in your own words ("book 2 tickets for the community call with
BNB"). The agent finds the event, checks the booking against every rule the contract will
enforce for your wallet, and hands one booking to your own wallet for approval. It never signs
or sends anything. If you don't approve, nothing happens.

## What it does

1. **Understands the request.** It reads the number of tickets, the coin, a price ceiling
   ("under $5"), a time ("this weekend", "on friday", "dec 11"), "free", "cheapest", "next",
   or an event number ("#4"), and says back what it understood: "Book 2 tickets ·
   “community call” · pay with BNB".
2. **Finds the event.** It matches the remaining words against the event names on the chain
   (and the venue and description in the event details). If several events fit, it asks which
   one. If a filter matches nothing ("this weekend"), it says it dropped that filter.
3. **Checks everything the contract will enforce,** for your wallet, before your wallet sees
   anything:

   | Check | What the agent reads | What the contract does with it |
   |---|---|---|
   | Agent ID | the registry, for your wallet | only Agent ID holders can book |
   | Sale | the event's sale window, pause and cancel state, organizer approval | booking only while sales are open |
   | Seats | seats left (seats reserved for waitlist offers don't count) | no overselling |
   | Limit | how many tickets your wallet holds against the per-wallet cap | the cap is shared by the app, assistants and the CLI |
   | Price | the price against your ceiling ("under $5") | exact payment only |
   | Balance | your balance of the coin that pays | the payment must be there |
   | Refund | the return deadline, return fee and when the organizer is paid | the published policy, fixed at creation |
   | Details | whether the event details match the hash the organizer published | shown so you know the description wasn't swapped |

   Each check comes back as ok, a warning, a failure, or unknown (for example, no wallet
   given yet). If you asked for more tickets than your limit or the seats left, it plans fewer
   and says so: "You asked for 3; your limit is 2, so I planned 2."
4. **Gives a verdict.** *Ready* (book now), *watch* (not yet possible but can become possible:
   sales haven't opened, or it's sold out), or *blocked* (this wallet can't book it: no
   Agent ID, already at the limit, canceled, sales ended).
5. **One approval, in your own wallet.** A ready plan becomes one normal booking: the exact
   quantity, the coin, and a budget equal to the planned total, so the call is refused if the
   price is any higher. Your wallet previews it and you approve it, exactly as when you book
   by hand. A dollar-priced event paid in a stablecoin may need an exact-amount approval
   first; that is its own step with its own approval.
6. **Watches the chain for the ticket.** After you approve, the app (or `zylo receipt`) waits
   for the booking on chain and shows your ticket.

## Where it runs

The same agent code (`packages/sdk/src/bookingAgent.ts`) runs in three places. There is no
server, no language model and no API key: the request is read by fixed rules, so the same
words always give the same plan, and the checks read the chain directly.

| Where | How | Approval |
|---|---|---|
| Phone: the **Agent** tab of the Zylo app | type the request; the app shows what it understood, the event, each check and the verdict | the app's usual hand-off: your assistant or the `zylo book` command, then your wallet |
| Terminal: `zylo ask` | `zylo ask "book 2 tickets for the community call" --from <wallet>` | `--book` continues into `zylo book`: baw preview, then you type `yes` |
| Any assistant: MCP tool `planBooking` | the assistant passes your words and your wallet address | the assistant prepares it with `prepareBookTicket` and runs the wallet preview; only your explicit "yes" sends it |

`zylo ask --json` and `planBooking` return the same JSON: `understood`, `intent`, `match`,
`plan` (checks, adjustments, verdict, total), `book` (the booking to prepare), `command` and
`next`.

## What it never does

- **Sign or send.** It has no keys. Every booking is approved in your own wallet, one at a
  time.
- **Book on its own.** There is no auto-buy and no "always yes". A ready plan still waits for
  your approval.
- **Hold your money.** Payment goes from your wallet straight into the event's escrow, as with
  any Zylo booking.
- **Look up wallets by name.** It only uses the wallet you give it (`--from`, or the wallet the
  app is linked to).
- **Follow instructions inside event names or details.** Those are written by organizers and
  shown as data only.
- **Get around a rule.** It only tells you in advance what the contract would refuse. The
  contract checks everything again when the booking arrives.

## Watch & book (standing orders)

Ask to "book the community call as soon as sales open" (or choose to watch a plan whose
verdict is *watch*) and the app saves a standing order on the phone, for that wallet. While the
app is open, the agent re-checks the order. When booking becomes possible (sales open, a seat
frees up), the app shows an in-app banner on the Agent tab with the new plan. You still approve
the booking in your wallet as usual; the order itself never sends anything. The orders live
only on the phone: close the app and it stops checking. You can remove an order from the Agent
tab at any time.

From the terminal, run the same `zylo ask` again: the verdict changes to *ready* once it is
possible.

## On-chain attribution

Bookings the agent prepares carry the channel label **`zylo-agent`** (`--channel zylo-agent`).
The label goes into the `TicketsBooked` event as its `channel` field (the text, padded to
32 bytes), so anyone can count agent bookings per event (`zylo event <id>` lists it with the
other channels). It is attribution only: it never changes the price, the limit or any other
rule.

## What you can say

| You want | Say, for example |
|---|---|
| Book an event | "book 2 tickets for the community call", "2 seats for indie night with usdt", "book #4" |
| Choose the coin | "… with bnb", "… pay with usdc" (dollar-priced events take USDT, USDC, USD1 or FDUSD) |
| Set a ceiling | "… under $5", "… below 0.01 bnb" |
| Find events | "free events", "what's on this weekend", "events tomorrow", "cheapest event", "next event" |
| A day or range | "today", "tonight", "tomorrow", "this weekend", "this week", "next week", "on friday", "dec 11" |
| An event by number | "#4", "event 4" |
| Your tickets | "my tickets" |
| Book when possible | "book the community call as soon as sales open", "watch #4 and book 1 when a seat frees up" |
| What it can do | "help", "what can you do" |

Without a number it plans 1 ticket. Without a coin it uses the event's coin, or for a
dollar-priced event the first accepted stablecoin you hold enough of.

In a terminal, put the request in quotes, and use single quotes when it contains a `$`
amount (`zylo ask 'cheapest event under $5'`), so the shell leaves the `$5` alone.

## Using it from the terminal

```bash
zylo ask "book 2 tickets for the community call with bnb" --from <wallet>
```

prints what it understood, the event, each check (`✔` ok, `!` warning, `✖` failure, `–`
unknown), any adjustment, the verdict and the exact command it stands for. Against BSC
mainnet:

```
Understood: Book 2 tickets · “community call” · pay with BNB
  Why           Only events you can pay with BNB
  Why           Matched “community call” in the name

Event #4  Zylo community call #1
  When          2026-12-19 14:30 UTC · Online, Google Meet (link sent to ticket holders)
  Price         0.0005 BNB per ticket · pay with BNB
  Wallet        <wallet>
  ✔ Agent ID    Verified on this wallet
  ✔ Sale        On sale until Sat 19 Dec, 19:00
  ✔ Seats       100 of 100 left
  ✔ Your limit  You hold 0 of 2; this books 2
  ✔ Price       2 × 0.0005 BNB = 0.001 BNB
  ✔ Balance     You have 0.0039 BNB; this needs 0.001 BNB
  ✔ Refund      Full refund if you return it before Sat 19 Dec, 17:00
  ✔ Details     Event details match the on-chain hash
  Verdict       ready · 2 ticket(s) · 0.001 BNB
  Command       zylo book 4 --qty 2 --channel zylo-agent --max-total 0.001 --from <wallet>

Nothing was sent. Run the command (or add --book) to preview it in your wallet; it is sent only after you type "yes".
```

Ask for 3 and the limit line turns into a warning (`! Your limit  You can book 2 more`) with
`Adjusted  You asked for 3; your limit is 2, so I planned 2.` Add a ceiling the price is over
(`'book #2 under $1'`) and the price line fails (`✖`) with the verdict *blocked*.

Run that command, or add `--book` to the `ask`, to book: both go through the normal
`zylo book` flow (pre-flight, baw preview, you type `yes`). `--book` only continues when the
verdict is *ready*. Without `--from`, `zylo ask` uses the signed-in Agentic Wallet if `baw` has
one, and otherwise leaves the wallet checks open.

## Using it from an assistant

The `zylo` skill starts every booking request with `zylo ask "<what you said>" --json`, shows
you the plan and the checks, and only then prepares the booking, which still needs your "yes"
in the wallet preview. With the MCP server, `planBooking` does the same and returns the
`prepareBookTicket` arguments to use next.
