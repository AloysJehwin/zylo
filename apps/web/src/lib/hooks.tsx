import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type DependencyList,
  type ReactNode,
} from 'react';
import { POLL_MS, publicClient } from './chain.ts';
import { deployment } from './config.ts';
import { readUsdStablecoins, type TokenInfo } from './data.ts';

// ------------------------------------------------------------------ chain tick

interface ChainTick {
  block: bigint | null;
  /** increments on every new block (or forced refresh) */
  tick: number;
  online: boolean;
  bump(): void;
}

const TickContext = createContext<ChainTick>({ block: null, tick: 0, online: true, bump: () => undefined });

/** One cheap poll of the block number drives every live read in the app. */
export function ChainTickProvider({ children }: { children: ReactNode }) {
  const [block, setBlock] = useState<bigint | null>(null);
  const [tick, setTick] = useState(0);
  const [online, setOnline] = useState(true);
  const last = useRef<bigint | null>(null);

  useEffect(() => {
    if (!deployment) return;
    let stopped = false;
    let timer: number | undefined;
    const run = async () => {
      try {
        const b = await publicClient.getBlockNumber({ cacheTime: 0 });
        if (stopped) return;
        setOnline(true);
        if (last.current !== b) {
          last.current = b;
          setBlock(b);
          setTick((t) => t + 1);
        }
      } catch {
        if (!stopped) setOnline(false);
      }
      if (!stopped) timer = window.setTimeout(run, document.hidden ? POLL_MS * 4 : POLL_MS);
    };
    run();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, []);

  const bump = useCallback(() => setTick((t) => t + 1), []);
  return <TickContext.Provider value={{ block, tick, online, bump }}>{children}</TickContext.Provider>;
}

export function useChainTick(): ChainTick {
  return useContext(TickContext);
}

// ------------------------------------------------------------------ live reads

export interface Live<T> {
  data: T | undefined;
  error: unknown;
  /** true only before the first result */
  loading: boolean;
  refresh(): void;
}

/**
 * Runs `fn` now, whenever `deps` change and on every new block. Keeps the last good value while
 * re-fetching so live counters never flash. Pass `enabled=false` to pause.
 */
export function useLive<T>(fn: () => Promise<T>, deps: DependencyList, enabled = true): Live<T> {
  const { tick } = useChainTick();
  const [state, setState] = useState<{ data: T | undefined; error: unknown; key: string }>({ data: undefined, error: null, key: '' });
  const [manual, setManual] = useState(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const depsKey = JSON.stringify(deps, (_, v) => (typeof v === 'bigint' ? `${v}n` : v));

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    fnRef
      .current()
      .then((data) => {
        if (!cancelled) setState({ data, error: null, key: depsKey });
      })
      .catch((error: unknown) => {
        if (!cancelled) setState((s) => ({ data: s.key === depsKey ? s.data : undefined, error, key: depsKey }));
      });
    return () => {
      cancelled = true;
    };
  }, [depsKey, tick, manual, enabled]);

  const current = state.key === depsKey;
  return {
    data: current ? state.data : undefined,
    error: current ? state.error : null,
    loading: enabled && (!current || (state.data === undefined && !state.error)),
    refresh: () => setManual((m) => m + 1),
  };
}

/**
 * The USD stablecoins guests can pay US-dollar events with (USDT, USDC, …; the mock coins on
 * local and testnet). undefined while loading; [] when this deployment accepts none.
 */
export function useUsdStablecoins(): TokenInfo[] | undefined {
  const live = useLive(readUsdStablecoins, [], Boolean(deployment));
  if (!deployment) return [];
  return live.data ?? (live.error ? [] : undefined);
}

// ------------------------------------------------------------------ clock

const clockListeners = new Set<() => void>();
let clockNow = Math.floor(Date.now() / 1000);
let clockTimer: number | undefined;

function subscribeClock(cb: () => void) {
  clockListeners.add(cb);
  if (clockTimer === undefined) {
    clockTimer = window.setInterval(() => {
      clockNow = Math.floor(Date.now() / 1000);
      clockListeners.forEach((l) => l());
    }, 1000);
  }
  return () => {
    clockListeners.delete(cb);
    if (clockListeners.size === 0) {
      window.clearInterval(clockTimer);
      clockTimer = undefined;
    }
  };
}

/** Unix seconds, ticking once per second (shared timer). */
export function useNow(): number {
  return useSyncExternalStore(subscribeClock, () => clockNow);
}

// ------------------------------------------------------------------ misc

export function useCopy(timeoutMs = 1600): [string | null, (key: string, text: string) => void] {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = useCallback(
    (key: string, text: string) => {
      const done = () => {
        setCopied(key);
        window.setTimeout(() => setCopied((c) => (c === key ? null : c)), timeoutMs);
      };
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text) && done());
      } else if (fallbackCopy(text)) done();
    },
    [timeoutMs],
  );
  return [copied, copy];
}

function fallbackCopy(text: string): boolean {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

export function useDocumentTitle(title: string) {
  useEffect(() => {
    const prev = document.title;
    document.title = title;
    return () => {
      document.title = prev;
    };
  }, [title]);
}

// ------------------------------------------------------------------ appearance

export type Appearance = 'dark' | 'light';
const APPEARANCE_KEY = 'zylo:console:appearance';
const appearanceListeners = new Set<() => void>();

function readAppearance(): Appearance {
  try {
    return localStorage.getItem(APPEARANCE_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function applyAppearance(a: Appearance = readAppearance()) {
  const root = document.documentElement;
  root.classList.toggle('console-light', a === 'light');
  root.classList.toggle('console-dark', a !== 'light');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', a === 'light' ? '#f6f6f7' : '#101114');
}

/** Dark by default; the choice is remembered on this device. */
export function useAppearance(): [Appearance, (a: Appearance) => void] {
  const value = useSyncExternalStore(
    (cb) => {
      appearanceListeners.add(cb);
      return () => appearanceListeners.delete(cb);
    },
    readAppearance,
    () => 'dark' as const,
  );
  const set = useCallback((a: Appearance) => {
    try {
      localStorage.setItem(APPEARANCE_KEY, a);
    } catch {
      // memory only
    }
    applyAppearance(a);
    appearanceListeners.forEach((l) => l());
  }, []);
  return [value, set];
}
