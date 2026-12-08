/**
 * Remembers the last waitlist state this phone saw per event, so a silent removal (Queued →
 * None: the wallet couldn't claim when its turn came and was skipped) is shown as "no longer
 * on the waitlist" rather than looking like an error or vanishing without a word.
 */
import type { Address } from 'viem';
import type { WaitStateName } from '@zylo/sdk/browser';
import { network } from '../config/network';
import { getJson, setJson } from '../lib/storage';

export type WaitMark = 'Queued' | 'Offered' | 'Dropped' | 'OfferEnded' | 'Claimed';

interface Entry {
  s: WaitMark;
  held: number;
  at: number;
}

type Memory = Record<string, Entry>;

const cache = new Map<string, Memory>();
const key = (wallet: Address) => `waitlist-seen.${network.chainId}.${wallet.toLowerCase()}`;

export async function loadWaitMemory(wallet: Address): Promise<Memory> {
  const k = key(wallet);
  const hit = cache.get(k);
  if (hit) return hit;
  const m = (await getJson<Memory>(k)) ?? {};
  cache.set(k, m);
  return m;
}

async function save(wallet: Address, m: Memory) {
  cache.set(key(wallet), m);
  await setJson(key(wallet), m);
}

/**
 * Records the state just read and returns the mark to show, if any:
 * Queued → None = Dropped; Offered → None = Claimed (holds more tickets) or OfferEnded.
 */
export async function recordWaitState(wallet: Address, eventId: bigint, state: WaitStateName, heldNow: number): Promise<WaitMark | null> {
  const m = { ...(await loadWaitMemory(wallet)) };
  const id = String(eventId);
  const prev = m[id];
  let mark: WaitMark | null = null;
  if (state === 'Queued' || state === 'Offered') {
    m[id] = { s: state, held: heldNow, at: Date.now() };
  } else if (prev?.s === 'Queued') {
    mark = heldNow > prev.held ? 'Claimed' : 'Dropped';
    m[id] = { s: mark, held: heldNow, at: Date.now() };
  } else if (prev?.s === 'Offered') {
    mark = heldNow > prev.held ? 'Claimed' : 'OfferEnded';
    m[id] = { s: mark, held: heldNow, at: Date.now() };
  } else if (prev && (prev.s === 'Dropped' || prev.s === 'OfferEnded' || prev.s === 'Claimed')) {
    mark = prev.s;
  }
  if (prev?.s !== m[id]?.s) await save(wallet, m);
  return mark === 'Claimed' ? null : mark;
}

export async function dismissWaitMark(wallet: Address, eventId: bigint): Promise<void> {
  const m = { ...(await loadWaitMemory(wallet)) };
  delete m[String(eventId)];
  await save(wallet, m);
}

/** Remembered events still marked Queued/Offered (need a fresh read) or Dropped (show once). */
export async function rememberedEventIds(wallet: Address): Promise<{ eventId: bigint; mark: WaitMark }[]> {
  const m = await loadWaitMemory(wallet);
  return Object.entries(m).map(([id, e]) => ({ eventId: BigInt(id), mark: e.s }));
}

export const WAIT_COPY: Record<'Dropped' | 'OfferEnded', { title: string; body: string }> = {
  Dropped: {
    title: 'You’re no longer on the waitlist',
    body: 'When your turn came, this wallet couldn’t claim a seat (no Agent ID, or already at the limit), so it was skipped. That’s not an error, and nothing was charged. You can join again while the event is sold out.',
  },
  OfferEnded: {
    title: 'Your reserved seat moved on',
    body: 'The offer was declined or ran out of time, so the seat went to the next wallet in line. Nothing was charged.',
  },
};
