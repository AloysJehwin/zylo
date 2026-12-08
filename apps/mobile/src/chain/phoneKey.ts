/**
 * The phone check-in key (docs/PHONE_AND_SIGNIN.md §1).
 *
 * The phone generates a secp256k1 key from the platform's secure random generator, keeps the
 * private key in secure storage and never exports it. Its address is registered by the wallet
 * with setCheckInKey. The contract accepts it only for EIP-712 KeyCheckIn(ticketId, challenge,
 * deadline) signatures redeemed by an authorized scanner: it cannot book, pay or transfer.
 *
 * Linking starts with a pending key that belongs to no wallet yet: the phone shows it, the
 * guest's wallet registers it, and the phone finds that wallet from the CheckInKeySet log. Only
 * after the guest confirms the wallet does the key move to that wallet's slot.
 */
import { getRandomBytesAsync } from 'expo-crypto';
import { bytesToHex, isHex, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  checkInKeyFromEntropy,
  encodeKeyCheckInProof,
  parseChallengeInput,
  verifyKeyCheckInProofOffchain,
  signKeyCheckIn as sdkSignKeyCheckIn,
  type CheckInChallenge,
  type KeyCheckInProof,
} from '@zylo/sdk/browser';
import { deployment, network } from '../config/network';
import { deleteItem, getItem, setItem } from '../lib/storage';
import { KEY_CHECK_IN_MAX_TTL } from './limits';

const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

function storageKey(wallet: Address): string {
  return `checkin-key.${network.chainId}.${wallet.toLowerCase()}`;
}

/** The key made before the phone knows its wallet. */
const PENDING_SLOT = () => `checkin-key.${network.chainId}.pending`;

async function newKey(slot: string): Promise<Address> {
  for (;;) {
    const bytes = await getRandomBytesAsync(32);
    const n = BigInt(bytesToHex(bytes));
    if (n === 0n || n >= SECP256K1_N) continue; // not a valid scalar (astronomically rare)
    const { privateKey, address } = checkInKeyFromEntropy(bytes);
    await setItem(slot, privateKey);
    return address;
  }
}

async function readKey(slot: string): Promise<Hex | null> {
  const pk = await getItem(slot);
  return pk && isHex(pk) && pk.length === 66 ? (pk as Hex) : null;
}

/** Creates (or returns the existing) phone key for `wallet`. Returns only the public address. */
export async function ensurePhoneKey(wallet: Address): Promise<Address> {
  const existing = await readKey(storageKey(wallet));
  return existing ? privateKeyToAccount(existing).address : newKey(storageKey(wallet));
}

export async function phoneKeyAddress(wallet: Address): Promise<Address | null> {
  const pk = await readKey(storageKey(wallet));
  return pk ? privateKeyToAccount(pk).address : null;
}

/** Deletes the private key from this phone (the on-chain registration stays until revoked). */
export async function deletePhoneKey(wallet: Address): Promise<void> {
  await deleteItem(storageKey(wallet));
}

/** A fresh pending key, replacing any earlier one. Returns only the public address. */
export function newPendingPhoneKey(): Promise<Address> {
  return newKey(PENDING_SLOT());
}

export async function pendingPhoneKeyAddress(): Promise<Address | null> {
  const pk = await readKey(PENDING_SLOT());
  return pk ? privateKeyToAccount(pk).address : null;
}

export async function deletePendingPhoneKey(): Promise<void> {
  await deleteItem(PENDING_SLOT());
}

/**
 * The guest confirmed `wallet`: the pending key becomes that wallet's phone key (replacing any
 * older one for it). Refuses if the pending key is not `expected`, the key the chain showed.
 */
export async function adoptPendingPhoneKey(wallet: Address, expected: Address): Promise<Address> {
  const pk = await readKey(PENDING_SLOT());
  if (!pk || privateKeyToAccount(pk).address.toLowerCase() !== expected.toLowerCase()) {
    throw new Error('This phone no longer has that key. Start linking again.');
  }
  await setItem(storageKey(wallet), pk);
  await deleteItem(PENDING_SLOT());
  return privateKeyToAccount(pk).address;
}

export type { KeyCheckInProof };

export interface ParsedChallenge {
  challenge: Hex;
  meta: CheckInChallenge | null;
}

/** Reads a scanned/pasted `zylo-challenge:` code (or bare 32-byte hex) and checks it is for this deployment. */
export function readChallenge(text: string, expectEventId?: bigint, nowSeconds = Math.floor(Date.now() / 1000)): ParsedChallenge {
  const parsed = parseChallengeInput(text);
  const d = deployment;
  if (parsed.meta && d) {
    if (parsed.meta.chainId !== network.chainId) {
      throw new Error(`This door code is for chain ${parsed.meta.chainId}, but the app is on ${network.label}. Don’t sign it.`);
    }
    if (parsed.meta.booking.toLowerCase() !== d.booking.toLowerCase()) {
      throw new Error('This door code is for a different booking contract. Don’t sign it: ask the staff for a Zylo code.');
    }
    if (expectEventId !== undefined && parsed.meta.eventId !== expectEventId) {
      throw new Error(`This door code is for event #${parsed.meta.eventId}, but your ticket is for event #${expectEventId}.`);
    }
    if (parsed.meta.expiresAt < nowSeconds - 30) {
      throw new Error('This door code has expired. Ask the staff to show a fresh one.');
    }
  }
  return parsed;
}

/**
 * Signs KeyCheckIn for a ticket with the phone key (works offline). The deadline is at most
 * ~10 minutes ahead (contract limit 600 s, minus a margin for clock drift) and never later
 * than the scanner's own challenge expiry. Pass chain time as `nowSeconds` when online.
 */
export async function signKeyCheckIn(p: {
  wallet: Address;
  eventId: bigint;
  ticketId: bigint;
  challenge: ParsedChallenge;
  nowSeconds?: number;
}): Promise<{ proof: KeyCheckInProof; text: string }> {
  const d = deployment;
  if (!d) throw new Error('Zylo is not deployed on this network.');
  const pk = await getItem(storageKey(p.wallet));
  if (!pk || !isHex(pk) || pk.length !== 66) throw new Error('This phone has no check-in key for this wallet. Link the phone first.');
  const now = p.nowSeconds ?? Math.floor(Date.now() / 1000);
  const exp = p.challenge.meta?.expiresAt;
  const proof = await sdkSignKeyCheckIn(pk as Hex, {
    chainId: network.chainId,
    booking: d.booking,
    eventId: p.eventId,
    ticketId: p.ticketId,
    challenge: p.challenge.challenge,
    holder: p.wallet,
    ttlSeconds: KEY_CHECK_IN_MAX_TTL - 30,
    ...(exp && exp > now + 30 ? { notAfter: exp } : {}),
    nowSeconds: now,
  });
  // Self-check before showing the code, with the same off-chain checks the scanner runs.
  const check = await verifyKeyCheckInProofOffchain(proof, {
    chainId: network.chainId,
    booking: d.booking,
    eventId: p.eventId,
    challenge: p.challenge.challenge,
    nowSeconds: now,
  });
  if (!check.ok) {
    const failed = check.checks.filter((c) => !c.ok).map((c) => c.detail);
    throw new Error(`The check-in code didn’t pass its own checks (${failed.join('; ')}). Scan a fresh door code.`);
  }
  const { version: _v, ...rest } = proof;
  return { proof, text: encodeKeyCheckInProof(rest) };
}
