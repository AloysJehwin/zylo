/**
 * The one way the app completes a write: prepare and simulate it, hand it to the user's own
 * wallet (their assistant, the zylo CLI, `baw`, or `cast` on the local dev chain), then watch
 * the chain until the result shows up. The app never signs or sends a transaction.
 *
 * A write can take steps (an exact-amount approve, then the payment). Each step is handed off on
 * its own; when one lands on chain the sheet moves on to the next by itself. An approve the
 * allowance already covers is skipped.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { zeroAddress } from 'viem';
import { failsOnlyForAllowance, simulateCall, type PreflightResult } from '@zylo/sdk/browser';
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
  /** One action, or steps in order (e.g. approve, then book). */
  open(steps: ActionSpec | ActionSpec[], opts?: OpenOptions): void;
  close(): void;
}

type Poll = () => Promise<DoneResult | null>;

/** A step any wallet may send (linking before the phone knows its wallet) is simulated from a stand-in. */
const sender = (s: ActionSpec) => s.from ?? zeroAddress;

const Ctx = createContext<HandoffApi>({ open: () => undefined, close: () => undefined });

export function HandoffProvider({ children }: { children: ReactNode }) {
  const { version, bump } = useChain();
  const [steps, setSteps] = useState<ActionSpec[]>([]);
  const [index, setIndex] = useState(0);
  const [completed, setCompleted] = useState(0);
  const [phase, setPhase] = useState<HandoffPhase>({ kind: 'checking' });
  const opts = useRef<OpenOptions>({});
  const stepsRef = useRef<ActionSpec[]>([]);
  const polls = useRef<(Poll | null)[]>([]);
  const current = useRef(0);
  const live = useRef(false);
  const session = useRef(0);
  const polling = useRef(false);

  const reject = useCallback((res: PreflightResult) => {
    haptic.warning();
    setPhase({ kind: 'rejected', name: res.error?.name ?? 'Rejected', message: res.error?.message ?? 'The contract would reject this call.' });
  }, []);

  /**
   * Simulate step k from the wallet. Before a later step, simulate the last one too: it may only
   * fail for the missing allowance (step 1 fixes that), anything else is said now, before the
   * guest approves anything.
   */
  const enter = useCallback(
    async (id: number, k: number) => {
      const list = stepsRef.current;
      const step = list[k];
      if (!step) return;
      live.current = false;
      current.current = k;
      setIndex(k);
      setPhase({ kind: 'checking' });
      const last = list.length - 1;
      const [sim, final] = await Promise.all([
        simulateCall(publicClient, step.call, sender(step)),
        k < last ? simulateCall(publicClient, list[last]!.call, sender(list[last]!)) : Promise.resolve(null),
      ]);
      if (id !== session.current) return;
      if (!sim.ok) return reject(sim);
      if (final && !final.ok && !failsOnlyForAllowance(final)) {
        current.current = last;
        setIndex(last);
        return reject(final);
      }
      live.current = true;
      setPhase({ kind: 'ready' });
    },
    [reject],
  );

  const open = useCallback(
    (s: ActionSpec | ActionSpec[], o: OpenOptions = {}) => {
      const list = Array.isArray(s) ? s : [s];
      if (list.length === 0) return;
      const id = ++session.current;
      opts.current = o;
      polls.current = [];
      live.current = false;
      stepsRef.current = list;
      setSteps(list);
      setIndex(0);
      setCompleted(0);
      setPhase({ kind: 'checking' });
      (async () => {
        const watchers = await Promise.all(list.map((x) => x.watch().catch(() => null)));
        if (id !== session.current) return;
        // An approve the allowance already covers needs no handoff: start at the next step.
        let start = 0;
        while (start < list.length - 1 && list[start]!.kind === 'approve') {
          const covered = await watchers[start]?.().catch(() => null);
          if (!covered) break;
          start++;
        }
        if (id !== session.current) return;
        stepsRef.current = list.slice(start);
        polls.current = watchers.slice(start);
        setSteps(stepsRef.current);
        await enter(id, 0);
      })().catch((e: unknown) => {
        if (id === session.current) setPhase({ kind: 'rejected', name: 'Error', message: friendlyError(e) });
      });
    },
    [enter],
  );

  const close = useCallback(() => {
    session.current++;
    live.current = false;
    polls.current = [];
    stepsRef.current = [];
    setSteps([]);
  }, []);

  const finish = useCallback(
    (result: DoneResult) => {
      live.current = false;
      haptic.success();
      setCompleted(stepsRef.current.length);
      setPhase({ kind: 'done', result });
      invalidate('');
      bump();
      opts.current.onDone?.(result);
    },
    [bump],
  );

  const check = useCallback(async () => {
    if (!live.current || polling.current) return;
    const id = session.current;
    const k = current.current;
    const last = stepsRef.current.length - 1;
    const p = polls.current[k];
    if (!p) return;
    polling.current = true;
    try {
      // The last step can land before the app notices an earlier one (the CLI sends them back to back).
      const lastPoll = k < last ? polls.current[last] : null;
      const done = lastPoll ? await lastPoll().catch(() => null) : null;
      if (done) {
        if (id === session.current) finish(done);
        return;
      }
      const result = await p();
      if (!result || id !== session.current || current.current !== k || !live.current) return;
      if (k === last) return finish(result);
      haptic.success();
      setCompleted(k + 1);
      await enter(id, k + 1);
    } catch {
      /* RPC hiccup: try again on the next block */
    } finally {
      polling.current = false;
    }
  }, [enter, finish]);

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
      <HandoffSheet steps={steps} index={index} completed={completed} phase={phase} onClose={close} doneAction={opts.current.doneAction} />
    </Ctx.Provider>
  );
}

export function useHandoff(): HandoffApi {
  return useContext(Ctx);
}
