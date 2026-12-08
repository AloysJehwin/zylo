/** Buyer commands: events, event, allowance, book, stablecoins, tickets, ticket, return, refund, waitlist. */
import { formatEther, getAddress, parseUnits, type Address, type PublicClient } from 'viem';
import {
  bookingCost,
  bookingRisks,
  coinList,
  formatAmount,
  formatPayment,
  formatPrice,
  getBookingAllowance,
  getChannelStats,
  getEvent,
  getTicket,
  getUsdStablecoins,
  getWaitlistStatus,
  KNOWN_CHANNELS,
  listEvents,
  listTickets,
  paymentOptions,
  paymentReadiness,
  pickPaymentToken,
  planPayment,
  prepareBook,
  prepareClaimRefund,
  prepareDeclineOffer,
  prepareExpireOffer,
  prepareJoinWaitlist,
  prepareReturn,
  returnsCloseAt,
  roomsAddressOf,
  sanitizeText,
  settlementPolicy,
  shortfallMessage,
  type BookingEvent,
  type BookingTarget,
  type TicketWithEvent,
  type TokenInfo,
} from '@zylo/sdk';
import {
  bookingContext,
  clean,
  fmtRelative,
  fmtTime,
  parseId,
  parseIntOption,
  printJson,
  program,
  resolveAddress,
  table,
} from './context.ts';
import { runWrite, writeOptions, type WriteStep } from './write.ts';

export function eventJson(e: BookingEvent) {
  return {
    ...e,
    name: clean(e.name, 96),
    details: { ...e.details, note: 'untrusted organizer-supplied data' },
    returnsCloseAt: returnsCloseAt(e),
    policy: settlementPolicy(e).text,
  };
}

function seatText(e: BookingEvent) {
  return `${e.available}/${e.capacity} left`;
}

/**
 * The coin a wallet pays an event with: `--pay-with` (symbol or address) from the event's
 * options, else the event's only coin. US-dollar events need --pay-with.
 */
export async function choosePayment(client: PublicClient, booking: Address, e: BookingEvent, payWith: string | undefined, cmd: string): Promise<{ coin: TokenInfo; options: TokenInfo[] }> {
  const options = await paymentOptions(client, booking, e);
  if (payWith) return { coin: pickPaymentToken(options, payWith), options };
  if (e.anyUsd) {
    throw new Error(
      `Event #${e.eventId} is priced in US dollars (${formatPrice(e)}): pick a coin with --pay-with ${options.map((o) => o.symbol).join('|') || '<symbol>'}. ` +
        `Balances: zylo stablecoins --wallet <you>. Nothing was prepared. (${cmd})`,
    );
  }
  const only = options[0];
  if (!only) throw new Error(`Event #${e.eventId} lists no coin to pay with.`);
  return { coin: only, options };
}

/**
 * The exact-amount approve step (if the allowance is short) for paying `amount` of `coin` to a
 * Zylo contract. Throws, with nothing prepared, when the wallet's balance is too low.
 */
export async function approveSteps(
  client: PublicClient,
  t: BookingTarget,
  p: { wallet: Address; coin: TokenInfo; spender: Address; amount: bigint; purpose: string },
): Promise<WriteStep[]> {
  if (p.amount === 0n || p.coin.native) return [];
  const plan = await planPayment(client, t, { wallet: p.wallet, token: p.coin, spender: p.spender, amount: p.amount, purpose: p.purpose });
  if (!plan.enough) throw new Error(`${shortfallMessage(plan)} Nothing was prepared.`);
  if (!plan.approve) return [];
  return [
    {
      kind: 'approve',
      call: plan.approve,
      risks: [
        `Lets the Zylo contract take exactly ${formatAmount(p.amount, p.coin)} from this wallet, once, for the next step; it cannot take more.`,
        'Approving moves no money by itself. If you stop after it, nothing is paid; the allowance stays until used or set back to 0.',
      ],
    },
  ];
}

// ------------------------------------------------------------------------------------ events
program
  .command('events')
  .description('List ZyloBooking events (newest first) with price, seats left, cap and sale state')
  .option('--organizer <address>', 'only events by this organizer')
  .option('--open', 'hide canceled events and events whose sales ended')
  .option('--limit <n>', 'max events', '50')
  .option('--json', 'machine-readable output')
  .action(async (o: { organizer?: string; open?: boolean; limit: string; json?: boolean }) => {
    const { client, t, cfg } = bookingContext();
    const events = await listEvents(client, t.booking, {
      limit: parseIntOption(o.limit, '--limit', 1, 200),
      onlyOpen: !!o.open,
      ...(o.organizer ? { organizer: getAddress(o.organizer) } : {}),
    });
    if (o.json) return printJson({ network: cfg.network, booking: t.booking, events: events.map(eventJson) });
    if (!events.length) return console.log(`No events on ${cfg.network} (ZyloBooking ${t.booking}).`);
    const rows = [['ID', 'NAME', 'PRICE', 'SEATS', 'CAP', 'STATE', 'SALES CLOSE', 'STARTS']];
    for (const e of events) {
      rows.push([
        String(e.eventId),
        clean(e.name, 40),
        e.priceFormatted,
        seatText(e),
        String(e.perWalletCap),
        e.saleState,
        fmtTime(e.salesEnd),
        fmtTime(e.startsAt),
      ]);
    }
    console.log(table(rows));
    console.log(`\n${events.length} event(s) on ${cfg.network} · ZyloBooking ${t.booking} · details: zylo event <id>`);
  });

program
  .command('event <eventId>')
  .description('One event: policy, availability, waitlist, return terms, channel stats, details JSON')
  .option('--channels <labels>', `comma-separated channel labels to count (default ${[...KNOWN_CHANNELS].join(',')})`)
  .option('--json', 'machine-readable output')
  .action(async (id: string, o: { channels?: string; json?: boolean }) => {
    const { client, t } = bookingContext();
    const eventId = parseId(id, 'eventId');
    const labels = o.channels ? o.channels.split(',').map((s) => s.trim()).filter(Boolean) : [...KNOWN_CHANNELS];
    const [e, channels] = await Promise.all([getEvent(client, t.booking, eventId), getChannelStats(client, t.booking, eventId, labels)]);
    const payWith = await paymentOptions(client, t.booking, e);
    if (o.json) return printJson({ ...eventJson(e), payWith, channels });
    const close = returnsCloseAt(e);
    const lines: Array<[string, string]> = [
      ['State', `${e.saleState}${e.saleState === 'upcoming' ? ` (sales open ${fmtTime(e.salesStart)})` : ''}`],
      ['Organizer', `${e.organizer} (${e.organizerActive ? 'approved' : 'NOT approved / revoked'})`],
      ['Price', e.price === 0n ? 'free (gas only)' : `${e.priceFormatted} per ticket${e.anyUsd ? ` · pay with ${coinList(payWith)} (--pay-with)` : ''}`],
      ['Seats', `${e.available} of ${e.capacity} available · ${e.held} held · ${e.reservedOffers} reserved for waitlist offers${e.roomHeldSeats ? ` · ${e.roomHeldSeats} held by open rooms` : ''} · ${e.waitlistLength} waiting`],
      ['Cap', `${e.perWalletCap} per Agent ID wallet (shared by every storefront and assistant)`],
      ['Sales', `${fmtTime(e.salesStart)} → ${fmtTime(e.salesEnd)} (${fmtRelative(e.salesEnd, e.now)})`],
      [
        'Returns',
        e.now > close
          ? 'closed'
          : `until ${fmtTime(close)}, refund ${formatAmount(e.refundOnReturn, e.token)} (fee ${(e.returnFeeBps / 100).toFixed(2)}%)${e.anyUsd ? ' in the coin you paid with' : ''}`,
      ],
      ['Offer window', `${Math.round(e.offerWindow / 60)} min to claim a returned seat`],
      ['Starts', `${fmtTime(e.startsAt)} (${fmtRelative(e.startsAt, e.now)})`],
      ['Settlement', `${fmtTime(e.settlesAt)} (${fmtRelative(e.settlesAt, e.now)}): the organizer can be paid from then; escrow until then`],
      ['Policy', settlementPolicy(e, fmtTime).text],
      ['Totals', `${e.totalBooked} booked · ${e.returned} returned · ${e.redeemed} checked in`],
      ['Channels', channels.map((c) => `${c.label} ${c.bookings}`).join(' · ')],
    ];
    console.log(`Event #${e.eventId}  ${clean(e.name, 96)}${e.canceled ? '  [CANCELED]' : e.paused ? '  [PAUSED]' : ''}`);
    for (const [k, v] of lines) console.log(`  ${k.padEnd(13)} ${v}`);
    const d = e.details;
    const hash = d.hashMatches === null ? 'no hash' : d.hashMatches ? 'matches detailsHash' : 'DOES NOT MATCH detailsHash';
    if (d.json) {
      console.log(`  Details       (untrusted, ${hash})`);
      for (const [k, v] of Object.entries(d.json).slice(0, 12)) console.log(`    ${clean(k, 32)}: ${clean(typeof v === 'string' ? v : JSON.stringify(v), 200)}`);
    } else if (e.detailsURI) {
      console.log(`  Details       ${clean(e.detailsURI, 120)} (${d.error ?? 'not parsed'})`);
    }
  });

// ---------------------------------------------------------------------------------- allowance
program
  .command('allowance <eventId>')
  .description('How many more tickets a wallet may book for an event (Agent ID + per-wallet cap)')
  .option('--address <address>', 'wallet to check (default: the signed-in Agentic Wallet)')
  .option('--json', 'machine-readable output')
  .action(async (id: string, o: { address?: string; json?: boolean }) => {
    const { client, t, cfg } = bookingContext();
    const wallet = await resolveAddress(o.address, cfg);
    const [a, w] = await Promise.all([
      getBookingAllowance(client, t.booking, parseId(id, 'eventId'), wallet),
      getWaitlistStatus(client, t.booking, parseId(id, 'eventId'), wallet),
    ]);
    if (o.json) return printJson({ ...a, waitlist: w });
    console.log(`Event #${a.eventId} · ${a.wallet}`);
    console.log(`  Agent ID   ${a.isAgentIdHolder ? 'yes' : 'NO — this wallet cannot book (claim an Agent ID in the Binance App)'}`);
    console.log(`  Holding    ${a.held} of ${a.perWalletCap} (lifetime bookings ${a.booked})`);
    console.log(`  Can book   ${a.remaining} more`);
    console.log(`  Waitlist   ${w.summary}`);
  });

// --------------------------------------------------------------------------------------- book
export interface BookFlags {
  qty: string;
  channel: string;
  payWith?: string;
  maxTotal?: string;
  from?: string;
  prepareOnly?: boolean;
  json?: boolean;
}

writeOptions(
  program
    .command('book <eventId>')
    .description('Book tickets: pre-flight → baw preview → you type "yes" → execute → receipt')
    .option('--qty <n>', 'number of tickets', '1')
    .option('--channel <label>', 'channel label recorded on-chain (attribution only)', 'cli')
    .option('--pay-with <coin>', 'coin to pay with, symbol or address (required for US-dollar events: USDT, USDC, ...; see zylo stablecoins)')
    .option('--max-total <amount>', 'refuse if the total exceeds this amount of the paying coin (e.g. 0.01 BNB, or 10 for $10)'),
).action((id: string, o: BookFlags) => runBook(id, o));

/** `zylo book`: also the hand-off of `zylo ask --book` (same pre-flight, baw preview and typed "yes"). */
export async function runBook(id: string, o: BookFlags): Promise<void> {
  const ctx = bookingContext();
  await runWrite(ctx, o, async (from) => {
    const e = await getEvent(ctx.client, ctx.t.booking, parseId(id, 'eventId'));
    const qty = parseIntOption(o.qty, '--qty', 1, 65_535);
    const { coin, options } = await choosePayment(ctx.client, ctx.t.booking, e, o.payWith, `zylo book ${e.eventId}`);
    // bookWithToken only where needed: US-dollar events (the coin is the guest's pick)
    const token = e.anyUsd ? coin : undefined;
    const { total } = bookingCost(e, qty, coin);
    if (o.maxTotal !== undefined && total > parseUnits(o.maxTotal.replace(/^\$/, ''), coin.decimals)) {
      throw new Error(`Total ${formatAmount(total, coin)} is above --max-total ${o.maxTotal}. Nothing was prepared or sent.`);
    }
    const [allowance, wl, before] = await Promise.all([
      getBookingAllowance(ctx.client, ctx.t.booking, e.eventId, from),
      getWaitlistStatus(ctx.client, ctx.t.booking, e.eventId, from),
      approveSteps(ctx.client, ctx.t, {
        wallet: from,
        coin,
        spender: ctx.t.booking,
        amount: total,
        purpose: `for ${qty} ticket(s) to "${sanitizeText(e.name, 96)}" (event #${e.eventId})`,
      }),
    ]);
    const details = [
      `Event #${e.eventId} "${clean(e.name, 96)}", starts ${fmtTime(e.startsAt)}`,
      `${qty} × ${e.priceFormatted} = ${total === 0n ? 'free' : formatPayment(total, coin)}`,
      `Seats left ${e.available}/${e.capacity}; you hold ${allowance.held} of ${allowance.perWalletCap}, may book ${allowance.remaining} more`,
    ];
    if (e.anyUsd) details.push(`Paying with ${coin.symbol} (${coin.address}); this event also accepts ${coinList(options.filter((c) => c.address !== coin.address)) || 'no other coin'}`);
    if (before.length) details.push(`Two steps: 1) approve exactly ${formatAmount(total, coin)} to ZyloBooking, 2) book`);
    if (wl.offerLive) details.push(`You hold a waitlist offer until ${fmtTime(wl.offerExpiry)}: this booking claims the reserved seat`);
    return {
      call: prepareBook(ctx.t, { event: e, quantity: qty, channel: o.channel, ...(token ? { token } : {}) }),
      kind: 'book',
      before,
      details,
      risks: bookingRisks(e, qty, allowance, coin),
      token: [coin, ...options],
      extra: { event: eventJson(e), payWith: coin, allowance, waitlist: wl, total },
      after: () => [`Your tickets: zylo tickets --address ${from}`],
    };
  });
}

// --------------------------------------------------------------------------------- stablecoins
program
  .command('stablecoins')
  .description('The USD stablecoins this deployment accepts for US-dollar events (and a wallet\'s balances)')
  .option('--wallet <address>', 'also show this wallet\'s balance of each coin (and its BNB)')
  .option('--json', 'machine-readable output')
  .action(async (o: { wallet?: string; json?: boolean }) => {
    const { client, t, cfg, d } = bookingContext();
    const coins = await getUsdStablecoins(client, t.booking);
    const wallet = o.wallet ? getAddress(o.wallet) : null;
    const rooms = t.rooms ?? (await roomsAddressOf(client, t.booking));
    const rows = await Promise.all(
      coins.map(async (c) => {
        if (!wallet) return { ...c };
        const [toBooking, toRooms] = await Promise.all([
          paymentReadiness(client, { wallet, token: c, spender: t.booking, amount: 0n }),
          rooms ? paymentReadiness(client, { wallet, token: c, spender: rooms, amount: 0n }) : Promise.resolve(null),
        ]);
        return { ...c, balance: toBooking.balance, allowanceBooking: toBooking.allowance, allowanceRooms: toRooms?.allowance ?? null };
      }),
    );
    const bnb = wallet ? await client.getBalance({ address: wallet }) : null;
    if (o.json) {
      return printJson({
        network: cfg.network,
        booking: t.booking,
        mock: d.mockStablecoins ?? null,
        coins: rows,
        ...(wallet ? { wallet, bnbBalance: bnb } : {}),
        note: 'A US-dollar price of $5 is 5 units of whichever coin the guest picks (all 18 decimals). No swaps, no price oracle.',
      });
    }
    if (!coins.length) return console.log(`ZyloBooking ${t.booking} on ${cfg.network} accepts no USD stablecoins.`);
    const head = ['COIN', 'ADDRESS', ...(wallet ? ['BALANCE'] : [])];
    const body = rows.map((r) => [r.symbol, r.address, ...('balance' in r && r.balance !== undefined ? [formatAmount(r.balance, r)] : [])]);
    console.log(table([head, ...body]));
    if (wallet && bnb !== null) console.log(`\n${wallet} also holds ${formatEther(bnb)} BNB (for gas).`);
    console.log(`\nUS-dollar events take any of ${coinList(coins)}${d.mockStablecoins ? ' (mock coins on this network)' : ''}: $5 is 5 units of the coin you pick.`);
    console.log('Book with: zylo book <eventId> --pay-with <COIN>');
  });

// ------------------------------------------------------------------------------------ tickets
program
  .command('tickets')
  .description("A wallet's tickets with status and what it can do now")
  .option('--address <address>', 'wallet (default: the signed-in Agentic Wallet)')
  .option('--active', 'only active (unused) tickets')
  .option('--json', 'machine-readable output')
  .action(async (o: { address?: string; active?: boolean; json?: boolean }) => {
    const { client, t, cfg } = bookingContext();
    const wallet = await resolveAddress(o.address, cfg);
    const tickets = await listTickets(client, t.booking, wallet, { onlyActive: !!o.active });
    if (o.json) return printJson({ wallet, tickets: tickets.map((x) => ({ ...x, eventName: clean(x.eventName, 96) })) });
    printTickets(wallet, tickets);
  });

/** The `zylo tickets` table (also printed by `zylo ask "my tickets"`). */
export function printTickets(wallet: Address, tickets: readonly TicketWithEvent[]): void {
  if (!tickets.length) return console.log(`No tickets for ${wallet}.`);
  const rows = [['TICKET', 'EVENT', 'STATUS', 'PAID', 'STARTS', 'YOU CAN']];
  for (const x of tickets) {
    const can = [x.status === 'Active' && x.holder === wallet ? 'check in' : '', x.canReturn ? `return until ${fmtTime(x.returnsCloseAt)}` : '', x.canClaimRefund ? 'claim refund' : '']
      .filter(Boolean)
      .join(', ');
    rows.push([`#${x.ticketId}`, `#${x.eventId} ${clean(x.eventName, 32)}`, x.status, x.price === 0n ? 'free' : formatAmount(x.price, x.paidToken), fmtTime(x.startsAt), can || '—']);
  }
  console.log(table(rows));
}

program
  .command('ticket <ticketId>')
  .description('One ticket: event, status, holder, live presentation')
  .action(async (id: string) => {
    const { client, t } = bookingContext();
    printJson(await getTicket(client, t.booking, parseId(id, 'ticketId')));
  });

// ------------------------------------------------------------------------------------ return
writeOptions(program.command('return <ticketId>').description('Return an unused ticket for the published refund; the seat goes to the waitlist')).action(
  async (id: string, o: { from?: string; prepareOnly?: boolean; json?: boolean }) => {
    const ctx = bookingContext();
    await runWrite(ctx, o, async () => {
      const ticket = await getTicket(ctx.client, ctx.t.booking, parseId(id, 'ticketId'));
      const e = await getEvent(ctx.client, ctx.t.booking, ticket.eventId);
      const refund = formatPayment(e.refundOnReturn, ticket.paidToken);
      return {
        call: prepareReturn(ctx.t, ticket.ticketId, { refund, eventName: e.name }),
        details: [`Ticket #${ticket.ticketId} for event #${e.eventId} "${clean(e.name, 96)}" (${ticket.status})`, `Refund ${refund} (return fee ${(e.returnFeeBps / 100).toFixed(2)}%)`],
        risks: [
          'Returning is final: the ticket is burned and you lose your seat.',
          e.waitlistLength > 0 ? `The seat is offered to the next of ${e.waitlistLength} waitlisted wallet(s).` : 'With an empty waitlist the seat is released to everyone.',
          'If the event sells out you may not be able to book again.',
        ],
        token: [ticket.paidToken, e.token],
      };
    });
  },
);

writeOptions(program.command('refund <ticketId>').description('Claim the full refund of an active ticket of a canceled event')).action(
  async (id: string, o: { from?: string; prepareOnly?: boolean; json?: boolean }) => {
    const ctx = bookingContext();
    await runWrite(ctx, o, async () => {
      const ticket = await getTicket(ctx.client, ctx.t.booking, parseId(id, 'ticketId'));
      const e = await getEvent(ctx.client, ctx.t.booking, ticket.eventId);
      return {
        call: prepareClaimRefund(ctx.t, ticket.ticketId),
        details: [
          `Ticket #${ticket.ticketId}, event #${e.eventId} "${clean(e.name, 96)}" (${e.canceled ? 'canceled' : 'NOT canceled'})`,
          `Refund ${e.price === 0n ? 'nothing (free ticket)' : formatPayment(e.price, ticket.paidToken)}`,
        ],
        token: [ticket.paidToken, e.token],
      };
    });
  },
);

// ----------------------------------------------------------------------------------- waitlist
const waitlist = program.command('waitlist').description('Waitlist for sold-out events: join, status, decline an offer, expire a lapsed offer');

writeOptions(waitlist.command('join <eventId>').description('Queue for the next returned seat (no payment now; book within the offer window)')).action(
  async (id: string, o: { from?: string; prepareOnly?: boolean; json?: boolean }) => {
    const ctx = bookingContext();
    await runWrite(ctx, o, async () => {
      const e = await getEvent(ctx.client, ctx.t.booking, parseId(id, 'eventId'));
      return {
        call: prepareJoinWaitlist(ctx.t, e.eventId, e.name),
        details: [`Event #${e.eventId} "${clean(e.name, 96)}": ${e.available} seat(s) free, ${e.waitlistLength} already waiting`],
        risks: [
          `When a seat comes back you get ${Math.round(e.offerWindow / 60)} minutes to claim it with \`zylo book ${e.eventId}\` at ${e.priceFormatted}; then it moves on.`,
          'Joining is free (gas only) and public on-chain.',
        ],
        after: () => [`Check: zylo waitlist status ${e.eventId}`],
      };
    });
  },
);

waitlist
  .command('status <eventId>')
  .description('Your place in the queue or your live offer')
  .option('--address <address>', 'wallet (default: the signed-in Agentic Wallet)')
  .option('--json', 'machine-readable output')
  .action(async (id: string, o: { address?: string; json?: boolean }) => {
    const { client, t, cfg, d } = bookingContext();
    const wallet = await resolveAddress(o.address, cfg);
    // A queued wallet can silently drop to None (skipped when its turn came): look up whether it
    // ever joined so we can say "no longer on the waitlist" instead of "not on it".
    const w = await getWaitlistStatus(client, t.booking, parseId(id, 'eventId'), wallet, { fromBlock: BigInt(d.deployedAtBlock) });
    if (o.json) return printJson(w);
    if (w.state === 'None') {
      return console.log(
        w.everJoined
          ? `${wallet} is no longer on the waitlist of event #${w.eventId} (${w.waitlistLength} waiting). ${w.summary.replace(/^No longer on the waitlist /, '')}`
          : `${wallet} is not on the waitlist of event #${w.eventId} (${w.waitlistLength} waiting).` +
              (w.everJoined === null ? ' If you had joined: queued wallets that can no longer claim a seat (no Agent ID, or already at the cap) are removed when their turn comes.' : ''),
      );
    }
    if (w.state === 'Queued') return console.log(`Queued for event #${w.eventId}: position ${w.position} of ${w.waitlistLength}.`);
    console.log(
      w.offerLive
        ? `Seat offered! Claim it before ${fmtTime(w.offerExpiry)} with: zylo book ${w.eventId} --qty 1`
        : `Your offer expired at ${fmtTime(w.offerExpiry)}; anyone can now pass it on (zylo waitlist expire ${w.eventId} ${wallet}).`,
    );
  });

writeOptions(waitlist.command('decline <eventId>').description('Turn down your live offer so the seat moves on immediately')).action(
  async (id: string, o: { from?: string; prepareOnly?: boolean; json?: boolean }) => {
    const ctx = bookingContext();
    await runWrite(ctx, o, () => ({ call: prepareDeclineOffer(ctx.t, parseId(id, 'eventId')), risks: ['You lose the reserved seat; rejoining puts you at the back of the queue.'] }));
  },
);

writeOptions(waitlist.command('expire <eventId> <wallet>').description("Move someone's expired offer on to the next waitlisted wallet (anyone may)")).action(
  async (id: string, wallet: string, o: { from?: string; prepareOnly?: boolean; json?: boolean }) => {
    const ctx = bookingContext();
    await runWrite(ctx, o, () => ({ call: prepareExpireOffer(ctx.t, parseId(id, 'eventId'), getAddress(wallet)) }));
  },
);
