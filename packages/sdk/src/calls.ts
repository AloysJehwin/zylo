import { encodeFunctionData, getAddress, keccak256, stringToHex, type Address, type Hex } from 'viem';
import type { NetworkConfig } from './networks.ts';
import type { CoreDeployment } from './deploymentSchema.ts';
import { agentIdProbeAbi } from './generated/abis.ts';
import type { ActionIntent } from './intents.ts';

/**
 * An unsigned contract call. Zylo never signs: the user's own Agentic Wallet previews it
 * (simulation + risk scan) and executes only after the user confirms.
 */
export interface PreparedCall {
  chainId: number;
  bawChainId: string | null;
  to: Address;
  data: Hex;
  /** wei */
  value: bigint;
  /** One-line description to show the user next to the wallet preview. */
  summary: string;
}

/** Encodes a short label as bytes32 (UTF-8, right-padded) or hashes it if longer than 32 bytes. */
export function toBytes32Label(label: string): Hex {
  const bytes = new TextEncoder().encode(label);
  return bytes.length <= 32 ? stringToHex(label, { size: 32 }) : keccak256(stringToHex(label));
}

export function prepareProbe(cfg: NetworkConfig, d: CoreDeployment, note: string): PreparedCall {
  return {
    chainId: cfg.chain.id,
    bawChainId: cfg.bawChainId,
    to: d.agentIdProbe,
    data: encodeFunctionData({ abi: agentIdProbeAbi, functionName: 'probe', args: [toBytes32Label(note)] }),
    value: 0n,
    summary: `AgentIdProbe.probe("${note}") — records that this Agent ID wallet can call Zylo contracts`,
  };
}

export function prepareProbeIntentSubmission(
  cfg: NetworkConfig,
  d: CoreDeployment,
  intent: ActionIntent,
  signature: Hex,
): PreparedCall {
  return {
    chainId: cfg.chain.id,
    bawChainId: cfg.bawChainId,
    to: d.agentIdProbe,
    data: encodeFunctionData({ abi: agentIdProbeAbi, functionName: 'probeIntent', args: [intent, signature] }),
    value: 0n,
    summary: `AgentIdProbe.probeIntent — submit ${intent.signer}'s signed ${intent.action} intent`,
  };
}

/** Arguments for `baw contract-call preview` (without the trailing --json). */
export function bawPreviewArgs(call: PreparedCall, from: Address): string[] {
  if (!call.bawChainId) {
    throw new Error(`Chain ${call.chainId} is not supported by the Binance Agentic Wallet (mainnet only).`);
  }
  return [
    'contract-call',
    'preview',
    '--binanceChainId',
    call.bawChainId,
    '--from',
    getAddress(from),
    '--to',
    call.to,
    '--value',
    call.value.toString(),
    '--inputData',
    call.data,
  ];
}

/** Human-copyable command line for the preview step. */
export function bawPreviewCommand(call: PreparedCall, from: Address): string {
  return ['baw', ...bawPreviewArgs(call, from), '--json'].join(' ');
}

/** POSIX single-quote a value for a copyable shell command. */
function shellQuote(v: string): string {
  return /^[A-Za-z0-9_./:@%+=,-]+$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`;
}

/** Local anvil only: the same call from an unlocked dev account with Foundry's `cast send`. */
export function castSendCommand(call: PreparedCall, from: Address, rpcUrl: string): string {
  const parts = ['cast', 'send', call.to, call.data, '--from', getAddress(from), '--unlocked', '--rpc-url', shellQuote(rpcUrl)];
  if (call.value > 0n) parts.push('--value', call.value.toString());
  return parts.join(' ');
}
