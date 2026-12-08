/**
 * Tiny cached data hook. `key` identifies the data (null = disabled); results are cached per key
 * so moving between screens shows the last value at once. Re-fetches on chain version bumps
 * (throttled by minIntervalMs) and on refresh() (pull to refresh).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useChain } from './chain';

interface Entry {
  data?: unknown;
  error?: unknown;
  at: number;
}

const cache = new Map<string, Entry>();

export function invalidate(prefix: string) {
  for (const k of cache.keys()) if (k.startsWith(prefix)) cache.delete(k);
}

export interface Live<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
  refreshing: boolean;
  refresh(): Promise<void>;
}

export function useLive<T>(key: string | null, fetcher: () => Promise<T>, opts: { minIntervalMs?: number } = {}): Live<T> {
  const { version } = useChain();
  const minInterval = opts.minIntervalMs ?? 0;
  const [, force] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const inFlight = useRef<string | null>(null);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const run = useCallback(
    async (k: string) => {
      if (inFlight.current === k) return;
      inFlight.current = k;
      try {
        const data = await fetcherRef.current();
        cache.set(k, { data, at: Date.now() });
      } catch (error) {
        const prev = cache.get(k);
        cache.set(k, { data: prev?.data, error, at: Date.now() });
      } finally {
        if (inFlight.current === k) inFlight.current = null;
        force((n) => n + 1);
      }
    },
    [],
  );

  // first load / key change
  useEffect(() => {
    if (!key) return;
    const hit = cache.get(key);
    if (!hit || Date.now() - hit.at > Math.max(minInterval, 1000)) void run(key);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  // chain moved
  useEffect(() => {
    if (!key || version === 0) return;
    const hit = cache.get(key);
    if (!hit || Date.now() - hit.at >= minInterval) void run(key);
  }, [version]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = useCallback(async () => {
    if (!key) return;
    setRefreshing(true);
    inFlight.current = null;
    await run(key);
    setRefreshing(false);
  }, [key, run]);

  const entry = key ? cache.get(key) : undefined;
  return {
    data: entry?.data as T | undefined,
    error: entry?.data === undefined ? entry?.error : undefined,
    loading: !!key && entry?.data === undefined && entry?.error === undefined,
    refreshing,
    refresh,
  };
}
