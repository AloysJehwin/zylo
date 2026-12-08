import { createPublicClient, fallback, http, type PublicClient } from 'viem';
import type { BookingTarget } from '@zylo/sdk/browser';
import { deployment, logRpcUrls, network, rpcUrls } from '../config/network';

/**
 * One read-only client for the whole app. JSON-RPC batching keeps a screen's dozen reads to a
 * couple of round trips on a phone connection. Nothing here can sign.
 */
const httpOpts = { batch: { batchSize: 25, wait: 8 }, retryCount: 1, timeout: 12_000 } as const;

// On mainnet and testnet, public backup endpoints take over when the primary one fails.
const transport = rpcUrls.length > 1 ? fallback(rpcUrls.map((u) => http(u, httpOpts)), { retryCount: 1 }) : http(network.rpcUrl, httpOpts);

export const publicClient: PublicClient = createPublicClient({
  chain: network.chain,
  transport,
  pollingInterval: network.isLocal ? 1_000 : 3_000,
}) as PublicClient;

/** Reads that include eth_getLogs, on endpoints that serve logs first (see logRpcUrls). */
export const logsClient: PublicClient = createPublicClient({
  chain: network.chain,
  transport: logRpcUrls.length > 1 ? fallback(logRpcUrls.map((u) => http(u, httpOpts)), { retryCount: 1 }) : http(logRpcUrls[0] ?? network.rpcUrl, httpOpts),
  pollingInterval: network.isLocal ? 1_000 : 3_000,
}) as PublicClient;

/** Where prepared booking calls go (null when Zylo is not deployed on this network). */
export const target: BookingTarget | null = deployment
  ? {
      chainId: network.chainId,
      bawChainId: network.bawChainId,
      booking: deployment.booking,
      operatorRegistry: deployment.operatorRegistry,
      rooms: deployment.rooms,
    }
  : null;

export function requireTarget(): BookingTarget {
  if (!target) throw new Error(`Zylo is not deployed on ${network.label} in this build.`);
  return target;
}
