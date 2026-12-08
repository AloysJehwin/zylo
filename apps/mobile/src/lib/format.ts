import { formatEther, getAddress, isAddress, type Address } from 'viem';

/** "0.002 BNB" with trailing zeros trimmed; "Free" for zero when asked. */
export function formatBnb(wei: bigint, opts: { free?: string; symbol?: string } = {}): string {
  if (wei === 0n && opts.free) return opts.free;
  const s = formatEther(wei);
  const [int, frac = ''] = s.split('.');
  const trimmed = frac.replace(/0+$/, '').slice(0, 8);
  return `${int}${trimmed ? `.${trimmed}` : ''} ${opts.symbol ?? 'BNB'}`;
}

export function plural(n: number | bigint, word: string, pluralWord = `${word}s`): string {
  const v = Number(n);
  return `${v} ${v === 1 ? word : pluralWord}`;
}

export function shortAddress(a: string | null | undefined, chars = 4): string {
  if (!a) return '';
  return `${a.slice(0, 2 + chars)}…${a.slice(-chars)}`;
}

const d = (s: number) => new Date(s * 1000);

export function formatDay(s: number): string {
  return d(s).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

export function formatTime(s: number): string {
  return d(s).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

export function formatDateTime(s: number): string {
  return `${formatDay(s)}, ${formatTime(s)}`;
}

export function formatLongDate(s: number): string {
  return d(s).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
}

export function monthShort(s: number): string {
  return d(s).toLocaleDateString(undefined, { month: 'short' }).toUpperCase();
}

export function dayOfMonth(s: number): string {
  return String(d(s).getDate());
}

/** "2d 4h", "3h 12m", "4m 05s", "0s". */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const days = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (days > 0) return `${days}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${String(sec).padStart(2, '0')}s`;
  return `${sec}s`;
}

/** A policy length in words: "30 minutes", "2 hours", "1 hour 30 minutes", "3 days". */
export function formatSpan(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return plural(s, 'second');
  const days = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (days > 0) return h > 0 ? `${plural(days, 'day')} ${plural(h, 'hour')}` : plural(days, 'day');
  if (h > 0) return m > 0 ? `${plural(h, 'hour')} ${plural(m, 'minute')}` : plural(h, 'hour');
  return plural(m, 'minute');
}

/** "in 3 days", "in 2h 10m", "5m ago". */
export function relative(target: number, now: number): string {
  const diff = target - now;
  if (Math.abs(diff) < 60) return diff >= 0 ? 'in under a minute' : 'just now';
  const text = Math.abs(diff) >= 2 * 86400 ? plural(Math.round(Math.abs(diff) / 86400), 'day') : formatDuration(Math.abs(diff));
  return diff > 0 ? `in ${text}` : `${text} ago`;
}

export function percent(bps: number): string {
  const p = bps / 100;
  return `${Number.isInteger(p) ? p : p.toFixed(2)}%`;
}

/**
 * Reads a wallet address from typed/pasted text or a scanned QR: a bare 0x address, an EIP-681
 * `ethereum:0x…@56` URI, or text containing exactly one address.
 */
export function parseAddressInput(raw: string): Address | null {
  const t = raw.trim();
  if (!t) return null;
  const direct = t.replace(/^ethereum:/i, '').split(/[@/?]/)[0] ?? '';
  if (isAddress(direct, { strict: false })) return getAddress(direct);
  const matches = t.match(/0x[0-9a-fA-F]{40}/g);
  if (matches && new Set(matches.map((m) => m.toLowerCase())).size === 1 && isAddress(matches[0]!, { strict: false })) {
    return getAddress(matches[0]!);
  }
  return null;
}

export function sameAddress(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase();
}

/** POSIX single-quote a value for a copyable shell command. */
export function shellQuote(value: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Route param → positive id, or null for anything that isn't a plain decimal number. */
export function parseId(raw: string | string[] | undefined): bigint | null {
  const s = Array.isArray(raw) ? raw[0] : raw;
  if (!s || !/^\d{1,30}$/.test(s)) return null;
  const v = BigInt(s);
  return v > 0n ? v : null;
}
