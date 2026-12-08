/**
 * Phone check-in key (v0.3). BROWSER/REACT-NATIVE-SAFE (viem only; no node:*, Buffer, process).
 *
 * The guest's wallet registers a key the phone generated (setCheckInKey). That key can only sign
 * door check-ins (EIP-712 KeyCheckIn) for the wallet's tickets: never book, return, pay or
 * transfer. At the door: scanner shows `zylo-challenge:` → the phone signs KeyCheckIn locally →
 * shows `zylo-keycheckin:` → the scanner verifies read-only and calls redeemWithCheckInKey.
 *
 * Wire format v1 (keep in sync with apps):
 *   zylo-keycheckin:{"v":1,"c":<chainId>,"b":"<booking>","e":"<eventId>","t":"<ticketId>","ch":"0x<challenge>",
 *                    "d":<deadline>,"h":"<holder>","k":"<key>","sig":"0x<65 bytes>"}
 *
 * Key generation: the app supplies 32 random bytes (expo-crypto) and keeps the private key in
 * secure storage; this module never generates, stores or transmits private keys by itself.
 */
import {
  bytesToHex,
  encodeFunctionData,
  getAbiItem,
  getAddress,
  hashTypedData,
  isAddress,
  recoverTypedDataAddress,
  type Address,
  type Hex,
  type LocalAccount,
  type PublicClient,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  chainNow,
  decodeBookingError,
  getTicket,
  isoTime,
  MAX_CHECK_IN_TTL_SECONDS,
  NATIVE_TOKEN,
  preparedCall,
  simulateCall,
  toBigInt,
  type BookingTarget,
} from './booking.ts';
import type { PreparedCall } from './calls.ts';
import {
  bookingDomain,
  CHECKIN_PREFIX,
  decodeCheckInProof,
  DEFAULT_CHECK_IN_TTL_SECONDS,
  prepareRedeemFromProof,
  verifyCheckInProof,
  type CheckInProof,
  type VerificationCheck,
} from './checkin.ts';
import { zyloBookingAbi } from './generated/abis.ts';
import type { ZyloDomain } from './intents.ts';

export const KEYCHECKIN_PREFIX = 'zylo-keycheckin:';
/** setCheckInKey allows an expiry at most 90 days ahead. */
export const MAX_CHECK_IN_KEY_TTL_SECONDS = 90 * 86_400;
/** Default link duration offered by the app / CLI. */
export const DEFAULT_CHECK_IN_KEY_TTL_SECONDS = 30 * 86_400;

export const KEY_CHECK_IN_TYPES = {
  KeyCheckIn: [
    { name: 'ticketId', type: 'uint256' },
    { name: 'challenge', type: 'bytes32' },
    { name: 'deadline', type: 'uint64' },
  ],
} as const;

export interface KeyCheckIn {
  ticketId: bigint;
  challenge: Hex;
  /** unix seconds; the contract requires now <= deadline <= now + 600 */
  deadline: bigint;
}

export interface KeyCheckInProof {
  version: 1;
  chainId: number;
  booking: Address;
  eventId: bigint;
  ticketId: bigint;
  challenge: Hex;
  deadline: number;
  /** the wallet that holds the ticket (and registered the key) */
  holder: Address;
  /** the phone's check-in key address */
  key: Address;
  /** 65-byte r||s||v from the key */
  signature: Hex;
}

export interface CheckInKeyStatus {
  wallet: Address;
  /** null when no key is registered (or it was revoked) */
  key: Address | null;
  /** unix seconds; null without a key */
  expiresAt: number | null;
  /** registered and not expired at `now` */
  active: boolean;
  now: number;
}

// ------------------------------------------------------------------------------ keys

/**
 * A check-in key from 32 random bytes the app produced (e.g. expo-crypto getRandomBytes(32)).
 * Store `privateKey` in secure storage; share only `address`.
 */
export function checkInKeyFromEntropy(entropy: Uint8Array): { privateKey: Hex; address: Address } {
  if (entropy.length !== 32) throw new Error('check-in key entropy must be exactly 32 bytes');
  if (entropy.every((b) => b === 0)) throw new Error('check-in key entropy must be random (got all zeros)');
  const privateKey = bytesToHex(entropy);
  return { privateKey, address: privateKeyToAccount(privateKey).address };
}

/** The address of a stored check-in private key. */
export function checkInKeyAddress(privateKey: Hex): Address {
  return privateKeyToAccount(privateKey).address;
}

/** Mirrors setCheckInKey's rules; returns human problems (empty = ok). */
export function validateCheckInKey(p: { wallet: Address; key: string; expiresAt: number; nowSeconds: number }): string[] {
  const problems: string[] = [];
  if (!isAddress(p.key, { strict: false })) problems.push('the key must be an address (from the Zylo app: "Approve this phone")');
  else {
    const key = getAddress(p.key);
    if (key === NATIVE_TOKEN) problems.push('the key must not be the zero address');
    if (key === getAddress(p.wallet)) problems.push('the key must be the phone key, not the wallet itself');
  }
  if (!(p.nowSeconds < p.expiresAt && p.expiresAt <= p.nowSeconds + MAX_CHECK_IN_KEY_TTL_SECONDS)) {
    problems.push(`the key expiry must be in the future and at most 90 days ahead (${isoTime(p.nowSeconds + MAX_CHECK_IN_KEY_TTL_SECONDS)})`);
  }
  return problems;
}

export async function getCheckInKey(client: PublicClient, booking: Address, wallet: Address, ctx: { now?: number } = {}): Promise<CheckInKeyStatus> {
  const w = getAddress(wallet);
  const [[key, expiresAt], now] = await Promise.all([
    client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'checkInKeyOf', args: [w] }),
    ctx.now !== undefined ? Promise.resolve(ctx.now) : chainNow(client),
  ]);
  const none = key === NATIVE_TOKEN;
  return {
    wallet: w,
    key: none ? null : getAddress(key),
    expiresAt: none ? null : Number(expiresAt),
    active: !none && now <= Number(expiresAt),
    now,
  };
}

/** The phone is linked when the chain shows exactly its key, unexpired. */
export function isPhoneLinked(status: CheckInKeyStatus, phoneKey: Address): boolean {
  return status.active && status.key === getAddress(phoneKey);
}

// ------------------------------------------------------------------------------ which wallet approved the key

/*
 * The phone learns its wallet from the chain, never by asking for it or connecting to it:
 * setCheckInKey emits CheckInKeySet(wallet indexed, key indexed, expiresAt), so the phone reads
 * the logs whose `key` topic is its own key, from the block it made the key. A log only says the
 * key was registered once: each wallet is read again with checkInKeyOf before it is reported (it
 * may have replaced or revoked the key since). The app still asks the guest to confirm the
 * wallet, because anyone who saw the key on screen could register it from their own wallet.
 */

export interface CheckInKeyRegistration {
  wallet: Address;
  key: Address;
  /** the expiry the wallet registered (unix seconds) */
  expiresAt: number;
  blockNumber: bigint;
  transactionHash: Hex | null;
}

export interface CheckInKeyScan {
  /** CheckInKeySet logs for the key in the scanned blocks, oldest first */
  registrations: CheckInKeyRegistration[];
  /** last block scanned (inclusive); fromBlock - 1 when nothing could be scanned */
  scannedTo: bigint;
  /** the page size that last worked: pass it to the next scan */
  range: bigint;
}

/** Blocks per eth_getLogs page. Public BSC endpoints refuse ranges of a few thousand blocks. */
export const CHECK_IN_KEY_LOG_RANGE = 1_000n;
const MIN_LOG_RANGE = 16n;

const checkInKeySetEvent = getAbiItem({ abi: zyloBookingAbi, name: 'CheckInKeySet' });

function errorText(e: unknown): string {
  const out: string[] = [];
  let x: unknown = e;
  for (let i = 0; x && typeof x === 'object' && i < 8; i++) {
    const o = x as { shortMessage?: unknown; details?: unknown; message?: unknown; cause?: unknown };
    out.push(String(o.shortMessage ?? ''), String(o.details ?? ''), String(o.message ?? ''));
    x = o.cause;
  }
  return out.join(' ');
}

/** "block range too large", "exceed maximum block range: 5000", "query returned more than 10000 results"… (not rate limits). */
export function isLogRangeError(e: unknown): boolean {
  const text = errorText(e);
  if (/rate.?limit|too many requests|\b429\b/i.test(text)) return false;
  return /range|limit|too many|too large|too big|exceed|more than \d+/i.test(text);
}

/**
 * Finds CheckInKeySet logs for `key` in [fromBlock, toBlock], in pages of at most `range` blocks.
 * A page the RPC refuses as too large is retried at half the size. Stops after `maxPages`
 * pages (or at an RPC error once some pages are done), so a long catch-up spreads over calls:
 * resume from `scannedTo + 1`. The returned `range` is one that worked, never one shrunk by an
 * endpoint that refuses eth_getLogs at any size (Binance's bsc-dataseed nodes do).
 */
export async function scanCheckInKeySet(
  client: PublicClient,
  booking: Address,
  key: Address,
  opts: { fromBlock: bigint; toBlock: bigint; range?: bigint; maxPages?: number },
): Promise<CheckInKeyScan> {
  const k = getAddress(key);
  const b = getAddress(booking);
  const maxPages = opts.maxPages ?? Number.POSITIVE_INFINITY;
  let range = opts.range && opts.range > 0n ? opts.range : CHECK_IN_KEY_LOG_RANGE;
  let worked = range;
  const registrations: CheckInKeyRegistration[] = [];
  let from = opts.fromBlock;
  let scannedTo = opts.fromBlock - 1n;
  let pages = 0;
  while (from <= opts.toBlock && pages < maxPages) {
    const to = from + range - 1n < opts.toBlock ? from + range - 1n : opts.toBlock;
    let logs;
    try {
      logs = await client.getLogs({ address: b, event: checkInKeySetEvent, args: { key: k }, fromBlock: from, toBlock: to, strict: true });
    } catch (e) {
      if (range > MIN_LOG_RANGE && isLogRangeError(e)) {
        range /= 2n;
        continue;
      }
      if (pages > 0) return { registrations, scannedTo, range: worked };
      throw e;
    }
    pages++;
    worked = range;
    for (const log of logs) {
      // The node filtered by topic; check the decoded log anyway.
      if (getAddress(log.address) !== b || getAddress(log.args.key) !== k || log.blockNumber === null) continue;
      registrations.push({
        wallet: getAddress(log.args.wallet),
        key: k,
        expiresAt: Number(log.args.expiresAt),
        blockNumber: log.blockNumber,
        transactionHash: log.transactionHash,
      });
    }
    scannedTo = to;
    from = to + 1n;
  }
  return { registrations, scannedTo, range };
}

/** A wallet that registered the key and, read again now, still has it unexpired. */
export interface CheckInKeyMatch extends CheckInKeyRegistration {
  status: CheckInKeyStatus;
}

export interface CheckInKeyWatcher {
  /**
   * Scans the blocks added since the last call (at most `maxPages` pages per call) and returns
   * every wallet that registered the key and still holds it, latest registration first.
   */
  poll(): Promise<CheckInKeyMatch[]>;
  /** the first block the next poll scans */
  readonly nextBlock: bigint;
}

/**
 * Watches for the wallet that approves `key`, starting at `fromBlock` (the block the phone made
 * the key: there can be no registration before it). Call poll() on new blocks. Once caught up,
 * each poll re-reads the last `overlap` blocks too, in case a lagging RPC node had not seen them.
 */
export function watchCheckInKeyRegistrations(
  client: PublicClient,
  booking: Address,
  key: Address,
  opts: { fromBlock: bigint; range?: bigint; maxPages?: number; overlap?: bigint },
): CheckInKeyWatcher {
  const k = getAddress(key);
  const overlap = opts.overlap ?? 5n;
  const maxPages = opts.maxPages ?? 20;
  let next = opts.fromBlock;
  let range = opts.range ?? CHECK_IN_KEY_LOG_RANGE;
  const latest = new Map<Address, CheckInKeyRegistration>();
  return {
    get nextBlock() {
      return next;
    },
    async poll() {
      const head = await client.getBlock({ blockTag: 'latest' });
      if (head.number !== null && head.number >= next) {
        const scan = await scanCheckInKeySet(client, booking, k, { fromBlock: next, toBlock: head.number, range, maxPages });
        range = scan.range;
        for (const r of scan.registrations) {
          const prev = latest.get(r.wallet);
          if (!prev || prev.blockNumber <= r.blockNumber) latest.set(r.wallet, r);
        }
        if (scan.scannedTo >= head.number) {
          const back = scan.scannedTo + 1n - overlap;
          next = back > opts.fromBlock ? back : opts.fromBlock;
        } else {
          next = scan.scannedTo + 1n;
        }
      }
      const now = Number(head.timestamp);
      const checked = await Promise.all(
        [...latest.values()].map(async (r) => ({ ...r, status: await getCheckInKey(client, booking, r.wallet, { now }) })),
      );
      return checked.filter((m) => isPhoneLinked(m.status, k)).sort((a, b) => (a.blockNumber === b.blockNumber ? 0 : a.blockNumber > b.blockNumber ? -1 : 1));
    },
  };
}

// ------------------------------------------------------------------------------ prepare

/** Wallet registers (or replaces) its phone check-in key. msg.sender = the wallet. */
export function prepareSetCheckInKey(t: BookingTarget, key: Address, expiresAt: number): PreparedCall {
  const k = getAddress(key);
  return preparedCall(
    t,
    t.booking,
    encodeFunctionData({ abi: zyloBookingAbi, functionName: 'setCheckInKey', args: [k, BigInt(expiresAt)] }),
    0n,
    `ZyloBooking.setCheckInKey — link phone key ${k} until ${isoTime(expiresAt)}: it can only sign door check-ins for this wallet's tickets (never book, return, pay or transfer); replaces any previous phone`,
  );
}

export function prepareRevokeCheckInKey(t: BookingTarget): PreparedCall {
  return preparedCall(
    t,
    t.booking,
    encodeFunctionData({ abi: zyloBookingAbi, functionName: 'revokeCheckInKey' }),
    0n,
    'ZyloBooking.revokeCheckInKey — unlink the phone: its key can no longer check in this wallet\'s tickets',
  );
}

/** Terms to show next to a link-phone preview. */
export function checkInKeyRisks(expiresAt: number): string[] {
  return [
    'The phone key can only sign door check-ins for this wallet\'s tickets. It cannot book, return, pay or transfer anything.',
    `It works until ${isoTime(expiresAt)} or until you unlink it (zylo device revoke). Linking another phone replaces it.`,
    'Anyone holding the phone key could check in your tickets at a door: keep the phone locked; unlink a lost phone at once.',
    'Public chain: the link between your wallet and the phone key address is visible.',
  ];
}

// ------------------------------------------------------------------------------ typed data

export function keyCheckInTypedData(domain: ZyloDomain, msg: KeyCheckIn) {
  return { domain, types: KEY_CHECK_IN_TYPES, primaryType: 'KeyCheckIn' as const, message: msg };
}

export function keyCheckInDigest(domain: ZyloDomain, msg: KeyCheckIn): Hex {
  return hashTypedData(keyCheckInTypedData(domain, msg));
}

/**
 * The phone signs a door check-in with its stored key (no wallet, no network needed).
 * `nowSeconds` should be chain or synced time; the proof never outlives the scanner challenge.
 */
export async function signKeyCheckIn(
  key: Hex | LocalAccount,
  p: {
    chainId: number;
    booking: Address;
    eventId: bigint;
    ticketId: bigint;
    challenge: Hex;
    holder: Address;
    ttlSeconds?: number;
    notAfter?: number;
    nowSeconds?: number;
  },
): Promise<KeyCheckInProof> {
  const account = typeof key === 'string' ? privateKeyToAccount(key) : key;
  if (!account.signTypedData) throw new Error('the check-in key account cannot sign typed data');
  if (!/^0x[0-9a-fA-F]{64}$/.test(p.challenge)) throw new Error('challenge must be 0x + 64 hex characters');
  const now = p.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ttl = p.ttlSeconds ?? DEFAULT_CHECK_IN_TTL_SECONDS;
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > MAX_CHECK_IN_TTL_SECONDS) throw new Error(`check-in ttl must be 1-${MAX_CHECK_IN_TTL_SECONDS} seconds`);
  const deadline = Math.min(now + ttl, p.notAfter ?? Number.MAX_SAFE_INTEGER);
  if (deadline <= now) throw new Error('the scanner challenge has expired: ask the scanner for a fresh one');
  const msg: KeyCheckIn = { ticketId: p.ticketId, challenge: p.challenge.toLowerCase() as Hex, deadline: BigInt(deadline) };
  const signature = await account.signTypedData(keyCheckInTypedData(bookingDomain(p.chainId, p.booking), msg));
  return {
    version: 1,
    chainId: p.chainId,
    booking: getAddress(p.booking),
    eventId: p.eventId,
    ticketId: p.ticketId,
    challenge: msg.challenge,
    deadline,
    holder: getAddress(p.holder),
    key: account.address,
    signature,
  };
}

// ------------------------------------------------------------------------------ codec

const MAX_CODEC_LENGTH = 2048;

function bytes32(v: unknown, what: string): Hex {
  if (typeof v !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(v)) throw new Error(`${what} must be 0x + 64 hex characters`);
  return v.toLowerCase() as Hex;
}

function uintField(v: unknown, what: string): bigint {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
  if (typeof v === 'string' && /^\d{1,78}$/.test(v) && BigInt(v) < 2n ** 256n) return BigInt(v);
  throw new Error(`${what} must be a non-negative decimal integer`);
}

function intField(v: unknown, what: string, min = 0): number {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= min) return v;
  throw new Error(`${what} must be an integer`);
}

function addressField(v: unknown, what: string): Address {
  if (typeof v !== 'string' || !isAddress(v, { strict: false })) throw new Error(`${what} must be an address`);
  return getAddress(v);
}

export function encodeKeyCheckInProof(p: Omit<KeyCheckInProof, 'version'>): string {
  bytes32(p.challenge, 'challenge');
  if (!/^0x[0-9a-fA-F]{130}$/.test(p.signature)) throw new Error('signature must be 65 bytes (r||s||v)');
  return (
    KEYCHECKIN_PREFIX +
    JSON.stringify({
      v: 1,
      c: p.chainId,
      b: getAddress(p.booking),
      e: p.eventId.toString(),
      t: p.ticketId.toString(),
      ch: p.challenge.toLowerCase(),
      d: p.deadline,
      h: getAddress(p.holder),
      k: getAddress(p.key),
      sig: p.signature.toLowerCase(),
    })
  );
}

export function decodeKeyCheckInProof(text: string): KeyCheckInProof {
  const t = text.trim();
  if (t.length > MAX_CODEC_LENGTH) throw new Error('code is too long');
  if (!t.startsWith(KEYCHECKIN_PREFIX)) throw new Error(`expected text starting with "${KEYCHECKIN_PREFIX}"`);
  let o: Record<string, unknown>;
  try {
    const body: unknown = JSON.parse(t.slice(KEYCHECKIN_PREFIX.length));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    o = body as Record<string, unknown>;
  } catch {
    throw new Error(`"${KEYCHECKIN_PREFIX}" payload must be a JSON object`);
  }
  if (o.v !== 1) throw new Error(`unsupported ${KEYCHECKIN_PREFIX} version ${String(o.v)} (this tool reads v1)`);
  const sig = o.sig;
  if (typeof sig !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(sig)) throw new Error('signature (sig) must be 0x + 130 hex characters');
  return {
    version: 1,
    chainId: intField(o.c, 'chain id (c)', 1),
    booking: addressField(o.b, 'booking (b)'),
    eventId: uintField(o.e, 'event id (e)'),
    ticketId: uintField(o.t, 'ticket id (t)'),
    challenge: bytes32(o.ch, 'challenge (ch)'),
    deadline: intField(o.d, 'deadline (d)'),
    holder: addressField(o.h, 'holder (h)'),
    key: addressField(o.k, 'key (k)'),
    signature: sig.toLowerCase() as Hex,
  };
}

/** The scanner's redeemWithCheckInKey call for a decoded phone proof. */
export function prepareRedeemWithCheckInKey(t: BookingTarget, proof: KeyCheckInProof): PreparedCall {
  return preparedCall(
    t,
    t.booking,
    encodeFunctionData({
      abi: zyloBookingAbi,
      functionName: 'redeemWithCheckInKey',
      args: [proof.ticketId, proof.challenge, BigInt(proof.deadline), proof.signature],
    }),
    0n,
    `ZyloBooking.redeemWithCheckInKey — check in ticket #${proof.ticketId} with ${proof.holder}'s phone key ${proof.key} (one-time)`,
  );
}

// ------------------------------------------------------------------------------ verification

export interface KeyCheckInVerification {
  ok: boolean;
  checks: VerificationCheck[];
  proof: KeyCheckInProof;
  digest: Hex;
  recovered: Address | null;
}

/** Pure checks (no RPC): domain, event, challenge, deadline window, signature recovers to the key. */
export async function verifyKeyCheckInProofOffchain(
  proof: KeyCheckInProof,
  expect: { chainId: number; booking: Address; challenge?: Hex; eventId?: bigint; nowSeconds?: number },
): Promise<KeyCheckInVerification> {
  const checks: VerificationCheck[] = [];
  const add = (id: string, ok: boolean, detail: string) => checks.push({ id, ok, detail });
  const now = expect.nowSeconds ?? Math.floor(Date.now() / 1000);
  const msg: KeyCheckIn = { ticketId: proof.ticketId, challenge: proof.challenge, deadline: BigInt(proof.deadline) };
  const domain = bookingDomain(proof.chainId, proof.booking);
  const digest = keyCheckInDigest(domain, msg);
  add('chain', proof.chainId === expect.chainId, `proof chain ${proof.chainId}, expected ${expect.chainId}`);
  add('contract', proof.booking === getAddress(expect.booking), `proof contract ${proof.booking}, expected ${getAddress(expect.booking)}`);
  if (expect.eventId !== undefined) add('event', proof.eventId === expect.eventId, `proof event #${proof.eventId}, expected #${expect.eventId}`);
  if (expect.challenge) add('challenge', proof.challenge === expect.challenge.toLowerCase(), 'proof must answer the challenge this scanner issued');
  add('not-expired', now <= proof.deadline, `deadline ${isoTime(proof.deadline)}`);
  add('fresh', proof.deadline <= now + MAX_CHECK_IN_TTL_SECONDS, `deadline must be within ${MAX_CHECK_IN_TTL_SECONDS / 60} minutes`);
  let recovered: Address | null = null;
  try {
    recovered = await recoverTypedDataAddress({ ...keyCheckInTypedData(domain, msg), signature: proof.signature });
  } catch {
    recovered = null;
  }
  add('signature', recovered === proof.key, recovered ? `recovers to key ${recovered}` : 'signature does not recover');
  return { ok: checks.every((c) => c.ok), checks, proof, digest, recovered };
}

/**
 * Full read-only verification of a phone proof against the chain: the off-chain checks plus the
 * key registered by the holder and unexpired, ticket active and held by the holder, event not
 * canceled, and (with `scanner`) the scanner role and a simulated redeemWithCheckInKey.
 * `booking` must be the contract the verifier trusts (never taken from the proof alone).
 */
export async function verifyKeyCheckInProof(
  client: PublicClient,
  proofOrText: KeyCheckInProof | string,
  opts: { booking: Address; challenge?: Hex; eventId?: bigint; scanner?: Address; target?: BookingTarget },
): Promise<KeyCheckInVerification> {
  const proof = typeof proofOrText === 'string' ? decodeKeyCheckInProof(proofOrText) : proofOrText;
  const [chainId, now] = await Promise.all([client.getChainId(), chainNow(client)]);
  const res = await verifyKeyCheckInProofOffchain(proof, {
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
    add('holder', t.holder === proof.holder, `holder ${t.holder ?? 'none'}, proof says ${proof.holder}`);
  } catch (e) {
    add('ticket', false, decodeBookingError(e)?.message ?? 'ticket not found');
  }
  const [keyStatus, event] = await Promise.all([
    getCheckInKey(client, booking, proof.holder, { now }).catch(() => null),
    client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'getEvent', args: [proof.eventId] }).catch(() => null),
  ]);
  add(
    'key-registered',
    !!keyStatus && keyStatus.key === proof.key,
    keyStatus?.key ? `holder's registered key ${keyStatus.key}` : 'the holder has no phone key registered (or it was revoked)',
  );
  add('key-unexpired', !!keyStatus?.active, keyStatus?.expiresAt ? `key valid until ${isoTime(keyStatus.expiresAt)}` : 'no key');
  add('event-live', !!event && !event.canceled, event ? (event.canceled ? 'event canceled' : 'event not canceled') : 'unknown event');

  if (opts.scanner) {
    const scanner = getAddress(opts.scanner);
    const allowed = await client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'isScanner', args: [proof.eventId, scanner] });
    add('scanner-role', allowed, `${scanner} ${allowed ? 'is' : 'is NOT'} a scanner for event #${proof.eventId}`);
    const target: BookingTarget = opts.target ?? { chainId, bawChainId: null, booking, operatorRegistry: booking };
    const sim = await simulateCall(client, prepareRedeemWithCheckInKey(target, proof), scanner);
    add('simulated-redeem', sim.ok, sim.ok ? 'redeemWithCheckInKey would succeed' : `${sim.error?.name}: ${sim.error?.message}`);
  }
  res.ok = res.checks.every((c) => c.ok);
  return res;
}

// ------------------------------------------------------------------------------ one entry point for venues

export type VenueProof = { kind: 'wallet'; proof: CheckInProof } | { kind: 'key'; proof: KeyCheckInProof };

/** Decodes either door proof: `zylo-checkin:` (wallet-signed) or `zylo-keycheckin:` (phone key). */
export function decodeVenueProof(text: string): VenueProof {
  const t = text.trim();
  if (t.startsWith(KEYCHECKIN_PREFIX)) return { kind: 'key', proof: decodeKeyCheckInProof(t) };
  if (t.startsWith(CHECKIN_PREFIX)) return { kind: 'wallet', proof: decodeCheckInProof(t) };
  throw new Error(`expected a "${CHECKIN_PREFIX}" or "${KEYCHECKIN_PREFIX}" proof`);
}

export interface VenueVerification {
  kind: 'wallet' | 'key';
  ok: boolean;
  checks: VerificationCheck[];
  ticketId: bigint;
  eventId: bigint;
  /** the ticket holder the proof speaks for */
  holder: Address;
  deadline: number;
  decoded: VenueProof;
}

/** Verifies either proof kind read-only (see verifyCheckInProof / verifyKeyCheckInProof). */
export async function verifyVenueProof(
  client: PublicClient,
  proofOrText: VenueProof | string,
  opts: { booking: Address; challenge?: Hex; eventId?: bigint; scanner?: Address; target?: BookingTarget },
): Promise<VenueVerification> {
  const decoded = typeof proofOrText === 'string' ? decodeVenueProof(proofOrText) : proofOrText;
  if (decoded.kind === 'key') {
    const r = await verifyKeyCheckInProof(client, decoded.proof, opts);
    return { kind: 'key', ok: r.ok, checks: r.checks, ticketId: decoded.proof.ticketId, eventId: decoded.proof.eventId, holder: decoded.proof.holder, deadline: decoded.proof.deadline, decoded };
  }
  const r = await verifyCheckInProof(client, decoded.proof, opts);
  return { kind: 'wallet', ok: r.ok, checks: r.checks, ticketId: decoded.proof.ticketId, eventId: decoded.proof.eventId, holder: decoded.proof.signer, deadline: decoded.proof.deadline, decoded };
}

/** The scanner's redeem call for either proof kind. */
export function prepareRedeemFromVenueProof(t: BookingTarget, decoded: VenueProof): PreparedCall {
  return decoded.kind === 'key' ? prepareRedeemWithCheckInKey(t, decoded.proof) : prepareRedeemFromProof(t, decoded.proof);
}

/** Default phone-link expiry: now + 30 days (max 90). */
export function defaultCheckInKeyExpiry(nowSeconds: number, days = DEFAULT_CHECK_IN_KEY_TTL_SECONDS / 86_400): number {
  const ttl = Math.round(days * 86_400);
  if (ttl <= 0 || ttl > MAX_CHECK_IN_KEY_TTL_SECONDS) throw new Error('a phone link lasts 1 second to 90 days');
  return nowSeconds + ttl;
}
