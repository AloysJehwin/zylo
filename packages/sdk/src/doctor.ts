import { formatEther, type Address } from 'viem';
import { isAgentIdHolder } from './agentId.ts';
import { bawRead, bawWalletAddress, BawError, REQUIRED_BAW_VERSION } from './baw.ts';
import { publicClientFor, type NetworkConfig } from './chains.ts';
import { loadDeployment } from './deployments.ts';
import { zyloBookingAbi } from './generated/abis.ts';

export type CheckState = 'ok' | 'warn' | 'fail' | 'skip';

export interface DoctorCheck {
  id: string;
  label: string;
  state: CheckState;
  detail: string;
  fix?: string;
}

/** Rough gas budget: an Agent ID claim plus ~20 contract calls at today's BSC fees. */
const MIN_BNB_WEI = 200_000_000_000_000n; // 0.0002 BNB

/**
 * Preflight for any Zylo user: is this machine + Agentic Wallet ready to use Zylo contracts?
 * Read-only: never signs or sends anything.
 */
export async function runDoctor(cfg: NetworkConfig, opts: { address?: Address } = {}): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  const add = (c: DoctorCheck) => checks.push(c);
  let wallet: Address | undefined = opts.address;
  let connected = false;

  try {
    const v = await bawRead.cliCheck();
    add(
      v.needUpdateCli
        ? { id: 'baw', label: 'baw CLI', state: 'fail', detail: `v${v.currentCliVersion} is too old`, fix: `npm install -g @binance/agentic-wallet@${REQUIRED_BAW_VERSION}` }
        : { id: 'baw', label: 'baw CLI', state: 'ok', detail: `v${v.currentCliVersion}` },
    );
  } catch (e) {
    add({ id: 'baw', label: 'baw CLI', state: 'fail', detail: (e as Error).message, fix: `npm install -g @binance/agentic-wallet@${REQUIRED_BAW_VERSION}` });
  }

  try {
    const s = await bawRead.status();
    connected = s.status === 'CONNECTED';
    add(
      connected
        ? { id: 'session', label: 'Wallet connected', state: 'ok', detail: s.status }
        : { id: 'session', label: 'Wallet connected', state: 'fail', detail: s.status, fix: 'baw auth signin  (scan the QR in the Binance App, then type the pairing code yourself)' },
    );
  } catch (e) {
    add({ id: 'session', label: 'Wallet connected', state: 'skip', detail: errText(e) });
  }

  if (connected) {
    try {
      wallet ??= await bawWalletAddress('56');
      add({ id: 'address', label: 'Agentic Wallet (BSC)', state: 'ok', detail: wallet });
    } catch (e) {
      add({ id: 'address', label: 'Agentic Wallet (BSC)', state: 'fail', detail: errText(e) });
    }

    try {
      const st = await bawRead.settings();
      const hoursLeft = (Date.parse(st.sessionExpireTime) - Date.now()) / 3_600_000;
      add({
        id: 'session-expiry',
        label: 'Sign-in valid until',
        state: hoursLeft < 6 ? 'warn' : 'ok',
        detail: `${st.sessionExpireTime} (~${Math.max(0, hoursLeft).toFixed(1)}h)`,
        ...(hoursLeft < 6 ? { fix: 'Expect to re-run `baw auth signin` soon.' } : {}),
      });
      const dm = st.devMode;
      add(
        dm.enabled
          ? { id: 'devmode', label: 'Developer Mode', state: 'ok', detail: `on until ${String(dm.expiresAt)}, daily limit ${dm.dailyLimit}` }
          : {
              id: 'devmode',
              label: 'Developer Mode',
              state: 'fail',
              detail: 'off — required for Zylo contract calls and EIP-712 signatures',
              fix: 'Binance App → Agentic Wallet → Settings → Developer Mode → confirm Risk Warning → approve',
            },
      );
      if (dm.balanceExceeded) {
        add({ id: 'devmode-cap', label: 'Developer Mode balance cap', state: 'fail', detail: 'wallet balance exceeds the Developer Mode cap', fix: 'Move funds out until under the cap' });
      }
    } catch (e) {
      add({ id: 'settings', label: 'Wallet settings', state: 'fail', detail: errText(e) });
    }

    try {
      const a = await bawRead.agentId();
      add(
        a.claimed
          ? { id: 'agent-id', label: 'Agent ID (Binance)', state: 'ok', detail: a.agentId ?? 'claimed' }
          : {
              id: 'agent-id',
              label: 'Agent ID (Binance)',
              state: 'fail',
              detail: 'not claimed (or claim still confirming)',
              fix: 'Binance App → Wallet → Agent ID banner (or web3.binance.com/agent-id). Needs a little BNB for gas.',
            },
      );
    } catch (e) {
      add({ id: 'agent-id', label: 'Agent ID (Binance)', state: 'warn', detail: errText(e) });
    }
  }

  const client = publicClientFor(cfg);
  const deployment = loadDeployment(cfg.chain.id);
  const registry = deployment?.agentIdRegistry ?? cfg.defaultAgentIdRegistry;

  if (wallet && registry) {
    const holder = await isAgentIdHolder(client, registry, wallet);
    add(
      holder
        ? { id: 'agent-id-onchain', label: `Agent ID on-chain (${cfg.network})`, state: 'ok', detail: `registry ${registry}` }
        : { id: 'agent-id-onchain', label: `Agent ID on-chain (${cfg.network})`, state: 'fail', detail: `balanceOf = 0 at ${registry}` },
    );
  }

  if (wallet) {
    try {
      const bal = await client.getBalance({ address: wallet });
      add({
        id: 'gas',
        label: `BNB for gas (${cfg.network})`,
        state: bal >= MIN_BNB_WEI ? 'ok' : 'fail',
        detail: `${formatEther(bal)} BNB`,
        ...(bal >= MIN_BNB_WEI ? {} : { fix: `Send ~0.005 BNB on BNB Smart Chain (BEP20) to ${wallet}` }),
      });
    } catch (e) {
      add({ id: 'gas', label: 'BNB for gas', state: 'warn', detail: errText(e) });
    }
  }

  add(
    deployment
      ? { id: 'deployment', label: `Zylo core on ${cfg.network}`, state: 'ok', detail: `probe ${deployment.agentIdProbe}${deployment.mockAgentIdRegistry ? ' (MOCK registry)' : ''}` }
      : { id: 'deployment', label: `Zylo core on ${cfg.network}`, state: 'warn', detail: 'not deployed yet', fix: 'forge script contracts/script/DeployCore.s.sol ...' },
  );

  if (deployment) {
    const booking = deployment.booking;
    if (!booking) {
      add({ id: 'booking', label: `ZyloBooking on ${cfg.network}`, state: 'warn', detail: 'no "booking" address in the deployment file', fix: 'Redeploy with the current contracts/script/DeployCore.s.sol' });
    } else {
      try {
        const code = await client.getCode({ address: booking });
        if (!code || code === '0x') {
          add({ id: 'booking', label: `ZyloBooking on ${cfg.network}`, state: 'fail', detail: `no contract code at ${booking}`, fix: 'Wrong network or stale deployment file' });
        } else {
          const [events, registry] = await Promise.all([
            client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'eventCount' }),
            client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'OPERATORS' }),
          ]);
          const consistent = registry === deployment.operatorRegistry;
          add({
            id: 'booking',
            label: `ZyloBooking on ${cfg.network}`,
            state: consistent ? 'ok' : 'warn',
            detail: `${booking}, ${events} event(s)${consistent ? '' : `, uses OperatorRegistry ${registry} (deployment file says ${deployment.operatorRegistry})`}`,
          });
          // v0.3: rooms are optional (ROOMS() zero = disabled); a pre-v0.3 booking has no ROOMS().
          const rooms = await client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'ROOMS' }).catch(() => null);
          const label = `ZyloRooms on ${cfg.network}`;
          if (!rooms || rooms === '0x0000000000000000000000000000000000000000') {
            add({ id: 'rooms', label, state: 'warn', detail: rooms ? 'rooms are disabled on this booking contract' : 'pre-v0.3 booking contract: no rooms, settlement or phone check-in key', fix: 'Redeploy with the current contracts/script/DeployCore.s.sol' });
          } else if (deployment.rooms && deployment.rooms !== rooms) {
            add({ id: 'rooms', label, state: 'warn', detail: `ZyloBooking.ROOMS() is ${rooms} but the deployment file says ${deployment.rooms}` });
          } else {
            add({ id: 'rooms', label, state: 'ok', detail: `${rooms}${deployment.rooms ? '' : ' (from ZyloBooking.ROOMS(); not in the deployment file)'}` });
          }
        }
      } catch (e) {
        add({ id: 'booking', label: `ZyloBooking on ${cfg.network}`, state: 'warn', detail: errText(e) });
      }
    }
  }

  return checks;
}

function errText(e: unknown): string {
  if (e instanceof BawError) return `${e.errorName ?? e.code}: ${e.message}`;
  return (e as Error).message;
}
