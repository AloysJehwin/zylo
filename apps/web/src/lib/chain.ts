import { createPublicClient, http, stringToHex, type Hex, type PublicClient } from 'viem';
import { network } from './config.ts';

// Multicall3 batching where the chain has it (BSC); plain JSON-RPC batching otherwise (anvil).
const hasMulticall = Boolean(network.chain.contracts?.multicall3);

export const publicClient: PublicClient = createPublicClient({
  chain: network.chain,
  transport: http(network.rpcUrl, { batch: hasMulticall ? false : { wait: 16 }, retryCount: 2, timeout: 15_000 }),
  batch: hasMulticall ? { multicall: { wait: 16 } } : undefined,
}) as PublicClient;

/** bytes32 channel id: UTF-8 label right-padded to 32 bytes (same as the SDK's toBytes32Label). */
export function channelId(label: string): Hex {
  return stringToHex(label, { size: 32 });
}

/** How often the app re-reads live chain state. Local anvil only mines on demand. */
export const POLL_MS = network.isLocal ? 2_000 : 6_000;
