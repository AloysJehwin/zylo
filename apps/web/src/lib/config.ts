import { getAddress, isAddress, type Address, type Chain } from 'viem';
import { bsc, bscTestnet, foundry } from 'viem/chains';

export type ZyloNetwork = 'local' | 'bsc' | 'bsc-testnet';

export interface Deployment {
  chainId: number;
  booking: Address;
  operatorRegistry: Address;
  agentIdRegistry: Address;
  agentIdProbe: Address | null;
  /** ZyloRooms (v0.3); null on deployments written before rooms existed */
  rooms: Address | null;
  admin: Address | null;
  deployer: Address | null;
  mockAgentIdRegistry: boolean;
  deployedAtBlock: bigint;
}

export interface NetworkConfig {
  network: ZyloNetwork;
  label: string;
  chain: Chain;
  chainId: number;
  rpcUrl: string;
  /** `--binanceChainId` for baw; the Agentic Wallet only supports mainnets. */
  bawChainId: string | null;
  explorer: string | null;
  /** True while this build points at a local dev chain (anvil). */
  isLocal: boolean;
}

const NETWORKS: Record<ZyloNetwork, Omit<NetworkConfig, 'rpcUrl'> & { defaultRpc: string }> = {
  local: {
    network: 'local',
    label: 'Local dev chain',
    chain: foundry,
    chainId: foundry.id,
    defaultRpc: 'http://127.0.0.1:8545',
    bawChainId: null,
    explorer: null,
    isLocal: true,
  },
  bsc: {
    network: 'bsc',
    label: 'BNB Smart Chain',
    chain: bsc,
    chainId: bsc.id,
    defaultRpc: 'https://bsc-dataseed.bnbchain.org',
    bawChainId: '56',
    explorer: 'https://bscscan.com',
    isLocal: false,
  },
  'bsc-testnet': {
    network: 'bsc-testnet',
    label: 'BNB Smart Chain Testnet',
    chain: bscTestnet,
    chainId: bscTestnet.id,
    defaultRpc: 'https://bsc-testnet-dataseed.bnbchain.org',
    bawChainId: null,
    explorer: 'https://testnet.bscscan.com',
    isLocal: false,
  },
};

function pickNetwork(): ZyloNetwork {
  const raw = (import.meta.env.VITE_ZYLO_NETWORK as string | undefined)?.trim();
  if (raw === 'local' || raw === 'bsc' || raw === 'bsc-testnet') return raw;
  return import.meta.env.DEV ? 'local' : 'bsc';
}

const selected = NETWORKS[pickNetwork()];
const rpcOverride = (import.meta.env.VITE_RPC_URL as string | undefined)?.trim();

export const network: NetworkConfig = {
  network: selected.network,
  label: selected.label,
  chain: selected.chain,
  chainId: selected.chainId,
  rpcUrl: rpcOverride || selected.defaultRpc,
  bawChainId: selected.bawChainId,
  explorer: selected.explorer,
  isLocal: selected.isLocal,
};

// Deployment files are bundled at build time. Only top-level <chainId>.json files count;
// sub-folders (e2e runs, alternate dev chains) are ignored by the single-star glob.
const files = import.meta.glob<Record<string, unknown>>('../../../../contracts/deployments/*.json', {
  eager: true,
  import: 'default',
});

function optionalAddress(value: unknown): Address | null {
  return typeof value === 'string' && isAddress(value) ? getAddress(value) : null;
}

function parseDeployment(raw: Record<string, unknown>): Deployment | null {
  const booking = optionalAddress(raw.booking);
  const operatorRegistry = optionalAddress(raw.operatorRegistry);
  const agentIdRegistry = optionalAddress(raw.agentIdRegistry);
  if (!booking || !operatorRegistry || !agentIdRegistry) return null;
  return {
    chainId: Number(raw.chainId),
    booking,
    operatorRegistry,
    agentIdRegistry,
    agentIdProbe: optionalAddress(raw.agentIdProbe),
    rooms: optionalAddress(raw.rooms),
    admin: optionalAddress(raw.admin),
    deployer: optionalAddress(raw.deployer),
    mockAgentIdRegistry: Boolean(raw.mockAgentIdRegistry),
    deployedAtBlock: BigInt(Number(raw.deployedAtBlock ?? 0) || 0),
  };
}

function findDeployment(chainId: number): Deployment | null {
  for (const [path, raw] of Object.entries(files)) {
    const fileId = Number(path.split('/').pop()?.replace(/\.json$/, ''));
    if (fileId !== chainId) continue;
    const parsed = parseDeployment(raw);
    if (parsed && parsed.chainId === chainId) return parsed;
  }
  return null;
}

/** The Zylo deployment for the configured network, or null when nothing is deployed there yet. */
export const deployment: Deployment | null = findDeployment(network.chainId);

export function txUrl(hash: string): string | null {
  return network.explorer ? `${network.explorer}/tx/${hash}` : null;
}

export function addressUrl(address: string): string | null {
  return network.explorer ? `${network.explorer}/address/${address}` : null;
}

export function ticketUrl(ticketId: bigint): string | null {
  return network.explorer && deployment ? `${network.explorer}/nft/${deployment.booking}/${ticketId}` : null;
}

/**
 * Channel labels Zylo apps report when they book (self-reported attribution, so treat it as
 * marketing data, not proof). channelId = bytes32 of the UTF-8 label, right-padded. The
 * contract cannot enumerate channels, so these are the ones the console asks about.
 */
export const KNOWN_CHANNELS = [
  { label: 'zylo-agent', name: 'Zylo booking agent' },
  { label: 'mobile', name: 'Guest app' },
  { label: 'claude', name: 'Claude assistant' },
  { label: 'mcp', name: 'MCP tools' },
  { label: 'cli', name: 'Zylo CLI' },
  { label: 'web', name: 'Web' },
  { label: 'storefront-a', name: 'Partner storefront A' },
  { label: 'storefront-b', name: 'Partner storefront B' },
] as const;

export function channelName(label: string): string {
  return KNOWN_CHANNELS.find((c) => c.label === label)?.name ?? label;
}
