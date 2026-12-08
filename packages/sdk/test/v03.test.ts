import { describe, expect, it } from 'vitest';
import { decodeFunctionData, parseEther, parseSignature, recoverTypedDataAddress, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { zyloBookingAbi, zyloRoomsAbi } from '../src/generated/abis.ts';
import { computeSettlesAt, MAX_EARLY_SETTLEMENT_SECONDS, NATIVE_TOKEN, settlementPolicy, type BookingTarget } from '../src/booking.ts';
import { ANY_USD, knownStablecoinInfo } from '../src/stablecoins.ts';
import { encodeCheckInProof } from '../src/checkin.ts';
import {
  checkInKeyFromEntropy,
  decodeKeyCheckInProof,
  decodeVenueProof,
  defaultCheckInKeyExpiry,
  encodeKeyCheckInProof,
  isPhoneLinked,
  KEYCHECKIN_PREFIX,
  prepareRedeemFromVenueProof,
  prepareRevokeCheckInKey,
  prepareSetCheckInKey,
  signKeyCheckIn,
  validateCheckInKey,
  verifyKeyCheckInProofOffchain,
} from '../src/checkinKey.ts';
import {
  defaultRoomExpiry,
  formatDuration,
  parseRoomLink,
  prepareClaimRoomRefund,
  prepareDissolveRoom,
  prepareJoinRoom,
  prepareLeaveRoom,
  prepareOpenRoom,
  roomActions,
  roomCountdown,
  roomInviteText,
  roomLink,
  roomRisks,
  validateRoomOpen,
  type Room,
} from '../src/rooms.ts';
import {
  bawSignInArg,
  buildSignIn,
  decodeSignIn,
  encodeSignIn,
  newSignInCode,
  newSignInNonce,
  signInFromWalletSignature,
  signInNonceFromCode,
  signInTypedData,
  verifySignIn,
} from '../src/signin.ts';

const HOLDER = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const FRIEND: Address = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const t: BookingTarget = {
  chainId: 56,
  bawChainId: '56',
  booking: '0x1111111111111111111111111111111111111111',
  operatorRegistry: '0x2222222222222222222222222222222222222222',
  rooms: '0x3333333333333333333333333333333333333333',
};
const challenge = `0x${'cd'.repeat(32)}` as Hex;
const NOW = 1_800_000_000;

describe('settlement', () => {
  it('settles at max(returnsCloseAt + 1, startsAt - 24h)', () => {
    const startsAt = NOW + 30 * 86_400;
    // returns close 3 h before: organizer paid when returns close
    expect(computeSettlesAt({ returnDeadline: startsAt - 3 * 3600, startsAt })).toBe(startsAt - 3 * 3600 + 1);
    // early return deadline: the 24 h floor applies
    expect(computeSettlesAt({ returnDeadline: startsAt - 20 * 86_400, startsAt })).toBe(startsAt - MAX_EARLY_SETTLEMENT_SECONDS);
    // returnDeadline == startsAt: returns close a second before the start, payout at the start
    expect(computeSettlesAt({ returnDeadline: startsAt, startsAt })).toBe(startsAt);
  });
  it('states the policy in one sentence', () => {
    const startsAt = NOW + 30 * 86_400;
    const fmt = (x: number) => `T${x - NOW}`;
    const base = { price: parseEther('0.002'), returnFeeBps: 0, returnDeadline: startsAt - 3 * 3600, startsAt };
    const p = settlementPolicy(base, fmt);
    expect(p.text).toBe(`Full refund until T${startsAt - 3 * 3600 - NOW}; organizer is paid at T${startsAt - 3 * 3600 + 1 - NOW}; a cancellation before T${startsAt - 3 * 3600 + 1 - NOW} refunds in full.`);
    expect(settlementPolicy({ ...base, returnFeeBps: 500 }, fmt).text).toMatch(/^Refund minus a 5% return fee until/);
    expect(settlementPolicy({ ...base, price: 0n }, fmt).text).toMatch(/^Free ticket: return it until/);
    const words = JSON.stringify([p.text, settlementPolicy({ ...base, returnFeeBps: 250 }).text]);
    expect(words).not.toMatch(/staking|earn|passive income/i);
  });
});

describe('rooms helpers', () => {
  it('parses and builds deep links', () => {
    expect(roomLink(12n)).toBe('zylo://room/12');
    expect(parseRoomLink('zylo://room/12')).toBe(12n);
    expect(parseRoomLink('#7')).toBe(7n);
    expect(parseRoomLink(' 42 ')).toBe(42n);
    expect(() => parseRoomLink('zylo://room/abc')).toThrow();
    expect(() => parseRoomLink('0')).toThrow();
  });
  it('counts down and lists who still has to join', () => {
    expect(formatDuration(3 * 3600 + 12 * 60 + 5)).toBe('3h 12m');
    expect(roomCountdown({ expiresAt: NOW + 90, status: 'Open' }, NOW)).toEqual({ secondsLeft: 90, expired: false, text: '1m 30s left' });
    expect(roomCountdown({ expiresAt: NOW - 600, status: 'Open' }, NOW).expired).toBe(true);
    expect(roomCountdown({ expiresAt: NOW - 600, status: 'Filled' }, NOW).text).toBe('filled');
  });
  it('validates an open like the contract', () => {
    const base = { host: HOLDER.address, nowSeconds: NOW, salesEnd: NOW + 10 * 86_400 };
    expect(validateRoomOpen({ ...base, friends: [FRIEND] })).toEqual([]);
    expect(validateRoomOpen({ ...base, friends: [] })[0]).toMatch(/invite 1-5 friends/);
    expect(validateRoomOpen({ ...base, friends: [FRIEND, FRIEND] }).join()).toMatch(/twice/);
    expect(validateRoomOpen({ ...base, friends: [HOLDER.address] }).join()).toMatch(/yourself/);
    expect(validateRoomOpen({ ...base, friends: ['alice.ai'] }).join()).toMatch(/never looks wallets up by name/);
    expect(validateRoomOpen({ ...base, friends: [FRIEND], expiresAt: NOW + 2 * 86_400 }).join()).toMatch(/no later than/);
    // rooms take any coin the event takes (BNB, its ERC-20, or a stablecoin for US-dollar events)
    expect(validateRoomOpen({ ...base, friends: [FRIEND], paymentToken: FRIEND })).toEqual([]);
    expect(defaultRoomExpiry(NOW, NOW + 3600)).toBe(NOW + 3600);
  });
  it('prepares every room call with the exact value', () => {
    const event = { eventId: 4n, name: 'Blazers vs Cyclones · demo', price: parseEther('0.002'), paymentToken: '0x0000000000000000000000000000000000000000' as Address };
    const open = prepareOpenRoom(t, { event, friends: [FRIEND], channel: 'claude' });
    expect(open.to).toBe(t.rooms);
    expect(open.value).toBe(parseEther('0.002'));
    const d = decodeFunctionData({ abi: zyloRoomsAbi, data: open.data });
    expect(d.functionName).toBe('openRoom');
    expect(d.args?.[1]).toEqual([FRIEND]);
    expect(d.args?.[2]).toBe(0n);
    const join = prepareJoinRoom(t, { roomId: 3n, pricePerSeat: parseEther('0.002'), eventId: 4n });
    expect(join.value).toBe(parseEther('0.002'));
    expect(decodeFunctionData({ abi: zyloRoomsAbi, data: join.data }).functionName).toBe('joinRoom');
    for (const [c, fn] of [
      [prepareLeaveRoom(t, 3n), 'leaveRoom'],
      [prepareDissolveRoom(t, 3n), 'dissolveRoom'],
      [prepareClaimRoomRefund(t, 3n), 'claimRoomRefund'],
    ] as const) {
      expect(c.value).toBe(0n);
      expect(decodeFunctionData({ abi: zyloRoomsAbi, data: c.data }).functionName).toBe(fn);
    }
    expect(() => prepareOpenRoom({ ...t, rooms: null }, { event, friends: [FRIEND], channel: 'cli' })).toThrow(/no ZyloRooms/);
    // a single-ERC-20 event: openRoom without value (the share is pulled after an exact approve)
    const erc20 = prepareOpenRoom(t, { event: { ...event, paymentToken: FRIEND }, friends: [FRIEND], channel: 'cli' });
    expect(erc20.value).toBe(0n);
    expect(decodeFunctionData({ abi: zyloRoomsAbi, data: erc20.data }).functionName).toBe('openRoom');
    expect(() => prepareOpenRoom(t, { event: { ...event, paymentToken: ANY_USD }, friends: [FRIEND], channel: 'cli' })).toThrow(/Pick which stablecoin/);
    expect(() => prepareJoinRoom(t, { roomId: 3n, pricePerSeat: 5n * 10n ** 18n, eventId: 4n, paymentToken: ANY_USD })).toThrow(/Pick which stablecoin/);
  });
  it('derives per-wallet actions and risks', () => {
    const room: Room = {
      roomId: 3n, eventId: 4n, host: HOLDER.address, expiresAt: NOW + 3600, size: 2, joined: 1, status: 'Open',
      channel: '0x00', channelLabel: 'claude', firstTicketId: null, pricePerSeat: parseEther('0.002'),
      paymentToken: NATIVE_TOKEN, anyUsd: false,
      members: [{ address: HOLDER.address, state: 'Joined', isHost: true, token: NATIVE_TOKEN }, { address: FRIEND, state: 'Invited', isHost: false, token: NATIVE_TOKEN }],
      waitingFor: [FRIEND], expired: false, secondsLeft: 3600, now: NOW, link: 'zylo://room/3',
    };
    expect(roomActions(room, FRIEND)).toEqual(['join']);
    expect(roomActions(room, HOLDER.address)).toEqual(['dissolve']);
    expect(roomActions({ ...room, members: [room.members[0]!, { address: FRIEND, state: 'Joined', isHost: false, token: NATIVE_TOKEN }] }, FRIEND)).toEqual(['leave']);
    expect(roomActions({ ...room, status: 'Dissolved' }, HOLDER.address)).toEqual(['claim-refund']);
    const risks = roomRisks(
      { price: room.pricePerSeat, returnFeeBps: 0, returnDeadline: NOW + 86_400, startsAt: NOW + 2 * 86_400, salesEnd: NOW + 86_400, perWalletCap: 2 },
      { role: 'friend', size: 2, expiresAt: room.expiresAt },
    ).join(' ');
    expect(risks).toMatch(/nobody pays for anyone else/);
    expect(risks).toMatch(/full refund/);
    expect(risks).not.toMatch(/staking|earn|passive income/i);
    expect(roomInviteText(room, 'Demo match')).toMatch(/zylo:\/\/room\/3 .*zylo room join 3/);
    expect(roomInviteText(room, 'Demo match')).toMatch(/0\.002 BNB each/);
    // US-dollar rooms: each member picks a stablecoin; risks name the approve and the refund coin
    const usdRoom = { ...room, pricePerSeat: 5n * 10n ** 18n, paymentToken: ANY_USD, anyUsd: true };
    expect(roomInviteText(usdRoom, 'Demo match')).toMatch(/\$5 each, in any accepted USD stablecoin/);
    const usdt = knownStablecoinInfo('0x55d398326f99059fF775485246999027B3197955', 56)!;
    const usdRisks = roomRisks(
      { price: usdRoom.pricePerSeat, paymentToken: ANY_USD, returnFeeBps: 0, returnDeadline: NOW + 86_400, startsAt: NOW + 2 * 86_400, salesEnd: NOW + 86_400, perWalletCap: 2 },
      { role: 'friend', size: 2, expiresAt: room.expiresAt, token: usdt },
    ).join(' ');
    expect(usdRisks).toMatch(/\$5 in USDT/);
    expect(usdRisks).toMatch(/Approve exactly \$5 USDT to ZyloRooms/);
    expect(usdRisks).toMatch(/never unlimited/);
    expect(usdRisks).toMatch(/comes back in USDT/);
    const unpicked = roomRisks(
      { price: usdRoom.pricePerSeat, paymentToken: ANY_USD, returnFeeBps: 0, returnDeadline: NOW + 86_400, startsAt: NOW + 2 * 86_400, salesEnd: NOW + 86_400, perWalletCap: 2 },
      { role: 'host', size: 2, expiresAt: room.expiresAt },
    ).join(' ');
    expect(unpicked).toMatch(/each member picks which accepted stablecoin/);
  });
});

describe('phone check-in key', () => {
  const entropy = new Uint8Array(32).map((_, i) => i + 1);
  const phone = checkInKeyFromEntropy(entropy);

  it('derives a key from app-supplied entropy and validates links', () => {
    expect(phone.address).toBe(privateKeyToAccount(phone.privateKey).address);
    expect(() => checkInKeyFromEntropy(new Uint8Array(16))).toThrow(/32 bytes/);
    expect(() => checkInKeyFromEntropy(new Uint8Array(32))).toThrow(/random/);
    expect(validateCheckInKey({ wallet: HOLDER.address, key: phone.address, expiresAt: NOW + 86_400, nowSeconds: NOW })).toEqual([]);
    expect(validateCheckInKey({ wallet: HOLDER.address, key: HOLDER.address, expiresAt: NOW + 86_400, nowSeconds: NOW }).join()).toMatch(/not the wallet/);
    expect(validateCheckInKey({ wallet: HOLDER.address, key: phone.address, expiresAt: NOW + 91 * 86_400, nowSeconds: NOW }).join()).toMatch(/90 days/);
    expect(defaultCheckInKeyExpiry(NOW)).toBe(NOW + 30 * 86_400);
    expect(isPhoneLinked({ wallet: HOLDER.address, key: phone.address, expiresAt: NOW + 1, active: true, now: NOW }, phone.address)).toBe(true);
    expect(isPhoneLinked({ wallet: HOLDER.address, key: phone.address, expiresAt: NOW - 1, active: false, now: NOW }, phone.address)).toBe(false);
  });

  it('prepares set / revoke', () => {
    const set = prepareSetCheckInKey(t, phone.address, NOW + 86_400);
    const d = decodeFunctionData({ abi: zyloBookingAbi, data: set.data });
    expect(d.functionName).toBe('setCheckInKey');
    expect(d.args).toEqual([phone.address, BigInt(NOW + 86_400)]);
    expect(set.summary).toMatch(/never book, return, pay or transfer/);
    expect(decodeFunctionData({ abi: zyloBookingAbi, data: prepareRevokeCheckInKey(t).data }).functionName).toBe('revokeCheckInKey');
  });

  it('signs KeyCheckIn on the phone and round-trips the exact wire format', async () => {
    const proof = await signKeyCheckIn(phone.privateKey, {
      chainId: 31337, booking: t.booking, eventId: 4n, ticketId: 9n, challenge, holder: HOLDER.address, ttlSeconds: 300, nowSeconds: NOW,
    });
    const text = encodeKeyCheckInProof(proof);
    expect(text.startsWith(KEYCHECKIN_PREFIX)).toBe(true);
    const body = JSON.parse(text.slice(KEYCHECKIN_PREFIX.length));
    expect(Object.keys(body)).toEqual(['v', 'c', 'b', 'e', 't', 'ch', 'd', 'h', 'k', 'sig']);
    expect(body).toMatchObject({ v: 1, c: 31337, e: '4', t: '9', d: NOW + 300, h: HOLDER.address, k: phone.address });
    expect(decodeKeyCheckInProof(text)).toEqual(proof);
    const ok = await verifyKeyCheckInProofOffchain(proof, { chainId: 31337, booking: t.booking, challenge, eventId: 4n, nowSeconds: NOW + 10 });
    expect(ok.ok).toBe(true);
    expect(ok.recovered).toBe(phone.address);
    const bad = await verifyKeyCheckInProofOffchain({ ...proof, ticketId: 10n }, { chainId: 31337, booking: t.booking, challenge, nowSeconds: NOW + 10 });
    expect(bad.checks.find((c) => c.id === 'signature')?.ok).toBe(false);
    const late = await verifyKeyCheckInProofOffchain(proof, { chainId: 31337, booking: t.booking, nowSeconds: NOW + 301 });
    expect(late.checks.find((c) => c.id === 'not-expired')?.ok).toBe(false);
    await expect(signKeyCheckIn(phone.privateKey, { chainId: 1, booking: t.booking, eventId: 1n, ticketId: 1n, challenge, holder: HOLDER.address, notAfter: NOW, nowSeconds: NOW })).rejects.toThrow(/expired/);
  });

  it('decodes both door proofs through one entry point', async () => {
    const proof = await signKeyCheckIn(phone.privateKey, { chainId: 56, booking: t.booking, eventId: 4n, ticketId: 9n, challenge, holder: HOLDER.address, nowSeconds: NOW });
    const k = decodeVenueProof(encodeKeyCheckInProof(proof));
    expect(k.kind).toBe('key');
    const redeem = prepareRedeemFromVenueProof(t, k);
    const d = decodeFunctionData({ abi: zyloBookingAbi, data: redeem.data });
    expect(d.functionName).toBe('redeemWithCheckInKey');
    expect(d.args).toEqual([9n, challenge, BigInt(proof.deadline), proof.signature]);
    const w = decodeVenueProof(
      encodeCheckInProof({ chainId: 56, booking: t.booking, eventId: 4n, ticketId: 9n, challenge, signer: HOLDER.address, nonce: 1n, deadline: NOW, signature: proof.signature }),
    );
    expect(w.kind).toBe('wallet');
    expect(() => decodeVenueProof('zylo-signin:{}')).toThrow(/zylo-checkin/);
  });
});

describe('console sign-in', () => {
  it('builds SignIn, signs with a browser-style wallet and verifies', async () => {
    const nonce = newSignInNonce();
    const msg = buildSignIn({ wallet: HOLDER.address, nonce, nowSeconds: NOW });
    expect(msg.expiresAt - msg.issuedAt).toBe(8 * 3600);
    const sig = await HOLDER.signTypedData(signInTypedData(97, msg));
    const text = encodeSignIn({ chainId: 97, ...msg, signature: sig });
    const body = JSON.parse(text.slice('zylo-signin:'.length));
    expect(Object.keys(body)).toEqual(['v', 'c', 'w', 'n', 'i', 'x', 'sig']);
    expect(decodeSignIn(text).wallet).toBe(HOLDER.address);
    const v = await verifySignIn(text, { expectedNonce: nonce, now: NOW + 60, chainId: 97 });
    expect(v.ok).toBe(true);
    expect(v.wallet).toBe(HOLDER.address);
    expect((await verifySignIn(text, { expectedNonce: newSignInNonce(), now: NOW + 60 })).checks.find((c) => c.id === 'nonce')?.ok).toBe(false);
    expect((await verifySignIn(text, { expectedNonce: nonce, now: msg.expiresAt })).ok).toBe(false);
    expect((await verifySignIn(text, { expectedNonce: nonce, now: NOW, chainId: 56 })).ok).toBe(false);
    expect((await verifySignIn('zylo-signin:{"v":1}', { expectedNonce: nonce })).checks[0]?.id).toBe('decode');
    expect(() => buildSignIn({ wallet: HOLDER.address, nonce, ttlSeconds: 13 * 3600 })).toThrow(/12 hours/);
  });

  it('accepts a baw-style signature (r||s + recovery byte) and the one-time code form', async () => {
    const { code, nonce } = newSignInCode();
    expect(code).toMatch(/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
    expect(signInNonceFromCode(code.toLowerCase().replace(/-/g, ' '))).toBe(nonce);
    const msg = buildSignIn({ wallet: HOLDER.address, nonce: code, nowSeconds: NOW });
    expect(msg.nonce).toBe(nonce);
    const arg = JSON.parse(bawSignInArg(56, msg));
    expect(arg.method).toBe('eth_signTypedData_v4');
    expect(arg.params[1].types.EIP712Domain).toHaveLength(3);
    expect(arg.params[1].domain).toEqual({ name: 'Zylo Console', version: '1', chainId: 56 });
    const sig = await HOLDER.signTypedData(signInTypedData(56, msg));
    const { r, s, yParity } = parseSignature(sig);
    const out = await signInFromWalletSignature(56, msg, { signature: `${r.slice(2)}${s.slice(2)}`, signatureRecovery: `0${yParity}` });
    expect(await recoverTypedDataAddress({ ...signInTypedData(56, msg), signature: out.signIn.signature })).toBe(HOLDER.address);
    const v = await verifySignIn(out.text, { expectedNonce: code, now: NOW + 1, chainId: 56 });
    expect(v.ok).toBe(true);
  });
});
