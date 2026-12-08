/** Browser-safe shape + parser for contracts/deployments/<chainId>.json (no fs access here). */
import { getAddress, type Address } from 'viem';

/** Shape written by contracts/script/DeployCore.s.sol. */
export interface CoreDeployment {
  chainId: number;
  deployer: Address;
  admin: Address;
  mockAgentIdRegistry: boolean;
  agentIdRegistry: Address;
  operatorRegistry: Address;
  agentIdProbe: Address;
  /** ZyloBooking; absent in deployment files written before the booking module existed. */
  booking?: Address;
  /** ZyloRooms (v0.3); absent in older deployment files */
  rooms?: Address;
  /** USD stablecoins ZyloBooking accepts (fixed at deployment); absent in older deployment files */
  usdStablecoins?: Address[];
  /** true when usdStablecoins are local/testnet MockERC20 coins (USDT, USDC, FDUSD) */
  mockStablecoins?: boolean;
  deployedAtBlock: number;
}

/** Validates and checksums a parsed deployment JSON object (e.g. an imported 56.json). */
export function parseDeployment(raw: unknown): CoreDeployment {
  if (!raw || typeof raw !== 'object') throw new Error('deployment JSON must be an object');
  const r = raw as Record<string, unknown>;
  const addr = (k: string): Address => {
    if (typeof r[k] !== 'string') throw new Error(`deployment JSON: "${k}" missing`);
    return getAddress(r[k] as string);
  };
  const d: CoreDeployment = {
    chainId: Number(r.chainId),
    deployer: addr('deployer'),
    admin: addr('admin'),
    mockAgentIdRegistry: Boolean(r.mockAgentIdRegistry),
    agentIdRegistry: addr('agentIdRegistry'),
    operatorRegistry: addr('operatorRegistry'),
    agentIdProbe: addr('agentIdProbe'),
    deployedAtBlock: Number(r.deployedAtBlock ?? 0),
  };
  if (typeof r.booking === 'string') d.booking = getAddress(r.booking);
  if (typeof r.rooms === 'string') d.rooms = getAddress(r.rooms);
  if (Array.isArray(r.usdStablecoins)) {
    d.usdStablecoins = r.usdStablecoins.map((a: unknown, i: number) => {
      if (typeof a !== 'string') throw new Error(`deployment JSON: usdStablecoins[${i}] is not an address`);
      return getAddress(a);
    });
  }
  if (r.mockStablecoins !== undefined) d.mockStablecoins = Boolean(r.mockStablecoins);
  if (!Number.isSafeInteger(d.chainId) || d.chainId <= 0) throw new Error('deployment JSON: bad chainId');
  return d;
}
