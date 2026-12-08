import { getAddress, type Address } from 'viem';
import { network } from './config.ts';
import type { PreparedCall } from './sdk.ts';

/**
 * Prepared calls come from the SDK's prepare* builders (unsigned { to, data, value, summary }).
 * The console never signs and never holds keys: the user completes every call with their own
 * wallet (Agentic Wallet through an assistant or the CLI, or a browser wallet).
 */
export type { PreparedCall };

/** `baw contract-call preview …` (same argument order as the SDK's bawPreviewArgs). */
export function bawPreviewCommand(call: PreparedCall, from: Address): string {
  return [
    'baw',
    'contract-call',
    'preview',
    '--binanceChainId',
    call.bawChainId ?? network.bawChainId ?? '56',
    '--from',
    getAddress(from),
    '--to',
    call.to,
    '--value',
    call.value.toString(),
    '--inputData',
    call.data,
    '--json',
  ].join(' ');
}

/** Local anvil only: the same call from an unlocked dev account. */
export function castSendCommand(call: PreparedCall, from: Address): string {
  const parts = ['cast', 'send', call.to, call.data, '--from', getAddress(from), '--unlocked', '--rpc-url', network.rpcUrl];
  if (call.value > 0n) parts.push('--value', call.value.toString());
  return parts.join(' ');
}

/** `--network` flag for the zylo CLI when not on mainnet. */
export function zyloNetworkFlag(): string {
  return network.network === 'bsc' ? '' : ` --network ${network.network}`;
}

/** POSIX single-quote a value for a copyable shell command. */
export function shellQuote(value: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/** The function part of an SDK summary ("ZyloBooking.cancelEvent — …" → "ZyloBooking.cancelEvent"). */
export function callName(call: PreparedCall): string {
  return call.summary.split(' — ')[0] ?? call.summary;
}
