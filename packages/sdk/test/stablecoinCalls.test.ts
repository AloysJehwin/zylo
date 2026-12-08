/**
 * Calls that pay with a picked coin: bookWithToken, openRoomWithToken, joinRoomWithToken,
 * withdrawProceedsIn, and the new custom errors. Encoded against the generated ABIs.
 */
import { describe, expect, it } from 'vitest';
import { decodeFunctionData, encodeAbiParameters, encodeErrorResult, encodeEventTopics, erc20Abi, parseEther, type Address, type Hex, type TransactionReceipt } from 'viem';
import { BNB_TOKEN, decodeBookingError, describeZyloEvents, NATIVE_TOKEN, prepareBook, prepareWithdraw, type BookingTarget } from '../src/booking.ts';
import { decodeZyloEvents } from '../src/receipts.ts';
import { prepareJoinRoom, prepareOpenRoom } from '../src/rooms.ts';
import { ANY_USD, knownStablecoinInfo, parseUsd, USD_PRICE } from '../src/stablecoins.ts';
import { zyloBookingAbi, zyloRoomsAbi } from '../src/generated/abis.ts';

const USDT_ADDR: Address = '0x55d398326f99059fF775485246999027B3197955';
const USDT = knownStablecoinInfo(USDT_ADDR, 56)!;
const FRIEND: Address = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const t: BookingTarget = {
  chainId: 56,
  bawChainId: '56',
  booking: '0x1111111111111111111111111111111111111111',
  operatorRegistry: '0x2222222222222222222222222222222222222222',
  rooms: '0x3333333333333333333333333333333333333333',
};
const usdEvent = { eventId: 7n, name: 'Indie Night', price: parseUsd('5'), paymentToken: ANY_USD, token: USD_PRICE };

describe('paying with a picked coin', () => {
  it('books with bookWithToken for US-dollar events and book otherwise', () => {
    const call = prepareBook(t, { event: usdEvent, quantity: 2, channel: 'claude', token: USDT });
    expect(call.to).toBe(t.booking);
    expect(call.value).toBe(0n);
    const d = decodeFunctionData({ abi: zyloBookingAbi, data: call.data });
    expect(d.functionName).toBe('bookWithToken');
    expect(d.args?.[0]).toBe(7n);
    expect(d.args?.[1]).toBe(2n);
    expect(d.args?.[3]).toBe(USDT_ADDR);
    expect(call.summary).toMatch(/^ZyloBooking\.bookWithToken — 2 ticket\(s\) for "Indie Night" \(event #7\) via channel "claude", paying \$10 in USDT$/);
    const bnb = prepareBook(t, { event: { ...usdEvent, paymentToken: NATIVE_TOKEN, token: BNB_TOKEN, price: parseEther('0.01') }, quantity: 1, channel: 'claude' });
    expect(decodeFunctionData({ abi: zyloBookingAbi, data: bnb.data }).functionName).toBe('book');
    expect(bnb.value).toBe(parseEther('0.01'));
  });

  it('opens and joins US-dollar rooms with the member\'s coin', () => {
    const open = prepareOpenRoom(t, { event: usdEvent, friends: [FRIEND], channel: 'claude', token: USDT });
    expect(open.to).toBe(t.rooms);
    expect(open.value).toBe(0n);
    const o = decodeFunctionData({ abi: zyloRoomsAbi, data: open.data });
    expect(o.functionName).toBe('openRoomWithToken');
    expect(o.args?.[4]).toBe(USDT_ADDR);
    expect(open.summary).toMatch(/openRoomWithToken/);
    const join = prepareJoinRoom(t, { roomId: 3n, pricePerSeat: parseUsd('5'), eventId: 7n, paymentToken: ANY_USD }, USDT);
    expect(join.value).toBe(0n);
    const j = decodeFunctionData({ abi: zyloRoomsAbi, data: join.data });
    expect(j.functionName).toBe('joinRoomWithToken');
    expect(j.args).toEqual([3n, USDT_ADDR]);
  });

  it('withdraws one coin or all of them', () => {
    const one = decodeFunctionData({ abi: zyloBookingAbi, data: prepareWithdraw(t, 7n, USDT).data });
    expect(one.functionName).toBe('withdrawProceedsIn');
    expect(one.args).toEqual([7n, USDT_ADDR]);
    expect(prepareWithdraw(t, 7n, USDT_ADDR).summary).toMatch(/unlocked USDT proceeds/);
    expect(decodeFunctionData({ abi: zyloBookingAbi, data: prepareWithdraw(t, 7n).data }).functionName).toBe('withdrawProceeds');
    expect(() => prepareWithdraw(t, 7n, ANY_USD)).toThrow(/a price, not a coin/);
  });

  it('decodes the new payment errors from revert data', () => {
    const data = encodeErrorResult({ abi: zyloBookingAbi, errorName: 'PaymentTokenNotAccepted', args: [7n, USDT_ADDR] });
    const err = decodeBookingError(data);
    expect(err?.name).toBe('PaymentTokenNotAccepted');
    expect(err?.message).toMatch(/doesn't accept USDT/);
  });

  it('names the coin of a room refund from its ERC-20 transfer', () => {
    const rooms = t.rooms!;
    const amount = encodeAbiParameters([{ type: 'uint256' }], [parseUsd('5')]);
    const log = (address: Address, topics: (Hex | Hex[] | null)[], data: Hex) => ({ address, topics, data });
    const left = log(rooms, encodeEventTopics({ abi: zyloRoomsAbi, eventName: 'RoomLeft', args: { roomId: 2n, member: FRIEND } }), amount);
    const usdt = log(USDT_ADDR, encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer', args: { from: rooms, to: FRIEND } }), amount);
    const logs = (l: object[]) => ({ logs: l as unknown as TransactionReceipt['logs'] });
    const withCoin = decodeZyloEvents(logs([left, usdt]));
    expect(withCoin).toHaveLength(1);
    expect(withCoin[0]?.args.paymentToken).toBe(USDT_ADDR);
    expect(describeZyloEvents(withCoin, [BNB_TOKEN])).toEqual([`${FRIEND} left room #2; $5 USDT refunded`]);
    const bnb = decodeZyloEvents(logs([left]));
    expect(bnb[0]?.args.paymentToken).toBe(NATIVE_TOKEN);
    expect(describeZyloEvents(bnb, [BNB_TOKEN, USDT])).toEqual([`${FRIEND} left room #2; 5 BNB refunded`]);
  });
});
