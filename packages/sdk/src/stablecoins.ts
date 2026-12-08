/**
 * USD stablecoins: the coin registry and dollar formatting. BROWSER/REACT-NATIVE-SAFE (viem only,
 * no RPC). Chain reads (the deployment's accepted list, balances, allowances) live in booking.ts
 * and payments.ts.
 *
 * An event priced in ANY_USD has a price in US dollars with 18 decimals (5e18 = $5). Each guest
 * picks which accepted stablecoin pays it; every accepted coin has 18 decimals, so $5 is
 * 5 units of whichever coin they pick. No swaps, no price oracle.
 */
import { getAddress, parseUnits, type Address } from 'viem';
import type { TokenInfo } from './booking.ts';

/** Event paymentToken meaning "US dollars, any accepted stablecoin" ("USD" in ASCII). */
export const ANY_USD: Address = '0x0000000000000000000000000000000000555344';

/** The price unit of ANY_USD events. Not a coin: never approve or pay with it. */
export const USD_PRICE: TokenInfo = { address: ANY_USD, symbol: 'USD', decimals: 18, native: false, usd: true };

/** ZyloBooking accepts at most this many USD stablecoins (fixed at deployment). */
export const MAX_USD_STABLECOINS = 8;

export interface KnownStablecoin {
  address: Address;
  symbol: string;
  name: string;
}

/** Well-known USD stablecoins per chain id (all 18 decimals on BNB Smart Chain). */
export const KNOWN_STABLECOINS: Record<number, KnownStablecoin[]> = {
  56: [
    { address: '0x55d398326f99059fF775485246999027B3197955', symbol: 'USDT', name: 'Tether USD (BSC-USD)' },
    { address: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', symbol: 'USDC', name: 'USD Coin' },
    { address: '0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d', symbol: 'USD1', name: 'World Liberty Financial USD' },
    { address: '0xc5f0f7b66764F6ec8C8Dff7BA683102295E16409', symbol: 'FDUSD', name: 'First Digital USD' },
  ],
};

/** True for the ANY_USD price marker (an event priced in dollars, payable with any accepted stablecoin). */
export function isAnyUsd(token: Address | string): boolean {
  return token.toLowerCase() === ANY_USD.toLowerCase();
}

/** The well-known stablecoin at `address` (on `chainId`, or on any chain when omitted), else null. */
export function knownStablecoin(address: Address | string, chainId?: number): KnownStablecoin | null {
  const a = address.toLowerCase();
  const lists = chainId === undefined ? Object.values(KNOWN_STABLECOINS) : [KNOWN_STABLECOINS[chainId] ?? []];
  for (const list of lists) for (const c of list) if (c.address.toLowerCase() === a) return c;
  return null;
}

/** TokenInfo for a well-known stablecoin (18 decimals, usd: true), or null. */
export function knownStablecoinInfo(address: Address | string, chainId?: number): TokenInfo | null {
  const k = knownStablecoin(address, chainId);
  return k ? { address: getAddress(k.address), symbol: k.symbol, decimals: 18, native: false, usd: true } : null;
}

/** 5e18 → "$5", 5.5e18 → "$5.50", 1234.5e18 → "$1,234.50", 1e15 → "$0.001". */
export function formatUsd(amount: bigint, decimals = 18): string {
  const neg = amount < 0n;
  const abs = neg ? -amount : amount;
  const unit = 10n ** BigInt(decimals);
  const whole = (abs / unit).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const rest = abs % unit;
  let frac = '';
  if (rest > 0n) {
    frac = rest.toString().padStart(decimals, '0').replace(/0+$/, '');
    if (frac.length < 2) frac = frac.padEnd(2, '0');
    frac = `.${frac}`;
  }
  return `${neg ? '-' : ''}$${whole}${frac}`;
}

/** "$5", "5", "5.50" or "1,250" → 18-decimal dollars (for ANY_USD prices). */
export function parseUsd(value: string): bigint {
  const v = value.trim().replace(/^\$/, '').replace(/,/g, '');
  if (!/^\d{1,30}(\.\d{1,18})?$/.test(v)) throw new Error(`"${value}" is not a dollar amount (e.g. 5 or 5.50)`);
  return parseUnits(v, 18);
}

/** "USDT", "USDT or USDC", "USDT, USDC, USD1 or FDUSD" (for "Guests pay with …"). */
export function coinList(tokens: readonly { symbol: string }[], conjunction = 'or'): string {
  const s = tokens.map((t) => t.symbol);
  if (s.length <= 1) return s[0] ?? '';
  return `${s.slice(0, -1).join(', ')} ${conjunction} ${s[s.length - 1]}`;
}
