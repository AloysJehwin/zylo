/**
 * Who is using the app. There are no accounts: identity is a wallet address, and "signed in"
 * means this phone's check-in key is registered on chain for that wallet (checkInKeyOf(wallet)
 * equals the key this phone holds and has not expired). Until then the app is browse-only.
 *
 * Linking starts walletless: the phone makes a pending key, the guest's wallet registers it,
 * and the phone learns the wallet from the CheckInKeySet log for its own key. The pending key
 * becomes the wallet's phone key only once the guest confirms that wallet (confirmPendingLink).
 * Typing the address (startLink) remains as a fallback.
 *
 * On deployments that predate phone keys (contracts < v0.3) the guest may continue in a
 * wallet-only mode: reads and handoffs work, door check-in from the phone does not.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Address } from 'viem';
import { deployment, network } from '../config/network';
import { defaultCheckInKeyExpiry } from '@zylo/sdk/browser';
import { checkInKeyOf, isAgentIdHolder, latestBlock, signingNow, supportsPhoneKeys, type OnchainKey } from '../chain/reads';
import {
  adoptPendingPhoneKey,
  deletePendingPhoneKey,
  deletePhoneKey,
  ensurePhoneKey,
  newPendingPhoneKey,
  pendingPhoneKeyAddress,
  phoneKeyAddress,
} from '../chain/phoneKey';
import { DEFAULT_KEY_TTL_DAYS, MAX_KEY_TTL_DAYS } from '../chain/limits';
import { getJson, setJson, deleteItem } from '../lib/storage';
import { useChain } from './chain';

export type SessionStatus = 'loading' | 'signed-out' | 'pending' | 'linked' | 'expired' | 'replaced' | 'wallet-only';

interface Stored {
  wallet: string;
  requestedExpiry: number | null;
  walletOnly?: boolean;
}

/** A phone key waiting for some wallet to register it. */
export interface PendingLink {
  key: Address;
  /** the expiry the phone asks the wallet to register */
  expiresAt: number;
  /** a block from just before the key was made: no registration can be older */
  fromBlock: bigint;
}

interface StoredPending {
  key: string;
  expiresAt: number;
  fromBlock: string;
}

export interface SessionValue {
  status: SessionStatus;
  /** linked, or wallet-only on an older deployment */
  signedIn: boolean;
  wallet: Address | null;
  phoneKey: Address | null;
  /** expiry the guest chose for the pending setCheckInKey */
  requestedExpiry: number | null;
  onchain: OnchainKey | null;
  agentId: boolean | null;
  phoneKeysSupported: boolean | null;
  /** stored session and pending link read from this phone */
  ready: boolean;
  /** the walletless link in progress, if any */
  pendingLink: PendingLink | null;
  /** Makes a fresh pending key (replacing any) and remembers the block to watch from. */
  startPendingLink(ttlDays?: number): Promise<PendingLink>;
  /** Changes the expiry the phone asks for; the key stays the same. */
  setPendingExpiry(ttlDays: number): Promise<PendingLink>;
  /** Deletes the pending key from this phone. */
  cancelPendingLink(): Promise<void>;
  /**
   * The guest confirmed that `wallet` (found on chain) is theirs: the pending key becomes its
   * phone key and the app signs in as it. `expiresAt` is the expiry the wallet registered.
   */
  confirmPendingLink(wallet: Address, expiresAt: number): Promise<void>;
  /** Fallback with a typed address: saves the wallet, creates its phone key (once) and fixes the requested expiry. */
  startLink(wallet: Address, ttlDays?: number): Promise<{ key: Address; expiresAt: number }>;
  continueWalletOnly(wallet: Address): Promise<void>;
  refresh(): void;
  /** Removes the wallet and the private key from this phone. */
  forget(): Promise<void>;
}

const Ctx = createContext<SessionValue | null>(null);
const STORE = `session.${network.chainId}`;
const PENDING_STORE = `link-pending.${network.chainId}`;

const clampDays = (d: number) => Math.min(Math.max(1, Math.round(d)), MAX_KEY_TTL_DAYS);

async function loadPending(): Promise<PendingLink | null> {
  const p = await getJson<StoredPending>(PENDING_STORE);
  const key = await pendingPhoneKeyAddress();
  if (!p || !key || p.key.toLowerCase() !== key.toLowerCase() || !/^\d+$/.test(p.fromBlock)) return null;
  return { key, expiresAt: p.expiresAt, fromBlock: BigInt(p.fromBlock) };
}

function savePending(p: PendingLink): Promise<void> {
  return setJson(PENDING_STORE, { key: p.key, expiresAt: p.expiresAt, fromBlock: p.fromBlock.toString() } satisfies StoredPending);
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const { version } = useChain();
  const [loaded, setLoaded] = useState(false);
  const [stored, setStored] = useState<Stored | null>(null);
  const [phoneKey, setPhoneKey] = useState<Address | null>(null);
  const [onchain, setOnchain] = useState<OnchainKey | null>(null);
  const [onchainRead, setOnchainRead] = useState(false);
  const [agentId, setAgentId] = useState<boolean | null>(null);
  const [supported, setSupported] = useState<boolean | null>(null);
  const [nonce, setNonce] = useState(0);
  const [pending, setPending] = useState<PendingLink | null>(null);

  const wallet = (stored?.wallet as Address | undefined) ?? null;

  useEffect(() => {
    (async () => {
      const s = await getJson<Stored>(STORE);
      if (s?.wallet) {
        setStored(s);
        setPhoneKey(await phoneKeyAddress(s.wallet as Address));
      }
      const saved = await loadPending().catch(() => null);
      // A link started while this was loading wins over what storage held before it.
      setPending((p) => p ?? saved);
      setLoaded(true);
    })().catch(() => setLoaded(true));
  }, []);

  useEffect(() => {
    if (!deployment) return;
    supportsPhoneKeys().then(setSupported).catch(() => setSupported(false));
  }, [version]);

  // Watch the chain for this wallet's key and Agent ID.
  useEffect(() => {
    if (!wallet || !deployment) return;
    let cancelled = false;
    (async () => {
      const [holder, key] = await Promise.all([
        isAgentIdHolder(wallet).catch(() => null),
        supported ? checkInKeyOf(wallet).catch(() => undefined) : Promise.resolve(null),
      ]);
      if (cancelled) return;
      if (holder !== null) setAgentId(holder);
      if (key !== undefined) {
        setOnchain(key);
        setOnchainRead(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [wallet, supported, version, nonce]);

  // One key at a time: two overlapping calls would leave the stored key and the shown key apart.
  const making = useRef<Promise<PendingLink> | null>(null);
  const startPendingLink = useCallback((ttlDays = DEFAULT_KEY_TTL_DAYS) => {
    making.current ??= (async () => {
      // Read the head before making the key: the wallet can only register it in a later block.
      const [head, { now }] = await Promise.all([latestBlock(), signingNow()]);
      const key = await newPendingPhoneKey();
      const next: PendingLink = { key, expiresAt: defaultCheckInKeyExpiry(now, clampDays(ttlDays)), fromBlock: head > 5n ? head - 5n : 0n };
      await savePending(next);
      setPending(next);
      return next;
    })().finally(() => {
      making.current = null;
    });
    return making.current;
  }, []);

  const setPendingExpiry = useCallback(
    async (ttlDays: number) => {
      if (!pending) throw new Error('There is no phone key waiting to be approved.');
      const next = { ...pending, expiresAt: defaultCheckInKeyExpiry((await signingNow()).now, clampDays(ttlDays)) };
      await savePending(next);
      setPending(next);
      return next;
    },
    [pending],
  );

  const cancelPendingLink = useCallback(async () => {
    await deletePendingPhoneKey();
    await deleteItem(PENDING_STORE);
    setPending(null);
  }, []);

  const confirmPendingLink = useCallback(
    async (w: Address, expiresAt: number) => {
      if (!pending) throw new Error('There is no phone key waiting to be confirmed. Start linking again.');
      const key = await adoptPendingPhoneKey(w, pending.key);
      const next: Stored = { wallet: w, requestedExpiry: expiresAt };
      await setJson(STORE, next);
      await deleteItem(PENDING_STORE);
      setStored(next);
      setPhoneKey(key);
      setOnchain(null);
      setOnchainRead(false);
      setAgentId(null);
      setPending(null);
      setNonce((n) => n + 1);
    },
    [pending],
  );

  const startLink = useCallback(async (w: Address, ttlDays = DEFAULT_KEY_TTL_DAYS) => {
    const days = clampDays(ttlDays);
    // Typing the address replaces a walletless link in progress.
    await deletePendingPhoneKey();
    await deleteItem(PENDING_STORE);
    setPending(null);
    const key = await ensurePhoneKey(w);
    // setCheckInKey checks the expiry against block time, so count from chain time when reachable.
    const expiresAt = defaultCheckInKeyExpiry((await signingNow()).now, days);
    const next: Stored = { wallet: w, requestedExpiry: expiresAt };
    await setJson(STORE, next);
    setStored(next);
    setPhoneKey(key);
    setOnchainRead(false);
    setNonce((n) => n + 1);
    return { key, expiresAt };
  }, []);

  const continueWalletOnly = useCallback(async (w: Address) => {
    const next: Stored = { wallet: w, requestedExpiry: null, walletOnly: true };
    await setJson(STORE, next);
    setStored(next);
    setNonce((n) => n + 1);
  }, []);

  const forget = useCallback(async () => {
    if (wallet) await deletePhoneKey(wallet);
    await deleteItem(STORE);
    await deletePendingPhoneKey();
    await deleteItem(PENDING_STORE);
    setStored(null);
    setPhoneKey(null);
    setOnchain(null);
    setAgentId(null);
    setPending(null);
  }, [wallet]);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  const status: SessionStatus = useMemo(() => {
    if (!loaded) return 'loading';
    if (!wallet || !deployment) return 'signed-out';
    if (supported === false && stored?.walletOnly) return 'wallet-only';
    if (supported === null || (supported && !onchainRead && phoneKey)) return 'loading';
    if (!phoneKey) return 'pending';
    if (onchain && onchain.key.toLowerCase() === phoneKey.toLowerCase()) return onchain.active ? 'linked' : 'expired';
    if (onchain) return 'replaced';
    return 'pending';
  }, [loaded, wallet, supported, stored, onchainRead, phoneKey, onchain]);

  const value: SessionValue = {
    status,
    signedIn: status === 'linked' || status === 'wallet-only',
    wallet,
    phoneKey,
    requestedExpiry: stored?.requestedExpiry ?? null,
    onchain,
    agentId,
    phoneKeysSupported: supported,
    ready: loaded,
    pendingLink: pending,
    startPendingLink,
    setPendingExpiry,
    cancelPendingLink,
    confirmPendingLink,
    startLink,
    continueWalletOnly,
    refresh,
    forget,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession outside SessionProvider');
  return v;
}
