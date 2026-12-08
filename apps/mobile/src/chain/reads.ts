/**
 * Read-only chain access for the guest app, on top of the SDK browser entry. Everything read
 * from chain (names, details) is untrusted display data.
 */
import { erc20Abi, getAddress, zeroAddress, type Address } from 'viem';
import {
  canDissolve as sdkCanDissolve,
  chainNow,
  getBookingAllowance,
  getCheckInKey,
  getEvent,
  getMemberState,
  getRoom,
  getWaitlistStatus,
  listEvents,
  listTickets,
  openRoomOf as sdkOpenRoomOf,
  paymentOptions,
  paymentReadiness,
  roomsOf,
  watchCheckInKeyRegistrations,
  zyloRoomsAbi,
  type BookingAllowance,
  type BookingEvent,
  type CheckInKeyWatcher,
  type MemberStateName,
  type Room,
  type TicketWithEvent,
  type TokenInfo,
  type WaitlistInfo,
} from '@zylo/sdk/browser';
import { zyloBookingAbi } from '@zylo/sdk/abis';
import { deployment } from '../config/network';
import { coverTheme, detailsText, type CoverTheme } from '../theme/cover';
import { logsClient, publicClient } from './client';

function need() {
  if (!deployment) throw new Error('Zylo is not deployed on this network in this build.');
  return deployment;
}

// ------------------------------------------------------------------ feature detection

let phoneKeysProbe: Promise<boolean> | null = null;
let roomsProbe: Promise<boolean> | null = null;

/** Does this deployment have setCheckInKey / checkInKeyOf (contracts v0.3)? */
export function supportsPhoneKeys(): Promise<boolean> {
  if (!deployment) return Promise.resolve(false);
  phoneKeysProbe ??= getCheckInKey(publicClient, deployment.booking, zeroAddress, { now: 0 })
    .then(() => true)
    .catch(() => {
      phoneKeysProbe = null; // retry later (could be a network error)
      return false;
    });
  return phoneKeysProbe;
}

/** Does this deployment have a ZyloRooms contract wired to the booking contract? */
export function supportsRooms(): Promise<boolean> {
  const d = deployment;
  if (!d?.rooms) return Promise.resolve(false);
  roomsProbe ??= publicClient
    .readContract({ address: d.rooms, abi: zyloRoomsAbi, functionName: 'BOOKING' })
    .then((b) => b.toLowerCase() === d.booking.toLowerCase())
    .catch(() => {
      roomsProbe = null;
      return false;
    });
  return roomsProbe;
}

// ------------------------------------------------------------------ events

export interface EventView extends BookingEvent {
  /** seats held by open rooms (not bookable, not yet tickets) */
  roomHeld: number;
  venue: string | null;
  description: string | null;
  theme: CoverTheme;
  /** sales over, or the event already started */
  isPast: boolean;
}

function enrich(e: BookingEvent): EventView {
  const text = detailsText(e.details.json);
  return {
    ...e,
    roomHeld: e.roomHeldSeats ?? 0,
    venue: text.venue,
    description: text.description,
    theme: coverTheme({ id: e.eventId, name: e.name, venue: text.venue, accent: text.accent }),
    isPast: e.canceled || e.now >= e.startsAt,
  };
}

export async function loadEvents(): Promise<EventView[]> {
  const d = need();
  const events = await listEvents(publicClient, d.booking, { limit: 200, newestFirst: true });
  return events.map(enrich);
}

export async function loadEvent(eventId: bigint): Promise<EventView> {
  return enrich(await getEvent(publicClient, need().booking, eventId));
}

/** Upcoming first (soonest start, then newest), past and canceled after. */
export function sortForDiscover(events: EventView[]): { upcoming: EventView[]; past: EventView[] } {
  const upcoming = events.filter((e) => !e.isPast).sort((a, b) => a.startsAt - b.startsAt || Number(b.eventId - a.eventId));
  const past = events.filter((e) => e.isPast).sort((a, b) => b.startsAt - a.startsAt);
  return { upcoming, past };
}

// ------------------------------------------------------------------ wallet state

export function isAgentIdHolder(wallet: Address): Promise<boolean> {
  return publicClient.readContract({ address: need().booking, abi: zyloBookingAbi, functionName: 'isAgentIdHolder', args: [getAddress(wallet)] });
}

export function loadAllowance(eventId: bigint, wallet: Address): Promise<BookingAllowance> {
  return getBookingAllowance(publicClient, need().booking, eventId, wallet);
}

export function loadWaitlist(eventId: bigint, wallet: Address): Promise<WaitlistInfo> {
  return getWaitlistStatus(publicClient, need().booking, eventId, wallet);
}

export function loadTickets(wallet: Address): Promise<TicketWithEvent[]> {
  return listTickets(publicClient, need().booking, wallet, { limit: 200 });
}

export async function ticketIdsOf(wallet: Address): Promise<bigint[]> {
  return [...(await publicClient.readContract({ address: need().booking, abi: zyloBookingAbi, functionName: 'ticketsOf', args: [getAddress(wallet)] }))];
}

export interface OnchainKey {
  key: Address;
  expiresAt: number;
  /** registered and unexpired at chain time */
  active: boolean;
}

/** The wallet's registered phone check-in key, null when none (or revoked). */
export async function checkInKeyOf(wallet: Address): Promise<OnchainKey | null> {
  const k = await getCheckInKey(publicClient, need().booking, wallet);
  return k.key && k.expiresAt !== null ? { key: k.key, expiresAt: k.expiresAt, active: k.active } : null;
}

/**
 * Watches for the wallet that registers this phone's pending `key` (CheckInKeySet logs from the
 * block the key was made, each wallet re-read with checkInKeyOf). The app never asks for the
 * address and never connects to the wallet.
 */
export function keyRegistrationWatcher(key: Address, fromBlock: bigint): CheckInKeyWatcher {
  return watchCheckInKeyRegistrations(logsClient, need().booking, key, { fromBlock });
}

/** The latest block number, uncached. */
export function latestBlock(): Promise<bigint> {
  return publicClient.getBlockNumber({ cacheTime: 0 });
}

/** Waitlist entries (queued or offered) across all events, for My tickets. */
export async function loadWaitlistEntries(events: EventView[], wallet: Address): Promise<{ event: EventView; status: WaitlistInfo }[]> {
  const candidates = events.filter((e) => !e.canceled && e.waitlistLength + e.reservedOffers > 0);
  const statuses = await Promise.all(candidates.map((e) => loadWaitlist(e.eventId, wallet).catch(() => null)));
  return candidates
    .map((event, i) => ({ event, status: statuses[i] }))
    .filter((x): x is { event: EventView; status: WaitlistInfo } => !!x.status && x.status.state !== 'None');
}

// ------------------------------------------------------------------ paying

/**
 * The coins a guest can pay this event with: BNB events → [BNB], a single-token event → [it],
 * US-dollar events → the deployment's accepted stablecoins (fixed at deployment).
 */
export function loadPaymentOptions(e: Pick<EventView, 'paymentToken' | 'token'>): Promise<TokenInfo[]> {
  return paymentOptions(publicClient, need().booking, e);
}

export interface CoinBalance {
  token: TokenInfo;
  balance: bigint;
  /** what `spender` may take from the wallet now (BNB: unlimited, nothing to approve) */
  allowance: bigint;
}

/** The wallet's balance of each coin, and what a Zylo contract (`spender`) may take of it. */
export function loadCoinBalances(wallet: Address, tokens: readonly TokenInfo[], spender: Address): Promise<CoinBalance[]> {
  return Promise.all(
    tokens.map(async (token) => {
      const r = await paymentReadiness(publicClient, { wallet, token, spender, amount: 0n });
      return { token, balance: r.balance, allowance: r.allowance };
    }),
  );
}

/** ERC-20 allowance(owner, spender). */
export function allowanceOf(token: Address, owner: Address, spender: Address): Promise<bigint> {
  return publicClient.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [getAddress(owner), getAddress(spender)] });
}

// ------------------------------------------------------------------ rooms

export type RoomView = Room;
export type { MemberStateName };

export function roomsAddress(): Address {
  const r = need().rooms;
  if (!r) throw new Error('Rooms are not available on this deployment yet.');
  return r;
}

export function loadRoom(roomId: bigint): Promise<RoomView> {
  return getRoom(publicClient, roomsAddress(), roomId);
}

export function roomIdsOf(wallet: Address): Promise<bigint[]> {
  return roomsOf(publicClient, roomsAddress(), wallet);
}

/** Rooms the wallet hosts or was invited to, newest first. One bad room never hides the rest. */
export async function loadRoomsOf(wallet: Address): Promise<RoomView[]> {
  const [ids, now] = await Promise.all([roomIdsOf(wallet), chainNow(publicClient)]);
  const rooms = await Promise.all([...ids].reverse().map((id) => getRoom(publicClient, roomsAddress(), id, { now }).catch(() => null)));
  return rooms.filter((r): r is RoomView => r !== null);
}

/** The host's open room for an event, or null. */
export function openRoomOf(eventId: bigint, host: Address): Promise<bigint | null> {
  return sdkOpenRoomOf(publicClient, roomsAddress(), eventId, host);
}

export function canDissolve(roomId: bigint, caller: Address): Promise<boolean> {
  return sdkCanDissolve(publicClient, roomsAddress(), roomId, caller);
}

export function memberStateOf(roomId: bigint, wallet: Address): Promise<MemberStateName> {
  return getMemberState(publicClient, roomsAddress(), roomId, wallet);
}

/** Latest block timestamp (falls back to the device clock when the RPC is unreachable). */
export async function chainTime(): Promise<number> {
  try {
    const b = await publicClient.getBlock({ blockTag: 'latest' });
    return Number(b.timestamp);
  } catch {
    return Math.floor(Date.now() / 1000);
  }
}

/**
 * "Now" for signing door check-ins: chain time when the RPC answers quickly (the contract and
 * the scanner judge deadlines by block time), else the device clock so check-in works offline.
 */
export async function signingNow(timeoutMs = 2000): Promise<{ now: number; source: 'chain' | 'device' }> {
  const device = Math.floor(Date.now() / 1000);
  const chain = await Promise.race([
    publicClient.getBlock({ blockTag: 'latest' }).then((b) => Number(b.timestamp)).catch(() => null),
    new Promise<null>((r) => setTimeout(() => r(null), timeoutMs)),
  ]);
  return chain === null ? { now: device, source: 'device' } : { now: chain, source: 'chain' };
}

// ------------------------------------------------------------------ booking agent

/** The wallet's BNB balance (what pays a BNB event, and the network fee). */
export function loadNativeBalance(wallet: Address): Promise<bigint> {
  return publicClient.getBalance({ address: getAddress(wallet) });
}
