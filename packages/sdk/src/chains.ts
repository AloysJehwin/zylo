/**
 * Node entry for network configuration: same as networks.ts, plus RPC/network defaults from
 * environment variables (BSC_RPC_URL, BSC_TESTNET_RPC_URL, LOCAL_RPC_URL, ZYLO_NETWORK).
 */
import { networkConfig, type NetworkConfig, type ZyloNetwork } from './networks.ts';

export * from './networks.ts';

const RPC_ENV: Record<ZyloNetwork, string> = {
  bsc: 'BSC_RPC_URL',
  'bsc-testnet': 'BSC_TESTNET_RPC_URL',
  local: 'LOCAL_RPC_URL',
};

export function getNetwork(network: ZyloNetwork = defaultNetwork()): NetworkConfig {
  return networkConfig(network, { rpcUrl: process.env[RPC_ENV[network]] || undefined });
}

export function defaultNetwork(): ZyloNetwork {
  const v = process.env.ZYLO_NETWORK;
  return v === 'bsc-testnet' || v === 'local' ? v : 'bsc';
}
