/**
 * Who is using the app. There are no accounts: identity is a wallet address, and "signed in"
 * means this phone's check-in key is registered on chain for that wallet (checkInKeyOf(wallet)
 * equals the key this phone holds and has not expired). Until then the app is browse-only.
 *
 * On deployments that predate phone keys (contracts < v0.3) the guest may continue in a
 * wallet-only mode: reads and handoffs work, door check-in from the phone does not.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Address } from 'viem';
import { deployment, network } from '../config/network';
import { defaultCheckInKeyExpiry } from '@zylo/sdk/browser';
import { checkInKeyOf, isAgentIdHolder, signingNow, supportsPhoneKeys, type OnchainKey } from '../chain/reads';
import { deletePhoneKey, ensurePhoneKey, phoneKeyAddress } from '../chain/phoneKey';
import { DEFAULT_KEY_TTL_DAYS, MAX_KEY_TTL_DAYS } from '../chain/limits';
import { getJson, setJson, deleteItem } from '../lib/storage';
import { useChain } from './chain';

export type SessionStatus = 'loading' | 'signed-out' | 'pending' | 'linked' | 'expired' | 'replaced' | 'wallet-only';

interface Stored {
  wallet: string;
  requestedExpiry: number | null;
  walletOnly?: boolean;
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
  /** Saves the wallet, creates this phone's key (once) and fixes the requested expiry. */
  startLink(wallet: Address, ttlDays?: number): Promise<{ key: Address; expiresAt: number }>;
  continueWalletOnly(wallet: Address): Promise<void>;
  refresh(): void;
  /** Removes the wallet and the private key from this phone. */
  forget(): Promise<void>;
}

const Ctx = createContext<SessionValue | null>(null);
const STORE = `session.${network.chainId}`;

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

  const wallet = (stored?.wallet as Address | undefined) ?? null;

  useEffect(() => {
    (async () => {
      const s = await getJson<Stored>(STORE);
      if (s?.wallet) {
        setStored(s);
        setPhoneKey(await phoneKeyAddress(s.wallet as Address));
      }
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

  const startLink = useCallback(async (w: Address, ttlDays = DEFAULT_KEY_TTL_DAYS) => {
    const days = Math.min(Math.max(1, Math.round(ttlDays)), MAX_KEY_TTL_DAYS);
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
    setStored(null);
    setPhoneKey(null);
    setOnchain(null);
    setAgentId(null);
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
