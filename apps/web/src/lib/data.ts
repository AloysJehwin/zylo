/**
 * Console reads. Wherever the SDK browser entry covers a read it is used directly (events,
 * tickets, channels, settlement, withdrawable, accepted stablecoins, proceeds per coin); this
 * module only adds what a console page needs on top: display details, the guest ledger with
 * channel + room + coin per ticket, payouts per coin, rooms per event, door staff, and the
 * sign-in role check.
 */
import {
  chainNow,
  channelLabel,
  getRoom,
  roomCount,
  type Room,
  eventCount,
  eventTicketIds,
  getChannelStats,
  getEvent,
  getTicket,
  getUsdStablecoins,
  getWithdrawable,
  getWithdrawableByToken,
  isScanner,
  listEvents,
  operatorRegistryAbi,
  REDEEM_METHOD,
  sanitizeText,
  settlementPolicy,
  type RedeemMethodName,
  SCANNER_ROLE,
  ANY_SCOPE,
  zyloBookingAbi,
  type BookingEvent,
  type BookingTarget,
  type TicketStatusName,
  type TokenInfo,
  type WithdrawableByToken,
} from './sdk.ts';
import { getAbiItem, getAddress, hexToBigInt, type Address, type Hex } from 'viem';
import { publicClient } from './chain.ts';
import { deployment, KNOWN_CHANNELS, network } from './config.ts';
import { isThemeId, themeForSeed, type ThemeId } from './themes.ts';

export type { BookingEvent, TicketStatusName, TokenInfo };

export function requireDeployment() {
  if (!deployment) throw new Error('Zylo is not deployed on this network yet.');
  return deployment;
}

/** Where prepared calls go (built by hand from the bundled deployment JSON). */
export const target: BookingTarget | null = deployment
  ? { chainId: network.chainId, bawChainId: network.bawChainId, booking: deployment.booking, operatorRegistry: deployment.operatorRegistry, rooms: deployment.rooms }
  : null;

export function requireTarget(): BookingTarget {
  if (!target) throw new Error('Zylo is not deployed on this network yet.');
  return target;
}

// ------------------------------------------------------------------ events

export interface EventDisplay {
  venue: string;
  city: string;
  description: string;
  /** https only */
  url: string;
  theme: ThemeId;
}

export interface ZyloEvent extends BookingEvent {
  display: EventDisplay;
}

function str(v: unknown, max: number): string {
  return typeof v === 'string' ? sanitizeText(v, max) : '';
}

export function displayOf(e: BookingEvent): EventDisplay {
  const j = e.details.json ?? {};
  const url = str(j.url, 300);
  const theme = typeof j.theme === 'string' && isThemeId(j.theme) ? j.theme : themeForSeed(Number(e.eventId));
  return {
    venue: str(j.venue, 120),
    city: str(j.city, 80),
    description: str(j.description, 2000),
    url: /^https:\/\/[^\s]+$/i.test(url) ? url : '',
    theme,
  };
}

function withDisplay(e: BookingEvent): ZyloEvent {
  return { ...e, display: displayOf(e) };
}

export async function readEvent(id: bigint): Promise<ZyloEvent> {
  return withDisplay(await getEvent(publicClient, requireDeployment().booking, id));
}

/** Every event on the contract, oldest first (the console sorts and groups). */
export async function readAllEvents(): Promise<ZyloEvent[]> {
  const events = await listEvents(publicClient, requireDeployment().booking, { limit: 200, newestFirst: false });
  return events.map(withDisplay);
}

export async function readEventsOf(organizer: Address): Promise<ZyloEvent[]> {
  const events = await listEvents(publicClient, requireDeployment().booking, { limit: 200, newestFirst: false, organizer });
  return events.map(withDisplay);
}

export async function readEventCount(): Promise<number> {
  return eventCount(publicClient, requireDeployment().booking);
}

/** One coin an event can hold: escrow, active tickets and what is withdrawable now in it. */
export type CoinProceeds = WithdrawableByToken;

export interface EventOverview {
  event: ZyloEvent;
  /** total over every coin (ZyloBooking.withdrawable) */
  withdrawable: bigint;
  /** per coin (paymentTokensOf); null on deployments from before stablecoin payments */
  coins: CoinProceeds[] | null;
  channels: { label: string; bookings: number }[];
}

export async function readOverview(id: bigint): Promise<EventOverview> {
  const booking = requireDeployment().booking;
  const [event, withdrawable, coins, channels] = await Promise.all([
    readEvent(id),
    getWithdrawable(publicClient, booking, id),
    getWithdrawableByToken(publicClient, booking, id).catch(() => null),
    getChannelStats(publicClient, booking, id, KNOWN_CHANNELS.map((c) => c.label)),
  ]);
  return { event, withdrawable, coins, channels: channels.map((c) => ({ label: c.label, bookings: c.bookings })) };
}

// ------------------------------------------------------------------ coins

/**
 * The USD stablecoins this deployment accepts, in contract order (fixed at deployment; the SDK
 * caches them). Rejects on deployments from before stablecoin payments.
 */
export function readUsdStablecoins(): Promise<TokenInfo[]> {
  return getUsdStablecoins(publicClient, requireDeployment().booking);
}

/** Symbol of a coin address: BNB for address(0), else from `known` (the accepted stablecoins), else a short address. */
export function coinSymbol(address: Address, known: readonly TokenInfo[] = []): string {
  if (/^0x0{40}$/i.test(address)) return 'BNB';
  return known.find((t) => t.address.toLowerCase() === address.toLowerCase())?.symbol ?? `${address.slice(0, 6)}…${address.slice(-4)}`;
}

const proceedsWithdrawn = getAbiItem({ abi: zyloBookingAbi, name: 'ProceedsWithdrawn' });
const payoutCache = new Map<string, Promise<Map<string, bigint> | null>>();

/**
 * What the organizer has withdrawn from an event, per coin (lowercase address → amount), from
 * ProceedsWithdrawn logs. Cached until `withdrawn` (the on-chain total) changes. null when the
 * RPC refuses the log range.
 */
export function readPayoutsByCoin(eventId: bigint, withdrawn: bigint): Promise<Map<string, bigint> | null> {
  const key = `${eventId}:${withdrawn}`;
  const hit = payoutCache.get(key);
  if (hit) return hit;
  const d = requireDeployment();
  const load = publicClient
    .getLogs({ address: d.booking, event: proceedsWithdrawn, args: { eventId }, fromBlock: d.deployedAtBlock, toBlock: 'latest' })
    .then((logs) => {
      const out = new Map<string, bigint>();
      for (const l of logs) {
        const a = l.args as { amount?: bigint; paymentToken?: Address };
        if (a.amount === undefined || !a.paymentToken) continue;
        const k = a.paymentToken.toLowerCase();
        out.set(k, (out.get(k) ?? 0n) + a.amount);
      }
      return out;
    })
    .catch(() => null);
  payoutCache.set(key, load);
  return load;
}

/** Phase used for chips and grouping (the SDK's saleState plus "started" / "ended"). */
export type EventPhase = 'canceled' | 'paused' | 'organizer-revoked' | 'upcoming' | 'on-sale' | 'sold-out' | 'sales-ended' | 'live' | 'ended';

export function phaseOf(e: BookingEvent, now: number): EventPhase {
  if (e.canceled) return 'canceled';
  if (now >= e.startsAt + 6 * 3600) return 'ended';
  if (now >= e.startsAt) return 'live';
  return e.saleState;
}

export const PHASE_LABEL: Record<EventPhase, string> = {
  canceled: 'Canceled',
  paused: 'Sales paused',
  'organizer-revoked': 'Organizer suspended',
  upcoming: 'Sales open soon',
  'on-sale': 'On sale',
  'sold-out': 'Sold out',
  'sales-ended': 'Sales closed',
  live: 'Happening now',
  ended: 'Ended',
};

export const PHASE_TONE: Record<EventPhase, '' | 'chip-ok' | 'chip-bad' | 'chip-warn' | 'chip-tint'> = {
  canceled: 'chip-bad',
  paused: 'chip-warn',
  'organizer-revoked': 'chip-bad',
  upcoming: '',
  'on-sale': 'chip-ok',
  'sold-out': 'chip-tint',
  'sales-ended': '',
  live: 'chip-tint',
  ended: '',
};

// ------------------------------------------------------------------ rooms (v0.3)

export type { Room as RoomView, RoomStatusName as RoomStatus } from './sdk.ts';

/** Rooms opened for an event, newest first (up to 500 scanned). null when this deployment has no ZyloRooms. */
export async function readRooms(eventId: bigint): Promise<Room[] | null> {
  const rooms = requireDeployment().rooms;
  if (!rooms) return null;
  const [count, now] = await Promise.all([roomCount(publicClient, rooms), chainNow(publicClient)]);
  const ids: bigint[] = [];
  for (let i = count; i >= 1 && ids.length < 500; i--) ids.push(BigInt(i));
  const all = await Promise.all(ids.map((id) => getRoom(publicClient, rooms, id, { now }).catch(() => null)));
  return all.filter((r): r is Room => r !== null && r.eventId === eventId);
}

// ------------------------------------------------------------------ guest ledger

export interface LedgerRow {
  ticketId: bigint;
  /** who booked it (tickets cannot be transferred, so also the holder while active) */
  wallet: Address;
  holder: Address | null;
  status: TicketStatusName;
  /** null when the booking log could not be read (public RPC log limits) */
  channel: string | null;
  viaWaitlist: boolean;
  roomId: bigint | null;
  /** how a redeemed ticket was checked in (from TicketRedeemed logs; null if unknown) */
  checkIn: { method: RedeemMethodName; scanner: Address } | null;
  /** the coin the ticket was paid with; returns and refunds go back in it */
  paidToken: TokenInfo;
}

/** Door-staff names for the contract's RedeemMethod. */
export const REDEEM_METHOD_LABEL: Record<RedeemMethodName, string> = {
  None: 'Unknown',
  SignedCheckIn: 'Wallet proof',
  OnChainPresentation: 'Posted on-chain',
  CheckInKey: 'Phone key',
};

const ticketsBooked = getAbiItem({ abi: zyloBookingAbi, name: 'TicketsBooked' });
const ticketRedeemed = getAbiItem({ abi: zyloBookingAbi, name: 'TicketRedeemed' });

/** TicketRedeemed logs for one event: method + scanner per ticket. null if the RPC refuses the range. */
async function readRedemptions(eventId: bigint): Promise<Map<bigint, { method: RedeemMethodName; scanner: Address }> | null> {
  const d = requireDeployment();
  try {
    const logs = await publicClient.getLogs({ address: d.booking, event: ticketRedeemed, args: { eventId }, fromBlock: d.deployedAtBlock, toBlock: 'latest' });
    const out = new Map<bigint, { method: RedeemMethodName; scanner: Address }>();
    for (const l of logs) {
      const a = l.args as { ticketId: bigint; scanner: Address; method: number };
      out.set(a.ticketId, { method: REDEEM_METHOD[a.method] ?? 'None', scanner: getAddress(a.scanner) });
    }
    return out;
  } catch {
    return null;
  }
}

interface Booked {
  first: bigint;
  quantity: bigint;
  channel: string;
  viaWaitlist: boolean;
}

/** TicketsBooked logs for one event: channel per ticket range. null if the RPC refuses the range. */
async function readBookings(eventId: bigint): Promise<Booked[] | null> {
  const d = requireDeployment();
  try {
    const logs = await publicClient.getLogs({
      address: d.booking,
      event: ticketsBooked,
      args: { eventId },
      fromBlock: d.deployedAtBlock,
      toBlock: 'latest',
    });
    return logs.map((l) => {
      const a = l.args as { channel: Hex; firstTicketId: bigint; quantity: bigint; viaWaitlistOffer: boolean };
      return { first: a.firstTicketId, quantity: a.quantity, channel: channelLabel(a.channel), viaWaitlist: a.viaWaitlistOffer };
    });
  } catch {
    return null;
  }
}

/** Every ticket of an event in booking order (eventTickets in one call), with channel and room. */
export async function readLedger(eventId: bigint, rooms: Room[] | null): Promise<LedgerRow[]> {
  const booking = requireDeployment().booking;
  const [ids, bookings, redemptions] = await Promise.all([eventTicketIds(publicClient, booking, eventId), readBookings(eventId), readRedemptions(eventId)]);
  const tickets = await Promise.all(ids.map((id) => getTicket(publicClient, booking, id)));
  const roomOf = (id: bigint): bigint | null => {
    for (const r of rooms ?? []) {
      if (r.status === 'Filled' && r.firstTicketId !== null && id >= r.firstTicketId && id < r.firstTicketId + BigInt(r.size)) return r.roomId;
    }
    return null;
  };
  return tickets.map((t) => {
    const b = bookings?.find((x) => t.ticketId >= x.first && t.ticketId < x.first + x.quantity);
    return {
      ticketId: t.ticketId,
      wallet: t.buyer,
      holder: t.holder,
      status: t.status,
      channel: bookings ? (b?.channel ?? null) : null,
      viaWaitlist: b?.viaWaitlist ?? false,
      roomId: roomOf(t.ticketId),
      checkIn: t.status === 'Redeemed' ? (redemptions?.get(t.ticketId) ?? null) : null,
      paidToken: t.paidToken,
    };
  });
}

// ------------------------------------------------------------------ door staff

export interface DoorStaff {
  account: Address;
  /** null = every event of this organizer */
  eventId: bigint | null;
  scope: Hex;
}

const roleGranted = getAbiItem({ abi: operatorRegistryAbi, name: 'RoleGranted' });
const roleRevoked = getAbiItem({ abi: operatorRegistryAbi, name: 'RoleRevoked' });

/**
 * Current scanner grants of an organizer, rebuilt from RoleGranted / RoleRevoked logs and
 * confirmed with hasRole. null when the RPC refuses the log range.
 */
export async function readDoorStaff(organizer: Address): Promise<DoorStaff[] | null> {
  const d = requireDeployment();
  const filter = { address: d.operatorRegistry, args: { operator: organizer, role: SCANNER_ROLE }, fromBlock: d.deployedAtBlock, toBlock: 'latest' as const };
  let granted;
  let revoked;
  try {
    [granted, revoked] = await Promise.all([
      publicClient.getLogs({ ...filter, event: roleGranted }),
      publicClient.getLogs({ ...filter, event: roleRevoked }),
    ]);
  } catch {
    return null;
  }
  const ordered = [...granted.map((l) => ({ l, on: true })), ...revoked.map((l) => ({ l, on: false }))].sort((a, b) =>
    a.l.blockNumber === b.l.blockNumber ? (a.l.logIndex ?? 0) - (b.l.logIndex ?? 0) : Number((a.l.blockNumber ?? 0n) - (b.l.blockNumber ?? 0n)),
  );
  const current = new Map<string, { scope: Hex; account: Address }>();
  for (const { l, on } of ordered) {
    const a = l.args as { scope: Hex; account: Address };
    const key = `${a.scope}:${a.account.toLowerCase()}`;
    if (on) current.set(key, { scope: a.scope, account: getAddress(a.account) });
    else current.delete(key);
  }
  const list = [...current.values()];
  const still = await Promise.all(
    list.map((s) =>
      publicClient.readContract({ address: d.operatorRegistry, abi: operatorRegistryAbi, functionName: 'hasRole', args: [organizer, SCANNER_ROLE, s.scope, s.account] }),
    ),
  );
  return list
    .filter((_, i) => still[i])
    .map((s) => ({ account: s.account, scope: s.scope, eventId: s.scope === ANY_SCOPE ? null : hexToBigInt(s.scope) }));
}

export function readIsScanner(eventId: bigint, account: Address): Promise<boolean> {
  return isScanner(publicClient, requireDeployment().booking, eventId, account);
}

// ------------------------------------------------------------------ access (sign-in role)

export interface Access {
  organizer: boolean;
  /** events this wallet may redeem tickets for */
  scannerEvents: bigint[];
}

export async function readIsOperator(account: Address): Promise<boolean> {
  const d = requireDeployment();
  return publicClient.readContract({ address: d.operatorRegistry, abi: operatorRegistryAbi, functionName: 'isActiveOperator', args: [account] });
}

/** What a wallet may do in the console: approved organizer, and/or scanner for some events. */
export async function readAccess(wallet: Address): Promise<Access> {
  const booking = requireDeployment().booking;
  const [organizer, count] = await Promise.all([readIsOperator(wallet), eventCount(publicClient, booking)]);
  const ids = Array.from({ length: Math.min(count, 300) }, (_, i) => BigInt(count - i));
  const flags = await Promise.all(ids.map((id) => isScanner(publicClient, booking, id, wallet).catch(() => false)));
  return { organizer, scannerEvents: ids.filter((_, i) => flags[i]).reverse() };
}

// ------------------------------------------------------------------ policy wording

/**
 * The SDK's one-sentence refund/settlement policy, plus what changes once the organizer can be
 * paid: after any withdrawal the event can no longer be canceled, so tickets booked from then on
 * (if sales are still open) carry no cancellation refund.
 */
export function policyText(e: BookingEvent, fmt: (unix: number) => string, now: number): string {
  const base = settlementPolicy(e, fmt).text;
  if (e.canceled) return base;
  if (e.withdrawn > 0n) return `${base} The organizer has withdrawn proceeds, so the event can no longer be canceled: tickets booked now have no cancellation refund.`;
  if (now >= e.settlesAt) return `${base} Once the organizer withdraws, the event can no longer be canceled, so tickets booked after that have no cancellation refund.`;
  return base;
}

