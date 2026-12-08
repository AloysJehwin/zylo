/**
 * Error text a guest can act on. RPC and library errors are long and technical (URLs, request
 * bodies, stack details); production builds show one plain sentence instead. Development builds
 * keep the raw message so problems stay debuggable.
 */
import { BaseError, HttpRequestError, TimeoutError } from 'viem';
import { decodeBookingError } from '@zylo/sdk/browser';
import { network } from '../config/network';

const MAX = 220;

function isNetworkFailure(e: unknown): boolean {
  if (e instanceof BaseError) {
    const hit = e.walk((x) => x instanceof HttpRequestError || x instanceof TimeoutError);
    if (hit) return true;
  }
  const msg = e instanceof Error ? e.message : String(e);
  return /network request failed|failed to fetch|fetch failed|load failed|timed? ?out|ECONN|ENOTFOUND/i.test(msg);
}

export function friendlyError(e: unknown): string {
  const decoded = decodeBookingError(e);
  if (decoded) return decoded.message;
  if (isNetworkFailure(e)) return `Can’t reach ${network.label} right now. Check your connection and try again.`;
  if (__DEV__) return e instanceof Error ? e.message : String(e);
  const msg = e instanceof BaseError ? e.shortMessage : e instanceof Error ? e.message : String(e);
  return msg.length > MAX ? `${msg.slice(0, MAX - 1)}…` : msg;
}
