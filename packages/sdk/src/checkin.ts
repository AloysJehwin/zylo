/**
 * Venue check-in for ZyloBooking. BROWSER-SAFE (viem + browser-safe SDK modules only).
 *
 * Flow: the scanner shows a fresh challenge (`zylo-challenge:` QR/text) → the holder's wallet
 * signs an EIP-712 ActionIntent "CHECK_IN" (scope = bytes32(eventId), payloadHash =
 * keccak256(abi.encode(ticketId, challenge)), deadline ≤ now + 10 min) → the holder shows the
 * proof (`zylo-checkin:` QR/text) → the scanner verifies it read-only and submits
 * redeemWithSignature from its own wallet. Fallback: presentTicket (holder, on-chain) +
 * redeemPresented (scanner).
 *
 * Wire format v1 (implemented independently by the web app, keep in sync):
 *   zylo-challenge:{"v":1,"c":<chainId>,"b":"<booking>","e":"<eventId>","ch":"0x<32 bytes>","x":<expiry unix>}
 *   zylo-checkin:{"v":1,"c":<chainId>,"b":"<booking>","e":"<eventId>","t":"<ticketId>","ch":"0x<32 bytes>",
 *                 "s":"<signer>","n":"<nonce>","d":<deadline unix>,"sig":"0x<65 bytes>"}
 */
import {
  bytesToHex,
  encodeAbiParameters,
  getAddress,
  isAddress,
  keccak256,
  recoverAddress,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import {
  chainNow,
  decodeBookingError,
  eventScope,
  getTicket,
  MAX_CHECK_IN_TTL_SECONDS,
  type BookingTarget,
  prepareRedeemWithSignature,
  simulateCall,
} from './booking.ts';
import type { PreparedCall } from './calls.ts';
import { zyloBookingAbi } from './generated/abis.ts';
import { actionIntentDigest, actionIntentTypedData, randomNonce, toEip712Json, type ActionIntent, type ZyloDomain } from './intents.ts';

export const CHECK_IN_ACTION = 'CHECK_IN';
export const CHALLENGE_PREFIX = 'zylo-challenge:';
export const CHECKIN_PREFIX = 'zylo-checkin:';
export const CHECKIN_CODEC_VERSION = 1;
/** How long a scanner challenge stays valid by default. */
export const DEFAULT_CHALLENGE_TTL_SECONDS = 300;
/** Default lifetime of a holder's signed proof (the contract allows at most 600 s). */
export const DEFAULT_CHECK_IN_TTL_SECONDS = 300;
const MAX_CODEC_LENGTH = 2048;

/** EIP-712 domain of ZyloBooking (SignedIntents("Zylo Booking", "1")). */
export function bookingDomain(chainId: number, booking: Address): ZyloDomain {
  return { name: 'Zylo Booking', version: '1', chainId, verifyingContract: getAddress(booking) };
}

/** A fresh random 32-byte scanner challenge. */
export function randomChallenge(): Hex {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

/** keccak256(abi.encode(uint256 ticketId, bytes32 challenge)), the CHECK_IN payloadHash. */
export function checkInPayloadHash(ticketId: bigint, challenge: Hex): Hex {
  return keccak256(encodeAbiParameters([{ type: 'uint256' }, { type: 'bytes32' }], [ticketId, challenge]));
}

export interface CheckInIntentParams {
  signer: Address;
  eventId: bigint;
  ticketId: bigint;
  challenge: Hex;
  /** proof lifetime in seconds (1-600, default 300) */
  ttlSeconds?: number;
  /** the scanner challenge's expiry: the proof never outlives it */
  notAfter?: number;
  nonce?: bigint;
  /** use chain time when available */
  nowSeconds?: number;
}

/** The ActionIntent the holder signs to check in `ticketId` against the scanner's `challenge`. */
export function buildCheckInIntent(p: CheckInIntentParams): ActionIntent {
  const now = p.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ttl = p.ttlSeconds ?? DEFAULT_CHECK_IN_TTL_SECONDS;
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > MAX_CHECK_IN_TTL_SECONDS) {
    throw new Error(`check-in ttl must be 1-${MAX_CHECK_IN_TTL_SECONDS} seconds`);
  }
  const deadline = Math.min(now + ttl, p.notAfter ?? Number.MAX_SAFE_INTEGER);
  if (deadline <= now) throw new Error('the scanner challenge has expired: ask the scanner for a fresh one');
  assertBytes32(p.challenge, 'challenge');
  return {
    signer: getAddress(p.signer),
    action: CHECK_IN_ACTION,
    scope: eventScope(p.eventId),
    payloadHash: checkInPayloadHash(p.ticketId, p.challenge.toLowerCase() as Hex),
    nonce: p.nonce ?? randomNonce(),
    deadline: BigInt(deadline),
  };
}

export function checkInTypedData(domain: ZyloDomain, intent: ActionIntent) {
  return actionIntentTypedData(domain, intent);
}

/** Equals ZyloBooking.hashActionIntent(intent). */
export function checkInDigest(domain: ZyloDomain, intent: ActionIntent): Hex {
  return actionIntentDigest(domain, intent);
}

/** eth_signTypedData_v4 JSON for wallets (baw sign-message --signType EIP712). */
export function checkInEip712Json(domain: ZyloDomain, intent: ActionIntent) {
  return toEip712Json(domain, intent);
}

// ------------------------------------------------------------------------------ codec

export interface CheckInChallenge {
  version: 1;
  chainId: number;
  booking: Address;
  eventId: bigint;
  challenge: Hex;
  /** unix seconds */
  expiresAt: number;
}

export interface CheckInProof {
  version: 1;
  chainId: number;
  booking: Address;
  eventId: bigint;
  ticketId: bigint;
  challenge: Hex;
  signer: Address;
  nonce: bigint;
  /** unix seconds */
  deadline: number;
  /** 65-byte r||s||v */
  signature: Hex;
}

function assertBytes32(v: unknown, what: string): asserts v is Hex {
  if (typeof v !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(v)) throw new Error(`${what} must be 0x + 64 hex characters`);
}

function readUint(v: unknown, what: string, maxDigits = 78): bigint {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
  if (typeof v === 'string' && new RegExp(`^\\d{1,${maxDigits}}$`).test(v)) {
    const b = BigInt(v);
    if (b < 2n ** 256n) return b;
  }
  throw new Error(`${what} must be a non-negative decimal integer`);
}

function readSafeInt(v: unknown, what: string, min = 0): number {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= min) return v;
  throw new Error(`${what} must be an integer`);
}

function readAddress(v: unknown, what: string): Address {
  if (typeof v !== 'string' || !isAddress(v, { strict: false })) throw new Error(`${what} must be an address`);
  return getAddress(v);
}

function parseBody(text: string, prefix: string): Record<string, unknown> {
  const t = text.trim();
  if (t.length > MAX_CODEC_LENGTH) throw new Error('code is too long');
  if (!t.startsWith(prefix)) throw new Error(`expected text starting with "${prefix}"`);
  let body: unknown;
  try {
    body = JSON.parse(t.slice(prefix.length));
  } catch {
    throw new Error(`"${prefix}" payload is not valid JSON`);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error(`"${prefix}" payload must be a JSON object`);
  const o = body as Record<string, unknown>;
  if (o.v !== CHECKIN_CODEC_VERSION) throw new Error(`unsupported ${prefix} version ${String(o.v)} (this tool reads v1)`);
  return o;
}

export function encodeChallenge(c: Omit<CheckInChallenge, 'version'>): string {
  assertBytes32(c.challenge, 'challenge');
  return (
    CHALLENGE_PREFIX +
    JSON.stringify({
      v: CHECKIN_CODEC_VERSION,
      c: c.chainId,
      b: getAddress(c.booking),
      e: c.eventId.toString(),
      ch: c.challenge.toLowerCase(),
      x: c.expiresAt,
    })
  );
}

export function decodeChallenge(text: string): CheckInChallenge {
  const o = parseBody(text, CHALLENGE_PREFIX);
  const challenge = o.ch;
  assertBytes32(challenge, 'challenge (ch)');
  return {
    version: 1,
    chainId: readSafeInt(o.c, 'chain id (c)', 1),
    booking: readAddress(o.b, 'booking (b)'),
    eventId: readUint(o.e, 'event id (e)'),
    challenge: challenge.toLowerCase() as Hex,
    expiresAt: readSafeInt(o.x, 'expiry (x)'),
  };
}

/** A fresh scanner challenge for one event, plus its QR/text form. */
export function newChallenge(p: {
  chainId: number;
  booking: Address;
  eventId: bigint;
  ttlSeconds?: number;
  nowSeconds?: number;
}): { challenge: CheckInChallenge; text: string } {
  const now = p.nowSeconds ?? Math.floor(Date.now() / 1000);
  const challenge: CheckInChallenge = {
    version: 1,
    chainId: p.chainId,
    booking: getAddress(p.booking),
    eventId: p.eventId,
    challenge: randomChallenge(),
    expiresAt: now + (p.ttlSeconds ?? DEFAULT_CHALLENGE_TTL_SECONDS),
  };
  return { challenge, text: encodeChallenge(challenge) };
}

export function encodeCheckInProof(p: Omit<CheckInProof, 'version'>): string {
  assertBytes32(p.challenge, 'challenge');
  if (!/^0x[0-9a-fA-F]{130}$/.test(p.signature)) throw new Error('signature must be 65 bytes (r||s||v)');
  return (
    CHECKIN_PREFIX +
    JSON.stringify({
      v: CHECKIN_CODEC_VERSION,
      c: p.chainId,
      b: getAddress(p.booking),
      e: p.eventId.toString(),
      t: p.ticketId.toString(),
      ch: p.challenge.toLowerCase(),
      s: getAddress(p.signer),
      n: p.nonce.toString(),
      d: p.deadline,
      sig: p.signature.toLowerCase(),
    })
  );
}

export function decodeCheckInProof(text: string): CheckInProof {
  const o = parseBody(text, CHECKIN_PREFIX);
  const challenge = o.ch;
  assertBytes32(challenge, 'challenge (ch)');
  const sig = o.sig;
  if (typeof sig !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(sig)) throw new Error('signature (sig) must be 0x + 130 hex characters');
  return {
    version: 1,
    chainId: readSafeInt(o.c, 'chain id (c)', 1),
    booking: readAddress(o.b, 'booking (b)'),
    eventId: readUint(o.e, 'event id (e)'),
    ticketId: readUint(o.t, 'ticket id (t)'),
    challenge: challenge.toLowerCase() as Hex,
    signer: readAddress(o.s, 'signer (s)'),
    nonce: readUint(o.n, 'nonce (n)'),
    deadline: readSafeInt(o.d, 'deadline (d)'),
    signature: sig.toLowerCase() as Hex,
  };
}

/** Builds the proof object from a signed CHECK_IN intent. */
export function proofFromSignedIntent(p: {
  chainId: number;
  booking: Address;
  eventId: bigint;
  ticketId: bigint;
  challenge: Hex;
  intent: ActionIntent;
  signature: Hex;
}): CheckInProof {
  return {
    version: 1,
    chainId: p.chainId,
    booking: getAddress(p.booking),
    eventId: p.eventId,
    ticketId: p.ticketId,
    challenge: p.challenge.toLowerCase() as Hex,
    signer: p.intent.signer,
    nonce: p.intent.nonce,
    deadline: Number(p.intent.deadline),
    signature: p.signature,
  };
}

/** Rebuilds the exact ActionIntent the holder signed (what redeemWithSignature receives). */
export function proofToIntent(p: CheckInProof): ActionIntent {
  return {
    signer: getAddress(p.signer),
    action: CHECK_IN_ACTION,
    scope: eventScope(p.eventId),
    payloadHash: checkInPayloadHash(p.ticketId, p.challenge),
    nonce: p.nonce,
    deadline: BigInt(p.deadline),
  };
}

/** Accepts a `zylo-challenge:` code or a bare 32-byte hex challenge. */
export function parseChallengeInput(input: string): { challenge: Hex; meta: CheckInChallenge | null } {
  const t = input.trim();
  if (t.startsWith(CHALLENGE_PREFIX)) {
    const meta = decodeChallenge(t);
    return { challenge: meta.challenge, meta };
  }
  assertBytes32(t, 'challenge');
  return { challenge: t.toLowerCase() as Hex, meta: null };
}

/** The scanner's redeemWithSignature call for a decoded proof. */
export function prepareRedeemFromProof(t: BookingTarget, proof: CheckInProof): PreparedCall {
  return prepareRedeemWithSignature(t, proof.ticketId, proof.challenge, proofToIntent(proof), proof.signature);
}

// ------------------------------------------------------------------------------ verification

export interface VerificationCheck {
  id: string;
  ok: boolean;
  detail: string;
}

export interface CheckInVerification {
  /** every check passed: an authorized scanner can redeem this proof now */
  ok: boolean;
  checks: VerificationCheck[];
  proof: CheckInProof;
  intent: ActionIntent;
  digest: Hex;
  recovered: Address | null;
}

/** Pure checks (no RPC): domain, challenge, deadline window, signature recovers to the signer. */
export async function verifyCheckInProofOffchain(
  proof: CheckInProof,
  expect: { chainId: number; booking: Address; challenge?: Hex; eventId?: bigint; nowSeconds?: number },
): Promise<CheckInVerification> {
  const checks: VerificationCheck[] = [];
  const add = (id: string, ok: boolean, detail: string) => checks.push({ id, ok, detail });
  const now = expect.nowSeconds ?? Math.floor(Date.now() / 1000);
  const intent = proofToIntent(proof);
  const domain = bookingDomain(proof.chainId, proof.booking);
  const digest = checkInDigest(domain, intent);

  add('chain', proof.chainId === expect.chainId, `proof chain ${proof.chainId}, expected ${expect.chainId}`);
  add('contract', proof.booking === getAddress(expect.booking), `proof contract ${proof.booking}, expected ${getAddress(expect.booking)}`);
  if (expect.eventId !== undefined) add('event', proof.eventId === expect.eventId, `proof event #${proof.eventId}, expected #${expect.eventId}`);
  if (expect.challenge) {
    add('challenge', proof.challenge === expect.challenge.toLowerCase(), 'proof must answer the challenge this scanner issued');
  }
  add('not-expired', now <= proof.deadline, `deadline ${new Date(proof.deadline * 1000).toISOString()}`);
  add(
    'fresh',
    proof.deadline <= now + MAX_CHECK_IN_TTL_SECONDS,
    `deadline must be within ${MAX_CHECK_IN_TTL_SECONDS / 60} minutes (contract CheckInProofTooLong)`,
  );
  let recovered: Address | null = null;
  try {
    recovered = await recoverAddress({ hash: digest, signature: proof.signature });
  } catch {
    recovered = null;
  }
  add('signature', recovered === proof.signer, recovered ? `recovers to ${recovered}` : 'signature does not recover');
  return { ok: checks.every((c) => c.ok), checks, proof, intent, digest, recovered };
}

/**
 * Full read-only verification against the chain: the off-chain checks plus ticket active and held
 * by the signer, event not canceled, nonce unused, the contract's own verifyActionIntent, and —
 * when `scanner` is given — scanner authorization and a simulated redeemWithSignature.
 * `booking` must be the contract the verifier trusts (never taken from the proof alone).
 */
export async function verifyCheckInProof(
  client: PublicClient,
  proofOrText: CheckInProof | string,
  opts: { booking: Address; challenge?: Hex; eventId?: bigint; scanner?: Address; target?: BookingTarget },
): Promise<CheckInVerification> {
  const proof = typeof proofOrText === 'string' ? decodeCheckInProof(proofOrText) : proofOrText;
  const [chainId, now] = await Promise.all([client.getChainId(), chainNow(client)]);
  const res = await verifyCheckInProofOffchain(proof, {
    chainId,
    booking: opts.booking,
    nowSeconds: now,
    ...(opts.challenge ? { challenge: opts.challenge } : {}),
    ...(opts.eventId !== undefined ? { eventId: opts.eventId } : {}),
  });
  const add = (id: string, ok: boolean, detail: string) => res.checks.push({ id, ok, detail });
  const booking = getAddress(opts.booking);
  if (res.checks.find((c) => c.id === 'contract')?.ok === false) {
    res.ok = false;
    return res; // never query a contract named only by the proof
  }

  try {
    const t = await getTicket(client, booking, proof.ticketId);
    add('ticket-event', t.eventId === proof.eventId, `ticket #${proof.ticketId} belongs to event #${t.eventId}`);
    add('ticket-active', t.status === 'Active', `ticket status ${t.status}`);
    add('holder', t.holder === proof.signer, `holder ${t.holder ?? 'none'}, signer ${proof.signer}`);
  } catch (e) {
    add('ticket', false, decodeBookingError(e)?.message ?? 'ticket not found');
  }

  const [event, nonceUsed, onchain] = await Promise.all([
    client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'getEvent', args: [proof.eventId] }).catch(() => null),
    client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'isNonceUsed', args: [proof.signer, proof.nonce] }),
    client.readContract({
      address: booking,
      abi: zyloBookingAbi,
      functionName: 'verifyActionIntent',
      args: [res.intent, proof.signature],
    }),
  ]);
  add('event-live', !!event && !event.canceled, event ? (event.canceled ? 'event canceled' : 'event not canceled') : 'unknown event');
  add('nonce-unused', !nonceUsed, nonceUsed ? 'proof already used (replay)' : 'nonce unused');
  add('contract-verify', onchain[0] && onchain[1] === res.digest, 'ZyloBooking.verifyActionIntent');

  if (opts.scanner) {
    const scanner = getAddress(opts.scanner);
    const allowed = await client.readContract({
      address: booking,
      abi: zyloBookingAbi,
      functionName: 'isScanner',
      args: [proof.eventId, scanner],
    });
    add('scanner-role', allowed, `${scanner} ${allowed ? 'is' : 'is NOT'} a scanner for event #${proof.eventId}`);
    const target: BookingTarget = opts.target ?? { chainId, bawChainId: null, booking, operatorRegistry: booking };
    const sim = await simulateCall(client, prepareRedeemFromProof(target, proof), scanner);
    add('simulated-redeem', sim.ok, sim.ok ? 'redeemWithSignature would succeed' : `${sim.error?.name}: ${sim.error?.message}`);
  }
  res.ok = res.checks.every((c) => c.ok);
  return res;
}
