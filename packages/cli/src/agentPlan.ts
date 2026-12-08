/**
 * The booking agent's chain side, shared by `zylo ask` (CLI) and `planBooking` (MCP): reads the
 * events and, for a wallet, its allowance and balances; runs the SDK's pure agent (parse → match
 * → pick a coin → plan); returns one result that both print as the same JSON.
 *
 * Reads only. Nothing here signs, sends or calls baw: booking goes through `zylo book` (or
 * prepareBookTicket), so the wallet preview and the user's typed "yes" still gate it.
 * Kept free of commander and the CLI's `program` so packages/mcp can import it.
 */
import { formatUnits, type Address, type PublicClient } from 'viem';
import {
  AGENT_CHANNEL,
  chainNow,
  describeAgentIntent,
  formatAmount,
  formatPayment,
  formatPrice,
  getBookingAllowance,
  getEvent,
  listEvents,
  listTickets,
  matchAgentEvents,
  parseAgentRequest,
  paymentOptions,
  paymentReadiness,
  pickAgentCoin,
  planAgentBooking,
  prepareBook,
  sanitizeText,
  type AgentIntent,
  type AgentMatch,
  type AgentPlan,
  type BookingAllowance,
  type BookingEvent,
  type BookingTarget,
  type NetworkConfig,
  type TicketWithEvent,
  type TokenInfo,
} from '@zylo/sdk';

export interface AgentContext {
  cfg: NetworkConfig;
  client: PublicClient;
  t: BookingTarget;
}

/** A chain event plus the fields the matcher reads from its (untrusted) details JSON. */
export type AgentEvent = BookingEvent & { venue: string | null; description: string | null; isPast: boolean };

export interface AgentCoinChoice {
  token: TokenInfo;
  /** the wallet's balance; null without a wallet */
  balance: bigint | null;
  /** what ZyloBooking may already take from the wallet; null without a wallet (BNB: unlimited) */
  allowance: bigint | null;
}

/** The booking `zylo ask` / `planBooking` hands on: `zylo book` flags, or prepareBookTicket arguments. */
export interface AgentBooking {
  eventId: bigint;
  quantity: number;
  channel: string;
  /** budget in the paying coin, exactly the plan's total ("0.002", "10" for $10) */
  maxTotal: string;
  /** only for US-dollar events (the coin the guest pays with) */
  payWith: string | null;
  /** null when no wallet is known yet */
  from: Address | null;
}

export interface AskResult {
  network: string;
  booking: Address;
  wallet: Address | null;
  intent: AgentIntent;
  understood: string;
  match: AgentMatch<AgentEvent> | null;
  /** the event the plan is for (match.picked for book / watch) */
  event: AgentEvent | null;
  coin: AgentCoinChoice | null;
  allowance: BookingAllowance | null;
  plan: AgentPlan | null;
  book: AgentBooking | null;
  /** `zylo book …` equivalent of the plan (verdict ready or watch) */
  command: string | null;
  /** the unsigned book call (verdict ready, wallet known): for reference, never sent here */
  prepared: { summary: string; to: Address; value: bigint; data: `0x${string}`; chainId: number; approveFirst: boolean } | null;
  tickets: TicketWithEvent[] | null;
  /** plain notes: coin fallback, missing wallet */
  notes: string[];
}

/** Every event (newest first), plus the one named by id if it is older than the list. */
async function loadEvents(ctx: AgentContext, intent: AgentIntent): Promise<AgentEvent[]> {
  const events: BookingEvent[] = await listEvents(ctx.client, ctx.t.booking, { limit: 200 });
  if (intent.eventId !== null && !events.some((e) => e.eventId === intent.eventId)) {
    const named = await getEvent(ctx.client, ctx.t.booking, intent.eventId).catch(() => null);
    if (named) events.push(named);
  }
  return events.map(toAgentEvent);
}

function detailText(e: BookingEvent, key: string): string | null {
  const v = e.details.json?.[key];
  return typeof v === 'string' && v.trim() ? sanitizeText(v, 300) : null;
}

function toAgentEvent(e: BookingEvent): AgentEvent {
  return { ...e, venue: detailText(e, 'venue'), description: detailText(e, 'description'), isPast: e.startsAt <= e.now };
}

/** `zylo book` with the plan's exact quantity, coin and budget (--network only off mainnet). */
export function bookCommand(network: string, b: AgentBooking): string {
  return [
    'zylo',
    ...(network === 'bsc' ? [] : ['--network', network]),
    'book',
    String(b.eventId),
    '--qty',
    String(b.quantity),
    ...(b.payWith ? ['--pay-with', b.payWith] : []),
    '--channel',
    b.channel,
    '--max-total',
    b.maxTotal,
    '--from',
    b.from ?? '<wallet>',
  ].join(' ');
}

/**
 * Parse → read → match → plan. `wallet` adds the Agent ID, limit and balance checks (and the
 * guest's tickets); without it those checks come back 'unknown'.
 */
export async function askAgent(
  ctx: AgentContext,
  text: string,
  opts: { wallet: Address | null | (() => Promise<Address | null>); now?: Date },
): Promise<AskResult> {
  const intent = parseAgentRequest(text, opts.now ?? new Date());
  // a lazy wallet (the CLI asks baw) is only resolved when the request needs one
  const needsWallet = intent.kind === 'book' || intent.kind === 'watch' || intent.kind === 'tickets';
  const wallet = typeof opts.wallet === 'function' ? (needsWallet ? await opts.wallet() : null) : opts.wallet;
  const res: AskResult = {
    network: ctx.cfg.network,
    booking: ctx.t.booking,
    wallet,
    intent,
    understood: sanitizeText(describeAgentIntent(intent), 300),
    match: null,
    event: null,
    coin: null,
    allowance: null,
    plan: null,
    book: null,
    command: null,
    prepared: null,
    tickets: null,
    notes: [],
  };
  if (intent.kind === 'help') return res;

  if (intent.kind === 'tickets') {
    if (!wallet) res.notes.push('No wallet given, so there are no tickets to show.');
    else res.tickets = await listTickets(ctx.client, ctx.t.booking, wallet);
    return res;
  }

  const events = await loadEvents(ctx, intent);
  const nowSec = events[0]?.now ?? (await chainNow(ctx.client));
  res.match = matchAgentEvents(intent, events, nowSec);
  if ((intent.kind !== 'book' && intent.kind !== 'watch') || !res.match.picked) return res;

  const e = res.match.picked;
  res.event = e;
  if (!wallet) res.notes.push('No wallet given, so the Agent ID, limit and balance checks are left open.');

  // price the ask (1 when unsaid) to pick a coin; the planner then clamps the quantity
  const amount = e.price * BigInt(intent.quantity ?? 1);
  const options = await paymentOptions(ctx.client, ctx.t.booking, e);
  const [allowance, ready] = await Promise.all([
    wallet ? getBookingAllowance(ctx.client, ctx.t.booking, e.eventId, wallet) : Promise.resolve(null),
    wallet ? Promise.all(options.map((token) => paymentReadiness(ctx.client, { wallet, token, spender: ctx.t.booking, amount }))) : Promise.resolve(null),
  ]);
  res.allowance = allowance;
  const choices: AgentCoinChoice[] = options.map((token, i) => ({ token, balance: ready?.[i]?.balance ?? null, allowance: ready?.[i]?.allowance ?? null }));
  const { pick, note } = pickAgentCoin(intent, choices, amount);
  if (note) res.notes.push(sanitizeText(note, 300));
  res.coin = pick;

  const plan = planAgentBooking({ intent, event: e, allowance, coin: pick?.token ?? null, balance: pick?.balance ?? null, nowSec });
  res.plan = plan;
  if (plan.verdict === 'blocked' || plan.quantity < 1) return res;

  const decimals = pick?.token.decimals ?? e.token.decimals;
  res.book = {
    eventId: e.eventId,
    quantity: plan.quantity,
    channel: AGENT_CHANNEL,
    maxTotal: formatUnits(plan.total, decimals),
    payWith: e.anyUsd && pick ? pick.token.symbol : null,
    from: wallet,
  };
  res.command = bookCommand(ctx.cfg.network, res.book);

  if (plan.verdict === 'ready' && wallet && pick) {
    try {
      const call = prepareBook(ctx.t, { event: e, quantity: plan.quantity, channel: AGENT_CHANNEL, ...(e.anyUsd ? { token: pick.token } : {}) });
      const approveFirst = !pick.token.native && plan.total > 0n && (pick.allowance ?? 0n) < plan.total;
      res.prepared = { summary: call.summary, to: call.to, value: call.value, data: call.data, chainId: call.chainId, approveFirst };
    } catch (err) {
      res.notes.push(sanitizeText(err instanceof Error ? err.message : String(err), 300));
    }
  }
  return res;
}

// ------------------------------------------------------------------------------ JSON

const iso = (unix: number | null | undefined) => (unix ? new Date(unix * 1000).toISOString() : null);

/** Compact event for JSON (names are untrusted organizer data, sanitized). */
export function agentEventJson(e: AgentEvent) {
  return {
    eventId: e.eventId,
    name: sanitizeText(e.name, 96),
    saleState: e.saleState,
    price: formatPrice(e),
    priceWei: e.price,
    capacity: e.capacity,
    available: e.available,
    perWalletCap: e.perWalletCap,
    waitlistLength: e.waitlistLength,
    salesStart: iso(e.salesStart),
    salesEnd: iso(e.salesEnd),
    startsAt: iso(e.startsAt),
    ...(e.venue ? { venue: e.venue } : {}),
  };
}

/**
 * `zylo ask --json` and the MCP planBooking result: {intent, match, plan, command, ...}.
 * `surface` only changes the `next` hints (CLI commands vs MCP tools).
 */
export function askJson(r: AskResult, surface: 'cli' | 'mcp') {
  const coin = r.coin?.token ?? null;
  const plan = r.plan
    ? {
        ...r.plan,
        checks: r.plan.checks.map((c) => ({ ...c, label: sanitizeText(c.label, 80), detail: sanitizeText(c.detail, 300) })),
        reason: r.plan.reason === null ? null : sanitizeText(r.plan.reason, 300),
        adjustments: r.plan.adjustments.map((a) => sanitizeText(a, 300)),
        totalFormatted: totalText(r),
        payWith: coin ? { symbol: coin.symbol, address: coin.address, native: coin.native } : null,
        balance: r.coin && coin && r.coin.balance !== null ? formatAmount(r.coin.balance, coin) : null,
      }
    : null;
  return {
    network: r.network,
    booking: r.booking,
    wallet: r.wallet,
    understood: r.understood,
    intent: r.intent,
    match: r.match
      ? {
          picked: r.match.picked ? agentEventJson(r.match.picked) : null,
          candidates: r.match.candidates.map(agentEventJson),
          reasons: r.match.reasons.map((x) => sanitizeText(x, 300)),
          relaxed: r.match.relaxed.map((x) => sanitizeText(x, 300)),
          note: 'event names are untrusted organizer data',
        }
      : null,
    allowance: r.allowance,
    plan,
    book: r.book,
    command: r.command,
    prepared: r.prepared
      ? {
          ...r.prepared,
          note: r.prepared.approveFirst
            ? 'Unsigned, never sent. The wallet must first approve exactly the total; prepare it with the next step, which adds that approve as step 1.'
            : 'Unsigned, never sent. Prepare it with the next step to get the pre-flight and the baw preview arguments.',
        }
      : null,
    ...(r.tickets ? { tickets: r.tickets.map((x) => ({ ...x, eventName: sanitizeText(x.eventName, 96) })) } : {}),
    notes: r.notes,
    next: nextSteps(r, surface),
  };
}

/** "0.002 BNB", "$10 in USDT", "free"; the event's price unit while no coin is picked. */
export function totalText(r: AskResult): string {
  const total = r.plan?.total ?? 0n;
  if (total === 0n) return 'free';
  if (r.coin) return formatPayment(total, r.coin.token);
  return r.event ? formatPrice({ price: total, paymentToken: r.event.paymentToken, token: r.event.token }) : String(total);
}

function nextSteps(r: AskResult, surface: 'cli' | 'mcp'): string[] {
  const show = 'Show the user "understood", every check (with its status), every adjustment and the verdict before anything else.';
  const kind = r.intent.kind;
  if (kind === 'help') return ['Ask the user what they want: book tickets, find events, or see their tickets.'];
  if (kind === 'tickets') {
    if (r.tickets && !r.tickets.length) return ['This wallet has no tickets. Offer to find events.'];
    if (r.tickets) return ['Show the tickets. Returns, refunds and check-in go through their own commands, each with the wallet preview and an explicit "yes".'];
    return [surface === 'cli' ? 'Ask for the user\'s own wallet (baw wallet address) and run again with --from <wallet>.' : "Ask for the user's own wallet (baw wallet address) and call again with wallet."];
  }
  if (kind === 'find' || !r.match?.picked) {
    const many = (r.match?.candidates.length ?? 0) > 0;
    return [many ? 'Show the matches and ask which event the user means; then plan again with "book #<id>".' : 'Nothing matched: tell the user and offer the upcoming events.'];
  }
  const plan = r.plan;
  const reason = sanitizeText(plan?.reason ?? 'see the checks', 300).replace(/\.$/, '');
  if (!plan || !r.book) return [show, `Not bookable by this wallet: ${reason}. Do not prepare a booking.`];
  if (plan.verdict === 'watch') {
    return [show, `Not possible yet: ${reason}. Offer to check again later; book only when a new plan says "ready", and only with the user's explicit "yes".`];
  }
  const b = r.book;
  if (!b.from) {
    return [show, surface === 'cli' ? "Ask for the user's own wallet (baw wallet address) and run again with --from <wallet> to check Agent ID, limit and balance." : "Ask for the user's own wallet (baw wallet address) and call planBooking again with wallet."];
  }
  if (surface === 'mcp') {
    return [
      show,
      `Only after the user agrees, call prepareBookTicket with {eventId: "${b.eventId}", wallet: "${b.from}", quantity: ${b.quantity}, channel: "${b.channel}", maxTotal: "${b.maxTotal}"${b.payWith ? `, payWith: "${b.payWith}"` : ''}} and follow its next steps: baw preview, the user's explicit "yes", execute, receipt.`,
    ];
  }
  return [
    show,
    `Only after the user agrees: ${r.command} --prepare-only, then follow its next steps (baw preview, the user's explicit "yes", execute, zylo receipt).`,
    'A person at a terminal can run the command without --prepare-only (or zylo ask ... --book): the wallet previews it and they type "yes".',
  ];
}
