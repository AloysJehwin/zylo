/**
 * The one path every state-changing command takes:
 *   pre-flight eth_call (decoded rejection, nothing sent) → `baw contract-call preview` →
 *   show parsed details, simulation and risks → the user types "yes" on a TTY → execute →
 *   wait for the receipt → decoded result.
 * A plan may carry steps that must confirm first (an exact-amount ERC-20 approve before paying
 * with a stablecoin): each step gets its own preview, "yes" and receipt, in order.
 * `--prepare-only` stops after the pre-flight and prints the calldata plus the exact
 * `baw contract-call preview` arguments (and `cast send` on the local chain), for other wallets
 * and for agents. Zylo never signs and never executes without that typed confirmation.
 */
import { createInterface } from 'node:readline/promises';
import type { Command } from 'commander';
import { formatEther, type Address } from 'viem';
import {
  assertDevModeActive,
  bawPreviewArgs,
  bawPreviewCommand,
  bawRead,
  BNB_TOKEN,
  castSendCommand,
  describeZyloEvents,
  executeContractCall,
  failsOnlyForAllowance,
  previewContractCall,
  simulateCall,
  summarizeRisks,
  txUrl,
  waitForZyloReceipt,
  type PreparedCall,
  type PreflightResult,
  type TokenInfo,
  type ZyloReceipt,
} from '@zylo/sdk';
import { printJson, resolveAddress, type BookingContext } from './context.ts';

export interface WriteFlags {
  from?: string;
  prepareOnly?: boolean;
  json?: boolean;
}

/** A call that must confirm before the plan's main call (an exact-amount ERC-20 approve). */
export interface WriteStep {
  /** short kind for output: "approve" */
  kind: string;
  call: PreparedCall;
  risks?: string[];
}

export interface WritePlan {
  call: PreparedCall;
  /** "book", "open-room"...: names the main step when there are several */
  kind?: string;
  /** steps sent (and confirmed) first, in order */
  before?: WriteStep[];
  /** what exactly happens, from chain data (already sanitized) */
  details?: string[];
  /** policy terms and risks the user must see before confirming */
  risks?: string[];
  /** coin(s) used to format amounts in the receipt (logs that name their coin are matched against these) */
  token?: TokenInfo | readonly TokenInfo[];
  /** extra structured data for --prepare-only / --json output */
  extra?: Record<string, unknown>;
  /** called with the confirmed receipt for command-specific follow-up lines */
  after?: (receipt: ZyloReceipt) => Promise<string[]> | string[];
}

/** Adds --from / --prepare-only / --json to a write command. */
export function writeOptions(cmd: Command, fromHelp = 'your wallet address (default: the signed-in Agentic Wallet)'): Command {
  return cmd
    .option('--from <address>', fromHelp)
    .option('--prepare-only', 'do not send: print calldata + the exact `baw contract-call preview` arguments')
    .option('--json', 'machine-readable output');
}

interface StepPreflight {
  kind: string;
  call: PreparedCall;
  preflight: PreflightResult;
  /** the main call only fails because an earlier approve has not confirmed yet */
  awaitsApproval: boolean;
}

async function preflightSteps(ctx: BookingContext, from: Address, plan: WritePlan): Promise<StepPreflight[]> {
  const steps = [...(plan.before ?? []).map((s) => ({ kind: s.kind, call: s.call })), { kind: plan.kind ?? 'call', call: plan.call }];
  const results = await Promise.all(steps.map((s) => simulateCall(ctx.client, s.call, from)));
  return steps.map((s, i) => {
    const preflight = results[i] as PreflightResult;
    const isMain = i === steps.length - 1;
    return { ...s, preflight, awaitsApproval: isMain && steps.length > 1 && failsOnlyForAllowance(preflight) };
  });
}

const blocking = (s: StepPreflight) => !s.preflight.ok && !s.awaitsApproval;

export async function runWrite(ctx: BookingContext, flags: WriteFlags, build: (from: Address) => Promise<WritePlan> | WritePlan): Promise<void> {
  const { cfg, client } = ctx;
  const from = await resolveAddress(flags.from, cfg, '--from');
  const plan = await build(from);
  const steps = await preflightSteps(ctx, from, plan);
  const failed = steps.find(blocking);

  if (flags.prepareOnly) {
    printJson(prepareOnlyOutput(ctx, from, plan, steps));
    if (failed) process.exitCode = 1;
    return;
  }

  if (failed) {
    const which = steps.length > 1 ? ` (step ${steps.indexOf(failed) + 1} of ${steps.length}: ${failed.kind})` : '';
    console.error(`✖ Pre-flight check failed${which} — nothing was sent.\n  ${failed.preflight.error?.name}: ${failed.preflight.error?.message}`);
    process.exitCode = 1;
    return;
  }
  if (!cfg.bawChainId) {
    throw new Error(
      `The Binance Agentic Wallet only supports BSC mainnet. Pre-flight passed on ${cfg.network}; ` +
        `use --prepare-only and send the printed call${steps.length > 1 ? 's in order' : ''} with another wallet${cfg.network === 'local' ? ' (or the printed `cast send` commands)' : ''}.`,
    );
  }
  if (!process.stdin.isTTY) {
    throw new Error('Sending needs an interactive terminal to confirm. Agents: use --prepare-only and the baw preview/execute flow with the user.');
  }

  assertDevModeActive(await bawRead.settings());
  for (const [i, step] of steps.entries()) {
    const main = i === steps.length - 1;
    const label = steps.length > 1 ? `Step ${i + 1} of ${steps.length} (${step.kind}): ` : '';
    if (main && i > 0) {
      // the approval has confirmed now: check the real call again before previewing it
      const again = await simulateCall(client, step.call, from);
      if (!again.ok) {
        console.error(`✖ Pre-flight check failed for ${label.trim() || 'the call'} — nothing more was sent.\n  ${again.error?.name}: ${again.error?.message}`);
        process.exitCode = 1;
        return;
      }
    }
    const stepPlan: WritePlan = main ? plan : { call: step.call, risks: plan.before?.[i]?.risks ?? [] };
    const receipt = await confirmAndSend(ctx, from, stepPlan, label);
    if (!receipt) return;
    if (main) {
      await printReceipt(ctx, receipt, plan, flags.json);
    } else if (receipt.status !== 'success') {
      console.log(`✖ ${label}transaction ${receipt.hash} REVERTED in block ${receipt.blockNumber}. Nothing changed; stopping here.`);
      process.exitCode = 1;
      return;
    } else {
      console.log(`✔ ${label}confirmed in block ${receipt.blockNumber}.`);
    }
  }
}

/** baw preview → show → typed "yes" → execute → receipt. null when cancelled or still waiting for App approval. */
async function confirmAndSend(ctx: BookingContext, from: Address, plan: WritePlan, label: string): Promise<ZyloReceipt | null> {
  const { cfg, client } = ctx;
  const { call } = plan;
  const preview = await previewContractCall(call, from);

  console.log(`\n${label ? `${label}\n` : ''}Action:     ${call.summary}`);
  for (const line of plan.details ?? []) console.log(`            ${line}`);
  console.log(`From:       ${from}`);
  console.log(`Contract:   ${call.to}  (chain ${call.chainId})`);
  console.log(`Value:      ${formatEther(call.value)} BNB`);
  console.log('Pre-flight: passed (eth_call)');
  const simOk = preview.simulationResult.simulationCode === '000000000';
  console.log(`Wallet sim: ${simOk ? 'passed' : `FAILED ${JSON.stringify(preview.simulationResult.simulationErrorDetail)}`}`);
  const walletRisks = summarizeRisks(preview.risks);
  console.log(walletRisks.length ? `Wallet risks:\n  - ${walletRisks.join('\n  - ')}` : 'Wallet risks: none reported');
  if (preview.simulationResult.authorityChanges?.length) {
    console.log('Authority changes:', JSON.stringify(preview.simulationResult.authorityChanges));
  }
  if (plan.risks?.length) console.log(`Terms and risks:\n  - ${plan.risks.join('\n  - ')}`);
  if (preview.requireConfirmation) console.log('Note: the Binance App will also ask you to confirm.');

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question('\nType "yes" to send this transaction from your Agentic Wallet: ')).trim().toLowerCase();
  rl.close();
  if (answer !== 'yes') {
    console.log(label ? 'Cancelled. Nothing more was sent.' : 'Cancelled. Nothing was sent.');
    return null;
  }

  const res = await executeContractCall(preview, { userConfirmed: true });
  if (res.status === 'PENDING_CONFIRMATION' || !res.txHash) {
    console.log(
      `Waiting for approval in the Binance App (order ${res.orderId}). ${res.message ?? ''}\n` +
        'Nothing is confirmed yet. Then check: baw wallet tx-history --type pending --json  and  zylo receipt <txHash>' +
        (label ? '\nOnce this step is confirmed, run the same command again: it continues with the next step.' : ''),
    );
    return null;
  }
  console.log(`Broadcast:  ${res.txHash}  ${txUrl(cfg, res.txHash) ?? ''}\nWaiting for confirmation…`);
  return waitForZyloReceipt(client, res.txHash);
}

export async function printReceipt(ctx: BookingContext, receipt: ZyloReceipt, plan: Pick<WritePlan, 'token' | 'after'> = {}, json = false): Promise<void> {
  if (json) {
    printJson({ ...receipt, summary: describeZyloEvents(receipt.events, plan.token ?? BNB_TOKEN), explorer: txUrl(ctx.cfg, receipt.hash) });
  } else if (receipt.status !== 'success') {
    console.log(`✖ Transaction ${receipt.hash} REVERTED in block ${receipt.blockNumber}. Nothing changed.`);
  } else {
    console.log(`✔ Confirmed in block ${receipt.blockNumber}`);
    for (const line of describeZyloEvents(receipt.events, plan.token ?? BNB_TOKEN)) console.log(`  • ${line}`);
    for (const line of (await plan.after?.(receipt)) ?? []) console.log(`  ${line}`);
  }
  if (receipt.status !== 'success') process.exitCode = 1;
}

function preflightJson(s: StepPreflight) {
  if (s.preflight.ok) return { ok: true };
  if (s.awaitsApproval) {
    return { ok: false, awaitsApproval: true, error: s.preflight.error?.name, message: 'Expected: the approve step has not confirmed yet. After it confirms, prepare again to re-check this step before sending it.' };
  }
  return { ok: false, error: s.preflight.error?.name, message: s.preflight.error?.message };
}

function bawJson(call: PreparedCall, from: Address) {
  return call.bawChainId ? { args: [...bawPreviewArgs(call, from), '--json'], command: bawPreviewCommand(call, from) } : null;
}

function prepareOnlyOutput(ctx: BookingContext, from: Address, plan: WritePlan, steps: StepPreflight[]) {
  if (steps.length > 1) return multiStepOutput(ctx, from, plan, steps);
  const { call } = plan;
  const preflight = (steps[0] as StepPreflight).preflight;
  const baw = bawJson(call, from);
  return {
    action: call.summary,
    network: ctx.cfg.network,
    chainId: call.chainId,
    from,
    to: call.to,
    value: call.value,
    valueBnb: formatEther(call.value),
    data: call.data,
    details: plan.details ?? [],
    risks: plan.risks ?? [],
    preflight: preflight.ok ? { ok: true } : { ok: false, error: preflight.error?.name, message: preflight.error?.message },
    ...(plan.extra ? { info: plan.extra } : {}),
    bawPreview: baw,
    ...(ctx.cfg.network === 'local' ? { castSend: castSendCommand(call, from, ctx.cfg.rpcUrl) } : {}),
    next: !preflight.ok
      ? ['Pre-flight failed: this call would revert. Do not send it.']
      : baw
        ? [
            'Run bawPreview.command and show the user the summary, parsedTx, simulation, every risk and any authorityChanges.',
            'Only after the user explicitly says yes: baw contract-call execute --requestId <requestId> --json',
            'Then: zylo receipt <txHash>  (report success only when status is success)',
          ]
        : [
            `The Binance Agentic Wallet does not support ${ctx.cfg.network}. Send {to, value, data} from ${from} with another wallet after the user confirms.`,
          ],
  };
}

/** Several calls in order (approve first): no top-level call, so nobody sends the last step first. */
function multiStepOutput(ctx: BookingContext, from: Address, plan: WritePlan, steps: StepPreflight[]) {
  const n = steps.length;
  const failed = steps.find(blocking);
  const local = ctx.cfg.network === 'local';
  const out = steps.map((s, i) => ({
    step: i + 1,
    of: n,
    kind: s.kind,
    action: s.call.summary,
    to: s.call.to,
    value: s.call.value,
    valueBnb: formatEther(s.call.value),
    data: s.call.data,
    preflight: preflightJson(s),
    ...(i < n - 1 && plan.before?.[i]?.risks?.length ? { risks: plan.before[i]?.risks } : {}),
    bawPreview: bawJson(s.call, from),
    ...(local ? { castSend: castSendCommand(s.call, from, ctx.cfg.rpcUrl) } : {}),
  }));
  const viaBaw = !!plan.call.bawChainId;
  const next: string[] = failed
    ? [`Pre-flight failed at step ${steps.indexOf(failed) + 1} (${failed.kind}): it would revert. Do not send any step.`]
    : [
        `${n} transactions, in this order. Step ${n} only works after step${n > 2 ? 's' : ''} 1${n > 2 ? `-${n - 1}` : ''} confirmed.`,
        ...steps.flatMap((s, i) => {
          const head = `Step ${i + 1} of ${n} (${s.kind}): ${s.call.summary}`;
          if (viaBaw) {
            return [
              `${head}. Run steps[${i}].bawPreview.command, show the user its summary, parsedTx, simulation and risks, and get an explicit yes for this step.`,
              'Then: baw contract-call execute --requestId <requestId> --json, and zylo receipt <txHash>: continue only when status is success.',
            ];
          }
          return [`${head}. Send steps[${i}] {to, value, data} from ${from}${local ? ' (or run steps[' + i + '].castSend)' : ' with the user\'s own wallet'} after the user confirms; wait for it to confirm before the next step.`];
        }),
        ...(viaBaw ? [] : [`The Binance Agentic Wallet does not support ${ctx.cfg.network}.`]),
      ];
  return {
    action: plan.call.summary,
    network: ctx.cfg.network,
    chainId: plan.call.chainId,
    from,
    details: plan.details ?? [],
    risks: plan.risks ?? [],
    ...(plan.extra ? { info: plan.extra } : {}),
    steps: out,
    next,
  };
}
