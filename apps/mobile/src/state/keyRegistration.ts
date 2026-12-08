/**
 * Watches the chain for the wallet that registers this phone's pending key: CheckInKeySet logs
 * whose `key` topic is the key, from the block the key was made, each wallet re-read with
 * checkInKeyOf (see @zylo/sdk watchCheckInKeyRegistrations). Polls on every new block and on a
 * timer while the link screen is open.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CheckInKeyMatch } from '@zylo/sdk/browser';
import { keyRegistrationWatcher } from '../chain/reads';
import { network } from '../config/network';
import { useChain } from './chain';
import type { PendingLink } from './session';

export interface KeyRegistration {
  /** wallets that registered the key and still hold it, latest first */
  matches: CheckInKeyMatch[];
  /** the last poll failed (RPC unreachable); polling goes on */
  error: unknown;
}

export function useKeyRegistration(pending: PendingLink | null): KeyRegistration {
  const { version } = useChain();
  const key = pending?.key ?? null;
  const fromBlock = pending?.fromBlock ?? null;
  const watcher = useMemo(() => (key && fromBlock !== null ? keyRegistrationWatcher(key, fromBlock) : null), [key, fromBlock]);
  const current = useRef(watcher);
  current.current = watcher;
  const busy = useRef(false);
  const [state, setState] = useState<KeyRegistration>({ matches: [], error: null });

  useEffect(() => setState({ matches: [], error: null }), [watcher]);

  const poll = useCallback(async () => {
    const w = watcher;
    if (!w || busy.current) return;
    busy.current = true;
    try {
      const matches = await w.poll();
      if (current.current === w) setState({ matches, error: null });
    } catch (error) {
      if (current.current === w) setState((s) => ({ matches: s.matches, error }));
    } finally {
      busy.current = false;
    }
  }, [watcher]);

  useEffect(() => {
    void poll();
  }, [poll, version]);
  useEffect(() => {
    if (!watcher) return;
    const id = setInterval(() => void poll(), network.isLocal ? 1500 : 3000);
    return () => clearInterval(id);
  }, [poll, watcher]);

  return state;
}
