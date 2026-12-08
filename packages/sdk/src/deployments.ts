import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Address } from 'viem';
import { parseDeployment, type CoreDeployment } from './deploymentSchema.ts';

export * from './deploymentSchema.ts';

const DEFAULT_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../contracts/deployments');

export function deploymentPath(chainId: number, dir = process.env.ZYLO_DEPLOYMENTS_DIR || DEFAULT_DIR): string {
  return join(dir, `${chainId}.json`);
}

/** Returns the deployment for `chainId`, or null if none has been recorded yet. */
export function loadDeployment(chainId: number, dir?: string): CoreDeployment | null {
  const path = deploymentPath(chainId, dir);
  if (!existsSync(path)) return null;
  return parseDeployment(JSON.parse(readFileSync(path, 'utf8')));
}

export function requireDeployment(chainId: number, dir?: string): CoreDeployment {
  const d = loadDeployment(chainId, dir);
  if (!d) {
    throw new Error(
      `No Zylo core deployment recorded for chain ${chainId} (${deploymentPath(chainId, dir)}). ` +
        'Deploy with contracts/script/DeployCore.s.sol first.',
    );
  }
  return d;
}

/** The deployment plus a guaranteed ZyloBooking address. */
export function requireBookingDeployment(chainId: number, dir?: string): CoreDeployment & { booking: Address } {
  const d = requireDeployment(chainId, dir);
  if (!d.booking) {
    throw new Error(
      `The deployment for chain ${chainId} (${deploymentPath(chainId, dir)}) has no "booking" address. ` +
        'Redeploy with the current contracts/script/DeployCore.s.sol.',
    );
  }
  return d as CoreDeployment & { booking: Address };
}
