import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, getAddress, keccak256, parseSignature, recoverAddress, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { eventScope } from '../src/booking.ts';
import {
  bookingDomain,
  buildCheckInIntent,
  CHALLENGE_PREFIX,
  CHECKIN_PREFIX,
  checkInDigest,
  checkInPayloadHash,
  checkInTypedData,
  decodeChallenge,
  decodeCheckInProof,
  encodeChallenge,
  encodeCheckInProof,
  newChallenge,
  parseChallengeInput,
  proofFromSignedIntent,
  proofToIntent,
  randomChallenge,
  verifyCheckInProofOffchain,
} from '../src/checkin.ts';
import { normalizeAndVerify } from '../src/intents.ts';

const holder = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const other = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');
const booking: Address = '0xa513E6E4b8f2a923D98304ec87F64353C4D5C853';
const ch: Hex = `0x${'0f'.repeat(32)}`;
const NOW = 1_800_000_000;

async function signedProof(overrides: { signer?: typeof holder; ticketId?: bigint } = {}) {
  const signer = overrides.signer ?? holder;
  const intent = buildCheckInIntent({ signer: signer.address, eventId: 3n, ticketId: overrides.ticketId ?? 12n, challenge: ch, nowSeconds: NOW, nonce: 77n });
  const domain = bookingDomain(56, booking);
  const signature = await signer.signTypedData(checkInTypedData(domain, intent));
  return { intent, domain, signature, proof: proofFromSignedIntent({ chainId: 56, booking, eventId: 3n, ticketId: 12n, challenge: ch, intent, signature }) };
}

describe('check-in intent', () => {
  it('binds scope = bytes32(eventId) and payloadHash = keccak256(abi.encode(ticketId, challenge))', () => {
    const i = buildCheckInIntent({ signer: holder.address, eventId: 3n, ticketId: 12n, challenge: ch, nowSeconds: NOW });
    expect(i.action).toBe('CHECK_IN');
    expect(i.scope).toBe(eventScope(3n));
    expect(i.payloadHash).toBe(keccak256(encodeAbiParameters([{ type: 'uint256' }, { type: 'bytes32' }], [12n, ch])));
    expect(i.payloadHash).toBe(checkInPayloadHash(12n, ch));
    expect(i.deadline).toBe(BigInt(NOW + 300));
  });
  it('never outlives the challenge, refuses expired challenges and over-long ttls', () => {
    const i = buildCheckInIntent({ signer: holder.address, eventId: 3n, ticketId: 1n, challenge: ch, nowSeconds: NOW, notAfter: NOW + 60 });
    expect(i.deadline).toBe(BigInt(NOW + 60));
    expect(() => buildCheckInIntent({ signer: holder.address, eventId: 3n, ticketId: 1n, challenge: ch, nowSeconds: NOW, notAfter: NOW })).toThrow(/expired/);
    expect(() => buildCheckInIntent({ signer: holder.address, eventId: 3n, ticketId: 1n, challenge: ch, ttlSeconds: 601 })).toThrow(/ttl/);
    expect(() => buildCheckInIntent({ signer: holder.address, eventId: 3n, ticketId: 1n, challenge: '0x1234' })).toThrow(/challenge/);
  });
  it('uses the ZyloBooking EIP-712 domain', () => {
    expect(bookingDomain(56, booking.toLowerCase() as Hex)).toEqual({ name: 'Zylo Booking', version: '1', chainId: 56, verifyingContract: booking });
  });
  it('randomChallenge is 32 fresh bytes', () => {
    const a = randomChallenge();
    expect(a).toMatch(/^0x[0-9a-f]{64}$/);
    expect(randomChallenge()).not.toBe(a);
  });
});

describe('QR / text codec (wire format v1)', () => {
  it('encodes the challenge exactly as specified', () => {
    const text = encodeChallenge({ chainId: 56, booking, eventId: 3n, challenge: ch, expiresAt: NOW });
    expect(text).toBe(`zylo-challenge:{"v":1,"c":56,"b":"${booking}","e":"3","ch":"${ch}","x":${NOW}}`);
    expect(decodeChallenge(text)).toEqual({ version: 1, chainId: 56, booking, eventId: 3n, challenge: ch, expiresAt: NOW });
  });
  it('encodes the signed proof exactly as specified and round-trips', async () => {
    const { proof, signature } = await signedProof();
    const text = encodeCheckInProof(proof);
    expect(text).toBe(
      `zylo-checkin:{"v":1,"c":56,"b":"${booking}","e":"3","t":"12","ch":"${ch}","s":"${holder.address}","n":"77","d":${NOW + 300},"sig":"${signature}"}`,
    );
    expect(decodeCheckInProof(text)).toEqual(proof);
  });
  it('decodes tolerant input: whitespace, lowercase addresses, uppercase hex, numeric ids', () => {
    const body = `{"v":1,"c":56,"b":"${booking.toLowerCase()}","e":3,"ch":"${ch.toUpperCase().replace('0X', '0x')}","x":${NOW}}`;
    const c = decodeChallenge(`  ${CHALLENGE_PREFIX}${body}\n`);
    expect(c.booking).toBe(getAddress(booking));
    expect(c.challenge).toBe(ch);
    expect(c.eventId).toBe(3n);
  });
  it('rejects malformed or unsupported codes', () => {
    const ok = encodeChallenge({ chainId: 56, booking, eventId: 3n, challenge: ch, expiresAt: NOW });
    expect(() => decodeChallenge(ok.replace(CHALLENGE_PREFIX, 'zylo-chalenge:'))).toThrow(/expected/);
    expect(() => decodeChallenge(ok.replace('"v":1', '"v":2'))).toThrow(/version/);
    expect(() => decodeChallenge(ok.replace(ch, '0x1234'))).toThrow(/64 hex/);
    expect(() => decodeChallenge(ok.replace('"e":"3"', '"e":"-3"'))).toThrow(/event id/);
    expect(() => decodeChallenge(`${CHALLENGE_PREFIX}{oops`)).toThrow(/JSON/);
    expect(() => decodeChallenge(`${CHALLENGE_PREFIX}${' '.repeat(3000)}{}`)).toThrow(/too long/);
    expect(() => decodeCheckInProof(ok)).toThrow(/zylo-checkin:/);
    expect(() => decodeCheckInProof(`${CHECKIN_PREFIX}{"v":1,"c":56,"b":"${booking}","e":"3","t":"1","ch":"${ch}","s":"${holder.address}","n":"1","d":1,"sig":"0x12"}`)).toThrow(/130 hex/);
  });
  it('parseChallengeInput accepts a code or bare hex', () => {
    const { text, challenge } = newChallenge({ chainId: 56, booking, eventId: 3n, nowSeconds: NOW, ttlSeconds: 120 });
    expect(challenge.expiresAt).toBe(NOW + 120);
    expect(parseChallengeInput(text)).toEqual({ challenge: challenge.challenge, meta: challenge });
    expect(parseChallengeInput(ch.toUpperCase().replace('0X', '0x'))).toEqual({ challenge: ch, meta: null });
    expect(() => parseChallengeInput('hello')).toThrow();
  });
});

describe('proof verification (off-chain)', () => {
  it('the decoded proof rebuilds the exact signed intent and digest', async () => {
    const { intent, domain, signature, proof } = await signedProof();
    expect(proofToIntent(decodeCheckInProof(encodeCheckInProof(proof)))).toEqual(intent);
    expect(await recoverAddress({ hash: checkInDigest(domain, intent), signature })).toBe(holder.address);
  });
  it('accepts a valid proof and a baw-style (r||s + recovery) signature after normalization', async () => {
    const { intent, domain, signature, proof } = await signedProof();
    const res = await verifyCheckInProofOffchain(proof, { chainId: 56, booking, challenge: ch, eventId: 3n, nowSeconds: NOW + 10 });
    expect(res.ok).toBe(true);
    const { r, s, yParity } = parseSignature(signature);
    const normalized = await normalizeAndVerify(domain, intent, { signature: `${r.slice(2)}${s.slice(2)}`, signatureRecovery: `0${yParity}` });
    expect(normalized.signature).toBe(signature);
  });
  it('rejects wrong chain, contract, challenge, event, expiry, freshness and tampered fields', async () => {
    const { proof } = await signedProof();
    const expect_ = { chainId: 56, booking, nowSeconds: NOW + 10 };
    const failed = async (p: typeof proof, e: Partial<Parameters<typeof verifyCheckInProofOffchain>[1]> = {}) =>
      (await verifyCheckInProofOffchain(p, { ...expect_, ...e })).checks.filter((c) => !c.ok).map((c) => c.id);
    expect(await failed(proof, { chainId: 97 })).toContain('chain');
    expect(await failed(proof, { booking: '0x0000000000000000000000000000000000000001' })).toContain('contract');
    expect(await failed(proof, { challenge: `0x${'00'.repeat(32)}` })).toEqual(['challenge']);
    expect(await failed(proof, { eventId: 4n })).toEqual(['event']);
    expect(await failed(proof, { nowSeconds: NOW + 301 })).toEqual(['not-expired']);
    expect(await failed({ ...proof, deadline: NOW + 10_000 })).toEqual(expect.arrayContaining(['fresh', 'signature']));
    expect(await failed({ ...proof, ticketId: 13n })).toEqual(['signature']);
    expect(await failed({ ...proof, signer: other.address })).toEqual(['signature']);
  });
  it('a proof signed by someone else fails the signature check', async () => {
    const { proof } = await signedProof({ signer: other });
    const res = await verifyCheckInProofOffchain({ ...proof, signer: holder.address }, { chainId: 56, booking, nowSeconds: NOW });
    expect(res.ok).toBe(false);
    expect(res.recovered).not.toBe(holder.address); // the signer is part of the signed struct
    expect(res.checks.find((c) => c.id === 'signature')?.ok).toBe(false);
  });
});
