/** Shared CLI state: the root program, network/deployment resolution and output helpers. */
import { Command } from 'commander';
import { getAddress, type Address, type PublicClient } from 'viem';
import {
  bawWalletAddress,
  bookingTarget,
  getNetwork,
  parseNetwork,
  publicClientFor,
  requireBookingDeployment,
  sanitizeText,
  type BookingTarget,
  type CoreDeployment,
  type NetworkConfig,
} from '@zylo/sdk';

export const program = new Command();

export function net(): NetworkConfig {
  const n = program.opts().network as string | undefined;
  return getNetwork(n ? parseNetwork(n) : undefined);
}

export interface BookingContext {
  cfg: NetworkConfig;
  d: CoreDeployment & { booking: Address };
  client: PublicClient;
  t: BookingTarget;
}

export function bookingContext(): BookingContext {
  const cfg = net();
  const d = requireBookingDeployment(cfg.chain.id);
  return { cfg, d, client: publicClientFor(cfg), t: bookingTarget(cfg, d) };
}

export function printJson(value: unknown) {
  console.log(JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2));
}

/** Explicit address, or the signed-in Agentic Wallet's BSC address (mainnet only). */
export async function resolveAddress(explicit: string | undefined, cfg: NetworkConfig, what = '--address'): Promise<Address> {
  if (explicit) return getAddress(explicit);
  if (!cfg.bawChainId) {
    throw new Error(`The Binance Agentic Wallet only works on BSC mainnet; on ${cfg.network} pass ${what} <wallet>.`);
  }
  return bawWalletAddress(cfg.bawChainId);
}

export function parseId(value: string, what: string): bigint {
  if (!/^\d{1,20}$/.test(value.trim())) throw new Error(`${what} must be a positive integer, got "${value}"`);
  const id = BigInt(value.trim());
  if (id === 0n) throw new Error(`${what} must be a positive integer`);
  return id;
}

export function parseIntOption(value: string, what: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (!/^\d+$/.test(value.trim())) throw new Error(`${what} must be an integer, got "${value}"`);
  const n = Number(value);
  if (n < min || n > max) throw new Error(`${what} must be between ${min} and ${max}`);
  return n;
}

/** "2026-12-08 10:00 UTC" */
export function fmtTime(unix: number | null | undefined): string {
  if (!unix) return '—';
  return new Date(unix * 1000).toISOString().replace('T', ' ').replace(/:\d\d\.\d+Z$/, ' UTC');
}

export function fmtRelative(unix: number, now: number): string {
  const d = unix - now;
  const abs = Math.abs(d);
  const unit = abs >= 86_400 ? `${Math.round(abs / 86_400)}d` : abs >= 3600 ? `${Math.round(abs / 3600)}h` : abs >= 60 ? `${Math.round(abs / 60)}m` : `${abs}s`;
  return d >= 0 ? `in ${unit}` : `${unit} ago`;
}

/** Untrusted chain/web text, safe to print in a terminal. */
export const clean = sanitizeText;

export function table(rows: string[][]): string {
  const widths: number[] = [];
  for (const r of rows) r.forEach((c, i) => (widths[i] = Math.max(widths[i] ?? 0, [...c].length)));
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c + ' '.repeat((widths[i] ?? 0) - [...c].length))).join('  ')).join('\n');
}
