/**
 * The refund promise of an event, in one line. Until settlesAt the money stays in escrow and a
 * cancellation refunds every unused ticket in full. From settlesAt the organizer may withdraw,
 * and once they have, a cancellation can't refund: the app then says so plainly.
 */
import { settlementPolicy } from '@zylo/sdk/browser';
import { formatDateTime } from '../lib/format';
import type { EventView } from './reads';

export const NO_REFUNDS = 'No refunds: the organizer has been paid.';

/** Past settlesAt (judged by chain time at the last read). */
export function isSettled(e: Pick<EventView, 'now' | 'settlesAt'>): boolean {
  return e.now >= e.settlesAt;
}

/** "Full refund until X; organizer is paid at Y; …" or the no-refunds line once settled. */
export function refundLine(e: EventView): string {
  if (isSettled(e)) return NO_REFUNDS;
  const t = settlementPolicy(e, formatDateTime).text;
  return `${t.charAt(0).toUpperCase()}${t.slice(1)}`;
}

/** What a cancellation means for a ticket of this event right now. */
export function cancelLine(e: EventView): string {
  return isSettled(e) ? NO_REFUNDS : 'If the event is canceled, every unused ticket gets 100% back.';
}
