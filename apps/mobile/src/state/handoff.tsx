/**
 * The one way the app completes a write: prepare and simulate it, hand it to the user's own
 * wallet (their assistant, the zylo CLI, `baw`, or `cast` on the local dev chain), then watch
 * the chain until the result shows up. The app never signs or sends a transaction.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { simulateCall } from '@zylo/sdk/browser';
import { publicClient } from '../chain/client';
import type { ActionSpec, DoneResult } from '../chain/actions';
import { HandoffSheet } from '../components/HandoffSheet';
import { haptic } from '../lib/haptics';
import { useChain } from './chain';
import { invalidate } from './live';
import { friendlyError } from '../lib/errors';

export type HandoffPhase =
  | { kind: 'checking' }
  | { kind: 'rejected'; name: string; message: string }
  | { kind: 'ready' }
  | { kind: 'done'; result: DoneResult };

export interface DoneAction {
  label: string;
  onPress(result: DoneResult): void;
}

interface OpenOptions {
  onDone?: (r: DoneResult) => void;
  doneAction?: DoneAction;
}

interface HandoffApi {
  open(spec: ActionSpec, opts?: OpenOptions): void;
  close(): void;
}

const Ctx = createContext<HandoffApi>({ open: () => undefined, close: () => undefined });

export function HandoffProvider({ children }: { children: ReactNode }) {
  const { version, bump } = useChain();
  const [spec, setSpec] = useState<ActionSpec | null>(null);
  const [phase, setPhase] = useState<HandoffPhase>({ kind: 'checking' });
  const opts = useRef<OpenOptions>({});
  const poll = useRef<(() => Promise<DoneResult | null>) | null>(null);
  const session = useRef(0);
  const polling = useRef(false);

  const open = useCallback((s: ActionSpec, o: OpenOptions = {}) => {
    const id = ++session.current;
    opts.current = o;
    poll.current = null;
    setSpec(s);
    setPhase({ kind: 'checking' });
    (async () => {
      const [sim, watcher] = await Promise.all([
        simulateCall(publicClient, s.call, s.from),
        s.watch().catch(() => null),
      ]);
      if (id !== session.current) return;
      if (!sim.ok) {
        haptic.warning();
        setPhase({ kind: 'rejected', name: sim.error?.name ?? 'Rejected', message: sim.error?.message ?? 'The contract would reject this call.' });
        return;
      }
      poll.current = watcher;
      setPhase({ kind: 'ready' });
    })().catch((e: unknown) => {
      if (id === session.current) setPhase({ kind: 'rejected', name: 'Error', message: friendlyError(e) });
    });
  }, []);

  const close = useCallback(() => {
    session.current++;
    poll.current = null;
    setSpec(null);
  }, []);

  const check = useCallback(async () => {
    const p = poll.current;
    const id = session.current;
    if (!p || polling.current) return;
    polling.current = true;
    try {
      const result = await p();
      if (result && id === session.current && poll.current === p) {
        poll.current = null;
        haptic.success();
        setPhase({ kind: 'done', result });
        invalidate('');
        bump();
        opts.current.onDone?.(result);
      }
    } catch {
      /* RPC hiccup: try again on the next block */
    } finally {
      polling.current = false;
    }
  }, [bump]);

  // Re-check on every new block, and on a timer in case the RPC is slow to report blocks.
  useEffect(() => {
    if (phase.kind === 'ready') void check();
  }, [version, phase.kind, check]);
  useEffect(() => {
    if (phase.kind !== 'ready') return;
    const id = setInterval(() => void check(), 2500);
    return () => clearInterval(id);
  }, [phase.kind, check]);

  return (
    <Ctx.Provider value={{ open, close }}>
      {children}
      <HandoffSheet spec={spec} phase={phase} onClose={close} doneAction={opts.current.doneAction} />
    </Ctx.Provider>
  );
}

export function useHandoff(): HandoffApi {
  return useContext(Ctx);
}
