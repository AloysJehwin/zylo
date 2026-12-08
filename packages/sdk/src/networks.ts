/**
 * Browser-safe network definitions (no process.env, no node:*). `chains.ts` layers the
 * environment-variable defaults for Node on top of this.
 */
import { createPublicClient, http, type Address, type Chain, type PublicClient } from 'viem';
import { bsc, bscTestnet, foundry } from 'viem/chains';

/** Official SPACE ID Agent ID registry (ERC-721) on BNB Smart Chain mainnet. */
export const AGENT_ID_REGISTRY_MAINNET: Address = '0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F';

export type ZyloNetwork = 'bsc' | 'bsc-testnet' | 'local';

export interface NetworkConfig {
  network: ZyloNetwork;
  chain: Chain;
  rpcUrl: string;
  /** `--binanceChainId` for baw. Only mainnets are supported by the Agentic Wallet. */
  bawChainId: string | null;
  /** Registry when no deployment file overrides it (mainnet only). */
  defaultAgentIdRegistry: Address | null;
  explorer: string | null;
}

export const DEFAULT_RPC_URLS: Readonly<Record<ZyloNetwork, string>> = {
  bsc: 'https://bsc-dataseed.bnbchain.org',
  'bsc-testnet': 'https://bsc-testnet-dataseed.bnbchain.org',
  local: 'http://127.0.0.1:8545',
};

/** Network config without any environment lookups (browser-safe). */
export function networkConfig(network: ZyloNetwork, opts: { rpcUrl?: string | undefined } = {}): NetworkConfig {
  const rpcUrl = opts.rpcUrl ?? DEFAULT_RPC_URLS[network];
  switch (network) {
    case 'bsc':
      return {
        network,
        chain: bsc,
        rpcUrl,
        bawChainId: '56',
        defaultAgentIdRegistry: AGENT_ID_REGISTRY_MAINNET,
        explorer: 'https://bscscan.com',
      };
    case 'bsc-testnet':
      return {
        network,
        chain: bscTestnet,
        rpcUrl,
        bawChainId: null, // Agentic Wallet has no BSC testnet support (checked 2026-12-07)
        defaultAgentIdRegistry: null, // real registry does not exist on testnet; use a mock
        explorer: 'https://testnet.bscscan.com',
      };
    case 'local':
      return { network, chain: foundry, rpcUrl, bawChainId: null, defaultAgentIdRegistry: null, explorer: null };
  }
}

export function parseNetwork(value: string): ZyloNetwork {
  if (value === 'bsc' || value === 'bsc-testnet' || value === 'local') return value;
  throw new Error(`Unknown network "${value}". Use bsc, bsc-testnet or local.`);
}

/** Maps a chain id back to the Zylo network name (null when unknown). */
export function networkForChainId(chainId: number): ZyloNetwork | null {
  if (chainId === bsc.id) return 'bsc';
  if (chainId === bscTestnet.id) return 'bsc-testnet';
  if (chainId === foundry.id) return 'local';
  return null;
}

export function publicClientFor(cfg: NetworkConfig): PublicClient {
  return createPublicClient({ chain: cfg.chain, transport: http(cfg.rpcUrl) }) as PublicClient;
}

export function txUrl(cfg: NetworkConfig, hash: string): string | null {
  return cfg.explorer ? `${cfg.explorer}/tx/${hash}` : null;
}

export function addressUrl(cfg: NetworkConfig, address: string): string | null {
  return cfg.explorer ? `${cfg.explorer}/address/${address}` : null;
}
