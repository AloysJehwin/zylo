/**
 * The one path every state-changing command takes:
 *   pre-flight eth_call (decoded rejection, nothing sent) → `baw contract-call preview` →
 *   show parsed details, simulation and risks → the user types "yes" on a TTY → execute →
 *   wait for the receipt → decoded result.
 * `--prepare-only` stops after the pre-flight and prints the calldata plus the exact
 * `baw contract-call preview` arguments, for other wallets and for agents.
 * Zylo never signs and never executes without that typed confirmation.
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
  describeZyloEvents,
  executeContractCall,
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

export interface WritePlan {
  call: PreparedCall;
  /** what exactly happens, from chain data (already sanitized) */
  details?: string[];
  /** policy terms and risks the user must see before confirming */
  risks?: string[];
  /** token used to format amounts in the receipt */
  token?: TokenInfo;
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

export async function runWrite(ctx: BookingContext, flags: WriteFlags, build: (from: Address) => Promise<WritePlan> | WritePlan): Promise<void> {
  const { cfg, client } = ctx;
  const from = await resolveAddress(flags.from, cfg, '--from');
  const plan = await build(from);
  const { call } = plan;
  const preflight = await simulateCall(client, call, from);

  if (flags.prepareOnly) {
    printJson(prepareOnlyOutput(ctx, from, plan, preflight));
    if (!preflight.ok) process.exitCode = 1;
    return;
  }

  if (!preflight.ok) {
    console.error(`✖ Pre-flight check failed — nothing was sent.\n  ${preflight.error?.name}: ${preflight.error?.message}`);
    process.exitCode = 1;
    return;
  }
  if (!cfg.bawChainId) {
    throw new Error(
      `The Binance Agentic Wallet only supports BSC mainnet. Pre-flight passed on ${cfg.network}; ` +
        'use --prepare-only and send the printed call with another wallet.',
    );
  }
  if (!process.stdin.isTTY) {
    throw new Error('Sending needs an interactive terminal to confirm. Agents: use --prepare-only and the baw preview/execute flow with the user.');
  }

  assertDevModeActive(await bawRead.settings());
  const preview = await previewContractCall(call, from);

  console.log(`\nAction:     ${call.summary}`);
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
    console.log('Cancelled. Nothing was sent.');
    return;
  }

  const res = await executeContractCall(preview, { userConfirmed: true });
  if (res.status === 'PENDING_CONFIRMATION' || !res.txHash) {
    console.log(
      `Waiting for approval in the Binance App (order ${res.orderId}). ${res.message ?? ''}\n` +
        'Nothing is confirmed yet. Then check: baw wallet tx-history --type pending --json  and  zylo receipt <txHash>',
    );
    return;
  }
  console.log(`Broadcast:  ${res.txHash}  ${txUrl(cfg, res.txHash) ?? ''}\nWaiting for confirmation…`);
  const receipt = await waitForZyloReceipt(client, res.txHash);
  await printReceipt(ctx, receipt, plan, flags.json);
}

export async function printReceipt(ctx: BookingContext, receipt: ZyloReceipt, plan: Pick<WritePlan, 'token' | 'after'> = {}, json = false) {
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

function prepareOnlyOutput(ctx: BookingContext, from: Address, plan: WritePlan, preflight: PreflightResult) {
  const { call } = plan;
  const baw = call.bawChainId
    ? { args: [...bawPreviewArgs(call, from), '--json'], command: bawPreviewCommand(call, from) }
    : null;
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
