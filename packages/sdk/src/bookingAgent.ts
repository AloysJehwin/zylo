/**
 * The booking agent's language layer: turns a guest's request ("book 2 seats for the community
 * call with BNB", "free events this weekend", "#4") into a structured intent, and finds the
 * event(s) it means among the events read from the chain.
 *
 * Pure and deterministic: no model, no server, no network, no clock unless passed in. Checking a
 * plan against the chain (Agent ID, per-wallet cap, seats, balance) and handing the booking to the
 * user's own wallet live in the apps. Nothing here signs or sends.
 */
import type { SaleState } from './booking.ts';

/** Bookings the agent prepares are labelled with this channel on-chain (attribution only). */
export const AGENT_CHANNEL = 'zylo-agent';

export type AgentIntentKind =
  /** book tickets for one event */
  | 'book'
  /** list / search events ("what's on this weekend", "free events") */
  | 'find'
  /** the guest's own tickets ("my tickets") */
  | 'tickets'
  /** book as soon as it becomes possible (sales open, a seat frees up) */
  | 'watch'
  /** greeting or "what can you do" */
  | 'help';

/** A time range in unix seconds, [from, to), with a short human label ("this weekend"). */
export interface AgentTimeWindow {
  from: number;
  to: number;
  label: string;
}

export interface AgentPriceLimit {
  amount: number;
  unit: 'USD' | 'BNB';
}

export interface AgentIntent {
  kind: AgentIntentKind;
  /** the request as typed, trimmed */
  text: string;
  /** tickets asked for; null when not said (the planner uses 1) */
  quantity: number | null;
  /** 'BNB' | 'USDT' | 'USDC' | 'USD1' | 'FDUSD' when the guest named a coin */
  coin: string | null;
  /** "free events", "something free" */
  free: boolean;
  /** "cheapest" */
  cheapest: boolean;
  /** "next event", "soonest", "earliest" */
  soonest: boolean;
  /** "under $5", "below 0.01 BNB" */
  maxPrice: AgentPriceLimit | null;
  /** "today", "tonight", "tomorrow", "this weekend", "this week", "next week", "on friday", "dec 11" */
  when: AgentTimeWindow | null;
  /** "#4", "event 4" */
  eventId: bigint | null;
  /** content words left for matching event names (lowercased, light-stemmed, no stop words) */
  words: string[];
}

/** The event fields the matcher reads (EventView / BookingEvent satisfy it). */
export interface AgentMatchable {
  eventId: bigint;
  name: string;
  venue?: string | null;
  description?: string | null;
  startsAt: number;
  price: bigint;
  anyUsd: boolean;
  token: { symbol: string; decimals: number; native: boolean; usd?: boolean };
  saleState: SaleState;
  isPast?: boolean;
}

export interface AgentMatch<E> {
  /** the one event the request clearly means (book / watch), else null */
  picked: E | null;
  /** ranked: the options when ambiguous, or the results of a find (at most 8) */
  candidates: E[];
  /** plain lines for the UI: 'Matched “community call” in the name', 'Only free events' */
  reasons: string[];
  /** filters dropped because nothing matched them: 'No events this weekend, so I looked at all upcoming ones' */
  relaxed: string[];
}

/** Parse a request. `now` sets "today" / "this weekend" (local time of the device); default: new Date(). */
export function parseAgentRequest(text: string, now: Date = new Date()): AgentIntent {
  void now;
  throw new Error(`parseAgentRequest not implemented yet: ${text}`);
}

/**
 * Find the event(s) an intent means. Past, canceled, ended and revoked events are skipped unless
 * the guest named the event by id. `nowSec` defaults to Date.now()/1000.
 */
export function matchAgentEvents<E extends AgentMatchable>(intent: AgentIntent, events: readonly E[], nowSec?: number): AgentMatch<E> {
  void intent;
  void events;
  void nowSec;
  throw new Error('matchAgentEvents not implemented yet');
}

/** One line restating what the agent understood: "Book 2 tickets · “community call” · pay with BNB". */
export function describeAgentIntent(intent: AgentIntent): string {
  void intent;
  throw new Error('describeAgentIntent not implemented yet');
}

// ------------------------------------------------------------------ planning (pure; reads are passed in)

/** A coin the agent may pay with (TokenInfo satisfies `token`). */
export interface AgentCoin {
  address: string;
  symbol: string;
  decimals: number;
  native: boolean;
  usd?: boolean;
}

export interface AgentCoinOption {
  token: AgentCoin;
  /** the wallet's balance of it; null when unknown */
  balance: bigint | null;
}

/**
 * Which coin pays a US-dollar event: the coin the guest named when the event accepts it, else the
 * first with enough balance, else the first. `note` explains a fallback ("USDC isn't accepted
 * here, so I picked USDT").
 */
export function pickAgentCoin<T extends AgentCoinOption>(intent: AgentIntent, options: readonly T[], amount: bigint): { pick: T | null; note: string | null } {
  void intent;
  void options;
  void amount;
  throw new Error('pickAgentCoin not implemented yet');
}

/** What the planner reads about the wallet for one event (BookingAllowance satisfies it). */
export interface AgentAllowance {
  isAgentIdHolder: boolean;
  perWalletCap: number;
  held: number;
  remaining: number;
}

/** The event fields the planner reads (EventView / BookingEvent satisfy it). */
export interface AgentPlannable extends AgentMatchable {
  capacity: number;
  available: number;
  perWalletCap: number;
  salesStart: number;
  salesEnd: number;
  returnsCloseAt: number;
  settlesAt: number;
  refundOnReturn: bigint;
  returnFeeBps: number;
  waitlistLength: number;
  canceled: boolean;
  paused: boolean;
  organizerActive: boolean;
  details: { hashMatches: boolean | null };
}

export type AgentCheckId = 'agent-id' | 'sale' | 'seats' | 'limit' | 'price' | 'balance' | 'refund' | 'details';
export type AgentCheckStatus = 'ok' | 'warn' | 'fail' | 'unknown';

/** One line of the agent's visible trace: "Agent ID · verified on this wallet". */
export interface AgentCheck {
  id: AgentCheckId;
  label: string;
  detail: string;
  status: AgentCheckStatus;
}

export interface AgentPlanInput<E extends AgentPlannable> {
  intent: AgentIntent;
  event: E;
  /** null when no wallet is linked yet or it isn't read yet: the checks say so ('unknown') */
  allowance: AgentAllowance | null;
  /** the coin that pays: BNB, the event's token, or the pick for a US-dollar event; null while unknown */
  coin: AgentCoin | null;
  /** the wallet's balance of `coin`; null when unknown */
  balance: bigint | null;
  nowSec: number;
}

export interface AgentPlan {
  /** tickets planned: the ask (1 when unsaid), clamped to the wallet's limit and the seats left */
  quantity: number;
  /** price × quantity, in the price unit of the event */
  total: bigint;
  /** in a fixed order: agent-id, sale, seats, limit, price, balance, refund, details */
  checks: AgentCheck[];
  /**
   * ready: hand the booking to the wallet now. watch: not possible yet but can become possible
   * (sales not open yet, sold out). blocked: can't be booked by this wallet (no Agent ID, at the
   * limit, canceled, ended).
   */
  verdict: 'ready' | 'watch' | 'blocked';
  /** the plain reason when not ready ("Sales open Fri 11 Dec, 20:00") */
  reason: string | null;
  /** changes to the ask: 'You asked for 3; your limit is 2, so I planned 2.' */
  adjustments: string[];
}

/** Check one booking against everything the chain will enforce, before the wallet sees it. */
export function planAgentBooking<E extends AgentPlannable>(input: AgentPlanInput<E>): AgentPlan {
  void input;
  throw new Error('planAgentBooking not implemented yet');
}
