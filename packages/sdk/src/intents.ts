import {
  bytesToBigInt,
  hashTypedData,
  isHex,
  keccak256,
  recoverAddress,
  stringToHex,
  verifyTypedData,
  getAddress,
  type Address,
  type Hex,
} from 'viem';

/**
 * EIP-712 "ActionIntent": the one typed message shape used by Zylo core flows (venue check-in,
 * agreement acceptance, fulfillment confirmation). Must match SignedIntents.sol exactly.
 */
export const ACTION_INTENT_TYPES = {
  ActionIntent: [
    { name: 'signer', type: 'address' },
    { name: 'action', type: 'string' },
    { name: 'scope', type: 'bytes32' },
    { name: 'payloadHash', type: 'bytes32' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;

export const EIP712_DOMAIN_TYPE = [
  { name: 'name', type: 'string' },
  { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' },
  { name: 'verifyingContract', type: 'address' },
] as const;

export interface ZyloDomain {
  name: string;
  version: string;
  chainId: number;
  verifyingContract: Address;
}

export interface ActionIntent {
  signer: Address;
  action: string;
  scope: Hex;
  payloadHash: Hex;
  nonce: bigint;
  deadline: bigint;
}

/** Domain of the AgentIdProbe contract (see its constructor). */
export function probeDomain(chainId: number, probe: Address): ZyloDomain {
  return { name: 'Zylo AgentIdProbe', version: '1', chainId, verifyingContract: getAddress(probe) };
}

/** Deterministic bytes32 id for a human label, e.g. idOf("event:devcon-meetup"). Hex input passes through. */
export function idOf(labelOrHex: string): Hex {
  if (isHex(labelOrHex) && labelOrHex.length === 66) return labelOrHex as Hex;
  return keccak256(stringToHex(labelOrHex));
}

/** Random 256-bit nonce: suits one-shot challenges (unordered nonces on-chain). */
export function randomNonce(): bigint {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToBigInt(bytes);
}

export function buildActionIntent(params: {
  signer: Address;
  action: string;
  scope: string;
  payload: string;
  ttlSeconds?: number;
  nonce?: bigint;
  nowSeconds?: number;
}): ActionIntent {
  const now = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ttl = params.ttlSeconds ?? 300;
  if (ttl <= 0 || ttl > 7 * 24 * 3600) throw new Error('ttlSeconds must be between 1 second and 7 days');
  if (!/^[A-Z][A-Z0-9_]{0,31}$/.test(params.action)) {
    throw new Error('action must be an UPPER_SNAKE verb (max 32 chars), e.g. CHECK_IN');
  }
  return {
    signer: getAddress(params.signer),
    action: params.action,
    scope: idOf(params.scope),
    payloadHash: idOf(params.payload),
    nonce: params.nonce ?? randomNonce(),
    deadline: BigInt(now + ttl),
  };
}

export function actionIntentTypedData(domain: ZyloDomain, intent: ActionIntent) {
  return {
    domain,
    types: ACTION_INTENT_TYPES,
    primaryType: 'ActionIntent' as const,
    message: intent,
  };
}

/** The digest the wallet signs; equals SignedIntents.hashActionIntent(intent) on-chain. */
export function actionIntentDigest(domain: ZyloDomain, intent: ActionIntent): Hex {
  return hashTypedData(actionIntentTypedData(domain, intent));
}

/** eth_signTypedData_v4 JSON (EIP712Domain included, integers as decimal strings). */
export function toEip712Json(domain: ZyloDomain, intent: ActionIntent) {
  return {
    types: { EIP712Domain: EIP712_DOMAIN_TYPE, ...ACTION_INTENT_TYPES },
    domain,
    primaryType: 'ActionIntent',
    message: { ...intent, nonce: intent.nonce.toString(), deadline: intent.deadline.toString() },
  };
}

/** Value for `baw sign-message preview --signType EIP712 --message <value>`. */
export function bawSignMessageArg(domain: ZyloDomain, intent: ActionIntent): string {
  return bawSignTypedDataArg(intent.signer, toEip712Json(domain, intent));
}

/** Same wrapper for any eth_signTypedData_v4 JSON (e.g. console SignIn). */
export function bawSignTypedDataArg(signer: Address, eip712Json: object): string {
  return JSON.stringify({ method: 'eth_signTypedData_v4', params: [getAddress(signer), eip712Json] });
}

/** Parses JSON produced by toEip712Json back into a domain + intent. */
export function parseEip712Json(json: string | object): { domain: ZyloDomain; intent: ActionIntent } {
  const td = (typeof json === 'string' ? JSON.parse(json) : json) as {
    primaryType: string;
    domain: { name: string; version: string; chainId: number | string; verifyingContract: string };
    message: Record<string, string>;
  };
  if (td.primaryType !== 'ActionIntent') throw new Error(`Unsupported primaryType ${td.primaryType}`);
  const m = td.message;
  return {
    domain: {
      name: td.domain.name,
      version: td.domain.version,
      chainId: Number(td.domain.chainId),
      verifyingContract: getAddress(td.domain.verifyingContract),
    },
    intent: {
      signer: getAddress(m.signer as string),
      action: m.action as string,
      scope: m.scope as Hex,
      payloadHash: m.payloadHash as Hex,
      nonce: BigInt(m.nonce as string),
      deadline: BigInt(m.deadline as string),
    },
  };
}

// ------------------------------------------------------------------ signature normalization

const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const HALF_N = SECP256K1_N / 2n;

/**
 * Converts a wallet signature into the 65-byte r||s||v (v = 27/28, low-s) form that
 * OpenZeppelin ECDSA accepts on-chain.
 *
 * `baw sign-message execute` documents its output as `signature` (hex, possibly without 0x,
 * possibly only r||s) plus a separate `signatureRecovery` (e.g. "01"). Also accepts standard
 * 65-byte signatures with v in {0,1,27,28} and EIP-2098 compact 64-byte signatures.
 * Validate with a real Agentic Wallet signature (see `zylo intent verify`) before relying on it.
 */
export function normalizeSignature(input: { signature: string; signatureRecovery?: string | number | null }): Hex {
  const raw = input.signature.trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]*$/.test(raw)) throw new Error('signature is not hex');

  const r = BigInt(`0x${raw.slice(0, 64)}`);
  let s: bigint;
  let v: number;

  if (raw.length === 130) {
    s = BigInt(`0x${raw.slice(64, 128)}`);
    v = Number.parseInt(raw.slice(128, 130), 16);
  } else if (raw.length === 128) {
    const second = BigInt(`0x${raw.slice(64, 128)}`);
    if (input.signatureRecovery !== undefined && input.signatureRecovery !== null && input.signatureRecovery !== '') {
      s = second;
      v = parseRecovery(input.signatureRecovery);
    } else {
      // EIP-2098 compact: top bit of the second word is yParity.
      v = Number(second >> 255n);
      s = second & ((1n << 255n) - 1n);
    }
  } else {
    throw new Error(`unexpected signature length: ${raw.length / 2} bytes (want 64 or 65)`);
  }

  if (v === 0 || v === 1) v += 27;
  if (v !== 27 && v !== 28) throw new Error(`invalid recovery value v=${v}`);
  if (r === 0n || r >= SECP256K1_N || s === 0n || s >= SECP256K1_N) throw new Error('signature r/s out of range');
  if (s > HALF_N) {
    s = SECP256K1_N - s;
    v = v === 27 ? 28 : 27;
  }
  return `0x${hex32(r)}${hex32(s)}${v.toString(16)}` as Hex;
}

function parseRecovery(value: string | number): number {
  if (typeof value === 'number') return value;
  const t = value.trim().toLowerCase();
  if (t === '27' || t === '28') return Number(t); // decimal v
  return Number.parseInt(t.replace(/^0x/, ''), 16); // "0" "1" "00" "01" "1b" "1c" "0x01"
}

function hex32(n: bigint): string {
  return n.toString(16).padStart(64, '0');
}

/**
 * Normalizes a raw wallet signature (baw r||s + recovery byte, 65-byte, or EIP-2098) and proves it
 * recovers to `expectedSigner` for `digest`. If the documented recovery interpretation does not
 * match, tries the other parity once (wallet formats differ) and reports which one worked.
 * Shared by check-in proofs, console sign-in and any other EIP-712 message Zylo asks baw to sign.
 */
export async function normalizeAndVerifyDigest(
  digest: Hex,
  expectedSigner: Address,
  raw: { signature: string; signatureRecovery?: string | number | null },
): Promise<{ signature: Hex; recovered: Address; flippedParity: boolean }> {
  const expected = getAddress(expectedSigner);
  const primary = normalizeSignature(raw);
  const recovered = await recoverAddress({ hash: digest, signature: primary });
  if (recovered === expected) return { signature: primary, recovered, flippedParity: false };

  const flipped = `${primary.slice(0, 130)}${primary.endsWith('1b') ? '1c' : '1b'}` as Hex;
  const recovered2 = await recoverAddress({ hash: digest, signature: flipped });
  if (recovered2 === expected) return { signature: flipped, recovered: recovered2, flippedParity: true };

  throw new Error(`signature does not recover to signer ${expected} (got ${recovered} / ${recovered2})`);
}

/** normalizeAndVerifyDigest for an ActionIntent (CHECK_IN, probe intents). */
export async function normalizeAndVerify(
  domain: ZyloDomain,
  intent: ActionIntent,
  raw: { signature: string; signatureRecovery?: string | number | null },
): Promise<{ signature: Hex; recovered: Address; flippedParity: boolean }> {
  return normalizeAndVerifyDigest(actionIntentDigest(domain, intent), intent.signer, raw);
}

/** Off-chain check (EOA signers). For contract wallets use the on-chain verifyActionIntent view. */
export function verifyActionIntentOffchain(domain: ZyloDomain, intent: ActionIntent, signature: Hex): Promise<boolean> {
  return verifyTypedData({ address: intent.signer, signature, ...actionIntentTypedData(domain, intent) });
}
