import { describe, expect, it } from 'vitest';
import {
  BaseError,
  ContractFunctionRevertedError,
  decodeFunctionData,
  encodeErrorResult,
  getAddress,
  keccak256,
  parseEther,
  stringToHex,
  toBytes,
  zeroHash,
  type Address,
  type Hex,
} from 'viem';
import {
  ANY_SCOPE,
  attestationRef,
  bookingCost,
  bookingErrorMessage,
  channelId,
  channelLabel,
  decodeBookingError,
  describeZyloEvent,
  detailsDataURI,
  eventScope,
  explainError,
  KNOWN_CHANNELS,
  parseDetailsURI,
  prepareApproveOrganizer,
  prepareBook,
  prepareCancel,
  prepareClaimRefund,
  prepareCreateEvent,
  prepareDeclineOffer,
  prepareExpireOffer,
  prepareGrantScanner,
  prepareJoinWaitlist,
  preparePause,
  preparePresentTicket,
  prepareRedeemPresented,
  prepareRedeemWithSignature,
  prepareReturn,
  prepareRevokeScanner,
  prepareWithdraw,
  returnsCloseAt,
  sanitizeText,
  saleStateOf,
  SCANNER_ROLE,
  validateEventParams,
  WAITLIST_DROPPED_NOTE,
  waitlistTransition,
  ZYLO_ERRORS_ABI,
  type BookingTarget,
  type EventParamsInput,
} from '../src/booking.ts';
import * as booking from '../src/booking.ts';
import { operatorRegistryAbi, zyloBookingAbi } from '../src/generated/abis.ts';
import type { ActionIntent } from '../src/intents.ts';

const t: BookingTarget = {
  chainId: 56,
  bawChainId: '56',
  booking: '0x1111111111111111111111111111111111111111',
  operatorRegistry: '0x2222222222222222222222222222222222222222',
};
const wallet: Address = '0x3300d14b39a2181476987DaEFa5C8ce181Dd4c38';
const challenge: Hex = `0x${'ab'.repeat(32)}`;
const PRICE = parseEther('0.01');
const event = { eventId: 7n, name: 'Indie Night', price: PRICE, paymentToken: '0x0000000000000000000000000000000000000000' as Address };

function decodeBooking(data: Hex) {
  return decodeFunctionData({ abi: zyloBookingAbi, data });
}

describe('channelId', () => {
  it('right-pads short labels and decodes them back', () => {
    for (const label of KNOWN_CHANNELS) {
      const id = channelId(label);
      expect(id).toHaveLength(66);
      expect(id).toBe(stringToHex(label, { size: 32 }));
      expect(channelLabel(id)).toBe(label);
    }
  });
  it('passes bytes32 through and rejects empty or oversize labels', () => {
    const id = channelId('claude');
    expect(channelId(id)).toBe(id);
    expect(() => channelId('')).toThrow(/1-32 bytes/);
    expect(() => channelId('x'.repeat(33))).toThrow(/1-32 bytes/);
  });
  it('shows non-text ids as hex', () => {
    const hashed = keccak256(toBytes('whatever'));
    expect(channelLabel(hashed)).toBe(hashed);
    expect(channelLabel(zeroHash)).toBe('(none)');
  });
});

describe('prepare* calldata', () => {
  it('book: exact msg.value for BNB events, channel encoded', () => {
    const c = prepareBook(t, { event, quantity: 2, channel: 'storefront-a' });
    expect(c.to).toBe(t.booking);
    expect(c.value).toBe(PRICE * 2n);
    expect(c.chainId).toBe(56);
    const d = decodeBooking(c.data);
    expect(d.functionName).toBe('book');
    expect(d.args).toEqual([7n, 2n, channelId('storefront-a')]);
    expect(c.summary).toMatch(/2 ticket\(s\).*Indie Night.*storefront-a.*0\.02 BNB/);
  });
  it('book: ERC-20 events send no BNB', () => {
    const erc20 = { ...event, paymentToken: '0x55d398326f99059fF775485246999027B3197955' as Address };
    expect(prepareBook(t, { event: erc20, quantity: 1, channel: 'cli' }).value).toBe(0n);
    expect(bookingCost(erc20, 3)).toEqual({ total: PRICE * 3n, value: 0n, native: false });
  });
  it('book: free events cost nothing and quantity is validated', () => {
    expect(prepareBook(t, { event: { ...event, price: 0n }, quantity: 1, channel: 'cli' }).value).toBe(0n);
    expect(() => prepareBook(t, { event, quantity: 0, channel: 'cli' })).toThrow(/quantity/);
  });
  it('book: untrusted event names cannot inject terminal escapes into the summary', () => {
    const c = prepareBook(t, { event: { ...event, name: 'Evil\u001b[2J\nName' }, quantity: 1, channel: 'cli' });
    expect(c.summary).not.toMatch(/\u001b|\n/);
  });

  const cases: Array<[string, ReturnType<typeof prepareReturn>, string, unknown[]]> = [
    ['returnTicket', prepareReturn(t, 5n), 'returnTicket', [5n]],
    ['claimRefund', prepareClaimRefund(t, '5'), 'claimRefund', [5n]],
    ['joinWaitlist', prepareJoinWaitlist(t, 7), 'joinWaitlist', [7n]],
    ['declineOffer', prepareDeclineOffer(t, 7n), 'declineOffer', [7n]],
    ['expireOffer', prepareExpireOffer(t, 7n, wallet), 'expireOffer', [7n, getAddress(wallet)]],
    ['presentTicket', preparePresentTicket(t, 5n, challenge), 'presentTicket', [5n, challenge]],
    ['redeemPresented', prepareRedeemPresented(t, 5n, challenge), 'redeemPresented', [5n, challenge]],
    ['cancelEvent', prepareCancel(t, 7n), 'cancelEvent', [7n]],
    ['withdrawProceeds', prepareWithdraw(t, 7n), 'withdrawProceeds', [7n]],
    ['setPaused', preparePause(t, 7n, true), 'setPaused', [7n, true]],
  ];
  for (const [label, call, fn, args] of cases) {
    it(`${label}: targets ZyloBooking with no value`, () => {
      expect(call.to).toBe(t.booking);
      expect(call.value).toBe(0n);
      const d = decodeBooking(call.data);
      expect(d.functionName).toBe(fn);
      expect(d.args).toEqual(args);
      expect(call.summary.length).toBeGreaterThan(10);
    });
  }

  it('redeemWithSignature: carries the intent and signature', () => {
    const intent: ActionIntent = {
      signer: getAddress(wallet),
      action: 'CHECK_IN',
      scope: eventScope(7n),
      payloadHash: keccak256('0x01'),
      nonce: 9n,
      deadline: 1_800_000_000n,
    };
    const sig = `0x${'11'.repeat(64)}1b` as Hex;
    const d = decodeBooking(prepareRedeemWithSignature(t, 5n, challenge, intent, sig).data);
    expect(d.functionName).toBe('redeemWithSignature');
    expect(d.args).toEqual([5n, challenge, intent, sig]);
  });

  it('createEvent: encodes every EventParams field', () => {
    const p: EventParamsInput = {
      name: 'Meetup',
      detailsURI: 'data:application/json,{}',
      price: PRICE,
      capacity: 50,
      perWalletCap: 2,
      returnFeeBps: 500,
      salesStart: 1_800_000_000,
      salesEnd: 1_800_086_400,
      returnDeadline: 1_800_086_400,
      startsAt: 1_800_172_800,
      offerWindow: 600,
    };
    const c = prepareCreateEvent(t, p);
    const d = decodeBooking(c.data);
    expect(d.functionName).toBe('createEvent');
    expect(d.args[0]).toEqual({
      name: 'Meetup',
      detailsURI: 'data:application/json,{}',
      detailsHash: zeroHash,
      paymentToken: '0x0000000000000000000000000000000000000000',
      price: PRICE,
      capacity: 50,
      perWalletCap: 2,
      returnFeeBps: 500,
      salesStart: 1_800_000_000n,
      salesEnd: 1_800_086_400n,
      returnDeadline: 1_800_086_400n,
      startsAt: 1_800_172_800n,
      offerWindow: 600,
    });
    expect(c.summary).toMatch(/50 seats, 0\.01 BNB each, max 2/);
  });

  it('grant/revoke scanner and approve organizer go to the OperatorRegistry', () => {
    const g = prepareGrantScanner(t, 7n, wallet);
    expect(g.to).toBe(t.operatorRegistry);
    const dg = decodeFunctionData({ abi: operatorRegistryAbi, data: g.data });
    expect(dg.functionName).toBe('grantRole');
    expect(dg.args).toEqual([SCANNER_ROLE, eventScope(7n), getAddress(wallet)]);
    expect(SCANNER_ROLE).toBe(keccak256(stringToHex('SCANNER')));
    const any = decodeFunctionData({ abi: operatorRegistryAbi, data: prepareGrantScanner(t, null, wallet).data });
    expect(any.args?.[1]).toBe(ANY_SCOPE);
    expect(decodeFunctionData({ abi: operatorRegistryAbi, data: prepareRevokeScanner(t, 7n, wallet).data }).functionName).toBe('revokeRole');

    const a = prepareApproveOrganizer(t, wallet, 'KYB case 42');
    const da = decodeFunctionData({ abi: operatorRegistryAbi, data: a.data });
    expect(a.to).toBe(t.operatorRegistry);
    expect(da.functionName).toBe('approveOperator');
    expect(da.args).toEqual([getAddress(wallet), keccak256(stringToHex('KYB case 42'))]);
    expect(attestationRef(challenge)).toBe(challenge);
    expect(() => attestationRef('  ')).toThrow();
  });

  it('eventScope is bytes32(eventId)', () => {
    expect(eventScope(1n)).toBe(`0x${'0'.repeat(63)}1`);
  });
});

describe('validateEventParams', () => {
  const now = 1_800_000_000;
  const good: EventParamsInput = {
    name: 'x',
    detailsURI: '',
    price: 0n,
    capacity: 1,
    perWalletCap: 1,
    salesStart: now,
    salesEnd: now + 10,
    returnDeadline: now + 10,
    startsAt: now + 20,
  };
  it('accepts a valid policy', () => expect(validateEventParams(good, now)).toEqual([]));
  it('mirrors every contract rule', () => {
    expect(validateEventParams({ ...good, name: '' }, now)).toHaveLength(1);
    expect(validateEventParams({ ...good, name: 'x'.repeat(97) }, now)).toHaveLength(1);
    expect(validateEventParams({ ...good, capacity: 0 }, now)).toHaveLength(1);
    expect(validateEventParams({ ...good, perWalletCap: 0 }, now)).toHaveLength(1);
    expect(validateEventParams({ ...good, returnFeeBps: 2001 }, now)).toHaveLength(1);
    expect(validateEventParams({ ...good, salesEnd: now }, now).length).toBeGreaterThan(0);
    expect(validateEventParams({ ...good, salesEnd: now + 30 }, now)).toEqual(['salesEnd must not be after startsAt']);
    expect(validateEventParams({ ...good, returnDeadline: now + 30 }, now)).toHaveLength(1);
    expect(validateEventParams({ ...good, offerWindow: 60 }, now)).toHaveLength(1);
    expect(validateEventParams({ ...good, offerWindow: 300 }, now)).toEqual([]);
  });
});

describe('event details', () => {
  const json = '{"venue":"Zylo Demo Hall, Bengaluru","description":"Free meetup"}';
  const hash = keccak256(stringToHex(json));
  it('parses raw data: JSON (SeedDemo form) and checks the hash', () => {
    const d = parseDetailsURI(`data:application/json,${json}`, hash);
    expect(d.json?.venue).toBe('Zylo Demo Hall, Bengaluru');
    expect(d.hashMatches).toBe(true);
  });
  it('parses percent-encoded and base64 data: URIs', () => {
    expect(parseDetailsURI(`data:application/json,${encodeURIComponent(json)}`, hash).hashMatches).toBe(true);
    const b64 = btoa(json);
    expect(parseDetailsURI(`data:application/json;base64,${b64}`, hash).json?.description).toBe('Free meetup');
  });
  it('flags a hash mismatch and never fetches other schemes', () => {
    expect(parseDetailsURI(`data:application/json,${json}`, keccak256('0x01')).hashMatches).toBe(false);
    const https = parseDetailsURI('https://example.com/e.json', hash);
    expect(https.json).toBeNull();
    expect(https.error).toMatch(/not fetched/);
    expect(parseDetailsURI('data:application/json,[1,2]').json).toBeNull();
  });
  it('detailsDataURI round-trips', () => {
    const { uri, hash: h } = detailsDataURI({ venue: 'Hall', description: '100% fun' });
    const d = parseDetailsURI(uri, h);
    expect(d.json).toEqual({ venue: 'Hall', description: '100% fun' });
    expect(d.hashMatches).toBe(true);
    expect(() => detailsDataURI('not json')).toThrow();
  });
});

describe('sale state and return window', () => {
  const base = { canceled: false, paused: false, organizerActive: true, salesStart: 100, salesEnd: 200, available: 1 };
  it('derives the state in priority order', () => {
    expect(saleStateOf(base, 150)).toBe('on-sale');
    expect(saleStateOf({ ...base, available: 0 }, 150)).toBe('sold-out');
    expect(saleStateOf(base, 50)).toBe('upcoming');
    expect(saleStateOf(base, 201)).toBe('sales-ended');
    expect(saleStateOf({ ...base, paused: true }, 150)).toBe('paused');
    expect(saleStateOf({ ...base, organizerActive: false }, 150)).toBe('organizer-revoked');
    expect(saleStateOf({ ...base, canceled: true, paused: true }, 150)).toBe('canceled');
  });
  it('returns close at the deadline or just before the start', () => {
    expect(returnsCloseAt({ returnDeadline: 100, startsAt: 200 })).toBe(100);
    expect(returnsCloseAt({ returnDeadline: 200, startsAt: 200 })).toBe(199);
  });
});

describe('decodeBookingError', () => {
  const enc = (errorName: string, args: readonly unknown[]) =>
    encodeErrorResult({ abi: ZYLO_ERRORS_ABI, errorName, args } as Parameters<typeof encodeErrorResult>[0]);

  it('maps the booking errors to short human messages', () => {
    const cases: Array<[string, unknown[], RegExp]> = [
      ['WalletCapExceeded', [1n, 2n, 1n, 2n], /holds 2, asked for 1, cap is 2/],
      ['SoldOut', [1n, 0n, 1n], /Sold out/],
      ['NotAgentIdHolder', [wallet], /does not hold a Binance Agent ID/],
      ['SalesClosed', [1n], /closed/],
      ['ReturnWindowClosed', [1n, 1_800_000_000n], /return window/],
      ['TicketNotActive', [2n, 3], /Redeemed, not active/],
      ['NotScanner', [1n, wallet], /not an authorized scanner/],
      ['IntentNonceUsed', [wallet, 5n], /replay rejected/],
      ['InvalidEventParams', [6], /salesEnd must not be after startsAt/],
      ['IncorrectNativeValue', [PRICE, 0n], /0\.01 BNB/],
      ['OwnableUnauthorizedAccount', [wallet], /OperatorRegistry owner/],
      ['NotActiveOperator', [wallet], /not an active/],
    ];
    for (const [name, args, re] of cases) {
      const d = decodeBookingError(enc(name, args));
      expect(d?.name).toBe(name);
      expect(d?.message).toMatch(re);
    }
  });

  it('finds revert data inside nested viem errors', () => {
    const data = enc('SoldOut', [3n, 0n, 2n]);
    const nested = new BaseError('call failed', { cause: Object.assign(new Error('rpc'), { data }) });
    expect(decodeBookingError(nested)?.name).toBe('SoldOut');
    const reverted = new ContractFunctionRevertedError({ abi: zyloBookingAbi, data, functionName: 'book' });
    expect(decodeBookingError(reverted)?.args).toEqual([3n, 0n, 2n]);
    expect(explainError(reverted)).toMatch(/^SoldOut: Sold out/);
  });

  it('handles Error(string), unknown selectors and non-revert errors', () => {
    expect(decodeBookingError(encodeErrorResult({ abi: [{ type: 'error', name: 'Error', inputs: [{ type: 'string', name: 'm' }] }], errorName: 'Error', args: ['boom'] }))?.message).toBe('Reverted: boom');
    expect(decodeBookingError('0xdeadbeef')?.name).toBe('UnknownError');
    expect(decodeBookingError(new Error('network down'))).toBeNull();
    expect(explainError(new Error('network down'))).toBe('network down');
    expect(bookingErrorMessage('SomethingNew', [1n])).toBe('SomethingNew(1)');
  });
});

describe('describeZyloEvent', () => {
  it('summarizes a booking receipt line', () => {
    const line = describeZyloEvent({
      address: t.booking,
      eventName: 'TicketsBooked',
      args: { eventId: 1n, buyer: wallet, channel: channelId('claude'), firstTicketId: 3n, quantity: 2n, paid: PRICE * 2n, viaWaitlistOffer: false },
    });
    expect(line).toBe('Booked 2 ticket(s) #3–#4 for event #1 via "claude", paid 0.02 BNB');
    expect(describeZyloEvent({ address: t.booking, eventName: 'Transfer', args: {} })).toBeNull();
  });
  it('sanitizes untrusted text', () => {
    expect(sanitizeText('a\u001b[31mred\u0007')).toBe('a [31mred');
    expect(sanitizeText('x'.repeat(10), 4)).toBe('xxxx…');
  });
});

describe('waitlist transitions', () => {
  it('treats Queued -> None as "no longer on the waitlist", not an error', () => {
    const none = { state: 'None' as const, offerLive: false, offerExpiry: null };
    expect(waitlistTransition('Queued', none)).toBe(WAITLIST_DROPPED_NOTE);
    expect(WAITLIST_DROPPED_NOTE).toMatch(/^No longer on the waitlist/);
    expect(WAITLIST_DROPPED_NOTE).toMatch(/not an error/);
    expect(waitlistTransition('Queued', { state: 'Offered', offerLive: true, offerExpiry: 1_800_000_000 })).toMatch(/Book exactly 1 ticket/);
    expect(waitlistTransition('Offered', none)).toMatch(/claimed .* declined, or it lapsed/);
    expect(waitlistTransition('Queued', { state: 'Queued', offerLive: false, offerExpiry: null })).toBeNull();
  });
});

describe('locked tickets (ERC-5192)', () => {
  it('never prepares approve / setApprovalForAll / transfers', () => {
    const names = Object.keys(booking).filter((k) => /approv|transfer/i.test(k));
    // only organizer approval in the OperatorRegistry, never a token approval of a ticket
    expect(names).toEqual(['prepareApproveOrganizer']);
    expect(bookingErrorMessage('TicketsNonTransferable', [])).toMatch(/cannot be transferred/);
  });
});
