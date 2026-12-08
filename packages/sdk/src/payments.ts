/**
 * Paying with a coin: which coins an event takes, whether a wallet is ready (balance, allowance),
 * the exact-amount ERC-20 approve, and per-coin proceeds. BROWSER/REACT-NATIVE-SAFE (viem only).
 *
 * Zylo never prepares an unlimited approval: every approve is for the exact amount of the next
 * step, to a Zylo contract only (ZyloBooking for bookings, ZyloRooms for room shares). Like every
 * other call, it is one more handoff to the guest's own wallet; Zylo never signs.
 */
import { encodeFunctionData, erc20Abi, getAddress, maxUint256, type Address, type PublicClient } from 'viem';
import {
  BNB_TOKEN,
  formatAmount,
  getUsdStablecoins,
  NATIVE_TOKEN,
  preparedCall,
  resolveTokenInfo,
  sanitizeText,
  toBigInt,
  type BookingTarget,
  type PreflightResult,
  type TokenInfo,
} from './booking.ts';
import type { PreparedCall } from './calls.ts';
import { coinList, isAnyUsd } from './stablecoins.ts';
import { zyloBookingAbi } from './generated/abis.ts';

// ------------------------------------------------------------------------------ options

/**
 * The coins a guest can pay this event with: BNB events → [BNB]; a single-token event → [that
 * token]; ANY_USD events → the deployment's accepted stablecoins (getUsdStablecoins).
 */
export async function paymentOptions(
  client: PublicClient,
  booking: Address,
  event: { paymentToken: Address; token?: TokenInfo },
): Promise<TokenInfo[]> {
  if (getAddress(event.paymentToken) === NATIVE_TOKEN) return [BNB_TOKEN];
  if (isAnyUsd(event.paymentToken)) return getUsdStablecoins(client, booking);
  if (event.token && event.token.address.toLowerCase() === event.paymentToken.toLowerCase()) return [event.token];
  return [await resolveTokenInfo(client, booking, event.paymentToken)];
}

/**
 * Picks a coin from `options` by symbol (case-insensitive) or address, e.g. a CLI `--pay-with`
 * or MCP `payWith` value. Throws a plain-language error listing the choices otherwise.
 */
export function pickPaymentToken(options: readonly TokenInfo[], input: string): TokenInfo {
  const v = input.trim();
  const choices = coinList(options);
  if (/^0x[0-9a-fA-F]{40}$/.test(v)) {
    const hit = options.find((o) => o.address.toLowerCase() === v.toLowerCase());
    if (hit) return hit;
    throw new Error(`This event doesn't accept ${v}: pay with ${choices || 'one of its listed coins'}.`);
  }
  const bySymbol = options.filter((o) => o.symbol.toLowerCase() === v.toLowerCase());
  if (bySymbol.length === 1 && bySymbol[0]) return bySymbol[0];
  if (bySymbol.length > 1) throw new Error(`More than one accepted coin is called ${sanitizeText(v, 16)}: pass its address instead.`);
  throw new Error(`This event doesn't accept ${sanitizeText(v, 42)}: pay with ${choices || 'one of its listed coins'}.`);
}

// ------------------------------------------------------------------------------ readiness

export interface PaymentReadiness {
  token: TokenInfo;
  /** the wallet's balance of `token` (BNB: native balance, gas not included) */
  balance: bigint;
  /** what `spender` may take from the wallet now (BNB: maxUint256, nothing to approve) */
  allowance: bigint;
  /** what the next step will take */
  amount: bigint;
  /** balance covers amount (BNB: gas comes on top) */
  enough: boolean;
  /** an exact approve(spender, amount) must confirm first */
  needsApproval: boolean;
}

/** Balance and allowance of `wallet` for paying `amount` of `token` to a Zylo contract (`spender`). */
export async function paymentReadiness(
  client: PublicClient,
  p: { wallet: Address; token: TokenInfo; spender: Address; amount: bigint },
): Promise<PaymentReadiness> {
  if (isAnyUsd(p.token.address)) throw new Error('USD is a price, not a coin: pick which stablecoin pays (e.g. USDT).');
  const wallet = getAddress(p.wallet);
  if (p.token.native) {
    const balance = await client.getBalance({ address: wallet });
    return { token: p.token, balance, allowance: maxUint256, amount: p.amount, enough: balance >= p.amount, needsApproval: false };
  }
  const [balance, allowance] = await Promise.all([
    client.readContract({ address: p.token.address, abi: erc20Abi, functionName: 'balanceOf', args: [wallet] }),
    client.readContract({ address: p.token.address, abi: erc20Abi, functionName: 'allowance', args: [wallet, getAddress(p.spender)] }),
  ]);
  return { token: p.token, balance, allowance, amount: p.amount, enough: balance >= p.amount, needsApproval: p.amount > 0n && allowance < p.amount };
}

// ------------------------------------------------------------------------------ approve

/** Amounts at or above this are treated as "unlimited" and never prepared. */
const UNLIMITED = 2n ** 255n;

function spenderName(t: BookingTarget, spender: Address): string {
  const s = getAddress(spender);
  if (s === getAddress(t.booking)) return 'ZyloBooking';
  if (t.rooms && s === getAddress(t.rooms)) return 'ZyloRooms';
  throw new Error(`Zylo only prepares approvals to its own contracts (ZyloBooking ${t.booking}${t.rooms ? ` or ZyloRooms ${t.rooms}` : ''}), not ${s}.`);
}

/**
 * ERC-20 approve(spender, amount) for EXACTLY the amount of the next step (never unlimited).
 * `spender` must be the target's ZyloBooking (book) or ZyloRooms (room open/join). `purpose`
 * ends the summary, e.g. 'for 1 ticket to "Indie Night" (event #7)'.
 */
export function prepareApprove(t: BookingTarget, p: { token: TokenInfo; spender: Address; amount: bigint; purpose: string }): PreparedCall {
  if (p.token.native) throw new Error('BNB needs no approval: it is sent with the call itself.');
  if (isAnyUsd(p.token.address)) throw new Error('USD is a price, not a coin: approve the stablecoin that pays (e.g. USDT).');
  if (p.amount <= 0n) throw new Error('approve amount must be above 0');
  if (p.amount >= UNLIMITED) throw new Error('Zylo never prepares unlimited approvals: approve exactly the amount of the next step.');
  const name = spenderName(t, p.spender);
  const spender = getAddress(p.spender);
  const symbol = sanitizeText(p.token.symbol, 16) || 'TOKEN';
  return preparedCall(
    t,
    getAddress(p.token.address),
    encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, p.amount] }),
    0n,
    `${symbol}.approve — allow ${name} (${spender}) to take exactly ${formatAmount(p.amount, p.token)} ${sanitizeText(p.purpose, 160)}; exact amount, not unlimited`,
  );
}

export interface PaymentPlan extends PaymentReadiness {
  spender: Address;
  /** the exact-amount approve to send (and confirm) first, or null when none is needed */
  approve: PreparedCall | null;
}

/**
 * Readiness plus the approve step, in one call: what a two-step handoff ("1 of 2 · Allow Zylo to
 * take $5 USDT", "2 of 2 · Book") needs. `approve` is null for BNB, free steps and when the
 * allowance already covers the amount. Check `enough` before handing anything to the wallet.
 */
export async function planPayment(
  client: PublicClient,
  t: BookingTarget,
  p: { wallet: Address; token: TokenInfo; spender: Address; amount: bigint; purpose: string },
): Promise<PaymentPlan> {
  const r = await paymentReadiness(client, p);
  const approve = r.needsApproval ? prepareApprove(t, { token: p.token, spender: p.spender, amount: p.amount, purpose: p.purpose }) : null;
  return { ...r, spender: getAddress(p.spender), approve };
}

/** "Your wallet holds 3.2 USDT; this needs $5 USDT. Top up or swap in your wallet first." */
export function shortfallMessage(r: Pick<PaymentReadiness, 'token' | 'balance' | 'amount'>): string {
  return (
    `Your wallet holds ${formatAmount(r.balance, r.token)}; this needs ${formatAmount(r.amount, r.token)}. ` +
    (r.token.native
      ? 'Add BNB (plus a little for gas) first.'
      : `Top up ${r.token.symbol}, pick another coin, or swap in your own wallet first (for example \`baw market-order swap\` in the Binance Agentic Wallet).`)
  );
}

/**
 * True when a pre-flight failed only because the ERC-20 allowance is not in place yet: expected
 * while the approve step has not confirmed. Re-check after it confirms.
 */
export function failsOnlyForAllowance(res: PreflightResult): boolean {
  if (res.ok || !res.error) return false;
  const { name, message } = res.error;
  if (name === 'ERC20InsufficientAllowance' || name === 'SafeERC20FailedOperation') return true;
  return name === 'Error' && /allowance/i.test(message);
}

// ------------------------------------------------------------------------------ proceeds

export interface WithdrawableByToken {
  token: TokenInfo;
  /** withdrawable now (ZyloBooking.withdrawableIn) */
  amount: bigint;
  /** held in escrow for the event in this coin (ZyloBooking.escrowOf) */
  escrow: bigint;
  /** active tickets paid in this coin (ZyloBooking.activeOf) */
  active: number;
}

/** Per-coin escrow and withdrawable proceeds of an event, one entry per coin it can hold (paymentTokensOf). */
export async function getWithdrawableByToken(
  client: PublicClient,
  booking: Address,
  eventId: bigint | number | string,
): Promise<WithdrawableByToken[]> {
  const id = toBigInt(eventId, 'eventId');
  const coins = await client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'paymentTokensOf', args: [id] });
  return Promise.all(
    coins.map(async (c) => {
      const [token, amount, escrow, active] = await Promise.all([
        resolveTokenInfo(client, booking, c),
        client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'withdrawableIn', args: [id, c] }),
        client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'escrowOf', args: [id, c] }),
        client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'activeOf', args: [id, c] }),
      ]);
      return { token, amount, escrow, active: Number(active) };
    }),
  );
}
