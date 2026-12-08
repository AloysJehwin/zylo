/**
 * Which chain this build talks to, and where Zylo is deployed on it.
 *
 * - Network: EXPO_PUBLIC_ZYLO_NETWORK (local | bsc-testnet | bsc). Default: local in
 *   development, bsc in exported builds.
 * - RPC: EXPO_PUBLIC_RPC_URL, else the network's public endpoint.
 * - Deployments: read by app.config.js from contracts/deployments/<chainId>.json at start/build
 *   time and passed in `extra.deployments`.
 */
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { getAddress, isAddress, type Address } from 'viem';
import { networkConfig, type NetworkConfig, type ZyloNetwork } from '@zylo/sdk/browser';

function pickNetwork(): ZyloNetwork {
  const raw = process.env.EXPO_PUBLIC_ZYLO_NETWORK?.trim();
  if (raw === 'local' || raw === 'bsc' || raw === 'bsc-testnet') return raw;
  return __DEV__ ? 'local' : 'bsc';
}

/**
 * On a phone running Expo Go, 127.0.0.1 is the phone itself. When the RPC points at localhost,
 * use the dev server's host (your computer's LAN address) instead. Simulators and the web
 * build keep localhost.
 */
function reachableRpc(url: string): string {
  if (Platform.OS === 'web') return url;
  const hostUri = Constants.expoConfig?.hostUri; // e.g. "192.168.1.20:8081"
  const host = hostUri?.split(':')[0];
  if (!host || host === '127.0.0.1' || host === 'localhost') return url;
  return url.replace(/\/\/(127\.0\.0\.1|localhost)(?=[:/]|$)/, `//${host}`);
}

const LABELS: Record<ZyloNetwork, string> = {
  local: 'Local dev chain',
  'bsc-testnet': 'BNB Smart Chain Testnet',
  bsc: 'BNB Smart Chain',
};

const selected = pickNetwork();
const rpcOverride = process.env.EXPO_PUBLIC_RPC_URL?.trim();
const base = networkConfig(selected, rpcOverride ? { rpcUrl: rpcOverride } : {});

export interface AppNetwork extends NetworkConfig {
  label: string;
  chainId: number;
  isLocal: boolean;
  isMainnet: boolean;
}

export const network: AppNetwork = {
  ...base,
  rpcUrl: reachableRpc(base.rpcUrl),
  label: LABELS[selected],
  chainId: base.chain.id,
  isLocal: selected === 'local',
  isMainnet: selected === 'bsc',
};

/**
 * Public endpoints tried after the primary one when it fails or is rate-limited. All of them
 * answer browsers (CORS) and JSON-RPC batches. A custom EXPO_PUBLIC_RPC_URL disables the backups.
 */
const BACKUP_RPCS: Record<ZyloNetwork, string[]> = {
  bsc: ['https://bsc-dataseed1.binance.org', 'https://bsc-rpc.publicnode.com'],
  'bsc-testnet': ['https://bsc-testnet-rpc.publicnode.com'],
  local: [],
};
export const rpcUrls: string[] = [network.rpcUrl, ...(rpcOverride ? [] : BACKUP_RPCS[selected])];

/**
 * Endpoints for eth_getLogs (finding the wallet that approved this phone's key). Binance's
 * bsc-dataseed nodes refuse eth_getLogs at any block range, so endpoints that serve logs go first.
 */
const LOG_RPCS: Record<ZyloNetwork, string[]> = {
  bsc: ['https://bsc-rpc.publicnode.com'],
  'bsc-testnet': ['https://bsc-testnet-rpc.publicnode.com'],
  local: [],
};
export const logRpcUrls: string[] = rpcOverride ? rpcUrls : [...new Set([...LOG_RPCS[selected], ...rpcUrls])];

/** Version and build facts shown in Profile, for support. */
export const appInfo = {
  version: Constants.expoConfig?.version ?? '0.0.0',
  build: __DEV__ ? 'development' : 'production',
};

export interface AppDeployment {
  chainId: number;
  booking: Address;
  operatorRegistry: Address;
  agentIdRegistry: Address;
  /** ZyloRooms (contracts v0.3); null on older deployments */
  rooms: Address | null;
  mockAgentIdRegistry: boolean;
  deployedAtBlock: bigint;
}

function optionalAddress(v: unknown): Address | null {
  return typeof v === 'string' && isAddress(v, { strict: false }) && !/^0x0{40}$/i.test(v) ? getAddress(v) : null;
}

function parse(raw: unknown, chainId: number): AppDeployment | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const booking = optionalAddress(r.booking);
  const operatorRegistry = optionalAddress(r.operatorRegistry);
  const agentIdRegistry = optionalAddress(r.agentIdRegistry);
  if (!booking || !operatorRegistry || !agentIdRegistry || Number(r.chainId) !== chainId) return null;
  return {
    chainId,
    booking,
    operatorRegistry,
    agentIdRegistry,
    rooms: optionalAddress(r.rooms),
    mockAgentIdRegistry: Boolean(r.mockAgentIdRegistry),
    deployedAtBlock: BigInt(Number(r.deployedAtBlock ?? 0) || 0),
  };
}

const extra = (Constants.expoConfig?.extra ?? {}) as { deployments?: Record<string, unknown>; deploymentsDir?: string };

/**
 * Safety check for shared builds: on mainnet, refuse a deployment that uses a mock Agent ID
 * registry or any registry other than Binance's official one. Guests then see "not available"
 * instead of booking against contracts that don't check real Agent IDs. (Testnet has no official
 * registry, so testnet deployments use a mock by design.)
 */
function vet(d: AppDeployment | null): { deployment: AppDeployment | null; problem: string | null } {
  if (!d || !network.isMainnet) return { deployment: d, problem: null };
  if (d.mockAgentIdRegistry) return { deployment: null, problem: 'This build points at a test deployment that uses a mock Agent ID registry.' };
  const official = network.defaultAgentIdRegistry;
  if (official && d.agentIdRegistry.toLowerCase() !== official.toLowerCase()) {
    return { deployment: null, problem: `This build's Agent ID registry ${d.agentIdRegistry} isn't Binance's official registry.` };
  }
  return { deployment: d, problem: null };
}

const vetted = vet(parse(extra.deployments?.[String(network.chainId)], network.chainId));

/** The Zylo deployment for this network, or null when nothing (valid) is deployed there yet. */
export const deployment: AppDeployment | null = vetted.deployment;

/** Why a deployment file was found but refused (null when fine or simply absent). */
export const deploymentProblem: string | null = vetted.problem;

export const deploymentsDir = extra.deploymentsDir ?? 'contracts/deployments';

/** Channel label recorded with bookings made from this app (attribution only). */
export const APP_CHANNEL = 'zylo-mobile';

export function txUrl(hash: string): string | null {
  return network.explorer ? `${network.explorer}/tx/${hash}` : null;
}

export function addressUrl(address: string): string | null {
  return network.explorer ? `${network.explorer}/address/${address}` : null;
}

/** `--network` flag for the zylo CLI when not on mainnet. */
export function zyloNetworkFlag(): string {
  return network.network === 'bsc' ? '' : ` --network ${network.network}`;
}

/** What to tell people when this build has no usable deployment. Developer detail only in dev. */
export function unavailableCopy(): { title: string; body: string } {
  if (__DEV__) {
    return {
      title: `Zylo isn’t on ${network.label} in this build`,
      body:
        deploymentProblem ??
        `No deployment file for chain ${network.chainId} was found in ${deploymentsDir} when the app was built. Set EXPO_PUBLIC_ZYLO_NETWORK or ZYLO_DEPLOYMENTS_DIR and restart.`,
    };
  }
  if (deploymentProblem) {
    return { title: 'This version can’t take bookings', body: 'Open the latest Zylo link from the organizer.' };
  }
  return { title: 'Zylo is getting ready', body: `Bookings on ${network.label} open soon. Check back shortly.` };
}

/**
 * Public web address of this app, for room links friends can open in any phone browser. Set
 * EXPO_PUBLIC_APP_URL for native builds; the hosted web build uses its own address. Without
 * either, links fall back to zylo://room/<id> (the Zylo app and CLI accept both).
 */
const appUrl: string | null =
  process.env.EXPO_PUBLIC_APP_URL?.trim().replace(/\/+$/, '') ||
  (Platform.OS === 'web' && typeof window !== 'undefined' && /^https?:/.test(window.location.origin) ? window.location.origin : null);

export function roomShareLink(roomId: bigint | number | string): string {
  return appUrl ? `${appUrl}/room/${String(roomId)}` : `zylo://room/${String(roomId)}`;
}

/** Room id from a web room link (https://…/room/12), a zylo://room/12 link, "#12" or "12". */
export function parseRoomShareLink(text: string): bigint | null {
  const t = text.trim();
  const web = /^https?:\/\/[^\s/]+(?:\/[^\s]*)?\/room\/(\d{1,30})\/?(?:[?#].*)?$/i.exec(t);
  const m = web ?? /^(?:zylo:\/\/room\/|room\/|#)?(\d{1,30})\/?$/.exec(t);
  if (!m) return null;
  const id = BigInt(m[1] as string);
  return id === 0n ? null : id;
}
