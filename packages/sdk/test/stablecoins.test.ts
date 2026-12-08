/**
 * "Pay with any USD stablecoin": formatting, coin choice, readiness and the exact-amount approve.
 * Pure functions plus a tiny fake client; nothing here needs a chain.
 */
import { describe, expect, it } from 'vitest';
import { decodeFunctionData, erc20Abi, getAddress, maxUint256, parseEther, type Address, type PublicClient } from 'viem';
import {
  assertPaymentToken,
  BNB_TOKEN,
  bookingCost,
  bookingErrorMessage,
  bookingRisks,
  channelId,
  describeZyloEvent,
  formatAmount,
  formatPayment,
  formatPrice,
  getUsdStablecoins,
  NATIVE_TOKEN,
  prepareBook,
  prepareCreateEvent,
  resolveTokenInfo,
  ticketPaymentNote,
  validateEventParams,
  type BookingEvent,
  type BookingTarget,
  type TokenInfo,
} from '../src/booking.ts';
import { castSendCommand } from '../src/calls.ts';
import { parseDeployment } from '../src/deploymentSchema.ts';
import {
  failsOnlyForAllowance,
  getWithdrawableByToken,
  paymentOptions,
  paymentReadiness,
  pickPaymentToken,
  planPayment,
  prepareApprove,
  shortfallMessage,
} from '../src/payments.ts';
import {
  ANY_USD,
  coinList,
  formatUsd,
  isAnyUsd,
  KNOWN_STABLECOINS,
  knownStablecoin,
  knownStablecoinInfo,
  parseUsd,
  USD_PRICE,
} from '../src/stablecoins.ts';

const USD = (n: number | string) => parseUsd(String(n));
const USDT_ADDR: Address = '0x55d398326f99059fF775485246999027B3197955';
const USDC_ADDR: Address = '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d';
const OTHER: Address = '0x9999999999999999999999999999999999999999';
const USDT = knownStablecoinInfo(USDT_ADDR, 56)!;
const USDC = knownStablecoinInfo(USDC_ADDR, 56)!;
const WALLET: Address = '0x3300d14b39a2181476987DaEFa5C8ce181Dd4c38';
const NOW = 1_800_000_000;
const t: BookingTarget = {
  chainId: 56,
  bawChainId: '56',
  booking: '0x1111111111111111111111111111111111111111',
  operatorRegistry: '0x2222222222222222222222222222222222222222',
  rooms: '0x3333333333333333333333333333333333333333',
};

function usdEvent(over: Partial<BookingEvent> = {}): BookingEvent {
  return {
    eventId: 7n, name: 'Indie Night', organizer: WALLET, organizerActive: true,
    paymentToken: ANY_USD, token: USD_PRICE, anyUsd: true,
    price: USD(5), priceFormatted: '$5', refundOnReturn: USD('4.75'),
    capacity: 100, perWalletCap: 4, returnFeeBps: 500, offerWindow: 1800,
    salesStart: NOW - 3600, salesEnd: NOW + 86_400, returnDeadline: NOW + 86_400, startsAt: NOW + 3 * 86_400,
    returnsCloseAt: NOW + 86_400, settlesAt: NOW + 2 * 86_400,
    roomHeldSeats: 0, held: 0, active: 0, redeemed: 0, returned: 0, totalBooked: 0, reservedOffers: 0,
    paused: false, canceled: false, escrow: 0n, withdrawn: 0n,
    detailsHash: '0x0000000000000000000000000000000000000000000000000000000000000000', detailsURI: '',
    details: { uri: '', json: null, hashMatches: null },
    available: 100, waitlistLength: 0, saleState: 'on-sale', now: NOW,
    ...over,
  };
}

/** Minimal PublicClient stand-in: answers readContract by function name and counts calls. */
function fakeClient(answers: Record<string, (args: readonly unknown[], address: Address) => unknown>, balance = 0n) {
  const calls: string[] = [];
  const client = {
    chain: { id: 56 },
    async getChainId() {
      return 56;
    },
    async getBalance() {
      calls.push('getBalance');
      return balance;
    },
    async readContract(p: { address: Address; functionName: string; args?: readonly unknown[] }) {
      calls.push(p.functionName);
      const fn = answers[p.functionName];
      if (!fn) throw new Error(`no fake for ${p.functionName}`);
      return fn(p.args ?? [], p.address);
    },
  };
  return { client: client as unknown as PublicClient, calls };
}

describe('dollar formatting', () => {
  it('formats and parses US dollars', () => {
    expect(formatUsd(USD(5))).toBe('$5');
    expect(formatUsd(USD('5.5'))).toBe('$5.50');
    expect(formatUsd(USD('1234.5'))).toBe('$1,234.50');
    expect(formatUsd(10n ** 15n)).toBe('$0.001');
    expect(formatUsd(0n)).toBe('$0');
    expect(formatUsd(-USD(2))).toBe('-$2');
    expect(parseUsd('$5')).toBe(5n * 10n ** 18n);
    expect(parseUsd('1,250')).toBe(1250n * 10n ** 18n);
    expect(parseUsd(' 0.01 ')).toBe(10n ** 16n);
    expect(() => parseUsd('five')).toThrow(/not a dollar amount/);
    expect(() => parseUsd('-5')).toThrow(/not a dollar amount/);
  });

  it('names coins and payments', () => {
    expect(coinList([USDT, USDC, { symbol: 'USD1' }, { symbol: 'FDUSD' }])).toBe('USDT, USDC, USD1 or FDUSD');
    expect(coinList([USDT])).toBe('USDT');
    expect(coinList([])).toBe('');
    expect(formatAmount(USD(5), USD_PRICE)).toBe('$5');
    expect(formatAmount(USD(5), USDT)).toBe('$5 USDT');
    expect(formatAmount(parseEther('0.01'))).toBe('0.01 BNB');
    expect(formatPayment(USD(5), USDT)).toBe('$5 in USDT');
    expect(formatPayment(parseEther('0.01'), BNB_TOKEN)).toBe('0.01 BNB');
    expect(formatPrice(usdEvent())).toBe('$5');
    expect(formatPrice(usdEvent({ price: 0n }))).toBe('Free');
    expect(formatPrice({ price: parseEther('0.01'), paymentToken: NATIVE_TOKEN, token: BNB_TOKEN })).toBe('0.01 BNB');
    expect(ticketPaymentNote(USD(5), USDT)).toBe('Paid $5 in USDT · refunds go back in USDT');
    expect(ticketPaymentNote(0n, BNB_TOKEN)).toBe('Free ticket');
    expect(ticketPaymentNote(USD(5), USDT, 'Returned')).toBe('Paid $5 in USDT · refunded in USDT');
    expect(ticketPaymentNote(USD(5), USDT, 'Redeemed')).toBe('Paid $5 in USDT');
  });

  it('keeps a checksummed registry of BSC stablecoins, all priced 1:1 in dollars', () => {
    const bsc = KNOWN_STABLECOINS[56] ?? [];
    expect(bsc.map((c) => c.symbol)).toEqual(['USDT', 'USDC', 'USD1', 'FDUSD']);
    for (const c of bsc) expect(getAddress(c.address)).toBe(c.address);
    expect(knownStablecoin(USDT_ADDR.toLowerCase())?.symbol).toBe('USDT');
    expect(knownStablecoin(USDT_ADDR, 97)).toBeNull();
    expect(USDT).toEqual({ address: USDT_ADDR, symbol: 'USDT', decimals: 18, native: false, usd: true });
    expect(isAnyUsd(ANY_USD.toUpperCase().replace('0X', '0x'))).toBe(true);
    expect(isAnyUsd(USDT_ADDR)).toBe(false);
    expect(ANY_USD).toBe('0x0000000000000000000000000000000000555344');
  });
});

describe('choosing a coin', () => {
  it('prices the same amount in every accepted coin; only BNB goes in msg.value', () => {
    const e = usdEvent();
    expect(bookingCost(e, 2, USDT)).toEqual({ total: USD(10), value: 0n, native: false });
    expect(bookingCost({ ...e, paymentToken: NATIVE_TOKEN, price: parseEther('0.01') }, 2)).toEqual({ total: parseEther('0.02'), value: parseEther('0.02'), native: true });
  });

  it('checks that a coin can pay an event', () => {
    const e = usdEvent();
    expect(() => assertPaymentToken(e, USDT)).not.toThrow();
    expect(() => assertPaymentToken(e, USD_PRICE)).toThrow(/a price, not a coin/);
    expect(() => assertPaymentToken(e, BNB_TOKEN)).toThrow(/not BNB/);
    expect(() => assertPaymentToken({ eventId: 3n, paymentToken: NATIVE_TOKEN }, USDT)).toThrow(/only accepts BNB, not USDT/);
    expect(() => assertPaymentToken({ eventId: 3n, paymentToken: USDC_ADDR, token: USDC }, USDT)).toThrow(/only accepts USDC/);
  });

  it('refuses to prepare a US-dollar booking without a coin', () => {
    expect(() => prepareBook(t, { event: usdEvent(), quantity: 1, channel: 'claude' })).toThrow(/Pick which stablecoin to pay with: event #7 is priced in US dollars \(\$5 per ticket\)/);
    expect(() => prepareBook(t, { event: usdEvent(), quantity: 1, channel: 'claude', token: BNB_TOKEN })).toThrow(/not BNB/);
  });

  it('picks a coin by symbol or address and lists the choices otherwise', () => {
    const options = [USDT, USDC];
    expect(pickPaymentToken(options, 'usdt')).toBe(USDT);
    expect(pickPaymentToken(options, USDC_ADDR.toLowerCase())).toBe(USDC);
    expect(() => pickPaymentToken(options, 'DAI')).toThrow(/doesn't accept DAI: pay with USDT or USDC/);
    expect(() => pickPaymentToken(options, OTHER)).toThrow(/pay with USDT or USDC/);
    expect(() => pickPaymentToken([USDT, { ...USDC, symbol: 'USDT' }], 'USDT')).toThrow(/pass its address/);
  });

  it('explains risks in the paying coin', () => {
    const picked = bookingRisks(usdEvent(), 2, undefined, USDT).join('\n');
    expect(picked).toMatch(/You pay \$10 in USDT now/);
    expect(picked).toMatch(/Approve exactly \$10 USDT to ZyloBooking first \(an exact amount, never unlimited\)/);
    expect(picked).toMatch(/refunds go back in USDT/);
    expect(picked).toMatch(/refund \$4\.75 USDT per ticket/);
    const unpicked = bookingRisks(usdEvent(), 1).join('\n');
    expect(unpicked).toMatch(/pick which accepted stablecoin pays\. \$5 is 5 units/);
    expect(unpicked).not.toMatch(/Approve exactly/);
  });
});

describe('exact-amount approve', () => {
  it('encodes approve(spender, exact amount) on the coin, never unlimited', () => {
    const call = prepareApprove(t, { token: USDT, spender: t.booking, amount: USD(5), purpose: 'for 1 ticket to "Indie Night" (event #7)' });
    expect(call.to).toBe(USDT_ADDR);
    expect(call.value).toBe(0n);
    expect(call.chainId).toBe(56);
    const d = decodeFunctionData({ abi: erc20Abi, data: call.data });
    expect(d.functionName).toBe('approve');
    expect(d.args).toEqual([getAddress(t.booking), USD(5)]);
    expect(call.summary).toMatch(/^USDT\.approve — allow ZyloBooking \(0x1111111111111111111111111111111111111111\) to take exactly \$5 USDT for 1 ticket/);
    expect(call.summary).toMatch(/not unlimited/);
    const room = prepareApprove(t, { token: USDC, spender: t.rooms!, amount: USD(3), purpose: 'for your share of room #2' });
    expect(room.summary).toMatch(/allow ZyloRooms/);
    expect(decodeFunctionData({ abi: erc20Abi, data: room.data }).args).toEqual([getAddress(t.rooms!), USD(3)]);
  });

  it('refuses BNB, the USD marker, zero, unlimited and foreign spenders', () => {
    const p = { token: USDT, spender: t.booking, amount: USD(5), purpose: 'x' };
    expect(() => prepareApprove(t, { ...p, token: BNB_TOKEN })).toThrow(/BNB needs no approval/);
    expect(() => prepareApprove(t, { ...p, token: USD_PRICE })).toThrow(/a price, not a coin/);
    expect(() => prepareApprove(t, { ...p, amount: 0n })).toThrow(/above 0/);
    expect(() => prepareApprove(t, { ...p, amount: maxUint256 })).toThrow(/never prepares unlimited/);
    expect(() => prepareApprove(t, { ...p, amount: 2n ** 255n })).toThrow(/never prepares unlimited/);
    expect(() => prepareApprove(t, { ...p, spender: OTHER })).toThrow(/only prepares approvals to its own contracts/);
    expect(() => prepareApprove({ ...t, rooms: null }, { ...p, spender: t.rooms! })).toThrow(/only prepares approvals/);
  });

  it('treats an allowance revert as "waiting for the approve", nothing else', () => {
    expect(failsOnlyForAllowance({ ok: false, error: { name: 'ERC20InsufficientAllowance', args: [], message: '' } })).toBe(true);
    expect(failsOnlyForAllowance({ ok: false, error: { name: 'SafeERC20FailedOperation', args: [], message: '' } })).toBe(true);
    expect(failsOnlyForAllowance({ ok: false, error: { name: 'Error', args: [], message: 'Reverted: BEP20: transfer amount exceeds allowance' } })).toBe(true);
    expect(failsOnlyForAllowance({ ok: false, error: { name: 'WalletCapExceeded', args: [], message: '' } })).toBe(false);
    expect(failsOnlyForAllowance({ ok: true })).toBe(false);
  });

  it('explains a balance shortfall without telling anyone to swap for them', () => {
    const msg = shortfallMessage({ token: USDT, balance: USD('3.2'), amount: USD(5) });
    expect(msg).toBe('Your wallet holds $3.20 USDT; this needs $5 USDT. Top up USDT, pick another coin, or swap in your own wallet first (for example `baw market-order swap` in the Binance Agentic Wallet).');
    expect(shortfallMessage({ token: BNB_TOKEN, balance: 0n, amount: parseEther('0.01') })).toMatch(/Add BNB/);
  });
});

describe('chain reads (fake client)', () => {
  const MUSD: Address = '0x4444444444444444444444444444444444444444';
  const booking: Address = '0x5555555555555555555555555555555555555555';

  it('lists accepted stablecoins once per deployment: known symbols, others read on-chain', async () => {
    const { client, calls } = fakeClient({
      usdStablecoins: () => [USDT_ADDR, USDC_ADDR, MUSD],
      symbol: () => 'mUSD\u001b[31m',
      decimals: () => 18,
    });
    const coins = await getUsdStablecoins(client, booking);
    expect(coins.map((c) => c.symbol)).toEqual(['USDT', 'USDC', 'mUSD [31m']);
    expect(coins.every((c) => c.usd)).toBe(true);
    await getUsdStablecoins(client, booking);
    expect(calls.filter((c) => c === 'usdStablecoins')).toHaveLength(1);
    expect(await resolveTokenInfo(client, booking, ANY_USD)).toBe(USD_PRICE);
    expect(await resolveTokenInfo(client, booking, NATIVE_TOKEN)).toBe(BNB_TOKEN);
    expect((await resolveTokenInfo(client, booking, MUSD)).usd).toBe(true);
    const options = await paymentOptions(client, booking, { paymentToken: ANY_USD });
    expect(options.map((o) => o.symbol)).toEqual(['USDT', 'USDC', 'mUSD [31m']);
    expect(await paymentOptions(client, booking, { paymentToken: NATIVE_TOKEN })).toEqual([BNB_TOKEN]);
  });

  it('explains deployments without a stablecoin list and does not cache the failure', async () => {
    const old: Address = '0x6666666666666666666666666666666666666666';
    const { client, calls } = fakeClient({});
    await expect(getUsdStablecoins(client, old)).rejects.toThrow(/Could not read the accepted USD stablecoins/);
    await expect(getUsdStablecoins(client, old)).rejects.toThrow(/before stablecoin payments/);
    expect(calls.filter((c) => c === 'usdStablecoins')).toHaveLength(2);
  });

  it('reports readiness and plans the approve only when the allowance is short', async () => {
    const { client } = fakeClient({ balanceOf: () => USD(12), allowance: () => USD(2) });
    const r = await paymentReadiness(client, { wallet: WALLET, token: USDT, spender: t.booking, amount: USD(5) });
    expect(r).toMatchObject({ balance: USD(12), allowance: USD(2), amount: USD(5), enough: true, needsApproval: true });
    const plan = await planPayment(client, t, { wallet: WALLET, token: USDT, spender: t.booking, amount: USD(5), purpose: 'for 1 ticket' });
    expect(plan.approve && decodeFunctionData({ abi: erc20Abi, data: plan.approve.data }).args).toEqual([getAddress(t.booking), USD(5)]);
    const covered = await planPayment(client, t, { wallet: WALLET, token: USDT, spender: t.booking, amount: USD(2), purpose: 'x' });
    expect(covered.approve).toBeNull();
    const { client: bnb } = fakeClient({}, parseEther('1'));
    const n = await paymentReadiness(bnb, { wallet: WALLET, token: BNB_TOKEN, spender: t.booking, amount: parseEther('0.01') });
    expect(n).toMatchObject({ needsApproval: false, enough: true, allowance: maxUint256 });
    await expect(paymentReadiness(client, { wallet: WALLET, token: USD_PRICE, spender: t.booking, amount: 1n })).rejects.toThrow(/a price, not a coin/);
  });

  it('reads proceeds per coin', async () => {
    const booking2: Address = '0x7777777777777777777777777777777777777777';
    const { client } = fakeClient({
      usdStablecoins: () => [USDT_ADDR, USDC_ADDR],
      paymentTokensOf: () => [USDT_ADDR, USDC_ADDR],
      withdrawableIn: ([, c]) => (c === USDT_ADDR ? USD(10) : 0n),
      escrowOf: ([, c]) => (c === USDT_ADDR ? USD(10) : USD(5)),
      activeOf: ([, c]) => (c === USDT_ADDR ? 2n : 1n),
    });
    const per = await getWithdrawableByToken(client, booking2, 7);
    expect(per.map((p) => [p.token.symbol, p.amount, p.escrow, p.active])).toEqual([
      ['USDT', USD(10), USD(10), 2],
      ['USDC', 0n, USD(5), 1],
    ]);
  });
});

describe('events, errors and deployments', () => {
  it('validates and describes US-dollar events', () => {
    const base = {
      name: 'Indie Night', detailsURI: '', paymentToken: ANY_USD, price: USD(5), capacity: 10, perWalletCap: 2,
      salesStart: NOW, salesEnd: NOW + 3600, returnDeadline: NOW + 3600, startsAt: NOW + 7200,
    };
    expect(validateEventParams(base, NOW)).toEqual([]);
    expect(validateEventParams({ ...base, price: 0n }, NOW)).toContain('a US-dollar price must be above $0 (free events are priced in BNB)');
    expect(prepareCreateEvent(t, base).summary).toMatch(/10 seats, \$5 \(US dollars: guests pay with any accepted USD stablecoin\) each/);
  });

  it('names the coin of a booking or refund from its log', () => {
    const booked = describeZyloEvent(
      {
        address: t.booking,
        eventName: 'TicketsBooked',
        args: { eventId: 7n, buyer: WALLET, channel: channelId('claude'), firstTicketId: 3n, quantity: 1n, paid: USD(5), viaWaitlistOffer: false, paymentToken: USDT_ADDR },
      },
      [BNB_TOKEN],
    );
    expect(booked).toBe('Booked 1 ticket(s) #3 for event #7 via "claude", paid $5 in USDT');
    const refunded = describeZyloEvent({ address: t.booking, eventName: 'TicketRefunded', args: { ticketId: 3n, eventId: 7n, holder: WALLET, amount: USD(5), paymentToken: USDC_ADDR } });
    expect(refunded).toMatch(/\$5 USDC to/);
    const created = describeZyloEvent({ address: t.booking, eventName: 'EventCreated', args: { eventId: 7n, name: 'Indie Night', capacity: 10, perWalletCap: 2, price: USD(5), paymentToken: ANY_USD } });
    expect(created).toMatch(/\$5 each \(any accepted USD stablecoin\)/);
    const unknownCoin: TokenInfo[] = [BNB_TOKEN];
    expect(describeZyloEvent({ address: t.booking, eventName: 'ProceedsWithdrawn', args: { eventId: 7n, organizer: WALLET, amount: USD(5), paymentToken: OTHER } }, unknownCoin)).toMatch(/token 0x9999…9999/);
  });

  it('explains the new payment errors', () => {
    expect(bookingErrorMessage('PaymentTokenNotAccepted', [7n, USDT_ADDR])).toMatch(/doesn't accept USDT \(event #7\)/);
    expect(bookingErrorMessage('PaymentTokenNotAccepted', [7n, NATIVE_TOKEN])).toMatch(/doesn't accept BNB/);
    expect(bookingErrorMessage('PaymentTokenRequired', [7n])).toMatch(/Pick which stablecoin/);
    expect(bookingErrorMessage('SafeERC20FailedOperation', [USDC_ADDR])).toMatch(/USDC transfer failed/);
  });

  it('parses the stablecoin fields of a deployment file', () => {
    const base = {
      chainId: 56,
      deployer: WALLET, admin: WALLET, agentIdRegistry: WALLET, operatorRegistry: WALLET, agentIdProbe: WALLET,
      booking: t.booking, deployedAtBlock: 1,
    };
    const d = parseDeployment({ ...base, usdStablecoins: [USDT_ADDR.toLowerCase(), USDC_ADDR], mockStablecoins: false });
    expect(d.usdStablecoins).toEqual([USDT_ADDR, USDC_ADDR]);
    expect(d.mockStablecoins).toBe(false);
    expect(parseDeployment(base).usdStablecoins).toBeUndefined();
    expect(() => parseDeployment({ ...base, usdStablecoins: [1] })).toThrow(/usdStablecoins\[0\]/);
  });

  it('prints a local cast send for each step', () => {
    const approve = prepareApprove({ ...t, chainId: 31337, bawChainId: null }, { token: USDT, spender: t.booking, amount: USD(5), purpose: 'x' });
    expect(castSendCommand(approve, WALLET, 'http://127.0.0.1:8545')).toBe(`cast send ${USDT_ADDR} ${approve.data} --from ${WALLET} --unlocked --rpc-url http://127.0.0.1:8545`);
    expect(castSendCommand(approve, WALLET, "http://h/x?a=1&b='2'")).toMatch(/--rpc-url 'http:\/\/h\/x\?a=1&b='\\''2'\\'''$/);
    expect(castSendCommand({ ...approve, value: 5n }, WALLET, 'http://x')).toMatch(/--value 5$/);
  });
});
