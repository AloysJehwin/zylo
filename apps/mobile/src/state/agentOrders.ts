/**
 * Standing orders for the booking agent ("watch the launch and book when seats open"), saved on
 * this phone per wallet. An order is only a reminder to re-plan: it never sends anything. When it
 * becomes bookable the agent says so, and the guest approves in their own wallet as usual.
 */
import type { Address } from 'viem';
import type { AgentIntent, AgentPriceLimit } from '@zylo/sdk/browser';
import { network } from '../config/network';
import { getJson, setJson } from '../lib/storage';

export interface StandingOrder {
  id: string;
  /** decimal event id (JSON has no bigint) */
  eventId: string;
  eventName: string;
  quantity: number;
  /** coin symbol the guest named or picked ('BNB', 'USDT', …); null lets the agent pick */
  coin: string | null;
  maxPrice: AgentPriceLimit | null;
  /** the original request, as typed */
  request: string;
  /** ms since epoch */
  createdAt: number;
}

/** Kept small: the native secure store is meant for short values. */
export const MAX_ORDERS = 6;

const key = (wallet: Address) => `agent-orders.${network.chainId}.${wallet.toLowerCase()}`;

function valid(o: unknown): o is StandingOrder {
  if (!o || typeof o !== 'object') return false;
  const x = o as Partial<StandingOrder>;
  return typeof x.id === 'string' && typeof x.eventId === 'string' && /^\d{1,30}$/.test(x.eventId) && typeof x.quantity === 'number' && x.quantity >= 1 && typeof x.createdAt === 'number';
}

export async function loadOrders(wallet: Address): Promise<StandingOrder[]> {
  const raw = await getJson<unknown>(key(wallet));
  return Array.isArray(raw) ? raw.filter(valid).map((o) => ({ ...o, eventName: String(o.eventName ?? ''), request: String(o.request ?? ''), coin: o.coin ?? null, maxPrice: o.maxPrice ?? null })) : [];
}

export function saveOrders(wallet: Address, orders: StandingOrder[]): Promise<void> {
  return setJson(key(wallet), orders.slice(0, MAX_ORDERS));
}

/** The intent an order re-plans with: watch one event, the saved quantity, coin and price limit. */
export function orderIntent(o: StandingOrder): AgentIntent {
  return {
    kind: 'watch',
    text: o.request,
    quantity: o.quantity,
    coin: o.coin,
    free: false,
    cheapest: false,
    soonest: false,
    maxPrice: o.maxPrice,
    when: null,
    eventId: BigInt(o.eventId),
    words: [],
  };
}
