/**
 * ZyloBooking: typed reads, call preparation, error decoding and pre-flight simulation.
 *
 * BROWSER-SAFE: imports only viem and other browser-safe SDK modules (no node:*, no
 * process.env, no baw). Shared by the CLI, the MCP server and the web storefronts.
 *
 * Zylo never signs. Every prepare* function returns an unsigned PreparedCall that the user's
 * own wallet (Binance Agentic Wallet via `baw`, or any other wallet) previews and executes.
 * Everything read from chain (names, details JSON) is untrusted display data.
 */
import {
  BaseError,
  decodeErrorResult,
  decodeFunctionResult,
  encodeFunctionData,
  erc20Abi,
  formatEther,
  formatUnits,
  getAddress,
  hexToBytes,
  isHex,
  keccak256,
  maxUint256,
  numberToHex,
  stringToHex,
  zeroAddress,
  zeroHash,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import type { PreparedCall } from './calls.ts';
import type { CoreDeployment } from './deploymentSchema.ts';
import { agentIdProbeAbi, mockErc20Abi, operatorRegistryAbi, zyloBookingAbi, zyloRoomsAbi } from './generated/abis.ts';
import type { ActionIntent } from './intents.ts';
import type { NetworkConfig } from './networks.ts';
import type { DecodedEvent } from './receipts.ts';

// ------------------------------------------------------------------------------ constants

export const NATIVE_TOKEN: Address = zeroAddress;
/** OperatorRegistry role that lets a wallet redeem tickets (keccak256("SCANNER")). */
export const SCANNER_ROLE: Hex = keccak256(stringToHex('SCANNER'));
/** OperatorRegistry.ANY_SCOPE: a grant on this scope covers all of the organizer's events. */
export const ANY_SCOPE: Hex = zeroHash;
export const MAX_RETURN_FEE_BPS = 2000;
export const DEFAULT_OFFER_WINDOW_SECONDS = 30 * 60;
export const MIN_OFFER_WINDOW_SECONDS = 5 * 60;
export const MAX_OFFER_WINDOW_SECONDS = 7 * 24 * 3600;
export const MAX_EVENT_NAME_BYTES = 96;
/** Signed check-in proofs must have a deadline at most this far ahead when redeemed. */
export const MAX_CHECK_IN_TTL_SECONDS = 600;
/** On-chain presentation (fallback check-in) lifetime. */
export const PRESENTATION_TTL_SECONDS = 600;
/** The organizer can be paid at most this long before the start (ZyloBooking.MAX_EARLY_SETTLEMENT). */
export const MAX_EARLY_SETTLEMENT_SECONDS = 24 * 3600;

export const TICKET_STATUS = ['None', 'Active', 'Returned', 'Redeemed', 'Refunded'] as const;
export type TicketStatusName = (typeof TICKET_STATUS)[number];
export const WAIT_STATE = ['None', 'Queued', 'Offered'] as const;
export type WaitStateName = (typeof WAIT_STATE)[number];
/** TicketRedeemed.method (enum RedeemMethod; CheckInKey appended in v0.3). */
export const REDEEM_METHOD = ['None', 'SignedCheckIn', 'OnChainPresentation', 'CheckInKey'] as const;
export type RedeemMethodName = (typeof REDEEM_METHOD)[number];

/** Channel labels whose booking counts are shown by default (self-reported attribution). */
export const KNOWN_CHANNELS = ['storefront-a', 'storefront-b', 'web', 'claude', 'mcp', 'cli'] as const;

/** Every custom error a Zylo booking flow can revert with (booking + registry + tokens). */
export const ZYLO_ERRORS_ABI: Abi = (() => {
  const seen = new Set<string>();
  const out: Abi[number][] = [];
  for (const abi of [zyloBookingAbi, zyloRoomsAbi, operatorRegistryAbi, mockErc20Abi, agentIdProbeAbi] as readonly Abi[]) {
    for (const item of abi) {
      if (item.type !== 'error') continue;
      const key = `${item.name}(${item.inputs.map((i) => i.type).join(',')})`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(item);
      }
    }
  }
  return out as Abi;
})();

// ------------------------------------------------------------------------------ targets

/** Where prepared booking calls go. Build it once from a deployment (or by hand in a web app). */
export interface BookingTarget {
  chainId: number;
  /** `--binanceChainId` for baw, or null when the Agentic Wallet does not support the chain. */
  bawChainId: string | null;
  booking: Address;
  operatorRegistry: Address;
  /** ZyloRooms (v0.3); absent on older deployments */
  rooms?: Address | null;
}

export function bookingTarget(cfg: NetworkConfig, d: CoreDeployment): BookingTarget {
  if (!d.booking) throw new Error(`No ZyloBooking address in the deployment for chain ${d.chainId}.`);
  return { chainId: cfg.chain.id, bawChainId: cfg.bawChainId, booking: d.booking, operatorRegistry: d.operatorRegistry, rooms: d.rooms ?? null };
}

// ------------------------------------------------------------------------------ small helpers

/** bytes32 channel id for a short label ("storefront-a", "claude", "cli", "mcp"). 0x bytes32 passes through. */
export function channelId(label: string): Hex {
  if (isHex(label) && label.length === 66) return label.toLowerCase() as Hex;
  const size = new TextEncoder().encode(label).length;
  if (size === 0 || size > 32) throw new Error(`channel label must be 1-32 bytes, got ${size} ("${label}")`);
  return stringToHex(label, { size: 32 });
}

/** Inverse of channelId for display: the label when it is printable text, else the hex id. */
export function channelLabel(id: Hex): string {
  const bytes = hexToBytes(id);
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) end--;
  if (end === 0) return '(none)';
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.slice(0, end));
    if (/^[\x20-\x7e]+$/.test(text)) return text;
  } catch {
    /* not UTF-8 */
  }
  return id;
}

/** Removes control characters (incl. ANSI escapes) from untrusted chain text before display. */
export function sanitizeText(value: string, maxLength = 500): string {
  // eslint-disable-next-line no-control-regex
  const clean = value.replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, ' ').trim();
  return clean.length > maxLength ? `${clean.slice(0, maxLength)}…` : clean;
}

/** bytes32(eventId), the scope used for scanner roles and CHECK_IN intents. */
export function eventScope(eventId: bigint): Hex {
  return numberToHex(eventId, { size: 32 });
}

/** OperatorRegistry attestation reference: a bytes32 hex passes through, any other text is hashed. */
export function attestationRef(textOrHash: string): Hex {
  if (isHex(textOrHash) && textOrHash.length === 66) return textOrHash.toLowerCase() as Hex;
  if (!textOrHash.trim()) throw new Error('attestation reference must not be empty');
  return keccak256(stringToHex(textOrHash));
}

export function isoTime(seconds: bigint | number): string {
  const n = Number(seconds);
  return Number.isFinite(n) && n > 0 && n < 1e11 ? new Date(n * 1000).toISOString() : String(seconds);
}

export function toBigInt(v: bigint | number | string, what: string): bigint {
  try {
    const b = BigInt(v);
    if (b < 0n) throw new Error();
    return b;
  } catch {
    throw new Error(`${what} must be a non-negative integer, got "${String(v)}"`);
  }
}

// ------------------------------------------------------------------------------ tokens

export interface TokenInfo {
  address: Address;
  symbol: string;
  decimals: number;
  native: boolean;
}

export const BNB_TOKEN: TokenInfo = { address: NATIVE_TOKEN, symbol: 'BNB', decimals: 18, native: true };

export async function getTokenInfo(client: PublicClient, token: Address): Promise<TokenInfo> {
  if (getAddress(token) === NATIVE_TOKEN) return BNB_TOKEN;
  const [symbol, decimals] = await Promise.all([
    client.readContract({ address: token, abi: erc20Abi, functionName: 'symbol' }).catch(() => 'TOKEN'),
    client.readContract({ address: token, abi: erc20Abi, functionName: 'decimals' }).catch(() => 18),
  ]);
  return { address: getAddress(token), symbol: sanitizeText(symbol, 16) || 'TOKEN', decimals: Number(decimals), native: false };
}

export function formatAmount(amount: bigint, token: TokenInfo = BNB_TOKEN): string {
  return `${formatUnits(amount, token.decimals)} ${token.symbol}`;
}

// ------------------------------------------------------------------------------ details

export interface EventDetails {
  uri: string;
  /** Parsed JSON for data: URIs (other schemes are never fetched here). Untrusted, display only. */
  json: Record<string, unknown> | null;
  /** keccak256(details JSON) == detailsHash; null when there is no hash or nothing was parsed. */
  hashMatches: boolean | null;
  error?: string;
}

const MAX_DETAILS_BYTES = 16 * 1024;

/** Parses `data:application/json,<json>` (raw or percent-encoded) and `;base64` URIs. */
export function parseDetailsURI(uri: string, detailsHash: Hex = zeroHash): EventDetails {
  const out: EventDetails = { uri, json: null, hashMatches: null };
  const m = /^data:([^,]*),([\s\S]*)$/i.exec(uri);
  if (!m) {
    if (uri) out.error = 'not a data: URI (not fetched)';
    return out;
  }
  const meta = (m[1] ?? '').toLowerCase();
  const payload = m[2] ?? '';
  if (payload.length > MAX_DETAILS_BYTES * 3) {
    out.error = 'details too large';
    return out;
  }
  const candidates: string[] = [];
  try {
    if (meta.split(';').includes('base64')) {
      const bin = atob(payload);
      candidates.push(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
    } else {
      candidates.push(payload);
      try {
        const decoded = decodeURIComponent(payload);
        if (decoded !== payload) candidates.push(decoded);
      } catch {
        /* raw JSON with a stray % */
      }
    }
  } catch {
    out.error = 'undecodable data: URI';
    return out;
  }
  for (const text of candidates) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      out.json = parsed as Record<string, unknown>;
      if (detailsHash !== zeroHash) {
        out.hashMatches = candidates.some((c) => keccak256(stringToHex(c)) === detailsHash.toLowerCase());
      }
      return out;
    } catch {
      /* try next */
    }
  }
  out.error = 'details are not a JSON object';
  return out;
}

/** data: URI + keccak256 hash for event details, in the same raw form SeedDemo.s.sol writes. */
export function detailsDataURI(details: Record<string, unknown> | string): { uri: string; hash: Hex } {
  const json = typeof details === 'string' ? details : JSON.stringify(details);
  JSON.parse(json); // must be valid JSON
  if (new TextEncoder().encode(json).length > MAX_DETAILS_BYTES) throw new Error('details JSON is too large (max 16 KB)');
  return { uri: `data:application/json,${json}`, hash: keccak256(stringToHex(json)) };
}

// ------------------------------------------------------------------------------ reads

export type SaleState = 'canceled' | 'paused' | 'organizer-revoked' | 'upcoming' | 'on-sale' | 'sold-out' | 'sales-ended';

export interface BookingEvent {
  eventId: bigint;
  name: string;
  organizer: Address;
  organizerActive: boolean;
  paymentToken: Address;
  token: TokenInfo;
  /** per ticket, in token units */
  price: bigint;
  priceFormatted: string;
  /** what a voluntary return pays back per ticket (price minus the return fee) */
  refundOnReturn: bigint;
  capacity: number;
  perWalletCap: number;
  returnFeeBps: number;
  offerWindow: number;
  /** unix seconds */
  salesStart: number;
  salesEnd: number;
  returnDeadline: number;
  startsAt: number;
  /** last second a return is accepted: min(returnDeadline, startsAt - 1) */
  returnsCloseAt: number;
  /** when the organizer can be paid: max(returnsCloseAt + 1, startsAt - 24h) (contract view when present) */
  settlesAt: number;
  /** seats held by open rooms (0 before v0.3) */
  roomHeldSeats: number;
  held: number;
  active: number;
  redeemed: number;
  returned: number;
  totalBooked: number;
  reservedOffers: number;
  paused: boolean;
  canceled: boolean;
  escrow: bigint;
  withdrawn: bigint;
  detailsHash: Hex;
  detailsURI: string;
  details: EventDetails;
  /** seats anyone eligible can book now (excludes seats reserved for waitlist offers) */
  available: number;
  waitlistLength: number;
  saleState: SaleState;
  /** chain time (unix seconds) the state was computed at */
  now: number;
}

const registryCache = new WeakMap<object, Map<string, Address>>();

/** The OperatorRegistry a ZyloBooking deployment uses (immutable, cached per client). */
export async function operatorRegistryOf(client: PublicClient, booking: Address): Promise<Address> {
  let m = registryCache.get(client);
  if (!m) registryCache.set(client, (m = new Map()));
  const hit = m.get(booking.toLowerCase());
  if (hit) return hit;
  const reg = await client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'OPERATORS' });
  m.set(booking.toLowerCase(), reg);
  return reg;
}

export async function chainNow(client: PublicClient): Promise<number> {
  const block = await client.getBlock({ blockTag: 'latest' });
  return Number(block.timestamp);
}

export function saleStateOf(
  e: { canceled: boolean; paused: boolean; organizerActive: boolean; salesStart: number; salesEnd: number; available: number },
  now: number,
): SaleState {
  if (e.canceled) return 'canceled';
  if (e.paused) return 'paused';
  if (!e.organizerActive) return 'organizer-revoked';
  if (now < e.salesStart) return 'upcoming';
  if (now > e.salesEnd) return 'sales-ended';
  return e.available > 0 ? 'on-sale' : 'sold-out';
}

interface ReadCtx {
  now?: number;
  tokens?: Map<string, TokenInfo>;
}

export async function getEvent(client: PublicClient, booking: Address, eventId: bigint | number | string, ctx: ReadCtx = {}): Promise<BookingEvent> {
  const id = toBigInt(eventId, 'eventId');
  const [info, available, waitlistLength, registry, now] = await Promise.all([
    client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'getEvent', args: [id] }),
    client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'availableSeats', args: [id] }),
    client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'waitlistLength', args: [id] }),
    operatorRegistryOf(client, booking),
    ctx.now !== undefined ? Promise.resolve(ctx.now) : chainNow(client),
  ]);
  const tokenKey = info.paymentToken.toLowerCase();
  let token = ctx.tokens?.get(tokenKey);
  const window = { returnDeadline: Number(info.returnDeadline), startsAt: Number(info.startsAt) };
  const [organizerActive, resolvedToken, settles, roomHeld] = await Promise.all([
    client.readContract({ address: registry, abi: operatorRegistryAbi, functionName: 'isActiveOperator', args: [info.organizer] }),
    token ? Promise.resolve(token) : getTokenInfo(client, info.paymentToken),
    getSettlesAt(client, booking, id, window),
    client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'roomHeldSeats', args: [id] }).catch(() => 0n),
  ]);
  token = resolvedToken;
  ctx.tokens?.set(tokenKey, token);
  const fee = (info.price * BigInt(info.returnFeeBps)) / 10_000n;
  const base = {
    canceled: info.canceled,
    paused: info.paused,
    organizerActive,
    salesStart: Number(info.salesStart),
    salesEnd: Number(info.salesEnd),
    available: Number(available),
  };
  return {
    eventId: id,
    name: info.name,
    organizer: info.organizer,
    organizerActive,
    paymentToken: info.paymentToken,
    token,
    price: info.price,
    priceFormatted: info.price === 0n ? 'free' : formatAmount(info.price, token),
    refundOnReturn: info.price - fee,
    capacity: info.capacity,
    perWalletCap: info.perWalletCap,
    returnFeeBps: info.returnFeeBps,
    offerWindow: info.offerWindow,
    salesStart: base.salesStart,
    salesEnd: base.salesEnd,
    returnDeadline: window.returnDeadline,
    startsAt: window.startsAt,
    returnsCloseAt: returnsCloseAt(window),
    settlesAt: settles,
    roomHeldSeats: Number(roomHeld),
    held: info.held,
    active: info.active,
    redeemed: info.redeemed,
    returned: info.returned,
    totalBooked: info.totalBooked,
    reservedOffers: info.reservedOffers,
    paused: info.paused,
    canceled: info.canceled,
    escrow: info.escrow,
    withdrawn: info.withdrawn,
    detailsHash: info.detailsHash,
    detailsURI: info.detailsURI,
    details: parseDetailsURI(info.detailsURI, info.detailsHash),
    available: base.available,
    waitlistLength: Number(waitlistLength),
    saleState: saleStateOf(base, now),
    now,
  };
}

export async function eventCount(client: PublicClient, booking: Address): Promise<number> {
  return Number(await client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'eventCount' }));
}

export interface ListEventsOptions {
  /** first event id to include (default 1) */
  fromId?: number;
  /** max events returned (default 50, max 200) */
  limit?: number;
  /** newest first (default true) */
  newestFirst?: boolean;
  /** only events by this organizer */
  organizer?: Address;
  /** drop canceled events and events whose sales ended (default false) */
  onlyOpen?: boolean;
}

export async function listEvents(client: PublicClient, booking: Address, opts: ListEventsOptions = {}): Promise<BookingEvent[]> {
  const count = await eventCount(client, booking);
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const from = Math.max(opts.fromId ?? 1, 1);
  const ids: number[] = [];
  for (let i = from; i <= count; i++) ids.push(i);
  if (opts.newestFirst ?? true) ids.reverse();
  const ctx: ReadCtx = { now: await chainNow(client), tokens: new Map() };
  const out: BookingEvent[] = [];
  // Small batches keep public RPCs happy (no multicall3 on anvil).
  for (let i = 0; i < ids.length && out.length < limit; i += 10) {
    const batch = await Promise.all(ids.slice(i, i + 10).map((id) => getEvent(client, booking, BigInt(id), ctx)));
    for (const e of batch) {
      if (opts.organizer && e.organizer !== getAddress(opts.organizer)) continue;
      if (opts.onlyOpen && (e.saleState === 'canceled' || e.saleState === 'sales-ended')) continue;
      if (out.length < limit) out.push(e);
    }
  }
  return out;
}

export interface Availability {
  eventId: bigint;
  capacity: number;
  held: number;
  reservedOffers: number;
  available: number;
  waitlistLength: number;
  saleState: SaleState;
  onSale: boolean;
}

export async function getAvailability(client: PublicClient, booking: Address, eventId: bigint | number | string): Promise<Availability> {
  const e = await getEvent(client, booking, eventId);
  return {
    eventId: e.eventId,
    capacity: e.capacity,
    held: e.held,
    reservedOffers: e.reservedOffers,
    available: e.available,
    waitlistLength: e.waitlistLength,
    saleState: e.saleState,
    onSale: e.saleState === 'on-sale',
  };
}

export interface BookingAllowance {
  eventId: bigint;
  wallet: Address;
  isAgentIdHolder: boolean;
  perWalletCap: number;
  /** tickets this wallet holds now (Active + Redeemed) */
  held: number;
  /** lifetime bookings, including returned ones */
  booked: number;
  /** how many more it may book now (0 without an Agent ID) */
  remaining: number;
}

export async function getBookingAllowance(
  client: PublicClient,
  booking: Address,
  eventId: bigint | number | string,
  wallet: Address,
): Promise<BookingAllowance> {
  const id = toBigInt(eventId, 'eventId');
  const w = getAddress(wallet);
  const [info, holder, held, booked, remaining] = await Promise.all([
    client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'getEvent', args: [id] }),
    client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'isAgentIdHolder', args: [w] }),
    client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'heldBy', args: [id, w] }),
    client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'bookedBy', args: [id, w] }),
    client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'remainingAllowance', args: [id, w] }),
  ]);
  return {
    eventId: id,
    wallet: w,
    isAgentIdHolder: holder,
    perWalletCap: info.perWalletCap,
    held: Number(held),
    booked: Number(booked),
    remaining: Number(remaining),
  };
}

export interface TicketInfo {
  ticketId: bigint;
  eventId: bigint;
  buyer: Address;
  status: TicketStatusName;
  /** current holder; null once returned or refunded */
  holder: Address | null;
  /** live on-chain presentation (fallback check-in), if any */
  presentation: { challenge: Hex; expiresAt: number } | null;
}

export async function getTicket(client: PublicClient, booking: Address, ticketId: bigint | number | string): Promise<TicketInfo> {
  const id = toBigInt(ticketId, 'ticketId');
  const [[t, holder], p] = await Promise.all([
    client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'getTicket', args: [id] }),
    client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'presentationOf', args: [id] }),
  ]);
  return {
    ticketId: id,
    eventId: t.eventId,
    buyer: t.buyer,
    status: TICKET_STATUS[t.status] ?? 'None',
    holder: holder === zeroAddress ? null : holder,
    presentation: p.expiresAt === 0n ? null : { challenge: p.challenge, expiresAt: Number(p.expiresAt) },
  };
}

export async function ticketsOf(client: PublicClient, booking: Address, wallet: Address): Promise<bigint[]> {
  const ids = await client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'ticketsOf', args: [getAddress(wallet)] });
  return [...ids];
}

/**
 * Ticket ids of an event in booking order. The contract accepts limit = type(uint256).max
 * ("the rest"), so the default fetches every id in one call.
 */
export async function eventTicketIds(
  client: PublicClient,
  booking: Address,
  eventId: bigint | number | string,
  opts: { offset?: bigint | number; limit?: bigint | number } = {},
): Promise<bigint[]> {
  const ids = await client.readContract({
    address: booking,
    abi: zyloBookingAbi,
    functionName: 'eventTickets',
    args: [toBigInt(eventId, 'eventId'), BigInt(opts.offset ?? 0), opts.limit === undefined ? maxUint256 : BigInt(opts.limit)],
  });
  return [...ids];
}

export interface TicketWithEvent extends TicketInfo {
  eventName: string;
  startsAt: number;
  /** the event's published returnDeadline (policy field) */
  returnDeadline: number;
  /** last second a return is accepted: min(returnDeadline, startsAt - 1) — use this for "can I return?" */
  returnsCloseAt: number;
  canReturn: boolean;
  canClaimRefund: boolean;
}

/** Every ticket a wallet ever booked, newest first, with the event name and what it can do now. */
export async function listTickets(
  client: PublicClient,
  booking: Address,
  wallet: Address,
  opts: { onlyActive?: boolean; limit?: number } = {},
): Promise<TicketWithEvent[]> {
  const ids = (await ticketsOf(client, booking, wallet)).reverse().slice(0, Math.min(opts.limit ?? 100, 500));
  const now = await chainNow(client);
  const tickets = await Promise.all(ids.map((id) => getTicket(client, booking, id)));
  const eventIds = [...new Set(tickets.map((t) => t.eventId))];
  const events = new Map<bigint, Awaited<ReturnType<typeof readEventInfo>>>();
  await Promise.all(eventIds.map(async (id) => events.set(id, await readEventInfo(client, booking, id))));
  const out: TicketWithEvent[] = [];
  for (const t of tickets) {
    if (opts.onlyActive && t.status !== 'Active') continue;
    const e = events.get(t.eventId);
    const mine = t.holder !== null && t.holder === getAddress(wallet);
    const window = { returnDeadline: Number(e?.returnDeadline ?? 0n), startsAt: Number(e?.startsAt ?? 0n) };
    const closesAt = returnsCloseAt(window);
    out.push({
      ...t,
      eventName: e?.name ?? '',
      startsAt: window.startsAt,
      returnDeadline: window.returnDeadline,
      returnsCloseAt: closesAt,
      canReturn: mine && t.status === 'Active' && !!e && !e.canceled && now <= closesAt,
      canClaimRefund: mine && t.status === 'Active' && !!e && e.canceled,
    });
  }
  return out;
}

function readEventInfo(client: PublicClient, booking: Address, id: bigint) {
  return client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'getEvent', args: [id] });
}

export interface WaitlistInfo {
  eventId: bigint;
  wallet: Address;
  state: WaitStateName;
  /** 1-based place in the queue while Queued, else 0 */
  position: number;
  /** unix seconds the offer lapses at, while Offered */
  offerExpiry: number | null;
  /** Offered and not yet expired: book exactly 1 ticket to claim the reserved seat */
  offerLive: boolean;
  waitlistLength: number;
  /**
   * Only when state is None and a log lookup was requested (opts.fromBlock): did this wallet
   * ever join this event's waitlist? null = lookup unavailable (RPC refused / range too large).
   */
  everJoined?: boolean | null;
  /** one-line human description of the state (no error wording for None) */
  summary: string;
}

/**
 * A queued wallet is dropped silently (no event) when its turn comes and it can no longer claim
 * a seat: no Agent ID any more, or it already holds the per-wallet cap. That is a normal outcome,
 * not an error: show it as "no longer on the waitlist".
 */
export const WAITLIST_DROPPED_NOTE =
  'No longer on the waitlist: when its turn came this wallet could not claim a seat (no Agent ID, or already at the per-wallet cap) and was removed. This is not an error; join again if eligible.';

function waitlistSummary(w: Omit<WaitlistInfo, 'summary'>, now: number): string {
  if (w.state === 'Queued') return `Queued at position ${w.position} of ${w.waitlistLength}.`;
  if (w.state === 'Offered') {
    return w.offerLive
      ? `A returned seat is reserved for this wallet: book exactly 1 ticket before ${isoTime(w.offerExpiry ?? now)}.`
      : `The seat offer expired at ${isoTime(w.offerExpiry ?? now)}; it moves to the next wallet once anyone calls expireOffer.`;
  }
  if (w.everJoined) {
    return 'No longer on the waitlist (the offer was claimed, declined or lapsed, or the wallet was skipped when its turn came: no Agent ID or already at the cap).';
  }
  return 'Not on the waitlist.';
}

/**
 * Describes a state change between two polls (e.g. web UI or assistant follow-up). Every
 * transition is a normal outcome; Queued → None means the wallet was skipped and removed.
 */
export function waitlistTransition(previous: WaitStateName, next: Pick<WaitlistInfo, 'state' | 'offerLive' | 'offerExpiry'>): string | null {
  if (previous === next.state) return null;
  if (previous === 'Queued' && next.state === 'None') return WAITLIST_DROPPED_NOTE;
  if (previous === 'Queued' && next.state === 'Offered') {
    return next.offerLive ? `Your turn: a seat is reserved until ${isoTime(next.offerExpiry ?? 0)}. Book exactly 1 ticket to claim it.` : 'A seat was offered but the offer already expired.';
  }
  if (previous === 'Offered' && next.state === 'None') return 'The offer is over: it was claimed (check your tickets), declined, or it lapsed and moved on.';
  if (next.state === 'Queued') return 'Joined the waitlist.';
  return null;
}

async function everJoinedWaitlist(client: PublicClient, booking: Address, eventId: bigint, wallet: Address, fromBlock: bigint): Promise<boolean | null> {
  try {
    const latest = await client.getBlockNumber();
    // public BSC RPCs cap eth_getLogs ranges; do not hammer them with huge scans
    if (latest - fromBlock > MAX_LOG_SCAN_BLOCKS) return null;
    const logs = await client.getContractEvents({ address: booking, abi: zyloBookingAbi, eventName: 'WaitlistJoined', args: { eventId, wallet }, fromBlock, toBlock: latest });
    return logs.length > 0;
  } catch {
    return null;
  }
}

/** Largest block range scanned for optional log lookups (≈ 1 day of BSC blocks at 0.75 s). */
export const MAX_LOG_SCAN_BLOCKS = 120_000n;

export async function getWaitlistStatus(
  client: PublicClient,
  booking: Address,
  eventId: bigint | number | string,
  wallet: Address,
  opts: { fromBlock?: bigint | number } = {},
): Promise<WaitlistInfo> {
  const id = toBigInt(eventId, 'eventId');
  const w = getAddress(wallet);
  const [[state, position, offerExpiry], length, now] = await Promise.all([
    client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'waitlistStatus', args: [id, w] }),
    client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'waitlistLength', args: [id] }),
    chainNow(client),
  ]);
  const stateName = WAIT_STATE[state] ?? 'None';
  const expiry = stateName === 'Offered' ? Number(offerExpiry) : null;
  const info: Omit<WaitlistInfo, 'summary'> = {
    eventId: id,
    wallet: w,
    state: stateName,
    position: Number(position),
    offerExpiry: expiry,
    offerLive: expiry !== null && now <= expiry,
    waitlistLength: Number(length),
  };
  if (stateName === 'None' && opts.fromBlock !== undefined) {
    info.everJoined = await everJoinedWaitlist(client, booking, id, w, BigInt(opts.fromBlock));
  }
  return { ...info, summary: waitlistSummary(info, now) };
}

export interface ChannelStat {
  label: string;
  channel: Hex;
  bookings: number;
}

/** Bookings per channel for the given labels (the contract cannot enumerate channels). */
export async function getChannelStats(
  client: PublicClient,
  booking: Address,
  eventId: bigint | number | string,
  labels: readonly string[] = KNOWN_CHANNELS,
): Promise<ChannelStat[]> {
  const id = toBigInt(eventId, 'eventId');
  return Promise.all(
    labels.map(async (label) => {
      const channel = channelId(label);
      const n = await client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'channelBookings', args: [id, channel] });
      return { label: channelLabel(channel), channel, bookings: Number(n) };
    }),
  );
}

export function isScanner(client: PublicClient, booking: Address, eventId: bigint | number | string, account: Address): Promise<boolean> {
  return client.readContract({
    address: booking,
    abi: zyloBookingAbi,
    functionName: 'isScanner',
    args: [toBigInt(eventId, 'eventId'), getAddress(account)],
  });
}

export function getWithdrawable(client: PublicClient, booking: Address, eventId: bigint | number | string): Promise<bigint> {
  return client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'withdrawable', args: [toBigInt(eventId, 'eventId')] });
}

export interface OrganizerStatus {
  address: Address;
  operatorRegistry: Address;
  active: boolean;
  /** unix seconds of the (latest) approval; null if never approved */
  approvedAt: number | null;
  attestationRef: Hex;
}

export async function getOrganizerStatus(client: PublicClient, operatorRegistry: Address, address: Address): Promise<OrganizerStatus> {
  const a = getAddress(address);
  const op = await client.readContract({ address: operatorRegistry, abi: operatorRegistryAbi, functionName: 'getOperator', args: [a] });
  return {
    address: a,
    operatorRegistry,
    active: op.active,
    approvedAt: op.approvedAt === 0n ? null : Number(op.approvedAt),
    attestationRef: op.attestationRef,
  };
}

// ------------------------------------------------------------------------------ prepare

/** Builds a PreparedCall for any Zylo contract of this target (used by rooms / check-in key modules). */
export function preparedCall(t: BookingTarget, to: Address, data: Hex, value: bigint, summary: string): PreparedCall {
  return prepared(t, to, data, value, summary);
}

function prepared(t: BookingTarget, to: Address, data: Hex, value: bigint, summary: string): PreparedCall {
  return { chainId: t.chainId, bawChainId: t.bawChainId, to, data, value, summary };
}

function bookingCall(t: BookingTarget, data: Hex, summary: string, value = 0n): PreparedCall {
  return prepared(t, t.booking, data, value, summary);
}

/** The minimum an event must expose to price a booking. A BookingEvent fits. */
export interface BookQuote {
  eventId: bigint;
  name: string;
  price: bigint;
  paymentToken: Address;
  token?: TokenInfo;
}

/** Exact payment for `quantity` tickets: BNB goes in msg.value, ERC-20 needs a prior approve. */
export function bookingCost(event: BookQuote, quantity: number | bigint): { total: bigint; value: bigint; native: boolean } {
  const q = BigInt(quantity);
  const total = event.price * q;
  const native = getAddress(event.paymentToken) === NATIVE_TOKEN;
  return { total, value: native ? total : 0n, native };
}

export function prepareBook(t: BookingTarget, p: { event: BookQuote; quantity: number | bigint; channel: string }): PreparedCall {
  const q = BigInt(p.quantity);
  if (q < 1n || q > 65_535n) throw new Error('quantity must be between 1 and the per-wallet cap');
  const channel = channelId(p.channel);
  const { total, value } = bookingCost(p.event, q);
  const token = p.event.token ?? (getAddress(p.event.paymentToken) === NATIVE_TOKEN ? BNB_TOKEN : undefined);
  const paying = total === 0n ? 'free (gas only)' : token ? `paying ${formatAmount(total, token)}` : `paying ${total} token units`;
  return bookingCall(
    t,
    encodeFunctionData({ abi: zyloBookingAbi, functionName: 'book', args: [p.event.eventId, q, channel] }),
    `ZyloBooking.book — ${q} ticket(s) for "${sanitizeText(p.event.name, 96)}" (event #${p.event.eventId}) via channel "${channelLabel(channel)}", ${paying}`,
    value,
  );
}

export function prepareReturn(t: BookingTarget, ticketId: bigint | number | string, info: { refund?: string; eventName?: string } = {}): PreparedCall {
  const id = toBigInt(ticketId, 'ticketId');
  const what = info.eventName ? ` for "${sanitizeText(info.eventName, 96)}"` : '';
  return bookingCall(
    t,
    encodeFunctionData({ abi: zyloBookingAbi, functionName: 'returnTicket', args: [id] }),
    `ZyloBooking.returnTicket — give ticket #${id}${what} back to the protocol${info.refund ? `, refund ${info.refund}` : ''}; the seat goes to the waitlist`,
  );
}

export function prepareClaimRefund(t: BookingTarget, ticketId: bigint | number | string): PreparedCall {
  const id = toBigInt(ticketId, 'ticketId');
  return bookingCall(
    t,
    encodeFunctionData({ abi: zyloBookingAbi, functionName: 'claimRefund', args: [id] }),
    `ZyloBooking.claimRefund — full refund of ticket #${id} (canceled event)`,
  );
}

export function prepareJoinWaitlist(t: BookingTarget, eventId: bigint | number | string, eventName?: string): PreparedCall {
  const id = toBigInt(eventId, 'eventId');
  return bookingCall(
    t,
    encodeFunctionData({ abi: zyloBookingAbi, functionName: 'joinWaitlist', args: [id] }),
    `ZyloBooking.joinWaitlist — queue for the next returned seat of ${eventName ? `"${sanitizeText(eventName, 96)}" ` : ''}event #${id} (no payment now)`,
  );
}

export function prepareDeclineOffer(t: BookingTarget, eventId: bigint | number | string): PreparedCall {
  const id = toBigInt(eventId, 'eventId');
  return bookingCall(
    t,
    encodeFunctionData({ abi: zyloBookingAbi, functionName: 'declineOffer', args: [id] }),
    `ZyloBooking.declineOffer — turn down your waitlist offer for event #${id}; the seat moves to the next wallet`,
  );
}

export function prepareExpireOffer(t: BookingTarget, eventId: bigint | number | string, wallet: Address): PreparedCall {
  const id = toBigInt(eventId, 'eventId');
  const w = getAddress(wallet);
  return bookingCall(
    t,
    encodeFunctionData({ abi: zyloBookingAbi, functionName: 'expireOffer', args: [id, w] }),
    `ZyloBooking.expireOffer — move ${w}'s expired offer for event #${id} to the next waitlisted wallet`,
  );
}

function requireBytes32(value: Hex, what: string): Hex {
  if (!isHex(value) || value.length !== 66) throw new Error(`${what} must be 32 bytes of hex (0x + 64 hex chars)`);
  return value.toLowerCase() as Hex;
}

export function preparePresentTicket(t: BookingTarget, ticketId: bigint | number | string, challenge: Hex): PreparedCall {
  const id = toBigInt(ticketId, 'ticketId');
  const ch = requireBytes32(challenge, 'challenge');
  return bookingCall(
    t,
    encodeFunctionData({ abi: zyloBookingAbi, functionName: 'presentTicket', args: [id, ch] }),
    `ZyloBooking.presentTicket — show ticket #${id} to the venue scanner on-chain (challenge ${ch.slice(0, 10)}…, valid 10 minutes)`,
  );
}

export function prepareRedeemWithSignature(
  t: BookingTarget,
  ticketId: bigint | number | string,
  challenge: Hex,
  intent: ActionIntent,
  signature: Hex,
): PreparedCall {
  const id = toBigInt(ticketId, 'ticketId');
  const ch = requireBytes32(challenge, 'challenge');
  return bookingCall(
    t,
    encodeFunctionData({ abi: zyloBookingAbi, functionName: 'redeemWithSignature', args: [id, ch, intent, signature] }),
    `ZyloBooking.redeemWithSignature — check in ticket #${id} with ${intent.signer}'s signed CHECK_IN proof (one-time)`,
  );
}

export function prepareRedeemPresented(t: BookingTarget, ticketId: bigint | number | string, challenge: Hex): PreparedCall {
  const id = toBigInt(ticketId, 'ticketId');
  const ch = requireBytes32(challenge, 'challenge');
  return bookingCall(
    t,
    encodeFunctionData({ abi: zyloBookingAbi, functionName: 'redeemPresented', args: [id, ch] }),
    `ZyloBooking.redeemPresented — check in ticket #${id}, which its holder presented on-chain with challenge ${ch.slice(0, 10)}…`,
  );
}

export interface EventParamsInput {
  name: string;
  detailsURI: string;
  detailsHash?: Hex;
  /** NATIVE_TOKEN (BNB) by default */
  paymentToken?: Address;
  /** per ticket in token units (wei for BNB); 0 = free */
  price: bigint;
  capacity: number;
  perWalletCap: number;
  returnFeeBps?: number;
  /** unix seconds */
  salesStart: number;
  salesEnd: number;
  returnDeadline: number;
  startsAt: number;
  /** seconds; 0 = contract default (30 minutes) */
  offerWindow?: number;
}

/** Mirrors ZyloBooking._validate so problems show before anyone spends gas. */
export function validateEventParams(p: EventParamsInput, nowSeconds: number): string[] {
  const problems: string[] = [];
  const nameBytes = new TextEncoder().encode(p.name).length;
  if (nameBytes === 0 || nameBytes > MAX_EVENT_NAME_BYTES) problems.push(`name must be 1-${MAX_EVENT_NAME_BYTES} bytes`);
  if (!Number.isInteger(p.capacity) || p.capacity < 1 || p.capacity > 0xffffffff) problems.push('capacity must be a positive 32-bit integer');
  if (!Number.isInteger(p.perWalletCap) || p.perWalletCap < 1 || p.perWalletCap > 0xffff) problems.push('perWalletCap must be 1-65535');
  const fee = p.returnFeeBps ?? 0;
  if (!Number.isInteger(fee) || fee < 0 || fee > MAX_RETURN_FEE_BPS) problems.push(`returnFeeBps must be 0-${MAX_RETURN_FEE_BPS} (max 20%)`);
  if (p.price < 0n || p.price >= 2n ** 128n) problems.push('price out of range');
  if (!(p.salesStart < p.salesEnd)) problems.push('salesStart must be before salesEnd');
  if (!(p.salesEnd > nowSeconds)) problems.push('salesEnd must be in the future');
  if (p.salesEnd > p.startsAt) problems.push('salesEnd must not be after startsAt');
  if (p.returnDeadline > p.startsAt) problems.push('returnDeadline must not be after startsAt');
  const ow = p.offerWindow ?? 0;
  if (ow !== 0 && (ow < MIN_OFFER_WINDOW_SECONDS || ow > MAX_OFFER_WINDOW_SECONDS)) problems.push('offerWindow must be 0 (default 30 min) or 5 min - 7 days');
  return problems;
}

export function prepareCreateEvent(t: BookingTarget, p: EventParamsInput, token: TokenInfo = BNB_TOKEN): PreparedCall {
  const params = {
    name: p.name,
    detailsURI: p.detailsURI,
    detailsHash: p.detailsHash ?? zeroHash,
    paymentToken: getAddress(p.paymentToken ?? NATIVE_TOKEN),
    price: p.price,
    capacity: p.capacity,
    perWalletCap: p.perWalletCap,
    returnFeeBps: p.returnFeeBps ?? 0,
    salesStart: BigInt(p.salesStart),
    salesEnd: BigInt(p.salesEnd),
    returnDeadline: BigInt(p.returnDeadline),
    startsAt: BigInt(p.startsAt),
    offerWindow: p.offerWindow ?? 0,
  };
  const price = p.price === 0n ? 'free' : formatAmount(p.price, token);
  return bookingCall(
    t,
    encodeFunctionData({ abi: zyloBookingAbi, functionName: 'createEvent', args: [params] }),
    `ZyloBooking.createEvent — "${sanitizeText(p.name, 96)}": ${p.capacity} seats, ${price} each, max ${p.perWalletCap} per Agent ID wallet, ` +
      `return fee ${(params.returnFeeBps / 100).toFixed(2)}%, sales ${isoTime(p.salesStart)} → ${isoTime(p.salesEnd)}, starts ${isoTime(p.startsAt)} (policy is immutable)`,
  );
}

export function prepareCancel(t: BookingTarget, eventId: bigint | number | string): PreparedCall {
  const id = toBigInt(eventId, 'eventId');
  return bookingCall(
    t,
    encodeFunctionData({ abi: zyloBookingAbi, functionName: 'cancelEvent', args: [id] }),
    `ZyloBooking.cancelEvent — cancel event #${id} permanently; every active ticket becomes fully refundable`,
  );
}

export function prepareWithdraw(t: BookingTarget, eventId: bigint | number | string): PreparedCall {
  const id = toBigInt(eventId, 'eventId');
  return bookingCall(
    t,
    encodeFunctionData({ abi: zyloBookingAbi, functionName: 'withdrawProceeds', args: [id] }),
    `ZyloBooking.withdrawProceeds — collect the unlocked proceeds of event #${id} (locked until the event starts)`,
  );
}

export function preparePause(t: BookingTarget, eventId: bigint | number | string, paused: boolean): PreparedCall {
  const id = toBigInt(eventId, 'eventId');
  return bookingCall(
    t,
    encodeFunctionData({ abi: zyloBookingAbi, functionName: 'setPaused', args: [id, paused] }),
    `ZyloBooking.setPaused — ${paused ? 'pause' : 'resume'} new bookings and waitlist joins for event #${id} (returns, refunds and check-in are unaffected)`,
  );
}

/** Grants the SCANNER role for one event (or every event of the organizer when eventId is null). */
export function prepareGrantScanner(t: BookingTarget, eventId: bigint | number | string | null, scanner: Address): PreparedCall {
  const s = getAddress(scanner);
  const scope = eventId === null ? ANY_SCOPE : eventScope(toBigInt(eventId, 'eventId'));
  const where = eventId === null ? 'all of your events' : `event #${toBigInt(eventId, 'eventId')}`;
  return prepared(
    t,
    t.operatorRegistry,
    encodeFunctionData({ abi: operatorRegistryAbi, functionName: 'grantRole', args: [SCANNER_ROLE, scope, s] }),
    0n,
    `OperatorRegistry.grantRole(SCANNER) — let ${s} redeem tickets at the door for ${where}`,
  );
}

export function prepareRevokeScanner(t: BookingTarget, eventId: bigint | number | string | null, scanner: Address): PreparedCall {
  const s = getAddress(scanner);
  const scope = eventId === null ? ANY_SCOPE : eventScope(toBigInt(eventId, 'eventId'));
  return prepared(
    t,
    t.operatorRegistry,
    encodeFunctionData({ abi: operatorRegistryAbi, functionName: 'revokeRole', args: [SCANNER_ROLE, scope, s] }),
    0n,
    `OperatorRegistry.revokeRole(SCANNER) — remove ${s}'s scanner role`,
  );
}

/** Registry-owner action: approve `operator` as an organizer. `attestation` text is hashed; never put documents on-chain. */
export function prepareApproveOrganizer(t: BookingTarget, operator: Address, attestation: string): PreparedCall {
  const o = getAddress(operator);
  const ref = attestationRef(attestation);
  return prepared(
    t,
    t.operatorRegistry,
    encodeFunctionData({ abi: operatorRegistryAbi, functionName: 'approveOperator', args: [o, ref] }),
    0n,
    `OperatorRegistry.approveOperator — approve ${o} as an organizer (attestation ${ref.slice(0, 10)}…; only a hash goes on-chain)`,
  );
}

// ------------------------------------------------------------------------------ policy notes

/** Last second a voluntary return is accepted: returnDeadline, and never at/after the start. */
export function returnsCloseAt(e: { returnDeadline: number; startsAt: number }): number {
  return Math.min(e.returnDeadline, e.startsAt - 1);
}

/**
 * When the organizer can be paid: max(returnsCloseAt + 1, startsAt - 24h). Until then the money
 * stays in escrow and a cancellation refunds every active ticket in full.
 */
export function computeSettlesAt(e: { returnDeadline: number; startsAt: number }): number {
  return Math.max(returnsCloseAt(e) + 1, e.startsAt - MAX_EARLY_SETTLEMENT_SECONDS);
}

/** ZyloBooking.settlesAt(eventId) when the deployment has it, else the same formula locally. */
export async function getSettlesAt(
  client: PublicClient,
  booking: Address,
  eventId: bigint | number | string,
  fallback?: { returnDeadline: number; startsAt: number },
): Promise<number> {
  const id = toBigInt(eventId, 'eventId');
  try {
    return Number(await client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'settlesAt', args: [id] }));
  } catch (e) {
    if (decodeBookingError(e)?.name === 'UnknownEvent') throw e;
    let w = fallback;
    if (!w) {
      const info = await client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'getEvent', args: [id] });
      w = { returnDeadline: Number(info.returnDeadline), startsAt: Number(info.startsAt) };
    }
    return computeSettlesAt(w);
  }
}

export interface SettlementPolicy {
  /** last second of the voluntary return window */
  refundUntil: number;
  /** when the organizer can withdraw */
  settlesAt: number;
  /** "Full refund until X; organizer is paid at Y; a cancellation before Y refunds in full." */
  text: string;
}

/**
 * The refund/settlement promise of an event in one sentence. Use it everywhere a policy is shown
 * (booking previews, event pages, room invites). `fmt` formats unix seconds (default ISO 8601).
 */
export function settlementPolicy(
  e: { price: bigint; returnFeeBps: number; returnDeadline: number; startsAt: number; settlesAt?: number; token?: TokenInfo },
  fmt: (unixSeconds: number) => string = (x) => isoTime(x),
): SettlementPolicy {
  const refundUntil = returnsCloseAt(e);
  const settlesAt = e.settlesAt ?? computeSettlesAt(e);
  const tail = `organizer is paid at ${fmt(settlesAt)}; a cancellation before ${fmt(settlesAt)} refunds in full.`;
  let head: string;
  if (e.price === 0n) head = `Free ticket: return it until ${fmt(refundUntil)} to give the seat back`;
  else if (e.returnFeeBps === 0) head = `Full refund until ${fmt(refundUntil)}`;
  else head = `Refund minus a ${(e.returnFeeBps / 100).toFixed(2).replace(/\.?0+$/, '')}% return fee until ${fmt(refundUntil)}`;
  return { refundUntil, settlesAt, text: `${head}; ${tail}` };
}

/** Plain-language terms and risks to show next to a booking preview. */
export function bookingRisks(e: BookingEvent, quantity: number, allowance?: BookingAllowance): string[] {
  const out: string[] = [];
  const { total } = bookingCost(e, quantity);
  out.push(
    total === 0n
      ? 'Free event: no ticket payment, only gas.'
      : `You pay ${formatAmount(total, e.token)} now; the contract holds it in escrow until settlement at ${isoTime(e.settlesAt)}.`,
  );
  out.push(`Policy: ${settlementPolicy(e).text}`);
  if (!e.token.native && total > 0n) {
    out.push(`ERC-20 payment: approve ${formatAmount(total, e.token)} to the booking contract ${e.token.address} first, or the booking reverts.`);
  }
  out.push('Tickets are non-transferable: only this wallet can attend or return them (no resale).');
  if (e.now > returnsCloseAt(e)) {
    out.push('The return window has already closed: this booking is final unless the organizer cancels the event.');
  } else if (e.price > 0n) {
    out.push(
      `Returns until ${isoTime(returnsCloseAt(e))}: refund ${formatAmount(e.refundOnReturn, e.token)} per ticket (return fee ${(e.returnFeeBps / 100).toFixed(2)}%).`,
    );
  } else {
    out.push(`You can return the ticket until ${isoTime(returnsCloseAt(e))} so the seat goes to the waitlist.`);
  }
  out.push('If the event is canceled, every active ticket gets a full refund (claimRefund).');
  out.push(`Per-wallet cap: ${e.perWalletCap} ticket(s) across every storefront and assistant${allowance ? `; you hold ${allowance.held} now` : ''}.`);
  out.push('Public chain: the booking is visible and linked to your wallet address.');
  if (!e.details.json && e.detailsURI) out.push('Event details are off-chain and were not verified here.');
  if (e.details.hashMatches === false) out.push('WARNING: the event details do not match their on-chain hash.');
  return out;
}

// ------------------------------------------------------------------------------ errors

export interface DecodedBookingError {
  /** custom error name, e.g. "WalletCapExceeded" */
  name: string;
  args: readonly unknown[];
  /** short human explanation */
  message: string;
  raw?: Hex;
}

const EVENT_PARAM_FIELDS: Record<number, string> = {
  1: `name must be 1-${MAX_EVENT_NAME_BYTES} bytes`,
  2: 'capacity must be > 0',
  3: 'perWalletCap must be > 0',
  4: `returnFeeBps must be <= ${MAX_RETURN_FEE_BPS} (20%)`,
  5: 'sales window: salesStart must be before salesEnd, and salesEnd in the future',
  6: 'salesEnd must not be after startsAt',
  7: 'returnDeadline must not be after startsAt',
  8: 'offerWindow must be 0 or between 5 minutes and 7 days',
};

const bnb = (v: unknown) => `${formatEther(BigInt(v as bigint))} BNB`;
const status = (v: unknown) => TICKET_STATUS[Number(v)] ?? String(v);

const ERROR_MESSAGES: Record<string, (a: readonly unknown[]) => string> = {
  NotAgentIdHolder: ([a]) =>
    `${a} does not hold a Binance Agent ID. Only Agent ID holders can book or join a waitlist (claim one in the Binance App: Wallet → Agent ID).`,
  WalletCapExceeded: ([e, held, req, cap]) =>
    `Per-wallet limit reached for event #${e}: this wallet holds ${held}, asked for ${req}, cap is ${cap}. The cap is shared by every storefront and assistant.`,
  SoldOut: ([e, avail, req]) => `Sold out: event #${e} has ${avail} seat(s) left, ${req} requested. Join the waitlist for the next returned seat.`,
  SalesClosed: ([e]) => `Sales for event #${e} are closed (outside the sales window).`,
  EventIsPaused: ([e]) => `The organizer has paused bookings for event #${e}.`,
  EventIsCanceled: ([e]) => `Event #${e} is canceled. Active tickets can claim a full refund.`,
  EventNotCanceled: ([e]) => `Event #${e} is not canceled: there is no refund to claim (return the ticket instead, within the return window).`,
  InvalidQuantity: ([q]) => `Invalid quantity ${q}: book at least 1 and at most the per-wallet cap.`,
  OfferRequiresQuantityOne: () => 'This wallet holds a waitlist offer: claim it by booking exactly 1 ticket.',
  SeatsStillAvailable: ([e, a]) => `Event #${e} still has ${a} seat(s): book directly instead of joining the waitlist.`,
  AlreadyOnWaitlist: ([e, w]) => `${w} is already on the waitlist for event #${e} (or holds an offer).`,
  NoLiveOffer: ([e, w]) => `${w} has no waitlist offer for event #${e}.`,
  OfferNotExpired: ([e, w, x]) => `The offer to ${w} for event #${e} is still live until ${isoTime(x as bigint)}.`,
  TicketNotActive: ([t, s]) => `Ticket #${t} is ${status(s)}, not active (already checked in, returned or refunded).`,
  ReturnWindowClosed: ([e, d]) => `The return window for event #${e} is closed (deadline ${isoTime(d as bigint)}; returns also end when the event starts).`,
  CannotCancel: ([e]) => `Event #${e} cannot be canceled (already canceled, or proceeds were withdrawn).`,
  NothingToWithdraw: ([e]) =>
    `Nothing to withdraw for event #${e} yet: proceeds unlock at settlement (settlesAt, at most 24 h before the start, after returns close), or nothing is left.`,
  WrongCheckInScope: () => 'The check-in proof is for a different event, ticket or challenge.',
  CheckInProofTooLong: ([d, max]) =>
    `The check-in proof is valid until ${isoTime(d as bigint)}, beyond the 10-minute maximum (${isoTime(max as bigint)}). Sign a fresh one.`,
  NoValidPresentation: ([t]) => `Ticket #${t} has no live on-chain presentation with this challenge (missing, expired or a different challenge).`,
  TicketsNonTransferable: () => 'Zylo tickets cannot be transferred. Return the ticket to the protocol instead.',
  NotOrganizer: ([e, a]) => `${a} is not the organizer of event #${e}.`,
  NotScanner: ([e, a]) => `${a} is not an authorized scanner for event #${e}.`,
  NotTicketHolder: ([t, a]) => `${a} does not hold ticket #${t}.`,
  UnknownEvent: ([e]) => `Event #${e} does not exist.`,
  UnknownTicket: ([t]) => `Ticket #${t} does not exist.`,
  NotApprovedOrganizer: ([a]) => `${a} is not an approved organizer (or was revoked) in the OperatorRegistry.`,
  InvalidEventParams: ([f]) => `Invalid event parameters: ${EVENT_PARAM_FIELDS[Number(f)] ?? `field ${f}`}.`,
  InvalidOperatorRegistry: ([r]) => `Invalid OperatorRegistry ${r}.`,
  TokenNotAllowed: ([t]) => `Token ${t} is not an accepted payment token.`,
  ZeroAmount: () => 'Amount must not be zero.',
  IncorrectNativeValue: ([exp, got]) => `Wrong BNB amount: the ticket(s) cost ${bnb(exp)} but ${bnb(got)} was sent.`,
  UnexpectedNativeValue: ([got]) => `This call must not send BNB (${bnb(got)} was attached).`,
  ReceivedAmountMismatch: ([exp, got]) => `Token transfer delivered ${got} instead of ${exp} (fee-on-transfer tokens are not supported).`,
  InsufficientReserve: () => 'Contract reserve is insufficient for this payout (should never happen; report it).',
  InsufficientSurplus: () => 'Contract surplus is insufficient for this payout.',
  NativeTransferFailed: ([to, amt]) => `Sending ${bnb(amt)} to ${to} failed (the recipient rejected BNB).`,
  IntentExpired: ([d]) => `The signed proof expired at ${isoTime(d as bigint)}: sign a fresh one.`,
  IntentNonceUsed: ([s, n]) => `This signed proof was already used or cancelled (signer ${s}, nonce ${n}): replay rejected.`,
  InvalidIntentSignature: ([s]) => `The signature was not made by ${s}.`,
  UnexpectedIntentAction: ([a]) => `Wrong signed action "${a}" (expected CHECK_IN).`,
  NotActiveOperator: ([a]) => `${a} is not an active (approved) operator in the OperatorRegistry.`,
  ZeroAddress: () => 'The zero address is not allowed.',
  OwnableUnauthorizedAccount: ([a]) => `${a} is not the OperatorRegistry owner (only the owner approves organizers).`,
  ReentrancyGuardReentrantCall: () => 'Reentrant call rejected.',
  ERC721NonexistentToken: ([t]) => `Ticket #${t} no longer exists (returned or refunded).`,
  ERC20InsufficientAllowance: ([sp, al, need]) => `Token allowance too low: approve at least ${need} to ${sp} (current ${al}).`,
  ERC20InsufficientBalance: ([, bal, need]) => `Token balance too low: ${bal} < ${need}.`,
  // v0.3: phone check-in key
  InvalidCheckInKey: ([k, x]) =>
    `Invalid phone key ${k} / expiry ${isoTime(x as bigint)}: the key must not be zero or the wallet itself, and must expire within 90 days.`,
  NoCheckInKey: ([w]) => `${w} has no active phone check-in key (never linked, revoked, or expired): link the phone again or use a wallet-signed check-in.`,
  NotRooms: ([c]) => `${c} is not the ZyloRooms contract (only rooms can hold seats or issue room tickets).`,
  // v0.3: rooms (ZyloRooms)
  WrongBooking: ([b]) => `ZyloRooms is not wired to booking contract ${b}.`,
  InvalidRoomSize: ([n]) => `A room has 2-6 seats including the host (got ${n}): invite 1-5 friends.`,
  InvalidFriend: ([f]) => `Cannot invite ${f}: the zero address, the host, or a wallet listed twice.`,
  InvalidExpiry: ([x, max]) =>
    `Invalid room expiry ${isoTime(x as bigint)}: it must be after now and no later than ${isoTime(max as bigint)} (24 h, and never after sales close).`,
  HostHasOpenRoom: ([e, r]) => `You already host open room #${r} for event #${e}: one open room per host per event (dissolve it first).`,
  IncorrectDeposit: ([exp, got]) => `Wrong share: each seat costs ${bnb(exp)} but ${bnb(got)} was sent.`,
  UnknownRoom: ([r]) => `Room #${r} does not exist.`,
  RoomNotOpen: ([r]) => `Room #${r} is no longer open (already filled or dissolved).`,
  RoomExpired: ([r, x]) => `Room #${r} expired at ${isoTime(x as bigint)}: it can no longer be joined; anyone may dissolve it and everyone who paid claims a refund.`,
  NotInvited: ([r, w]) => `${w} is not invited to room #${r}.`,
  AlreadyJoined: ([r, w]) => `${w} has already joined room #${r}.`,
  NotJoined: ([r, w]) => `${w} has not paid into room #${r} (or already took the refund).`,
  HostCannotLeave: ([r]) => `The host cannot leave room #${r}: dissolve it instead (everyone who paid then claims a refund).`,
  CannotDissolve: ([r, c]) =>
    `${c} cannot dissolve room #${r} now: only the host while it is open, or anyone once it expired, the event was paused or canceled, sales closed or the organizer was revoked.`,
  RoomNotDissolved: ([r]) => `Room #${r} is not dissolved: refunds open only after a dissolve (or leave the room while it is open).`,
  RefundFailed: ([to, amt]) => `Sending the refund of ${bnb(amt)} to ${to} failed (the recipient rejected BNB).`,
};

/** Human message for a decoded custom error (falls back to `Name(args)`). */
export function bookingErrorMessage(name: string, args: readonly unknown[] = []): string {
  const fn = ERROR_MESSAGES[name];
  const msg = fn ? fn(args) : '';
  return msg || `${name}(${args.map((a) => String(a)).join(', ')})`;
}

function findRevertData(err: unknown): Hex | null {
  let e: unknown = err;
  for (let depth = 0; e && depth < 12; depth++) {
    const o = e as { raw?: unknown; data?: unknown; cause?: unknown };
    if (typeof o.raw === 'string' && isHex(o.raw) && o.raw.length >= 10) return o.raw;
    if (typeof o.data === 'string' && isHex(o.data) && o.data.length >= 10) return o.data;
    if (o.data && typeof o.data === 'object') {
      const inner = (o.data as { data?: unknown }).data;
      if (typeof inner === 'string' && isHex(inner) && inner.length >= 10) return inner;
    }
    e = o.cause;
  }
  return null;
}

/**
 * Maps a revert (viem error from call/simulate/write, or raw revert data hex) to the Zylo custom
 * error and a short human message. Returns null when no revert data can be found.
 */
export function decodeBookingError(err: unknown): DecodedBookingError | null {
  const raw = typeof err === 'string' && isHex(err) ? (err as Hex) : findRevertData(err);
  if (raw) {
    try {
      const d = decodeErrorResult({ abi: ZYLO_ERRORS_ABI, data: raw });
      const args = (d.args ?? []) as readonly unknown[];
      if (d.errorName === 'Error') return { name: 'Error', args, message: `Reverted: ${String(args[0])}`, raw };
      if (d.errorName === 'Panic') return { name: 'Panic', args, message: `Contract panic (code ${String(args[0])})`, raw };
      return { name: d.errorName, args, message: bookingErrorMessage(d.errorName, args), raw };
    } catch {
      return { name: 'UnknownError', args: [], message: `Reverted with unrecognized data ${raw.slice(0, 10)}`, raw };
    }
  }
  if (err instanceof BaseError) {
    const reverted = err.walk((e) => (e as { data?: { errorName?: string } }).data?.errorName !== undefined) as
      | { data?: { errorName: string; args?: readonly unknown[] } }
      | null;
    if (reverted?.data) {
      const args = reverted.data.args ?? [];
      return { name: reverted.data.errorName, args, message: bookingErrorMessage(reverted.data.errorName, args) };
    }
  }
  return null;
}

/** One-line explanation of any error: decoded Zylo error if possible, else viem's short message. */
export function explainError(err: unknown): string {
  const d = decodeBookingError(err);
  if (d) return `${d.name}: ${d.message}`;
  if (err instanceof BaseError) return err.shortMessage;
  return err instanceof Error ? err.message : String(err);
}

// ------------------------------------------------------------------------------ pre-flight

export interface PreflightResult {
  ok: boolean;
  /** decoded revert when ok=false */
  error?: DecodedBookingError | { name: 'CallFailed'; args: readonly unknown[]; message: string };
  /** raw return data when ok=true */
  returnData?: Hex;
}

/**
 * eth_call of a prepared call from `from` against the latest state: explains a rejection before
 * the user spends gas. A pass does not guarantee success later (state can change).
 */
export async function simulateCall(client: PublicClient, call: PreparedCall, from: Address): Promise<PreflightResult> {
  try {
    const res = await client.call({ account: getAddress(from), to: call.to, data: call.data, value: call.value });
    return { ok: true, returnData: res.data ?? '0x' };
  } catch (e) {
    const decoded = decodeBookingError(e);
    return {
      ok: false,
      error: decoded ?? { name: 'CallFailed', args: [], message: e instanceof BaseError ? e.shortMessage : (e as Error).message },
    };
  }
}

export interface BookPreflight extends PreflightResult {
  call: PreparedCall;
  /** first ticket id the booking would mint (when ok) */
  firstTicketId?: bigint;
}

/** Prepares a booking and simulates it from `from`; explains rejections (cap, sold out, no Agent ID...). */
export async function simulateBook(
  client: PublicClient,
  t: BookingTarget,
  p: { from: Address; event: BookQuote; quantity: number | bigint; channel: string },
): Promise<BookPreflight> {
  const call = prepareBook(t, p);
  const res = await simulateCall(client, call, p.from);
  if (!res.ok || !res.returnData || res.returnData === '0x') return { ...res, call };
  const firstTicketId = decodeFunctionResult({ abi: zyloBookingAbi, functionName: 'book', data: res.returnData });
  return { ...res, call, firstTicketId };
}

// ------------------------------------------------------------------------------ receipts

function amountText(v: unknown, token: TokenInfo): string {
  return formatAmount(BigInt(v as bigint), token);
}

/** One human line per Zylo booking/registry event (null for noise such as Transfer/Locked). */
export function describeZyloEvent(ev: DecodedEvent, token: TokenInfo = BNB_TOKEN): string | null {
  const a = ev.args as Record<string, unknown>;
  switch (ev.eventName) {
    case 'EventCreated':
      return `Created event #${a.eventId} "${sanitizeText(String(a.name), 96)}" (${a.capacity} seats, cap ${a.perWalletCap}/wallet)`;
    case 'EventPaused':
      return `Event #${a.eventId} ${a.paused ? 'paused' : 'resumed'}`;
    case 'EventCanceled':
      return `Event #${a.eventId} canceled by ${a.by}`;
    case 'TicketsBooked': {
      const first = BigInt(a.firstTicketId as bigint);
      const q = BigInt(a.quantity as bigint);
      const range = q === 1n ? `#${first}` : `#${first}–#${first + q - 1n}`;
      return `Booked ${q} ticket(s) ${range} for event #${a.eventId} via "${channelLabel(a.channel as Hex)}", paid ${amountText(a.paid, token)}${a.viaWaitlistOffer ? ' (claimed a waitlist offer)' : ''}`;
    }
    case 'TicketReturned':
      return `Returned ticket #${a.ticketId} (event #${a.eventId}); refund ${amountText(a.refund, token)} to ${a.holder}`;
    case 'TicketRefunded':
      return `Refunded ticket #${a.ticketId} (event #${a.eventId}): ${amountText(a.amount, token)} to ${a.holder}`;
    case 'WaitlistJoined':
      return `${a.wallet} joined the waitlist of event #${a.eventId}`;
    case 'SeatOffered':
      return `Returned seat offered to ${a.wallet} until ${isoTime(a.expiresAt as bigint)}`;
    case 'OfferLapsed':
      return `Offer to ${a.wallet} for event #${a.eventId} ${a.declined ? 'declined' : 'expired'}`;
    case 'SeatReleased':
      return `A seat of event #${a.eventId} was released to everyone`;
    case 'TicketPresented':
      return `Ticket #${a.ticketId} presented on-chain until ${isoTime(a.expiresAt as bigint)}`;
    case 'TicketRedeemed':
      return `Ticket #${a.ticketId} checked in (${REDEEM_METHOD[Number(a.method)] ?? a.method}) by scanner ${a.scanner}`;
    case 'ProceedsWithdrawn':
      return `Organizer ${a.organizer} withdrew ${amountText(a.amount, token)} from event #${a.eventId}`;
    case 'OperatorApproved':
      return `Organizer ${a.operator} approved (attestation ${String(a.attestationRef).slice(0, 10)}…)`;
    case 'OperatorRevoked':
      return `Organizer ${a.operator} revoked`;
    case 'RoleGranted':
      return `${a.operator} granted ${a.role === SCANNER_ROLE ? 'SCANNER' : String(a.role).slice(0, 10)} to ${a.account} (scope ${a.scope === ANY_SCOPE ? 'all events' : `event #${BigInt(a.scope as Hex)}`})`;
    case 'RoleRevoked':
      return `${a.operator} revoked a role from ${a.account}`;
    case 'IntentConsumed':
      return `Signed intent consumed (signer ${a.signer})`;
    case 'CheckInKeySet':
      return `Phone check-in key ${a.key} linked to ${a.wallet} until ${isoTime(a.expiresAt as bigint)}`;
    case 'CheckInKeyRevoked':
      return `Phone check-in key of ${a.wallet} revoked`;
    case 'RoomOpened':
      return `Room #${a.roomId} opened by ${a.host} for event #${a.eventId}: ${a.size} seats held until ${isoTime(a.expiresAt as bigint)} (channel "${channelLabel(a.channel as Hex)}")`;
    case 'RoomInvited':
      return `${a.member} invited to room #${a.roomId}`;
    case 'RoomJoined':
      return `${a.member} joined room #${a.roomId} (${a.joined}/${a.size} paid)`;
    case 'RoomLeft':
      return `${a.member} left room #${a.roomId}; ${amountText(a.refund, token)} refunded`;
    case 'RoomFilled':
      return `Room #${a.roomId} filled: ${a.size} tickets from #${a.firstTicketId} for event #${a.eventId}`;
    case 'RoomDissolved':
      return `Room #${a.roomId} dissolved by ${a.by}; seats returned, members can claim refunds`;
    case 'RoomRefunded':
      return `${a.member} claimed ${amountText(a.amount, token)} back from room #${a.roomId}`;
    default:
      return null;
  }
}

export function describeZyloEvents(events: DecodedEvent[], token: TokenInfo = BNB_TOKEN): string[] {
  return events.map((e) => describeZyloEvent(e, token)).filter((l): l is string => l !== null);
}
