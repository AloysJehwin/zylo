/** Organizer and registry-admin commands. */
import { getAddress, isAddress, isHex, parseUnits } from 'viem';
import {
  ANY_USD,
  attestationRef,
  BNB_TOKEN,
  chainNow,
  coinList,
  computeSettlesAt,
  detailsDataURI,
  formatAmount,
  getEvent,
  getOrganizerStatus,
  getUsdStablecoins,
  getWithdrawable,
  getWithdrawableByToken,
  listEvents,
  NATIVE_TOKEN,
  parseUsd,
  pickPaymentToken,
  prepareApproveOrganizer,
  prepareCancel,
  prepareCreateEvent,
  prepareGrantScanner,
  preparePause,
  prepareRevokeScanner,
  prepareWithdraw,
  resolveTokenInfo,
  settlementPolicy,
  USD_PRICE,
  validateEventParams,
  type EventParamsInput,
  type TokenInfo,
  type WithdrawableByToken,
} from '@zylo/sdk';
import { bookingContext, clean, fmtRelative, fmtTime, parseId, parseIntOption, printJson, program, resolveAddress, table } from './context.ts';
import { runWrite, writeOptions } from './write.ts';

/** "now", "+30d" / "+2h" / "+90m" / "+45s" (relative to chain time), unix seconds, or an ISO date. */
export function parseTime(value: string, now: number): number {
  const v = value.trim();
  if (v === 'now') return now;
  const rel = /^\+(\d+)([smhd])$/.exec(v);
  if (rel) return now + Number(rel[1]) * { s: 1, m: 60, h: 3600, d: 86_400 }[rel[2] as 's' | 'm' | 'h' | 'd'];
  if (/^\d{9,11}$/.test(v)) return Number(v);
  const ms = Date.parse(v);
  if (Number.isNaN(ms)) throw new Error(`Cannot parse time "${value}" (use now, +30d, unix seconds or an ISO date)`);
  return Math.floor(ms / 1000);
}

const organizer = program.command('organizer').description('Approved organizers: create events, manage scanners, pause, cancel, withdraw');

organizer
  .command('status [address]')
  .description('Is this wallet an approved organizer in the OperatorRegistry?')
  .option('--json', 'machine-readable output')
  .action(async (address: string | undefined, o: { json?: boolean }) => {
    const { client, t, cfg } = bookingContext();
    const st = await getOrganizerStatus(client, t.operatorRegistry, await resolveAddress(address, cfg, '[address]'));
    if (o.json) return printJson(st);
    console.log(
      st.active
        ? `✔ ${st.address} is an approved organizer since ${fmtTime(st.approvedAt)} (attestation ${st.attestationRef})`
        : `✖ ${st.address} is not an approved organizer${st.approvedAt ? ` (revoked; approved ${fmtTime(st.approvedAt)})` : ''}. Ask the registry owner: zylo admin approve-organizer ${st.address} --ref <text>`,
    );
  });

writeOptions(
  organizer
    .command('create-event')
    .description('Create an event with an immutable policy (pre-flight → baw preview → "yes" → execute)')
    .requiredOption('--name <name>', 'public event name (max 96 bytes)')
    .option('--venue <text>', 'venue, stored in the details JSON')
    .option('--description <text>', 'description, stored in the details JSON')
    .option('--details-json <json>', 'full details JSON (overrides --venue/--description); stored as a data: URI with its keccak256 hash')
    .option('--details-uri <uri>', 'external details URI (https:// or ipfs://) instead of an on-chain data: URI')
    .option('--details-hash <bytes32>', 'keccak256 of the external details JSON (with --details-uri)')
    .option('--price <amount>', 'price per ticket: BNB, US dollars with --currency usd (e.g. 5 or 5.50), or --token units; 0 = free', '0')
    .option('--currency <usd|bnb|address>', 'usd: priced in US dollars, guests pay with any accepted USD stablecoin; bnb (default); or an allow-listed ERC-20 address')
    .option('--token <address>', 'allow-listed ERC-20 payment token instead of BNB (same as --currency <address>)')
    .option('--capacity <n>', 'total seats', '100')
    .option('--cap <n>', 'max tickets one Agent ID wallet may hold', '2')
    .option('--return-fee-bps <n>', 'fee kept from voluntary-return refunds, in basis points (max 2000 = 20%)', '0')
    .option('--sales-start <time>', 'now | +2h | unix | ISO', 'now')
    .option('--starts-at <time>', 'event start (proceeds unlock then)', '+30d')
    .option('--sales-end <time>', 'default: 1 hour before the start')
    .option('--return-deadline <time>', 'last moment for voluntary returns (default: sales end)')
    .option('--offer-window <seconds>', 'time a waitlisted wallet has to claim a returned seat (0 = 30 min default, 300-604800)', '0'),
  'organizer wallet (default: the signed-in Agentic Wallet)',
).action(
  async (o: {
    name: string;
    venue?: string;
    description?: string;
    detailsJson?: string;
    detailsUri?: string;
    detailsHash?: string;
    price: string;
    currency?: string;
    token?: string;
    capacity: string;
    cap: string;
    returnFeeBps: string;
    salesStart: string;
    startsAt: string;
    salesEnd?: string;
    returnDeadline?: string;
    offerWindow: string;
    from?: string;
    prepareOnly?: boolean;
    json?: boolean;
  }) => {
    const ctx = bookingContext();
    await runWrite(ctx, o, async (from) => {
      const now = await chainNow(ctx.client);
      const currency = (o.currency ?? o.token ?? 'bnb').trim();
      if (o.currency && o.token && o.currency.toLowerCase() !== o.token.toLowerCase()) throw new Error('Use either --currency or --token, not both.');
      const usd = currency.toLowerCase() === 'usd';
      let token: TokenInfo;
      let coins: TokenInfo[] = [];
      if (usd) {
        token = USD_PRICE;
        coins = await getUsdStablecoins(ctx.client, ctx.t.booking);
        if (!coins.length) throw new Error(`ZyloBooking ${ctx.t.booking} accepts no USD stablecoins: US-dollar events are not possible on this deployment. Nothing was prepared.`);
      } else if (currency.toLowerCase() === 'bnb') {
        token = BNB_TOKEN;
      } else if (isAddress(currency, { strict: false })) {
        token = await resolveTokenInfo(ctx.client, ctx.t.booking, getAddress(currency));
      } else {
        throw new Error(`--currency must be usd, bnb or an ERC-20 address, got "${clean(currency, 42)}"`);
      }
      let detailsURI: string;
      let detailsHash: `0x${string}` | undefined;
      if (o.detailsUri) {
        detailsURI = o.detailsUri;
        if (o.detailsHash && !(isHex(o.detailsHash) && o.detailsHash.length === 66)) throw new Error('--details-hash must be a bytes32 hex');
        detailsHash = o.detailsHash as `0x${string}` | undefined;
      } else {
        const json = o.detailsJson ?? JSON.stringify({ ...(o.venue ? { venue: o.venue } : {}), ...(o.description ? { description: o.description } : {}) });
        ({ uri: detailsURI, hash: detailsHash } = detailsDataURI(json));
      }
      const startsAt = parseTime(o.startsAt, now);
      const salesEnd = o.salesEnd ? parseTime(o.salesEnd, now) : startsAt - 3600;
      const params: EventParamsInput = {
        name: o.name,
        detailsURI,
        ...(detailsHash ? { detailsHash } : {}),
        paymentToken: usd ? ANY_USD : token.native ? NATIVE_TOKEN : token.address,
        price: usd ? parseUsd(o.price) : parseUnits(o.price, token.decimals),
        capacity: parseIntOption(o.capacity, '--capacity', 1, 0xffffffff),
        perWalletCap: parseIntOption(o.cap, '--cap', 1, 0xffff),
        returnFeeBps: parseIntOption(o.returnFeeBps, '--return-fee-bps', 0, 2000),
        salesStart: parseTime(o.salesStart, now),
        salesEnd,
        returnDeadline: o.returnDeadline ? parseTime(o.returnDeadline, now) : salesEnd,
        startsAt,
        offerWindow: parseIntOption(o.offerWindow, '--offer-window', 0, 604_800),
      };
      const problems = validateEventParams(params, now);
      if (problems.length) throw new Error(`Invalid event policy — nothing sent:\n  - ${problems.join('\n  - ')}`);
      const status = await getOrganizerStatus(ctx.client, ctx.t.operatorRegistry, from);
      return {
        call: prepareCreateEvent(ctx.t, params, token),
        details: [
          `Organizer ${from} (${status.active ? 'approved' : 'NOT approved'})`,
          ...(usd ? [`Priced in US dollars: guests pay with ${coinList(coins)}; ${formatAmount(params.price, USD_PRICE)} is ${formatAmount(params.price, USD_PRICE).slice(1)} units of the coin each guest picks`] : []),
          `Sales ${fmtTime(params.salesStart)} → ${fmtTime(params.salesEnd)} · returns until ${fmtTime(Math.min(params.returnDeadline, startsAt - 1))} · settles ${fmtTime(computeSettlesAt(params))} · starts ${fmtTime(startsAt)}`,
          `Policy: ${settlementPolicy({ ...params, returnFeeBps: params.returnFeeBps ?? 0, token }, fmtTime).text}`,
          `Details ${clean(detailsURI, 160)}`,
        ],
        risks: [
          'The policy (price, capacity, cap, return fee, dates) is immutable once created.',
          `Proceeds stay in escrow until settlement (${fmtTime(computeSettlesAt(params))}: returns closed and at most 24 h before the start); a cancellation before then refunds every active ticket in full.`,
          'The name and details are public on-chain. Do not include personal data.',
          ...(params.perWalletCap > params.capacity ? [`The per-wallet cap (${params.perWalletCap}) exceeds capacity (${params.capacity}): one wallet could book the whole event.`] : []),
          ...(usd
            ? [
                `Proceeds arrive in each coin guests paid with (${coinList(coins, 'and/or')}); withdraw them all at once or one coin at a time (organizer withdraw --token).`,
                'No swaps and no price oracle: every accepted coin counts as $1 per unit.',
              ]
            : []),
        ],
        token: [token, ...coins],
        extra: { params, ...(usd ? { acceptedCoins: coins } : {}) },
        after: (rc) => {
          const created = rc.events.find((e) => e.eventName === 'EventCreated');
          return created ? [`Event id ${created.args.eventId}. Next: zylo organizer grant-scanner ${created.args.eventId} <scanner wallet>`] : [];
        },
      };
    });
  },
);

organizer
  .command('events')
  .description("An organizer's events with sales, escrow and what is withdrawable now")
  .option('--address <address>', 'organizer wallet (default: the signed-in Agentic Wallet)')
  .option('--json', 'machine-readable output')
  .action(async (o: { address?: string; json?: boolean }) => {
    const { client, t, cfg } = bookingContext();
    const who = await resolveAddress(o.address, cfg);
    const events = await listEvents(client, t.booking, { organizer: who, limit: 200 });
    const withdrawable = await Promise.all(events.map((e) => getWithdrawable(client, t.booking, e.eventId)));
    if (o.json) {
      return printJson({ organizer: who, events: events.map((e, i) => ({ eventId: e.eventId, name: clean(e.name, 96), saleState: e.saleState, held: e.held, capacity: e.capacity, redeemed: e.redeemed, returned: e.returned, escrow: e.escrow, withdrawn: e.withdrawn, withdrawable: withdrawable[i], startsAt: e.startsAt, settlesAt: e.settlesAt, policy: settlementPolicy(e).text })) });
    }
    if (!events.length) return console.log(`No events by ${who}.`);
    const rows = [['ID', 'NAME', 'STATE', 'SOLD', 'IN', 'ESCROW', 'WITHDRAWABLE', 'SETTLES', 'STARTS']];
    events.forEach((e, i) =>
      rows.push([String(e.eventId), clean(e.name, 32), e.saleState, `${e.held}/${e.capacity}`, String(e.redeemed), formatAmount(e.escrow, e.token), formatAmount(withdrawable[i] ?? 0n, e.token), fmtTime(e.settlesAt), fmtTime(e.startsAt)]),
    );
    console.log(table(rows));
  });

function scopeArg(v: string): bigint | null {
  return v === 'all' || v === 'any' ? null : parseId(v, 'eventId');
}

writeOptions(
  organizer.command('grant-scanner <eventId> <scanner>').description('Let a venue wallet redeem tickets for one event (or "all" your events)'),
  'organizer wallet (default: the signed-in Agentic Wallet)',
).action(async (id: string, scannerAddr: string, o: { from?: string; prepareOnly?: boolean; json?: boolean }) => {
  const ctx = bookingContext();
  await runWrite(ctx, o, () => ({
    call: prepareGrantScanner(ctx.t, scopeArg(id), getAddress(scannerAddr)),
    risks: ['A scanner can mark tickets as used (admit people); it cannot move funds. Revoke with organizer revoke-scanner.'],
  }));
});

writeOptions(
  organizer.command('revoke-scanner <eventId> <scanner>').description('Remove a scanner role (event id or "all")'),
  'organizer wallet (default: the signed-in Agentic Wallet)',
).action(async (id: string, scannerAddr: string, o: { from?: string; prepareOnly?: boolean; json?: boolean }) => {
  const ctx = bookingContext();
  await runWrite(ctx, o, () => ({ call: prepareRevokeScanner(ctx.t, scopeArg(id), getAddress(scannerAddr)) }));
});

writeOptions(
  organizer.command('pause <eventId>').description('Pause new bookings and waitlist joins (returns, refunds and check-in continue)').option('--resume', 'resume instead'),
  'organizer wallet (default: the signed-in Agentic Wallet)',
).action(async (id: string, o: { resume?: boolean; from?: string; prepareOnly?: boolean; json?: boolean }) => {
  const ctx = bookingContext();
  await runWrite(ctx, o, () => ({ call: preparePause(ctx.t, parseId(id, 'eventId'), !o.resume) }));
});

writeOptions(
  organizer.command('cancel <eventId>').description('Cancel an event permanently; every active ticket becomes fully refundable'),
  'organizer wallet (default: the signed-in Agentic Wallet)',
).action(async (id: string, o: { from?: string; prepareOnly?: boolean; json?: boolean }) => {
  const ctx = bookingContext();
  await runWrite(ctx, o, async () => {
    const e = await getEvent(ctx.client, ctx.t.booking, parseId(id, 'eventId'));
    return {
      call: prepareCancel(ctx.t, e.eventId),
      details: [`Event #${e.eventId} "${clean(e.name, 96)}": ${e.active} active ticket(s) will be refundable (${formatAmount(e.price * BigInt(e.active), e.token)})`],
      risks: ['Cancellation cannot be undone. Holders claim refunds with `zylo refund <ticketId>` (you may trigger them too).'],
      token: e.token,
    };
  });
});

writeOptions(
  organizer
    .command('withdraw <eventId>')
    .description('Withdraw settled proceeds in every coin, or one coin with --token (nothing before settlesAt: max(returns close + 1 s, start - 24 h))')
    .option('--token <coin>', 'withdraw only this coin (symbol or address), so a paused or blocking coin cannot hold up the others'),
  'organizer wallet (default: the signed-in Agentic Wallet)',
).action(async (id: string, o: { token?: string; from?: string; prepareOnly?: boolean; json?: boolean }) => {
  const ctx = bookingContext();
  await runWrite(ctx, o, async () => {
    const e = await getEvent(ctx.client, ctx.t.booking, parseId(id, 'eventId'));
    const [amount, perCoin] = await Promise.all([
      getWithdrawable(ctx.client, ctx.t.booking, e.eventId),
      // deployments from before stablecoin payments have no per-coin views
      getWithdrawableByToken(ctx.client, ctx.t.booking, e.eventId).catch((): WithdrawableByToken[] | null => null),
    ]);
    if (o.token && !perCoin) throw new Error('This deployment has no per-coin withdrawals (withdrawProceedsIn); withdraw without --token.');
    const coin = o.token && perCoin ? pickPaymentToken(perCoin.map((c) => c.token), o.token) : undefined;
    if (e.now < e.settlesAt && !o.prepareOnly) {
      throw new Error(
        `Event #${e.eventId} settles at ${fmtTime(e.settlesAt)} (${fmtRelative(e.settlesAt, e.now)}); nothing can be withdrawn before then — nothing sent.\n` +
          `  ${settlementPolicy(e, fmtTime).text}`,
      );
    }
    const coinLines = (perCoin ?? [])
      .filter((c) => perCoin?.length !== 1 || e.anyUsd)
      .map((c) => `  ${c.token.symbol}: withdrawable ${formatAmount(c.amount, c.token)} of ${formatAmount(c.escrow, c.token)} escrowed (${c.active} active ticket(s))${coin && coin.address === c.token.address ? '  ← this withdrawal' : ''}`);
    return {
      call: prepareWithdraw(ctx.t, e.eventId, coin),
      details: [
        `Event #${e.eventId} "${clean(e.name, 96)}": withdrawable now ${formatAmount(amount, e.token)} of ${formatAmount(e.escrow, e.token)} escrowed${coin ? `; this withdraws ${coin.symbol} only` : perCoin && perCoin.length > 1 ? ', in every coin it took' : ''}`,
        ...coinLines,
        `Settlement ${fmtTime(e.settlesAt)} (${e.now >= e.settlesAt ? 'reached' : fmtRelative(e.settlesAt, e.now)})`,
      ],
      risks: ['After any withdrawal the event can no longer be canceled.', `Policy: ${settlementPolicy(e, fmtTime).text}`],
      token: [...(perCoin ?? []).map((c) => c.token), e.token],
      extra: { perCoin },
    };
  });
});

// ------------------------------------------------------------------------------------ admin
const admin = program.command('admin').description('OperatorRegistry owner actions');

writeOptions(
  admin
    .command('approve-organizer <address>')
    .description('Approve an organizer (registry owner only). Only a hash of --ref goes on-chain.')
    .requiredOption('--ref <text>', 'reference to your off-chain approval evidence (hashed; never put documents or personal data here)'),
  'registry owner wallet (default: the signed-in Agentic Wallet)',
).action(async (address: string, o: { ref: string; from?: string; prepareOnly?: boolean; json?: boolean }) => {
  const ctx = bookingContext();
  await runWrite(ctx, o, () => ({
    call: prepareApproveOrganizer(ctx.t, getAddress(address), o.ref),
    details: [`Attestation reference ${attestationRef(o.ref)} = keccak256(--ref)`],
    risks: ['Approved organizers can create events that Agent ID holders pay for. Approval is not KYB; follow your disclosed process.'],
  }));
});
