/**
 * Money in the coin it is paid in. BNB amounts read exactly as before ("0.01 BNB"); US-dollar
 * prices read "$5"; stablecoin amounts read "$5 USDT" (or "$5 in USDT" in a sentence). Never
 * format an amount without its coin: a US-dollar event must not show "BNB" for its price.
 */
import {
  BNB_TOKEN,
  formatAmount,
  formatPayment,
  formatPrice,
  formatUsd,
  knownStablecoinInfo,
  type BookingEvent,
  type TokenInfo,
} from '@zylo/sdk/browser';
import type { Address } from 'viem';
import { formatBnb, sameAddress, shortAddress } from './format';

/** "0.01 BNB", "$5 USDT", "$5" (a US-dollar price), "5 CAKE". */
export function money(amount: bigint, token: TokenInfo = BNB_TOKEN): string {
  return token.native ? formatBnb(amount) : formatAmount(amount, token);
}

/** In a sentence: "0.01 BNB", "$5 in USDT", "$5". */
export function paidIn(amount: bigint, token: TokenInfo = BNB_TOKEN): string {
  return token.native ? formatBnb(amount) : formatPayment(amount, token);
}

/** An event's price: "Free", "0.01 BNB", "$5", "5 CAKE". */
export function priceOf(e: Pick<BookingEvent, 'price' | 'paymentToken' | 'token'>): string {
  if (e.price === 0n) return 'Free';
  return e.token.native ? formatBnb(e.price) : formatPrice(e);
}

/** A wallet balance for the coin picker, rounded down to cents for dollars: "$12.40". */
export function balanceText(balance: bigint, token: TokenInfo): string {
  if (token.usd && token.decimals >= 2) {
    const cent = 10n ** BigInt(token.decimals - 2);
    return formatUsd(balance - (balance % cent), token.decimals);
  }
  if (token.native) {
    const step = 10n ** 14n; // 0.0001 BNB
    return formatBnb(balance - (balance % step));
  }
  return formatAmount(balance, token);
}

/**
 * The coin at `address` among `options` (a room member's or a ticket's coin), else a well-known
 * stablecoin, else a placeholder named after the address. address(0) is BNB.
 */
export function coinAt(address: Address, options: readonly TokenInfo[] | undefined): TokenInfo {
  if (/^0x0{40}$/i.test(address)) return BNB_TOKEN;
  const hit = options?.find((o) => sameAddress(o.address, address));
  if (hit) return hit;
  return knownStablecoinInfo(address) ?? { address, symbol: shortAddress(address), decimals: 18, native: false, usd: true };
}

