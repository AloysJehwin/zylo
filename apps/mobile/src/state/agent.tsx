/**
 * The in-app booking agent. It runs on this phone: no server, no model. The SDK's language layer
 * reads the request, the app reads the events and the wallet from the chain, and the SDK's
 * planner checks the booking against everything the contract enforces. The only write it can lead
 * to is the usual handoff: the guest approves the exact transaction in their own wallet.
 *
 * Standing orders ("watch and book when seats open") are re-planned on new blocks while the app
 * is open. When one becomes bookable the agent says so; it never sends anything by itself.
 */
import { router } from 'expo-router';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo } from 'react-native';
import type { Address } from 'viem';
import {
  AGENT_CHANNEL,
  describeAgentIntent,
  failsOnlyForAllowance,
  matchAgentEvents,
  parseAgentRequest,
  pickAgentCoin,
  planAgentBooking,
  simulateCall,
  type AgentCheckStatus,
  type AgentIntent,
  type AgentMatch,
  type AgentPlan,
  type BookingAllowance,
  type TicketWithEvent,
  type TokenInfo,
} from '@zylo/sdk/browser';
import { bookAction, bookSteps } from '../chain/actions';
import { publicClient } from '../chain/client';
import { loadAllowance, loadCoinBalances, loadEvent, loadEvents, loadNativeBalance, loadPaymentOptions, loadTickets, type EventView } from '../chain/reads';
import { deployment, network, unavailableCopy } from '../config/network';
import { friendlyError } from '../lib/errors';
import { plural, sameAddress } from '../lib/format';
import { haptic } from '../lib/haptics';
import { balanceText, money } from '../lib/money';
import { loadOrders, MAX_ORDERS, orderIntent, saveOrders, type StandingOrder } from './agentOrders';
import { useChain } from './chain';
import { useHandoff } from './handoff';
import { useSession } from './session';

// ------------------------------------------------------------------ types

/** running → a real read or check is in progress; the rest mirror the planner's check statuses. */
export type RowStatus = 'running' | AgentCheckStatus;

/** One line of the agent's visible trace. */
export interface TraceRow {
  key: string;
  label: string;
  detail: string;
  status: RowStatus;
}

/** A coin that can pay, with the wallet's balance of it (null: no wallet, or not read). */
export interface CoinOption {
  token: TokenInfo;
  balance: bigint | null;
}

/** Everything the planner needs, read once; the plan card re-plans from it as the guest adjusts. */
export interface PlanInputs {
  intent: AgentIntent;
  event: EventView;
  allowance: BookingAllowance | null;
  coins: CoinOption[];
  nowSec: number;
}

/** The booking call, simulated from the guest's wallet before the guest sees it. */
export interface Simulation {
  ok: boolean;
  /** passes once the exact-amount approve (step 1) is confirmed */
  needsApprove: boolean;
  message: string | null;
}

export type AgentResult =
  | { kind: 'help' }
  | { kind: 'link'; reason: string }
  | { kind: 'tickets'; tickets: TicketWithEvent[] }
  | { kind: 'find'; events: EventView[]; notes: string[]; intent: AgentIntent }
  | { kind: 'choose'; events: EventView[]; notes: string[]; intent: AgentIntent }
  | { kind: 'none'; notes: string[] }
  | { kind: 'plan'; inputs: PlanInputs; plan: AgentPlan; coin: TokenInfo | null; coinNote: string | null; simulation: Simulation | null }
  | { kind: 'booked'; eventId: bigint; eventName: string; ticketIds: bigint[] }
  | { kind: 'failed'; message: string };

/** What to run: a typed request, or a known event (picked from a list) with the intent behind it. */
export interface RunSpec {
  text: string;
  intent?: AgentIntent;
  eventId?: bigint;
}

export interface AgentTurn {
  id: string;
  /** what the guest asked (or picked); null for messages the agent starts */
  request: string | null;
  /** describeAgentIntent: "Book 2 tickets · “community call” · pay with BNB" */
  understood: string | null;
  rows: TraceRow[];
  running: boolean;
  result: AgentResult | null;
  /** how to run it again ("Try again") */
  spec: RunSpec | null;
}

export interface OrderCheck {
  checkedAt: number;
  event: EventView | null;
  plan: AgentPlan | null;
  coin: TokenInfo | null;
  error: string | null;
}

interface AgentApi {
  /** newest first */
  turns: AgentTurn[];
  ask(text: string): void;
  /** Plan a booking for an event the guest picked from a list. */
  planEvent(e: EventView, intent: AgentIntent): void;
  retry(turnId: string): void;
  clear(): void;
  /** Hand the booking to the guest's wallet (the only way a booking happens). */
  approve(e: EventView, quantity: number, coin: TokenInfo | null): void;
  orders: StandingOrder[];
  checks: Record<string, OrderCheck>;
  /** standing orders that can be booked right now */
  ready: StandingOrder[];
  watch(p: { event: EventView; quantity: number; coin: TokenInfo | null; intent: AgentIntent }): Promise<void>;
  stopWatching(id: string): void;
  watchingEvent(eventId: bigint): StandingOrder | undefined;
}

// ------------------------------------------------------------------ pure helpers

/** Pause between trace rows so a person can follow them (skipped with reduced motion). */
const STAGGER_MS = 120;
/** Standing orders re-plan at most this often (on new blocks). */
const ORDER_CHECK_MS = 10_000;
const MAX_TURNS = 30;

class StepFailed extends Error {}

/** The coins that can pay `e`, with the wallet's balance of each. BNB events read the native balance. */
export async function loadCoins(e: EventView, wallet: Address | null): Promise<CoinOption[]> {
  const booking = deployment?.booking;
  if (!e.anyUsd) {
    const token = e.token;
    if (!wallet || !booking) return [{ token, balance: null }];
    if (token.native) return [{ token, balance: await loadNativeBalance(wallet) }];
    const [b] = await loadCoinBalances(wallet, [token], booking);
    return [{ token, balance: b?.balance ?? null }];
  }
  const tokens = await loadPaymentOptions(e);
  if (!wallet || !booking) return tokens.map((token) => ({ token, balance: null }));
  const balances = await loadCoinBalances(wallet, tokens, booking);
  return tokens.map((token) => ({ token, balance: balances.find((b) => sameAddress(b.token.address, token.address))?.balance ?? null }));
}

/**
 * Plan with the guest's adjustments: `quantity` overrides the ask, `coinAddress` the agent's coin
 * pick (US-dollar events). Pure: no reads.
 */
export function planWith(inputs: PlanInputs, quantity: number | null, coinAddress: string | null): { plan: AgentPlan; coin: CoinOption | null; note: string | null } {
  const e = inputs.event;
  const intent: AgentIntent = { ...inputs.intent, quantity: quantity ?? inputs.intent.quantity };
  let coin: CoinOption | null = inputs.coins[0] ?? null;
  let note: string | null = null;
  if (e.anyUsd) {
    const chosen = coinAddress ? inputs.coins.find((c) => sameAddress(c.token.address, coinAddress)) : undefined;
    if (chosen) coin = chosen;
    else {
      const r = pickAgentCoin(intent, inputs.coins, e.price * BigInt(Math.max(1, intent.quantity ?? 1)));
      coin = r.pick;
      note = r.note;
    }
  }
  const plan = planAgentBooking({ intent, event: e, allowance: inputs.allowance, coin: coin?.token ?? null, balance: coin?.balance ?? null, nowSec: inputs.nowSec });
  return { plan, coin, note };
}

function seatsLine(e: EventView): string {
  if (e.canceled) return 'canceled';
  return e.available > 0 ? `${e.available} of ${e.capacity} seats left` : 'no seats left right now';
}

function walletLine(a: BookingAllowance, coins: CoinOption[], e: EventView): string {
  const parts = [a.isAgentIdHolder ? 'Agent ID found' : 'no Agent ID', `${a.held} of ${a.perWalletCap} tickets held`];
  if (!e.anyUsd) {
    const c = coins[0];
    if (c?.balance != null) parts.push(`${balanceText(c.balance, c.token)} in the wallet`);
  } else {
    const known = coins.filter((c) => c.balance != null);
    if (known.length > 0) parts.push(`balances of ${known.map((c) => c.token.symbol).join(', ')} read`);
  }
  return parts.join(' · ').replace(/^./, (c) => c.toUpperCase());
}

let seq = 0;
const newId = () => `${Date.now().toString(36)}-${(seq++).toString(36)}`;

// ------------------------------------------------------------------ provider

const Ctx = createContext<AgentApi | null>(null);

export function AgentProvider({ children }: { children: ReactNode }) {
  const session = useSession();
  const handoff = useHandoff();
  const { version } = useChain();
  const wallet = session.wallet;
  const [turns, setTurns] = useState<AgentTurn[]>([]);
  const [orders, setOrders] = useState<StandingOrder[]>([]);
  const [checks, setChecks] = useState<Record<string, OrderCheck>>({});

  // Runs read the latest session through refs: a run is a sequence that outlives a render.
  const ctx = useRef({ wallet, signedIn: session.signedIn });
  ctx.current = { wallet, signedIn: session.signedIn };
  const reduceMotion = useRef(false);

  useEffect(() => {
    let sub: { remove(): void } | undefined;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((v) => {
        reduceMotion.current = v;
      })
      .catch(() => undefined);
    try {
      sub = AccessibilityInfo.addEventListener('reduceMotionChanged', (v: boolean) => {
        reduceMotion.current = v;
      });
    } catch {
      /* not supported on this platform */
    }
    return () => sub?.remove();
  }, []);

  const pause = useCallback(() => (reduceMotion.current ? Promise.resolve() : new Promise<void>((r) => setTimeout(r, STAGGER_MS))), []);

  const patch = useCallback((id: string, f: (t: AgentTurn) => AgentTurn) => setTurns((ts) => ts.map((t) => (t.id === id ? f(t) : t))), []);

  // ---------------------------------------------------------------- one run
  const run = useCallback(
    async (id: string, spec: RunSpec) => {
      const row = (key: string, label: string, status: RowStatus, detail = '') =>
        patch(id, (t) => {
          const r: TraceRow = { key, label, status, detail };
          const i = t.rows.findIndex((x) => x.key === key);
          return { ...t, rows: i < 0 ? [...t.rows, r] : t.rows.map((x, j) => (j === i ? r : x)) };
        });
      const finish = (result: AgentResult) => patch(id, (t) => ({ ...t, running: false, result }));
      /** A real read, shown as a row: spinner while it runs, failed (with the reason) if it throws. */
      async function step<T>(key: string, label: string, work: () => Promise<T> | T): Promise<T> {
        row(key, label, 'running');
        try {
          return await work();
        } catch (err) {
          row(key, label, 'fail', friendlyError(err));
          throw new StepFailed(friendlyError(err));
        }
      }

      try {
        let intent: AgentIntent;
        try {
          intent = spec.intent ?? parseAgentRequest(spec.text, new Date());
          const understood = describeAgentIntent(intent);
          patch(id, (t) => ({ ...t, understood }));
        } catch (err) {
          return finish({ kind: 'failed', message: `I couldn’t read that request. ${friendlyError(err)}` });
        }
        if (intent.kind === 'help') return finish({ kind: 'help' });
        if (!deployment) return finish({ kind: 'failed', message: unavailableCopy().body });
        const w = ctx.current.wallet;

        // -------------------------------------------------------- my tickets
        if (intent.kind === 'tickets') {
          if (!w) return finish({ kind: 'link', reason: 'Link your phone to your wallet and I can read your tickets from the chain.' });
          const label = 'Reading your tickets from the chain';
          const tickets = await step('tickets', label, () => loadTickets(w));
          row('tickets', label, 'ok', `${plural(tickets.length, 'ticket')} on this wallet`);
          return finish({ kind: 'tickets', tickets });
        }

        // -------------------------------------------------------- which event
        let event: EventView;
        let nowSec: number;
        if (spec.eventId != null) {
          const label = 'Reading the event from the chain';
          const eventId = spec.eventId;
          event = await step('event', label, () => loadEvent(eventId));
          row('event', label, 'ok', `#${event.eventId} “${event.name}” · ${seatsLine(event)}`);
          nowSec = event.now;
        } else {
          const label = 'Reading events from the chain';
          const events = await step('events', label, loadEvents);
          row('events', label, 'ok', `${plural(events.length, 'event')} on ${network.label}`);
          nowSec = events[0]?.now ?? Math.floor(Date.now() / 1000);
          await pause();
          const mlabel = 'Matching your request';
          const m: AgentMatch<EventView> = await step('match', mlabel, () => matchAgentEvents(intent, events, nowSec));
          const notes = [...m.reasons, ...m.relaxed];
          if (intent.kind === 'find') {
            const n = m.candidates.length;
            row('match', mlabel, n > 0 ? 'ok' : 'warn', n > 0 ? `${plural(n, 'event')} fit${m.relaxed[0] ? ` · ${m.relaxed[0]}` : ''}` : 'Nothing fits');
            return finish(n > 0 ? { kind: 'find', events: m.candidates, notes, intent } : { kind: 'none', notes });
          }
          if (!m.picked) {
            const n = m.candidates.length;
            row('match', mlabel, 'warn', n > 0 ? `${plural(n, 'event')} could fit` : 'Nothing fits');
            return finish(n > 0 ? { kind: 'choose', events: m.candidates, notes, intent } : { kind: 'none', notes });
          }
          event = m.picked;
          row('match', mlabel, 'ok', [`“${event.name}”`, ...m.reasons].join(' · '));
        }

        // -------------------------------------------------------- the wallet
        await pause();
        let allowance: BookingAllowance | null = null;
        let coins: CoinOption[];
        const target = event;
        if (w) {
          const label = 'Reading your wallet';
          [allowance, coins] = await step('wallet', label, () => Promise.all([loadAllowance(target.eventId, w), loadCoins(target, w)]));
          row('wallet', label, 'ok', walletLine(allowance, coins, target));
        } else {
          coins = [{ token: target.token, balance: null }];
          if (target.anyUsd) {
            const label = 'Reading the accepted coins';
            coins = await step('coins', label, () => loadCoins(target, null));
            row('coins', label, 'ok', coins.map((c) => c.token.symbol).join(', '));
          }
          row('wallet', 'Your wallet', 'unknown', 'No wallet linked yet, so the checks that need it stay unknown');
        }

        // -------------------------------------------------------- the checks
        const inputs: PlanInputs = { intent, event, allowance, coins, nowSec };
        const planned = await step('plan', 'Checking the booking', () => planWith(inputs, null, null));
        patch(id, (t) => ({ ...t, rows: t.rows.filter((r) => r.key !== 'plan') }));
        for (const c of planned.plan.checks) {
          await pause();
          row(`check:${c.id}`, c.label, c.status, c.detail);
        }

        // -------------------------------------------------------- the simulation
        let simulation: Simulation | null = null;
        const coin = planned.coin?.token ?? null;
        if (planned.plan.verdict === 'ready' && w && ctx.current.signedIn && coin && planned.plan.quantity > 0) {
          await pause();
          const label = 'Simulating the booking from your wallet';
          row('sim', label, 'running');
          try {
            const book = bookAction(event, w, planned.plan.quantity, false, event.anyUsd ? coin : undefined, AGENT_CHANNEL);
            const res = await simulateCall(publicClient, book.call, w);
            const due = event.price * BigInt(planned.plan.quantity);
            if (res.ok) {
              simulation = { ok: true, needsApprove: false, message: null };
              row('sim', label, 'ok', 'The contract accepts it');
            } else if (failsOnlyForAllowance(res)) {
              simulation = { ok: true, needsApprove: true, message: null };
              row('sim', label, 'ok', `The contract accepts it once you allow exactly ${money(due, coin)}`);
            } else {
              const message = res.error?.message ?? 'The contract would reject this booking.';
              simulation = { ok: false, needsApprove: false, message };
              row('sim', label, 'fail', message);
            }
          } catch (err) {
            simulation = { ok: false, needsApprove: false, message: friendlyError(err) };
            row('sim', label, 'fail', friendlyError(err));
          }
        }
        return finish({ kind: 'plan', inputs, plan: planned.plan, coin, coinNote: planned.note, simulation });
      } catch (err) {
        return finish({ kind: 'failed', message: err instanceof StepFailed ? err.message : friendlyError(err) });
      }
    },
    [patch, pause],
  );

  const start = useCallback(
    (request: string | null, spec: RunSpec) => {
      const id = newId();
      setTurns((ts) => [{ id, request, understood: null, rows: [], running: true, result: null, spec }, ...ts].slice(0, MAX_TURNS));
      void run(id, spec);
    },
    [run],
  );

  const ask = useCallback((text: string) => {
    const t = text.trim();
    if (t) start(t, { text: t });
  }, [start]);

  const planEvent = useCallback(
    (e: EventView, intent: AgentIntent) => {
      // The event is chosen now: keep the ask (quantity, coin, price limit), drop the search filters.
      const kind = intent.kind === 'watch' ? 'watch' : 'book';
      const picked: AgentIntent = { ...intent, kind, eventId: e.eventId, free: false, cheapest: false, soonest: false, when: null, words: [] };
      start(e.name, { text: e.name, intent: picked, eventId: e.eventId });
    },
    [start],
  );

  const turnsRef = useRef<AgentTurn[]>([]);
  turnsRef.current = turns;

  const retry = useCallback(
    (turnId: string) => {
      const spec = turnsRef.current.find((x) => x.id === turnId)?.spec;
      if (!spec) return;
      setTurns((ts) => ts.map((x) => (x.id === turnId ? { ...x, rows: [], running: true, result: null, understood: null } : x)));
      void run(turnId, spec);
    },
    [run],
  );

  const clear = useCallback(() => setTurns((ts) => ts.filter((t) => t.running)), []);

  // ---------------------------------------------------------------- standing orders
  const ordersRef = useRef<StandingOrder[]>([]);
  ordersRef.current = orders;

  useEffect(() => {
    setOrders([]);
    setChecks({});
    if (!wallet) return;
    let live = true;
    void loadOrders(wallet)
      .then((o) => live && setOrders(o))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [wallet]);

  const persist = useCallback(
    (next: StandingOrder[]) => {
      setOrders(next);
      if (wallet) void saveOrders(wallet, next).catch(() => undefined);
    },
    [wallet],
  );

  const watch = useCallback(
    async ({ event, quantity, coin, intent }: { event: EventView; quantity: number; coin: TokenInfo | null; intent: AgentIntent }) => {
      if (!wallet) return;
      const order: StandingOrder = {
        id: newId(),
        eventId: String(event.eventId),
        eventName: event.name.slice(0, 80),
        quantity: Math.max(1, quantity),
        coin: coin?.symbol ?? intent.coin,
        maxPrice: intent.maxPrice,
        request: intent.text.slice(0, 120),
        createdAt: Date.now(),
      };
      const next = [order, ...ordersRef.current.filter((o) => o.eventId !== order.eventId)].slice(0, MAX_ORDERS);
      setOrders(next);
      await saveOrders(wallet, next).catch(() => undefined);
    },
    [wallet],
  );

  const stopWatching = useCallback((id: string) => persist(ordersRef.current.filter((o) => o.id !== id)), [persist]);

  const watchingEvent = useCallback((eventId: bigint) => orders.find((o) => o.eventId === String(eventId)), [orders]);

  // Re-plan every order on new blocks (at most every ORDER_CHECK_MS); say so once when one opens.
  const lastVerdict = useRef<Record<string, string>>({});
  const checking = useRef(false);
  const again = useRef(false);
  const lastCheck = useRef(0);
  const checkOrders = useCallback(
    async (force: boolean): Promise<void> => {
      const w = ctx.current.wallet;
      const list = ordersRef.current;
      if (!w || !deployment || list.length === 0) return;
      if (checking.current) {
        // An order was added or removed mid-check: check again right after.
        if (force) again.current = true;
        return;
      }
      if (!force && Date.now() - lastCheck.current < ORDER_CHECK_MS) return;
      checking.current = true;
      lastCheck.current = Date.now();
      try {
        const results = await Promise.all(
          list.map(async (o): Promise<[string, OrderCheck]> => {
            try {
              const e = await loadEvent(BigInt(o.eventId));
              const [allowance, coins] = await Promise.all([loadAllowance(e.eventId, w), loadCoins(e, w)]);
              const { plan, coin } = planWith({ intent: orderIntent(o), event: e, allowance, coins, nowSec: e.now }, o.quantity, null);
              return [o.id, { checkedAt: Date.now(), event: e, plan, coin: coin?.token ?? null, error: null }];
            } catch (err) {
              return [o.id, { checkedAt: Date.now(), event: null, plan: null, coin: null, error: friendlyError(err) }];
            }
          }),
        );
        if (ctx.current.wallet !== w) return;
        let opened = false;
        for (const [id, c] of results) {
          const v = c.plan?.verdict ?? (c.error ? 'error' : 'unknown');
          if (v === 'ready' && lastVerdict.current[id] !== 'ready') opened = true;
          lastVerdict.current[id] = v;
        }
        if (opened) haptic.success();
        setChecks((prev) => ({ ...prev, ...Object.fromEntries(results) }));
      } finally {
        checking.current = false;
      }
      if (again.current) {
        again.current = false;
        return checkOrders(true);
      }
    },
    [],
  );

  useEffect(() => {
    void checkOrders(true);
  }, [orders, wallet, checkOrders]);
  useEffect(() => {
    if (version > 0) void checkOrders(false);
  }, [version, checkOrders]);

  const ready = useMemo(() => orders.filter((o) => checks[o.id]?.plan?.verdict === 'ready'), [orders, checks]);

  // ---------------------------------------------------------------- approve (the handoff)
  const appendBooked = useCallback((e: EventView, ticketIds: bigint[]) => {
    setTurns((ts) => [{ id: newId(), request: null, understood: null, rows: [], running: false, result: { kind: 'booked' as const, eventId: e.eventId, eventName: e.name, ticketIds }, spec: null }, ...ts].slice(0, MAX_TURNS));
  }, []);

  const approve = useCallback(
    (e: EventView, quantity: number, coin: TokenInfo | null) => {
      const w = ctx.current.wallet;
      if (!w || quantity < 1 || (e.anyUsd && !coin)) return;
      handoff.open(bookSteps(e, w, quantity, false, e.anyUsd && coin ? coin : undefined, AGENT_CHANNEL), {
        onDone: (r) => {
          appendBooked(e, r.ticketIds ?? []);
          const left = ordersRef.current.filter((o) => o.eventId !== String(e.eventId));
          if (left.length !== ordersRef.current.length) persist(left);
        },
        doneAction: {
          label: 'Show ticket',
          onPress: (r) => {
            const first = r.ticketIds?.[0];
            router.push(first != null ? `/ticket/${first}` : '/tickets');
          },
        },
      });
    },
    [handoff, appendBooked, persist],
  );

  const value: AgentApi = { turns, ask, planEvent, retry, clear, approve, orders, checks, ready, watch, stopWatching, watchingEvent };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAgent(): AgentApi {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAgent outside AgentProvider');
  return v;
}
