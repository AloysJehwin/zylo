#!/usr/bin/env node
/**
 * zylo — developer and agent CLI for the Zylo core on BNB Chain.
 * Zylo never signs: it prepares calls/typed data and verifies results; the user's own Binance
 * Agentic Wallet (`baw`) previews and executes, with the user's explicit confirmation.
 */
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { getAddress, type Address, type Hex } from 'viem';
import {
  agentIdProbeAbi,
  assertDevModeActive,
  BawError,
  BNB_TOKEN,
  bawPreviewCommand,
  bawRead,
  bawSignMessageArg,
  bawWalletAddress,
  buildActionIntent,
  describeRegistry,
  executeContractCall,
  explainError,
  getUsdStablecoins,
  isAgentIdHolder,
  loadDeployment,
  normalizeAndVerify,
  parseEip712Json,
  prepareProbe,
  previewContractCall,
  probeDomain,
  publicClientFor,
  requireDeployment,
  runDoctor,
  summarizeRisks,
  toEip712Json,
  txUrl,
  waitForZyloReceipt,
} from '@zylo/sdk';
import { bookingContext, net, printJson, program } from './context.ts';
import { printReceipt } from './write.ts';
// Command groups register themselves on `program` (order = help order).
import './booking.ts';
import './ask.ts';
import './room.ts';
import './checkin.ts';
import './device.ts';
import './organizer.ts';
import './signin.ts';

program
  .name('zylo')
  .description(
    'Zylo CLI: fair, scalping-resistant booking on BNB Chain for Binance Agent ID holders.\n' +
      'Zylo never signs: it prepares calls and typed data; your own Agentic Wallet (baw) previews and\n' +
      'executes them only after you type "yes". Every write supports --prepare-only.\n' +
      'Start in plain words: zylo ask "book 2 tickets for the community call" --from <wallet>',
  )
  .option('-n, --network <network>', 'bsc | bsc-testnet | local (default: $ZYLO_NETWORK or bsc)');

async function resolveFrom(explicit?: string): Promise<Address> {
  if (explicit) return getAddress(explicit);
  return bawWalletAddress('56');
}

// ------------------------------------------------------------------------------------ doctor
program
  .command('doctor')
  .description('Read-only preflight: baw, sign-in, Developer Mode, Agent ID, gas, deployment')
  .option('--address <address>', 'check this wallet instead of the signed-in Agentic Wallet')
  .option('--json', 'machine-readable output')
  .action(async (o: { address?: string; json?: boolean }) => {
    const checks = await runDoctor(net(), o.address ? { address: getAddress(o.address) } : {});
    if (o.json) return printJson(checks);
    const icon = { ok: '✔', warn: '!', fail: '✖', skip: '–' } as const;
    for (const c of checks) {
      console.log(`${icon[c.state]} ${c.label.padEnd(30)} ${c.detail}`);
      if (c.fix && c.state !== 'ok') console.log(`    → ${c.fix}`);
    }
    if (checks.some((c) => c.state === 'fail')) process.exitCode = 1;
  });

// ---------------------------------------------------------------------------------- agent-id
program
  .command('agent-id <address>')
  .description('On-chain check: does this wallet hold an Agent ID? (registry balanceOf > 0)')
  .action(async (address: string) => {
    const cfg = net();
    const registry = loadDeployment(cfg.chain.id)?.agentIdRegistry ?? cfg.defaultAgentIdRegistry;
    if (!registry) throw new Error(`No Agent ID registry known for ${cfg.network}; deploy the core first.`);
    const client = publicClientFor(cfg);
    const [holder, info] = await Promise.all([isAgentIdHolder(client, registry, getAddress(address)), describeRegistry(client, registry)]);
    printJson({ network: cfg.network, address: getAddress(address), registry, registryName: info.name, isAgentIdHolder: holder });
  });

program
  .command('deployments')
  .description('Show the recorded Zylo core deployment for the network')
  .action(() => {
    const cfg = net();
    printJson(loadDeployment(cfg.chain.id) ?? { network: cfg.network, deployed: false });
  });

// ------------------------------------------------------------------------------------- probe
const probe = program.command('probe').description('AgentIdProbe: validate the Agentic Wallet → Zylo contract path');

probe
  .command('prepare')
  .description('Prepare (do not send) a probe() call and print the exact baw preview command')
  .option('--note <text>', 'short label stored with the probe', 'hello-zylo')
  .option('--from <address>', 'Agentic Wallet address (default: ask baw)')
  .action(async (o: { note: string; from?: string }) => {
    const cfg = net();
    const call = prepareProbe(cfg, requireDeployment(cfg.chain.id), o.note);
    const from = await resolveFrom(o.from);
    printJson({ ...call, from, bawPreview: bawPreviewCommand(call, from), next: 'Show the preview to the user; run `baw contract-call execute --requestId <id> --json` only after they confirm.' });
  });

probe
  .command('run')
  .description('Interactive (human at a terminal): preview via baw, confirm, execute, wait for receipt')
  .option('--note <text>', 'short label stored with the probe', 'hello-zylo')
  .action(async (o: { note: string }) => {
    if (!process.stdin.isTTY) throw new Error('`probe run` needs an interactive terminal. Agents: use `zylo probe prepare` + baw.');
    const cfg = net();
    const d = requireDeployment(cfg.chain.id);
    const from = await bawWalletAddress('56');
    assertDevModeActive(await bawRead.settings());
    const call = prepareProbe(cfg, d, o.note);
    const preview = await previewContractCall(call, from);

    console.log(`\nAction:    ${call.summary}`);
    console.log(`From:      ${from}`);
    console.log(`Contract:  ${call.to}  (chain ${cfg.chain.id})`);
    console.log(`Value:     ${call.value} wei`);
    console.log(`Simulation:${preview.simulationResult.simulationCode === '000000000' ? ' passed' : ` ${JSON.stringify(preview.simulationResult.simulationErrorDetail)}`}`);
    const risks = summarizeRisks(preview.risks);
    console.log(risks.length ? `Risks:\n  - ${risks.join('\n  - ')}` : 'Risks:     none reported');
    if (preview.simulationResult.authorityChanges?.length) console.log('Authority changes:', JSON.stringify(preview.simulationResult.authorityChanges));
    if (preview.requireConfirmation) console.log('Note: the Binance App will also ask you to confirm.');

    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await rl.question('\nType "yes" to send this transaction from your Agentic Wallet: ')).trim().toLowerCase();
    rl.close();
    if (answer !== 'yes') return console.log('Cancelled. Nothing was sent.');

    const res = await executeContractCall(preview, { userConfirmed: true });
    if (res.status === 'PENDING_CONFIRMATION' || !res.txHash) {
      return console.log(`Waiting for approval in the Binance App (order ${res.orderId}). ${res.message ?? ''}\nThen check: baw wallet tx-history --type pending --json`);
    }
    console.log(`Broadcast: ${res.txHash}  ${txUrl(cfg, res.txHash) ?? ''}\nWaiting for confirmation…`);
    const receipt = await waitForZyloReceipt(publicClientFor(cfg), res.txHash);
    printJson(receipt);
  });

// ------------------------------------------------------------------------------------ intent
const intent = program.command('intent').description('EIP-712 ActionIntent: build typed data for baw sign-message, verify signatures');

intent
  .command('build')
  .description('Build an ActionIntent for the probe contract and print the baw sign-message command')
  .requiredOption('--action <VERB>', 'e.g. PROBE, CHECK_IN, ACCEPT')
  .requiredOption('--scope <label>', 'what it is about, e.g. event:demo (hashed to bytes32)')
  .requiredOption('--payload <label>', 'action data, e.g. ticket:1 (hashed to bytes32)')
  .option('--ttl <seconds>', 'validity window', '300')
  .option('--signer <address>', 'default: the signed-in Agentic Wallet')
  .action(async (o: { action: string; scope: string; payload: string; ttl: string; signer?: string }) => {
    const cfg = net();
    const d = requireDeployment(cfg.chain.id);
    const signer = await resolveFrom(o.signer);
    const i = buildActionIntent({ signer, action: o.action, scope: o.scope, payload: o.payload, ttlSeconds: Number(o.ttl) });
    const domain = probeDomain(cfg.chain.id, d.agentIdProbe);
    const message = bawSignMessageArg(domain, i);
    printJson({
      typedData: toEip712Json(domain, i),
      bawPreview: cfg.bawChainId
        ? `baw sign-message preview --binanceChainId ${cfg.bawChainId} --signType EIP712 --message '${message}' --json`
        : null,
      next: 'Save typedData to a file; after the user confirms and baw returns a signature, run `zylo intent verify`.',
    });
  });

intent
  .command('verify')
  .description('Normalize a baw signature and verify it off-chain and against the contract (no gas)')
  .requiredOption('--typed-data <file>', 'JSON file with the typedData printed by `zylo intent build`')
  .requiredOption('--signature <hex>', 'signature from baw (with or without 0x)')
  .option('--recovery <hex>', 'signatureRecovery from baw, e.g. 01')
  .action(async (o: { typedData: string; signature: string; recovery?: string }) => {
    const cfg = net();
    const { domain, intent: i } = parseEip712Json(readFileSync(o.typedData, 'utf8'));
    const normalized = await normalizeAndVerify(domain, i, { signature: o.signature, signatureRecovery: o.recovery ?? null });
    const [validOnchain] = await publicClientFor(cfg).readContract({
      address: domain.verifyingContract,
      abi: agentIdProbeAbi,
      functionName: 'verifyActionIntent',
      args: [i, normalized.signature],
    });
    printJson({ ...normalized, validOnchain });
  });

// ----------------------------------------------------------------------------------- receipt
program
  .command('receipt <txHash>')
  .description('Wait for a transaction and decode Zylo events (booking, registry, probe)')
  .option('--json', 'machine-readable output')
  .action(async (hash: string, o: { json?: boolean }) => {
    if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new Error('txHash must be 0x + 64 hex characters');
    const cfg = net();
    const r = await waitForZyloReceipt(publicClientFor(cfg), hash as Hex);
    if (o.json || !loadDeployment(cfg.chain.id)?.booking) return printJson({ ...r, explorer: txUrl(cfg, hash) });
    console.log(`${hash}  ${txUrl(cfg, hash) ?? ''}`);
    const ctx = bookingContext();
    // logs name their coin; the deployment's stablecoins give symbols on chains without well-known ones
    const coins = await getUsdStablecoins(ctx.client, ctx.t.booking).catch(() => []);
    await printReceipt(ctx, r, { token: [BNB_TOKEN, ...coins] });
  });

program.parseAsync().catch((e: unknown) => {
  if (e instanceof BawError) console.error(`baw error ${e.code} ${e.errorName ?? ''}: ${e.message}`);
  else console.error(explainError(e));
  process.exit(1);
});
