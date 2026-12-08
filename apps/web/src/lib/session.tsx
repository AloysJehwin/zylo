import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { getAddress, recoverTypedDataAddress, type Address, type Hex } from 'viem';
import { deployment, network } from './config.ts';
import { readAccess, type Access } from './data.ts';
import { useLive, useNow } from './hooks.tsx';
import { MAX_SIGNIN_TTL_SECONDS, newSignInCode, NONCE_TTL_SECONDS, signInTypedData, type SignedSignIn } from './signin.ts';

/**
 * The console session: a verified SignIn kept in localStorage until it expires (≤ 12 h).
 * Nothing leaves the browser. Signing out simply forgets it.
 */
export interface Session {
  v: 1;
  wallet: Address;
  chainId: number;
  booking: Address;
  nonce: Hex;
  issuedAt: number;
  expiresAt: number;
  signature: Hex;
  method: 'agentic' | 'browser' | 'dev';
}

export type Role = 'organizer' | 'scanner' | 'none';

interface SessionState {
  /** loading: reading storage / checking the signature; then signed-in or signed-out */
  status: 'loading' | 'signed-in' | 'signed-out';
  session: Session | null;
  access: Access | undefined;
  accessError: unknown;
  role: Role | null;
  /** set once when a session ran out, so the sign-in page can say why */
  endedReason: 'expired' | null;
  signIn(proof: SignedSignIn, method: Session['method']): Session;
  signOut(): void;
}

const SESSION_KEY = 'zylo:console:session';
const NONCE_KEY = 'zylo:console:nonce';
const Ctx = createContext<SessionState | null>(null);

function readStored(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Session;
    if (s?.v !== 1 || typeof s.wallet !== 'string' || typeof s.signature !== 'string') return null;
    return { ...s, wallet: getAddress(s.wallet), booking: getAddress(s.booking) };
  } catch {
    return null;
  }
}

/** A stored session is only trusted for this network + contract, unexpired, and if its signature still recovers. */
async function stillValid(s: Session): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  if (!deployment || s.chainId !== network.chainId || s.booking.toLowerCase() !== deployment.booking.toLowerCase()) return false;
  if (s.expiresAt <= now || s.expiresAt - s.issuedAt > MAX_SIGNIN_TTL_SECONDS) return false;
  try {
    const recovered = await recoverTypedDataAddress({ ...signInTypedData(s.chainId, s), signature: s.signature });
    return recovered === s.wallet;
  } catch {
    return false;
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [checked, setChecked] = useState(false);
  const [endedReason, setEndedReason] = useState<'expired' | null>(null);
  const now = useNow();

  const load = useCallback(() => {
    const s = readStored();
    if (!s) {
      setSession(null);
      setChecked(true);
      return;
    }
    void stillValid(s).then((ok) => {
      if (!ok) {
        try {
          localStorage.removeItem(SESSION_KEY);
        } catch {
          // ignore
        }
      }
      setSession(ok ? s : null);
      setChecked(true);
    });
  }, []);

  useEffect(() => {
    load();
    const onStorage = (e: StorageEvent) => e.key === SESSION_KEY && load();
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [load]);

  // End the session the second it expires.
  useEffect(() => {
    if (session && now >= session.expiresAt) {
      try {
        localStorage.removeItem(SESSION_KEY);
      } catch {
        // ignore
      }
      setSession(null);
      setEndedReason('expired');
    }
  }, [now, session]);

  const access = useLive(() => readAccess(session!.wallet), [session?.wallet], Boolean(session));

  const signIn = useCallback((proof: SignedSignIn, method: Session['method']) => {
    const s: Session = {
      v: 1,
      wallet: proof.wallet,
      chainId: proof.chainId,
      booking: deployment!.booking,
      nonce: proof.nonce,
      issuedAt: proof.issuedAt,
      expiresAt: proof.expiresAt,
      signature: proof.signature,
      method,
    };
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify(s));
      // The one-time code is spent: the same signed text cannot open another session here.
      sessionStorage.removeItem(NONCE_KEY);
    } catch {
      // storage unavailable: the session lasts for this tab only
    }
    setSession(s);
    setEndedReason(null);
    return s;
  }, []);

  const signOut = useCallback(() => {
    try {
      localStorage.removeItem(SESSION_KEY);
    } catch {
      // ignore
    }
    setSession(null);
    setEndedReason(null);
  }, []);

  const role: Role | null = !session ? null : !access.data ? null : access.data.organizer ? 'organizer' : access.data.scannerEvents.length > 0 ? 'scanner' : 'none';

  const value = useMemo<SessionState>(
    () => ({
      status: !checked ? 'loading' : session ? 'signed-in' : 'signed-out',
      session,
      access: access.data,
      accessError: access.error,
      role,
      endedReason,
      signIn,
      signOut,
    }),
    [checked, session, access.data, access.error, role, endedReason, signIn, signOut],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionState {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useSession outside SessionProvider');
  return ctx;
}

// ------------------------------------------------------------------ one-time code

interface StoredNonce {
  /** what the organizer types or passes to `zylo signin --nonce` */
  code: string;
  /** keccak256("zylo-signin-code:" + code): what the wallet signs */
  nonce: Hex;
  createdAt: number;
}

function readNonce(): StoredNonce | null {
  try {
    const raw = sessionStorage.getItem(NONCE_KEY);
    const n = raw ? (JSON.parse(raw) as StoredNonce) : null;
    return n && typeof n.code === 'string' && /^0x[0-9a-f]{64}$/.test(n.nonce) ? n : null;
  } catch {
    return null;
  }
}

function freshNonce(): StoredNonce {
  const { code, nonce } = newSignInCode();
  const n: StoredNonce = { code, nonce, createdAt: Math.floor(Date.now() / 1000) };
  try {
    sessionStorage.setItem(NONCE_KEY, JSON.stringify(n));
  } catch {
    // memory only
  }
  return n;
}

/**
 * The one-time code this tab asks the wallet to sign. Kept in sessionStorage so a reload while
 * the organizer runs `zylo signin` keeps the same code; replaced on demand or once spent.
 */
export function useSignInNonce() {
  const [n, setN] = useState<StoredNonce>(() => readNonce() ?? freshNonce());
  const renew = useCallback(() => setN(freshNonce()), []);
  return { code: n.code, nonce: n.nonce, createdAt: n.createdAt, expiresAt: n.createdAt + NONCE_TTL_SECONDS, renew };
}
