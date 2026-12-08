/**
 * Shared live queries, so every screen uses the same cache keys (moving between screens shows
 * the last value at once, and a finished handoff refreshes all of them).
 */
import type { Address } from 'viem';
import type { TokenInfo } from '@zylo/sdk/browser';
import { deployment } from '../config/network';
import {
  canDissolve,
  loadAllowance,
  loadCoinBalances,
  loadEvent,
  loadEvents,
  loadPaymentOptions,
  loadRoom,
  loadRoomsOf,
  loadTickets,
  loadWaitlist,
  openRoomOf,
  supportsRooms,
  type EventView,
} from '../chain/reads';
import { useLive } from './live';

export function useEvents() {
  return useLive(deployment ? 'events' : null, loadEvents, { minIntervalMs: 12_000 });
}

export function useEvent(eventId: bigint | null) {
  return useLive(deployment && eventId ? `event:${eventId}` : null, () => loadEvent(eventId!), { minIntervalMs: 3_000 });
}

export function useAllowance(eventId: bigint | null, wallet: Address | null) {
  return useLive(deployment && eventId && wallet ? `allow:${eventId}:${wallet}` : null, () => loadAllowance(eventId!, wallet!), { minIntervalMs: 3_000 });
}

export function useWaitlist(eventId: bigint | null, wallet: Address | null) {
  return useLive(deployment && eventId && wallet ? `wait:${eventId}:${wallet}` : null, () => loadWaitlist(eventId!, wallet!), { minIntervalMs: 3_000 });
}

export function useTickets(wallet: Address | null) {
  return useLive(deployment && wallet ? `tickets:${wallet}` : null, () => loadTickets(wallet!), { minIntervalMs: 4_000 });
}

export function useRoomsSupported() {
  return useLive(deployment?.rooms ? 'rooms-supported' : null, supportsRooms, { minIntervalMs: 60_000 });
}

export function useRoomsOf(wallet: Address | null, enabled: boolean) {
  return useLive(enabled && wallet ? `rooms:${wallet}` : null, () => loadRoomsOf(wallet!), { minIntervalMs: 4_000 });
}

export function useRoom(roomId: bigint | null, enabled = true) {
  return useLive(enabled && roomId ? `room:${roomId}` : null, () => loadRoom(roomId!), { minIntervalMs: 2_500 });
}

export function useCanDissolve(roomId: bigint | null, wallet: Address | null, enabled: boolean) {
  return useLive(enabled && roomId && wallet ? `room-dissolve:${roomId}:${wallet}` : null, () => canDissolve(roomId!, wallet!), { minIntervalMs: 4_000 });
}

export function useOpenRoomOf(eventId: bigint | null, wallet: Address | null, enabled: boolean) {
  return useLive(enabled && eventId && wallet ? `open-room:${eventId}:${wallet}` : null, () => openRoomOf(eventId!, wallet!), { minIntervalMs: 4_000 });
}

/** The coins this event takes (US-dollar events: the accepted stablecoins; read once, they're fixed). */
export function usePaymentOptions(e: Pick<EventView, 'paymentToken' | 'token'> | undefined, enabled = true) {
  return useLive(deployment && e && enabled ? `pay-options:${e.paymentToken}` : null, () => loadPaymentOptions(e!), { minIntervalMs: 60_000 });
}

/** The wallet's balance of each coin and what `spender` (ZyloBooking or ZyloRooms) may take of it. */
export function useCoinBalances(wallet: Address | null, tokens: readonly TokenInfo[] | undefined, spender: Address | null) {
  const key = deployment && wallet && spender && tokens && tokens.length > 0 ? `coins:${wallet}:${spender}:${tokens.map((t) => t.address).join(',')}` : null;
  return useLive(key, () => loadCoinBalances(wallet!, tokens!, spender!), { minIntervalMs: 4_000 });
}

export function eventMap(events: EventView[] | undefined): Map<string, EventView> {
  return new Map((events ?? []).map((e) => [String(e.eventId), e]));
}
