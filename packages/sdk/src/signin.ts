/**
 * Wallet sign-in for the organizer console (v0.3, no contract change). BROWSER/RN-SAFE.
 *
 * The console shows a one-time nonce; the organizer (or door scanner) signs EIP-712 SignIn with
 * their wallet (Agentic Wallet via `zylo signin` → baw sign-message, or a browser wallet via
 * eth_signTypedData_v4); the console verifies it locally and checks roles on-chain. Sign-in only
 * gates the UI: every organizer write still goes through the wallet.
 *
 *   domain: { name: "Zylo Console", version: "1", chainId }
 *   SignIn(address wallet,bytes32 nonce,uint64 issuedAt,uint64 expiresAt)
 *   wire:   zylo-signin:{"v":1,"c":<chainId>,"w":"<wallet>","n":"0x<nonce>","i":<issuedAt>,"x":<expiresAt>,"sig":"0x…"}
 */
import {
  bytesToHex,
  getAddress,
  hashTypedData,
  isAddress,
  keccak256,
  recoverTypedDataAddress,
  stringToHex,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { eventCount, getOrganizerStatus, isoTime, type BookingTarget } from './booking.ts';
import { zyloBookingAbi } from './generated/abis.ts';
import { bawSignTypedDataArg, normalizeAndVerifyDigest } from './intents.ts';

export const SIGNIN_PREFIX = 'zylo-signin:';
/** A console session lasts at most 12 hours. */
export const MAX_SIGNIN_TTL_SECONDS = 12 * 3600;
export const DEFAULT_SIGNIN_TTL_SECONDS = 8 * 3600;
/** Tolerated clock difference between the signer and the console. */
export const SIGNIN_CLOCK_SKEW_SECONDS = 300;

export interface ConsoleDomain {
  name: 'Zylo Console';
  version: '1';
  chainId: number;
}

export const CONSOLE_DOMAIN_TYPE = [
  { name: 'name', type: 'string' },
  { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' },
] as const;

export const SIGN_IN_TYPES = {
  SignIn: [
    { name: 'wallet', type: 'address' },
    { name: 'nonce', type: 'bytes32' },
    { name: 'issuedAt', type: 'uint64' },
    { name: 'expiresAt', type: 'uint64' },
  ],
} as const;

export interface SignInMessage {
  wallet: Address;
  nonce: Hex;
  /** unix seconds */
  issuedAt: number;
  /** unix seconds, at most issuedAt + 12 h */
  expiresAt: number;
}

export interface SignedSignIn extends SignInMessage {
  version: 1;
  chainId: number;
  signature: Hex;
}

export function consoleDomain(chainId: number): ConsoleDomain {
  return { name: 'Zylo Console', version: '1', chainId };
}

// ------------------------------------------------------------------------------ nonce / one-time code

/** A fresh random 32-byte nonce for a sign-in request. */
export function newSignInNonce(): Hex {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // no 0/O, 1/I/L

/**
 * A short human one-time code ("7KQ4-M2XD-PJ9A", ~59 bits) and the nonce derived from it, for
 * consoles that prefer a code people can type. The signer may pass either the code or the nonce.
 */
export function newSignInCode(): { code: string; nonce: Hex } {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  const chars = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  const code = `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
  return { code, nonce: signInNonceFromCode(code) };
}

/** 0x + 64 hex passes through; any other code maps to keccak256("zylo-signin-code:" + CODE). */
export function signInNonceFromCode(code: string): Hex {
  const t = code.trim();
  if (/^0x[0-9a-fA-F]{64}$/.test(t)) return t.toLowerCase() as Hex;
  const normalized = t.toUpperCase().replace(/[\s-]/g, '');
  if (!/^[0-9A-Z]{6,64}$/.test(normalized)) throw new Error('sign-in code must be the console\'s code (letters/digits) or a 0x 32-byte nonce');
  return keccak256(stringToHex(`zylo-signin-code:${normalized}`));
}

// ------------------------------------------------------------------------------ typed data

export function buildSignIn(p: { wallet: Address; nonce: Hex | string; ttlSeconds?: number; nowSeconds?: number }): SignInMessage {
  const now = p.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ttl = p.ttlSeconds ?? DEFAULT_SIGNIN_TTL_SECONDS;
  if (!Number.isInteger(ttl) || ttl < 60 || ttl > MAX_SIGNIN_TTL_SECONDS) throw new Error('a console session lasts 1 minute to 12 hours');
  return { wallet: getAddress(p.wallet), nonce: signInNonceFromCode(p.nonce), issuedAt: now, expiresAt: now + ttl };
}

/** For viem signTypedData / walletClient.signTypedData (browser wallets). */
export function signInTypedData(chainId: number, msg: SignInMessage) {
  return {
    domain: consoleDomain(chainId),
    types: SIGN_IN_TYPES,
    primaryType: 'SignIn' as const,
    message: { wallet: getAddress(msg.wallet), nonce: msg.nonce, issuedAt: BigInt(msg.issuedAt), expiresAt: BigInt(msg.expiresAt) },
  };
}

export function signInDigest(chainId: number, msg: SignInMessage): Hex {
  return hashTypedData(signInTypedData(chainId, msg));
}

/** eth_signTypedData_v4 JSON (EIP712Domain included, integers as decimal strings). */
export function signInEip712Json(chainId: number, msg: SignInMessage) {
  return {
    types: { EIP712Domain: CONSOLE_DOMAIN_TYPE, ...SIGN_IN_TYPES },
    domain: consoleDomain(chainId),
    primaryType: 'SignIn',
    message: { wallet: getAddress(msg.wallet), nonce: msg.nonce, issuedAt: String(msg.issuedAt), expiresAt: String(msg.expiresAt) },
  };
}

/** Value for `baw sign-message preview --signType EIP712 --message <value>`. */
export function bawSignInArg(chainId: number, msg: SignInMessage): string {
  return bawSignTypedDataArg(msg.wallet, signInEip712Json(chainId, msg));
}

/** Wraps a wallet signature (baw r||s + recovery, or 65 bytes) after proving it recovers to the wallet. */
export async function signInFromWalletSignature(
  chainId: number,
  msg: SignInMessage,
  raw: { signature: string; signatureRecovery?: string | number | null },
): Promise<{ signIn: SignedSignIn; text: string; flippedParity: boolean }> {
  const { signature, flippedParity } = await normalizeAndVerifyDigest(signInDigest(chainId, msg), msg.wallet, raw);
  const signIn: SignedSignIn = { version: 1, chainId, ...msg, wallet: getAddress(msg.wallet), signature };
  return { signIn, text: encodeSignIn(signIn), flippedParity };
}

// ------------------------------------------------------------------------------ codec

export function encodeSignIn(s: Omit<SignedSignIn, 'version'>): string {
  if (!/^0x[0-9a-fA-F]{64}$/.test(s.nonce)) throw new Error('nonce must be 0x + 64 hex characters');
  if (!/^0x[0-9a-fA-F]{130}$/.test(s.signature)) throw new Error('signature must be 65 bytes (r||s||v)');
  return (
    SIGNIN_PREFIX +
    JSON.stringify({ v: 1, c: s.chainId, w: getAddress(s.wallet), n: s.nonce.toLowerCase(), i: s.issuedAt, x: s.expiresAt, sig: s.signature.toLowerCase() })
  );
}

export function decodeSignIn(text: string): SignedSignIn {
  const t = text.trim();
  if (t.length > 1024) throw new Error('sign-in text is too long');
  if (!t.startsWith(SIGNIN_PREFIX)) throw new Error(`expected text starting with "${SIGNIN_PREFIX}"`);
  let o: Record<string, unknown>;
  try {
    const body: unknown = JSON.parse(t.slice(SIGNIN_PREFIX.length));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    o = body as Record<string, unknown>;
  } catch {
    throw new Error(`"${SIGNIN_PREFIX}" payload must be a JSON object`);
  }
  if (o.v !== 1) throw new Error(`unsupported ${SIGNIN_PREFIX} version ${String(o.v)} (this tool reads v1)`);
  const int = (v: unknown, what: string, min = 0) => {
    if (typeof v === 'number' && Number.isSafeInteger(v) && v >= min) return v;
    throw new Error(`${what} must be an integer`);
  };
  if (typeof o.w !== 'string' || !isAddress(o.w, { strict: false })) throw new Error('wallet (w) must be an address');
  if (typeof o.n !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(o.n)) throw new Error('nonce (n) must be 0x + 64 hex characters');
  if (typeof o.sig !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(o.sig)) throw new Error('signature (sig) must be 0x + 130 hex characters');
  return {
    version: 1,
    chainId: int(o.c, 'chain id (c)', 1),
    wallet: getAddress(o.w),
    nonce: o.n.toLowerCase() as Hex,
    issuedAt: int(o.i, 'issuedAt (i)'),
    expiresAt: int(o.x, 'expiresAt (x)'),
    signature: o.sig.toLowerCase() as Hex,
  };
}

// ------------------------------------------------------------------------------ verification

export interface ConsoleRoles {
  wallet: Address;
  /** approved organizer (OperatorRegistry.isActiveOperator) */
  isOrganizer: boolean;
  /** events this wallet organizes (newest first, at most `maxEvents` scanned) */
  organizerEvents: bigint[];
  /** events this wallet may scan at the door (ZyloBooking.isScanner) */
  scannerEvents: bigint[];
  /** may use the console at all */
  allowed: boolean;
}

/** Organizer status and per-event scanner roles of a wallet (the console's authorization). */
export async function getConsoleRoles(
  client: PublicClient,
  t: Pick<BookingTarget, 'booking' | 'operatorRegistry'>,
  wallet: Address,
  opts: { maxEvents?: number } = {},
): Promise<ConsoleRoles> {
  const w = getAddress(wallet);
  const [status, count] = await Promise.all([getOrganizerStatus(client, t.operatorRegistry, w), eventCount(client, t.booking)]);
  const max = Math.min(opts.maxEvents ?? 200, count);
  const ids = Array.from({ length: max }, (_, i) => BigInt(count - i));
  const rows = await Promise.all(
    ids.map(async (id) => {
      const [info, scanner] = await Promise.all([
        client.readContract({ address: t.booking, abi: zyloBookingAbi, functionName: 'getEvent', args: [id] }),
        client.readContract({ address: t.booking, abi: zyloBookingAbi, functionName: 'isScanner', args: [id, w] }),
      ]);
      return { id, organizer: getAddress(info.organizer) === w, scanner };
    }),
  );
  const organizerEvents = rows.filter((r) => r.organizer).map((r) => r.id);
  const scannerEvents = rows.filter((r) => r.scanner).map((r) => r.id);
  return { wallet: w, isOrganizer: status.active, organizerEvents, scannerEvents, allowed: status.active || scannerEvents.length > 0 };
}

export interface SignInCheck {
  id: string;
  ok: boolean;
  detail: string;
}

export interface SignInVerification {
  ok: boolean;
  /** the wallet that signed (null when the text could not be decoded) */
  wallet: Address | null;
  expiresAt: number | null;
  checks: SignInCheck[];
  signIn: SignedSignIn | null;
  /** present when a client + target were given; ok also requires roles.allowed */
  roles?: ConsoleRoles;
}

/**
 * Verifies a `zylo-signin:` text in the console: decodes it, checks chain, nonce, issue/expiry
 * window (max 12 h) and that the signature recovers to the wallet (EOA / Agentic Wallet). With
 * `client` + `target` it also checks roles (approved organizer, or scanner for some event).
 */
export async function verifySignIn(
  text: string,
  opts: {
    expectedNonce: Hex | string;
    now?: number;
    chainId?: number;
    client?: PublicClient;
    target?: Pick<BookingTarget, 'booking' | 'operatorRegistry'>;
  },
): Promise<SignInVerification> {
  const checks: SignInCheck[] = [];
  const add = (id: string, ok: boolean, detail: string) => checks.push({ id, ok, detail });
  let s: SignedSignIn;
  try {
    s = decodeSignIn(text);
  } catch (e) {
    add('decode', false, (e as Error).message);
    return { ok: false, wallet: null, expiresAt: null, checks, signIn: null };
  }
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (opts.chainId !== undefined) add('chain', s.chainId === opts.chainId, `signed for chain ${s.chainId}, console on ${opts.chainId}`);
  add('nonce', s.nonce === signInNonceFromCode(opts.expectedNonce), 'must answer this console\'s one-time code');
  add('issued', s.issuedAt <= now + SIGNIN_CLOCK_SKEW_SECONDS, `issued ${isoTime(s.issuedAt)}`);
  add('not-expired', now < s.expiresAt, `expires ${isoTime(s.expiresAt)}`);
  add('max-12h', s.expiresAt > s.issuedAt && s.expiresAt - s.issuedAt <= MAX_SIGNIN_TTL_SECONDS, 'a session lasts at most 12 hours');
  let recovered: Address | null = null;
  try {
    recovered = await recoverTypedDataAddress({ ...signInTypedData(s.chainId, s), signature: s.signature });
  } catch {
    recovered = null;
  }
  add('signature', recovered === s.wallet, recovered ? `recovers to ${recovered}` : 'signature does not recover');
  const res: SignInVerification = { ok: checks.every((c) => c.ok), wallet: s.wallet, expiresAt: s.expiresAt, checks, signIn: s };
  if (opts.client && opts.target) {
    const roles = await getConsoleRoles(opts.client, opts.target, s.wallet);
    res.roles = roles;
    add(
      'role',
      roles.allowed,
      roles.isOrganizer
        ? 'approved organizer'
        : roles.scannerEvents.length
          ? `door scanner for event(s) ${roles.scannerEvents.map((e) => `#${e}`).join(', ')}`
          : 'neither an approved organizer nor a scanner for any event',
    );
    res.ok = checks.every((c) => c.ok);
  }
  return res;
}
