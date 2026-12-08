import { execFile } from 'node:child_process';
import { getAddress, type Address, type Hex } from 'viem';
import { bawPreviewArgs, type PreparedCall } from './calls.ts';

/**
 * Thin bridge to the official Binance Agentic Wallet CLI (`baw`, npm @binance/agentic-wallet).
 *
 * Safety rules enforced here (mirroring the official binance-agentic-wallet skill):
 *  - Zylo never holds keys, session tokens or pairing codes; it only shells out to `baw`.
 *  - State-changing calls are two-step: preview first, execute only with a requestId from a
 *    successful preview, and only when the caller passes `{ userConfirmed: true }` after
 *    showing the preview (parsed tx, risks, authority changes) to the user.
 *  - Errors are surfaced verbatim (code, name, message) — never reinterpreted.
 */

export const REQUIRED_BAW_VERSION = '1.13.1';

export class BawError extends Error {
  constructor(
    readonly code: number | string | null,
    readonly errorName: string | null,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = 'BawError';
  }
}

export interface UserConfirmation {
  /** Set only after the user explicitly approved the exact preview shown to them. */
  userConfirmed: true;
}

function bawBin(): string {
  return process.env.BAW_BIN ?? 'baw';
}

/** Runs `baw <args> --json` and returns `data`, or throws BawError with the CLI's own error. */
export function runBaw<T>(args: string[], timeoutMs = 120_000): Promise<T> {
  return new Promise((resolve, reject) => {
    execFile(bawBin(), [...args, '--json'], { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      const text = stdout.toString().trim();
      let parsed: { success?: boolean; data?: T; error?: { code?: number; name?: string; message?: string; data?: unknown } };
      try {
        parsed = JSON.parse(text);
      } catch {
        if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
          reject(new BawError('ENOENT', 'BAW_NOT_INSTALLED', `baw CLI not found. Install: npm install -g @binance/agentic-wallet@${REQUIRED_BAW_VERSION}`));
          return;
        }
        reject(new BawError(null, null, `baw returned non-JSON output: ${(text || stderr.toString()).slice(0, 500)}`));
        return;
      }
      if (parsed.success === true) {
        resolve(parsed.data as T);
        return;
      }
      const e = parsed.error ?? {};
      reject(new BawError(e.code ?? null, e.name ?? null, e.message ?? 'baw command failed', e.data));
    });
  });
}

// ---------------------------------------------------------------- read-only

export interface WalletSettings {
  dailyLimit: number;
  quotaLeft: number;
  devMode: { enabled: boolean; expiresAt: string | number | null; dailyLimit: number; balanceExceeded: boolean };
  developerModeQuotaUsed: number;
  sessionExpireTime: string;
  inactiveSignOutTime?: string;
  [key: string]: unknown;
}

export interface AgentIdClaim {
  claimed: boolean;
  handle: string | null;
  agentId: string | null;
}

export const bawRead = {
  cliCheck: () => runBaw<{ currentCliVersion: string; needUpdateCli: boolean }>(['cli-check', '--required-version', REQUIRED_BAW_VERSION]),
  status: () => runBaw<{ status: string }>(['wallet', 'status']),
  settings: () => runBaw<WalletSettings>(['wallet', 'settings']),
  agentId: () => runBaw<AgentIdClaim>(['wallet', 'agent-id']),
  addresses: () =>
    runBaw<{ addresses: Array<{ binanceChainId: string; chainName: string; address: string }> }>(['wallet', 'address']),
  txByHash: (hash: Hex) => runBaw<unknown>(['wallet', 'tx-history', '--tx', hash]),
};

/** The Agentic Wallet's address on a given Binance chain id (default BSC, "56"). */
export async function bawWalletAddress(bawChainId = '56'): Promise<Address> {
  const { addresses } = await bawRead.addresses();
  const hit = addresses.find((a) => a.binanceChainId === bawChainId);
  if (!hit) throw new Error(`Agentic Wallet has no address on binanceChainId ${bawChainId}`);
  return getAddress(hit.address);
}

/** Throws a user-actionable error unless Developer Mode is on and unexpired. */
export function assertDevModeActive(settings: WalletSettings, nowMs = Date.now()): void {
  const { enabled, expiresAt } = settings.devMode;
  const expiryMs =
    expiresAt === null ? null : typeof expiresAt === 'number' ? (expiresAt < 1e12 ? expiresAt * 1000 : expiresAt) : Date.parse(expiresAt);
  if (!enabled || (expiryMs !== null && expiryMs <= nowMs)) {
    throw new Error(
      'Developer Mode is off or expired. In the Binance App: Agentic Wallet management page → Settings → ' +
        'Developer Mode → confirm the Risk Warning → approve the signature. It lasts 7 days.',
    );
  }
}

// ---------------------------------------------------------------- contract calls

export interface RiskDetail {
  code: string;
  title: string;
  description: string;
  riskType: 'RISK' | 'CAUTION' | string;
}

export interface ContractCallPreview {
  requestId: string;
  parsedTx: Record<string, unknown>;
  simulationResult: {
    simulationCode: string;
    simulationErrorDetail: unknown;
    balanceChanges: unknown[];
    allowanceChanges: unknown[];
    authorityChanges: unknown[];
    [key: string]: unknown;
  };
  risks: { riskDetails: RiskDetail[]; addresses: Record<string, { riskLevel: number; riskDetails: RiskDetail[] }> };
  requireConfirmation: boolean;
  expiresAt: number;
  [key: string]: unknown;
}

export interface ExecuteResult {
  orderId: string;
  status: 'BROADCASTED' | 'PENDING_CONFIRMATION' | string;
  txHash: Hex | null;
  message: string | null;
}

export function previewContractCall(call: PreparedCall, from: Address): Promise<ContractCallPreview> {
  return runBaw<ContractCallPreview>(bawPreviewArgs(call, from));
}

export function executeContractCall(preview: ContractCallPreview, confirmation: UserConfirmation): Promise<ExecuteResult> {
  if (confirmation?.userConfirmed !== true) throw new Error('Refusing to execute without explicit user confirmation.');
  if (!preview.requestId) throw new Error('Preview has no requestId (it was intercepted or failed); do not execute.');
  return runBaw<ExecuteResult>(['contract-call', 'execute', '--requestId', preview.requestId]);
}

// ---------------------------------------------------------------- EIP-712 signing

export interface SignMessagePreview {
  requestId: string;
  parsedMessage: { messageType: string; version: string; message: string; preCheckCode: string };
  risks: ContractCallPreview['risks'];
  requireConfirmation: boolean;
  expiresAt: number;
}

export interface SignMessageResult {
  orderId: string;
  status: 'COMPLETED' | 'PENDING_CONFIRMATION' | 'REJECTED' | 'EXPIRED' | string;
  signature: string | null;
  signatureRecovery: string | null;
  message: string | null;
}

/** `messageArg` comes from intents.bawSignMessageArg(). */
export function previewSignTypedData(bawChainId: string, messageArg: string): Promise<SignMessagePreview> {
  return runBaw<SignMessagePreview>([
    'sign-message',
    'preview',
    '--binanceChainId',
    bawChainId,
    '--signType',
    'EIP712',
    '--message',
    messageArg,
  ]);
}

export function executeSignMessage(preview: SignMessagePreview, confirmation: UserConfirmation): Promise<SignMessageResult> {
  if (confirmation?.userConfirmed !== true) throw new Error('Refusing to sign without explicit user confirmation.');
  if (!preview.requestId) throw new Error('Preview has no requestId; do not execute.');
  return runBaw<SignMessageResult>(['sign-message', 'execute', '--requestId', preview.requestId]);
}

export function signMessageResult(orderId: string): Promise<SignMessageResult> {
  return runBaw<SignMessageResult>(['sign-message', 'result', '--order-id', orderId]);
}

/** Risk lines worth showing before asking for confirmation. */
export function summarizeRisks(risks: ContractCallPreview['risks']): string[] {
  const lines = risks.riskDetails.map((r) => `${r.riskType}: ${r.title} — ${r.description}`);
  for (const [addr, info] of Object.entries(risks.addresses ?? {})) {
    for (const r of info.riskDetails) lines.push(`${addr} (level ${info.riskLevel}): ${r.title} — ${r.description}`);
  }
  return lines;
}
