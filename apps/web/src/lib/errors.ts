import { BaseError, InsufficientFundsError, UserRejectedRequestError } from 'viem';
import { decodeBookingError } from './sdk.ts';

export interface Explained {
  /** One-sentence, human explanation. */
  message: string;
  /** Contract error name when the chain rejected the call. */
  errorName?: string;
}

/**
 * Console wording for the few errors where the SDK's CLI-oriented message lacks the next step.
 * Everything else uses the SDK's decoder and messages unchanged.
 */
const CONSOLE_HINTS: Record<string, (args: readonly unknown[]) => string | null> = {
  NotScanner: ([e, a]) => `${String(a)} is not a door scanner for event #${String(e)}. The organizer can add it under the event's Door staff tab.`,
  NothingToWithdraw: ([e]) =>
    `Nothing to withdraw for event #${String(e)} yet. Proceeds unlock at the payout time shown on the event (after returns close, at most 24 hours before the start).`,
  NotApprovedOrganizer: ([a]) => `${String(a)} is not an approved organizer in the OperatorRegistry, so it cannot publish events or withdraw.`,
  NotOrganizer: ([e, a]) => `${String(a)} is not the organizer of event #${String(e)}. Sign in with the wallet that published it.`,
  InvalidEventParams: ([f]) =>
    Number(f) === 9 ? 'A price in US dollars must be above $0, and this network must accept at least one coin like USDT. Make the event free or price it in BNB instead.' : null,
};

export function messageFor(name: string, args: readonly unknown[], fallback: string): string {
  return CONSOLE_HINTS[name]?.(args) || fallback;
}

function rejected(err: unknown): boolean {
  if (err && typeof err === 'object' && (err as { code?: unknown }).code === 4001) return true;
  if (err instanceof BaseError) {
    return Boolean(err.walk((e) => e instanceof UserRejectedRequestError)) || /user rejected|user denied|rejected the request/i.test(err.message);
  }
  return false;
}

export function explainError(err: unknown): Explained {
  if (rejected(err)) return { message: 'You declined the request in your wallet. Nothing was sent.' };
  const decoded = decodeBookingError(err);
  if (decoded && decoded.name !== 'UnknownError') return { message: messageFor(decoded.name, decoded.args, decoded.message), errorName: decoded.name };
  if (err instanceof BaseError) {
    if (err.walk((e) => e instanceof InsufficientFundsError)) return { message: 'Not enough BNB in this wallet for the value plus gas.' };
    return { message: err.shortMessage || err.message };
  }
  if (decoded) return { message: decoded.message, errorName: decoded.name };
  if (err instanceof Error) return { message: err.message };
  return { message: String(err) };
}
