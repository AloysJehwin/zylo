import { formatEther, type Address } from 'viem';
import { BNB_TOKEN, formatAmount, formatUsd, isAnyUsd, type TokenInfo } from './sdk.ts';

/** "0.001 BNB", "Free" for zero. Trims trailing zeros, keeps up to 6 decimals. */
export function formatBnb(wei: bigint, opts: { free?: string; unit?: boolean } = {}): string {
  if (wei === 0n && opts.free !== undefined) return opts.free;
  const raw = formatEther(wei);
  const [whole, frac = ''] = raw.split('.');
  const trimmed = frac.slice(0, 6).replace(/0+$/, '');
  const num = trimmed ? `${whole}.${trimmed}` : (whole ?? '0');
  const shown = wei > 0n && num === '0' ? '<0.000001' : num;
  return opts.unit === false ? shown : `${shown} BNB`;
}

/**
 * An amount in a price unit: "0.01 BNB" (console rounding), "$12.50" for a US-dollar event (a
 * total over every coin its guests paid with), "$5 USDT" for one stablecoin, "5 CAKE".
 */
export function formatMoney(amount: bigint, token: TokenInfo = BNB_TOKEN): string {
  if (token.native) return formatBnb(amount);
  if (isAnyUsd(token.address)) return formatUsd(amount, token.decimals);
  return formatAmount(amount, token);
}

/** Like formatMoney, but a stablecoin amount reads "$5" (for rows that already name the coin). */
export function formatCoinAmount(amount: bigint, token: TokenInfo): string {
  return token.usd ? formatUsd(amount, token.decimals) : formatMoney(amount, token);
}

export function shortAddress(address: string, chars = 4): string {
  if (address.length < 2 + chars * 2) return address;
  return `${address.slice(0, 2 + chars)}…${address.slice(-chars)}`;
}

export function shortHex(hex: string, chars = 6): string {
  return hex.length > 2 + chars * 2 ? `${hex.slice(0, 2 + chars)}…${hex.slice(-chars)}` : hex;
}

const dateFmt = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const dayFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric' });
const monthFmt = new Intl.DateTimeFormat(undefined, { month: 'short' });
const weekdayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });

export function toDate(sec: bigint | number): Date {
  return new Date(Number(sec) * 1000);
}

export function formatDateTime(sec: bigint | number): string {
  return dateFmt.format(toDate(sec));
}

export function dateParts(sec: bigint | number) {
  const d = toDate(sec);
  return { day: dayFmt.format(d), month: monthFmt.format(d), weekday: weekdayFmt.format(d), time: timeFmt.format(d) };
}

/** "in 3 days", "2 h ago" */
export function relativeTime(sec: bigint | number, nowSec: number): string {
  const diff = Number(sec) - nowSec;
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  if (abs < 60) return rtf.format(diff, 'second');
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86_400) return rtf.format(Math.round(diff / 3600), 'hour');
  return rtf.format(Math.round(diff / 86_400), 'day');
}

/** "12:05" / "1:02:03" countdown, never negative. */
export function countdown(secondsLeft: number): string {
  const s = Math.max(0, Math.floor(secondsLeft));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = String(m).padStart(h ? 2 : 1, '0');
  const ss = String(r).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatDuration(seconds: number): string {
  if (seconds % 86_400 === 0) return plural(seconds / 86_400, 'day');
  if (seconds % 3600 === 0) return plural(seconds / 3600, 'hour');
  if (seconds % 60 === 0) return plural(seconds / 60, 'minute');
  return plural(seconds, 'second');
}

export function plural(n: number | bigint, word: string, pluralWord = `${word}s`): string {
  return `${n} ${BigInt(n) === 1n ? word : pluralWord}`;
}

export function percentBps(bps: number): string {
  const pct = bps / 100;
  return `${Number.isInteger(pct) ? pct : pct.toFixed(2)}%`;
}

export function addressEq(a: Address | string | null | undefined, b: Address | string | null | undefined): boolean {
  return Boolean(a && b && a.toLowerCase() === b.toLowerCase());
}

export function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}
