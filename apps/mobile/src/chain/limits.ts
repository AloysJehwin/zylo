/** Protocol limits the guest app shows or enforces before handing a call to the wallet. */
import {
  DEFAULT_CHECK_IN_KEY_TTL_SECONDS,
  MAX_CHECK_IN_KEY_TTL_SECONDS,
  MAX_CHECK_IN_TTL_SECONDS,
  MAX_ROOM_SIZE,
  MAX_ROOM_TTL_SECONDS,
} from '@zylo/sdk/browser';

/** A room is the host plus 1–5 friends. */
export const MAX_ROOM_FRIENDS = MAX_ROOM_SIZE - 1;
/** Rooms stay open at most 24 h (and never past the end of sales). */
export { MAX_ROOM_TTL_SECONDS };
/** setCheckInKey: expiry at most 90 days ahead; the app offers 30 by default. */
export const MAX_KEY_TTL_DAYS = MAX_CHECK_IN_KEY_TTL_SECONDS / 86_400;
export const DEFAULT_KEY_TTL_DAYS = DEFAULT_CHECK_IN_KEY_TTL_SECONDS / 86_400;
/** KeyCheckIn proofs: now <= deadline <= now + 600 s. */
export const KEY_CHECK_IN_MAX_TTL = MAX_CHECK_IN_TTL_SECONDS;
