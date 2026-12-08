/**
 * Chain heartbeat: polls the latest block number and bumps `version` whenever it changes (or
 * when something asks for a refresh). Screens re-read on version changes, which is how every
 * "Waiting for your wallet…" state updates by itself. Paused while the app is in background.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { deployment, network } from '../config/network';
import { publicClient } from '../chain/client';

interface ChainState {
  block: bigint | null;
  online: boolean | null;
  version: number;
  bump(): void;
}

const Ctx = createContext<ChainState>({ block: null, online: null, version: 0, bump: () => undefined });

export function ChainProvider({ children }: { children: ReactNode }) {
  const [block, setBlock] = useState<bigint | null>(null);
  const [online, setOnline] = useState<boolean | null>(null);
  const [version, setVersion] = useState(0);
  const last = useRef<bigint | null>(null);
  const active = useRef(true);

  const bump = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    if (!deployment) return;
    let stopped = false;
    const interval = network.isLocal ? 1500 : 4000;
    const tick = async () => {
      if (!active.current) return;
      try {
        const n = await publicClient.getBlockNumber({ cacheTime: 0 });
        if (stopped) return;
        setOnline(true);
        if (last.current !== n) {
          last.current = n;
          setBlock(n);
          setVersion((v) => v + 1);
        }
      } catch {
        if (!stopped) setOnline(false);
      }
    };
    void tick();
    const id = setInterval(tick, interval);
    const sub = AppState.addEventListener('change', (s) => {
      active.current = s === 'active';
      if (active.current) void tick();
    });
    return () => {
      stopped = true;
      clearInterval(id);
      sub.remove();
    };
  }, []);

  const value = useMemo(() => ({ block, online, version, bump }), [block, online, version, bump]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useChain(): ChainState {
  return useContext(Ctx);
}

/** Device clock in seconds, re-rendering every `ms`. */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}
