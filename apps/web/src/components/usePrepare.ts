import { useCallback, useState } from 'react';
import type { Address } from 'viem';
import type { PreparedCall } from '../lib/calls.ts';
import { publicClient } from '../lib/chain.ts';
import { explainError, messageFor } from '../lib/errors.ts';
import { simulateCall } from '../lib/sdk.ts';

export type PrepareState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'ready'; call: PreparedCall; from: Address }
  | { kind: 'error'; message: string; errorName?: string };

/** Prepare → simulate as `from` (SDK simulateCall) → a ready call, or why the chain would refuse it. */
export function usePrepare() {
  const [state, setState] = useState<PrepareState>({ kind: 'idle' });
  const prepare = useCallback(async (build: PreparedCall | (() => PreparedCall), from: Address) => {
    setState({ kind: 'checking' });
    try {
      const call = typeof build === 'function' ? build() : build;
      const sim = await simulateCall(publicClient, call, from);
      if (sim.ok) {
        setState({ kind: 'ready', call, from });
        return true;
      }
      const err = sim.error!;
      setState({ kind: 'error', message: messageFor(err.name, err.args, err.message), errorName: err.name });
      return false;
    } catch (e) {
      const ex = explainError(e);
      setState({ kind: 'error', message: ex.message, errorName: ex.errorName });
      return false;
    }
  }, []);
  const reset = useCallback(() => setState({ kind: 'idle' }), []);
  return { state, prepare, reset };
}
