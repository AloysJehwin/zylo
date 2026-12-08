/**
 * Venue check-in: holder (`checkin sign|assemble|present`) and scanner (`scanner challenge|verify|redeem`).
 * The scanner accepts both door proofs: `zylo-checkin:` (signed by the wallet) and
 * `zylo-keycheckin:` (signed by the phone key the wallet linked with `zylo device link`).
 */
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { getAddress, type Address, type Hex } from 'viem';
import {
  assertDevModeActive,
  bawRead,
  bawSignMessageArg,
  bookingDomain,
  buildCheckInIntent,
  chainNow,
  CHECK_IN_ACTION,
  checkInDigest,
  checkInPayloadHash,
  decodeVenueProof,
  encodeCheckInProof,
  eventScope,
  executeSignMessage,
  getEvent,
  getTicket,
  newChallenge,
  normalizeAndVerify,
  parseChallengeInput,
  prepareRedeemFromVenueProof,
  prepareRedeemPresented,
  preparePresentTicket,
  previewSignTypedData,
  proofFromSignedIntent,
  summarizeRisks,
  toEip712Json,
  verifyVenueProof,
  type ActionIntent,
  type CheckInChallenge,
} from '@zylo/sdk';
import { bookingContext, clean, fmtTime, parseId, parseIntOption, printJson, program, resolveAddress, type BookingContext } from './context.ts';
import { printCode } from './qr.ts';
import { runWrite, writeOptions } from './write.ts';

/** `@file` reads the value from a file; `-` from stdin. */
function readArg(value: string): string {
  if (value === '-') return readFileSync(0, 'utf8').trim();
  if (value.startsWith('@')) return readFileSync(value.slice(1), 'utf8').trim();
  return value.trim();
}

function checkChallengeMeta(ctx: BookingContext, meta: CheckInChallenge | null, eventId: bigint): string[] {
  if (!meta) return ['bare challenge hex: event/contract binding not checked (prefer the zylo-challenge: code)'];
  if (meta.chainId !== ctx.cfg.chain.id) throw new Error(`The challenge is for chain ${meta.chainId}, not ${ctx.cfg.network} (${ctx.cfg.chain.id}).`);
  if (meta.booking !== ctx.t.booking) throw new Error(`The challenge names contract ${meta.booking}, not the Zylo booking contract ${ctx.t.booking}. Do not sign.`);
  if (meta.eventId !== eventId) throw new Error(`The challenge is for event #${meta.eventId}, but this ticket is for event #${eventId}.`);
  return [];
}

async function emitProof(
  ctx: BookingContext,
  p: { eventId: bigint; ticketId: bigint; challenge: Hex; intent: ActionIntent; signature: Hex },
  o: { json?: boolean; qr?: boolean },
) {
  const text = encodeCheckInProof(proofFromSignedIntent({ chainId: ctx.cfg.chain.id, booking: ctx.t.booking, ...p }));
  if (o.json) return printJson({ proof: text, deadline: Number(p.intent.deadline), signer: p.intent.signer });
  await printCode(`Check-in proof (valid until ${fmtTime(Number(p.intent.deadline))}) — show it to the venue scanner`, text, o.qr !== false);
}

// ----------------------------------------------------------------------------------- checkin
const checkin = program.command('checkin').description('Holder side of venue check-in: sign the scanner challenge (EIP-712), or present on-chain');

checkin
  .command('sign <ticketId>')
  .description('Sign the scanner challenge with your Agentic Wallet (EIP-712 CHECK_IN) and print the proof + QR')
  .requiredOption('--challenge <code>', 'the scanner\'s zylo-challenge:... code (or bare 0x challenge); @file or - for stdin')
  .option('--ttl <seconds>', 'proof lifetime (max 600)', '300')
  .option('--from <address>', 'ticket holder (default: the signed-in Agentic Wallet)')
  .option('--prepare-only', 'do not sign: print the typed data + exact `baw sign-message preview` arguments')
  .option('--no-qr', 'print the proof as text only')
  .option('--json', 'machine-readable output')
  .action(async (id: string, o: { challenge: string; ttl: string; from?: string; prepareOnly?: boolean; qr?: boolean; json?: boolean }) => {
    const ctx = bookingContext();
    const { cfg, client, t } = ctx;
    const ticketId = parseId(id, 'ticketId');
    const signer = await resolveAddress(o.from, cfg, '--from');
    const ticket = await getTicket(client, t.booking, ticketId);
    if (ticket.status !== 'Active') throw new Error(`Ticket #${ticketId} is ${ticket.status}; only active tickets can check in.`);
    if (ticket.holder !== signer) throw new Error(`Ticket #${ticketId} is held by ${ticket.holder ?? 'nobody'}, not ${signer}.`);
    const { challenge, meta } = parseChallengeInput(readArg(o.challenge));
    const warnings = checkChallengeMeta(ctx, meta, ticket.eventId);
    const intent = buildCheckInIntent({
      signer,
      eventId: ticket.eventId,
      ticketId,
      challenge,
      ttlSeconds: parseIntOption(o.ttl, '--ttl', 1, 600),
      nowSeconds: await chainNow(client),
      ...(meta ? { notAfter: meta.expiresAt } : {}),
    });
    const domain = bookingDomain(cfg.chain.id, t.booking);
    const message = bawSignMessageArg(domain, intent);
    const assemble = (sig: string, rec: string) =>
      `zylo checkin assemble ${ticketId} --challenge ${challenge} --signer ${signer} --nonce ${intent.nonce} --deadline ${intent.deadline} --signature ${sig} --recovery ${rec}`;

    if (o.prepareOnly) {
      return printJson({
        action: `Sign CHECK_IN for ticket #${ticketId} (event #${ticket.eventId}) — proves wallet control to the venue scanner; moves no funds`,
        warnings,
        typedData: toEip712Json(domain, intent),
        digest: checkInDigest(domain, intent),
        bawSignMessage: cfg.bawChainId
          ? {
              args: ['sign-message', 'preview', '--binanceChainId', cfg.bawChainId, '--signType', 'EIP712', '--message', message, '--json'],
              command: `baw sign-message preview --binanceChainId ${cfg.bawChainId} --signType EIP712 --message '${message}' --json`,
            }
          : null,
        next: [
          'Show the user the parsedMessage from the baw preview (CHECK_IN, contract, deadline) and get an explicit yes.',
          'baw sign-message execute --requestId <id> --json',
          `Then: ${assemble('<signature>', '<signatureRecovery>')}`,
        ],
      });
    }

    if (!cfg.bawChainId) throw new Error(`The Binance Agentic Wallet only supports BSC mainnet. On ${cfg.network} use --prepare-only and sign the typed data with another wallet.`);
    if (!process.stdin.isTTY) throw new Error('Signing needs an interactive terminal to confirm. Agents: use --prepare-only.');
    assertDevModeActive(await bawRead.settings());
    const e = await getEvent(client, t.booking, ticket.eventId);
    const preview = await previewSignTypedData(cfg.bawChainId, message);
    console.log(`\nSign:      CHECK_IN for ticket #${ticketId}, event #${e.eventId} "${clean(e.name, 96)}"`);
    console.log(`Contract:  ${t.booking} (Zylo Booking, chain ${cfg.chain.id})`);
    console.log(`Valid to:  ${fmtTime(Number(intent.deadline))}`);
    console.log('Effect:    proves to the venue scanner that you control this wallet; it cannot move funds and works once.');
    for (const w of warnings) console.log(`Warning:   ${w}`);
    console.log(`Wallet:    precheck ${preview.parsedMessage.preCheckCode}`);
    const risks = summarizeRisks(preview.risks);
    console.log(risks.length ? `Risks:\n  - ${risks.join('\n  - ')}` : 'Risks:     none reported');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await rl.question('\nType "yes" to sign with your Agentic Wallet: ')).trim().toLowerCase();
    rl.close();
    if (answer !== 'yes') return console.log('Cancelled. Nothing was signed.');
    const res = await executeSignMessage(preview, { userConfirmed: true });
    if (res.status !== 'COMPLETED' || !res.signature) {
      return console.log(
        `Signature not available yet (${res.status}${res.message ? `: ${res.message}` : ''}).\n` +
          `After approving in the Binance App: baw sign-message result --order-id ${res.orderId} --json\nthen: ${assemble('<signature>', '<signatureRecovery>')}`,
      );
    }
    const { signature } = await normalizeAndVerify(domain, intent, { signature: res.signature, signatureRecovery: res.signatureRecovery });
    await emitProof(ctx, { eventId: ticket.eventId, ticketId, challenge, intent, signature }, o);
  });

checkin
  .command('assemble <ticketId>')
  .description('Build the zylo-checkin: proof from a wallet signature (after `checkin sign --prepare-only` + baw)')
  .requiredOption('--challenge <code>', 'the same challenge that was signed')
  .requiredOption('--signer <address>', 'ticket holder that signed')
  .requiredOption('--nonce <n>', 'intent nonce (from the prepared typed data)')
  .requiredOption('--deadline <unix>', 'intent deadline (from the prepared typed data)')
  .requiredOption('--signature <hex>', 'signature from baw (with or without 0x)')
  .option('--recovery <hex>', 'signatureRecovery from baw, e.g. 01')
  .option('--no-qr', 'print the proof as text only')
  .option('--json', 'machine-readable output')
  .action(
    async (
      id: string,
      o: { challenge: string; signer: string; nonce: string; deadline: string; signature: string; recovery?: string; qr?: boolean; json?: boolean },
    ) => {
      const ctx = bookingContext();
      const ticketId = parseId(id, 'ticketId');
      const ticket = await getTicket(ctx.client, ctx.t.booking, ticketId);
      const { challenge } = parseChallengeInput(readArg(o.challenge));
      if (!/^\d{1,78}$/.test(o.nonce)) throw new Error('--nonce must be a decimal integer');
      const deadline = parseIntOption(o.deadline, '--deadline');
      const intent: ActionIntent = {
        signer: getAddress(o.signer),
        action: CHECK_IN_ACTION,
        scope: eventScope(ticket.eventId),
        payloadHash: checkInPayloadHash(ticketId, challenge),
        nonce: BigInt(o.nonce),
        deadline: BigInt(deadline),
      };
      const domain = bookingDomain(ctx.cfg.chain.id, ctx.t.booking);
      const { signature, flippedParity } = await normalizeAndVerify(domain, intent, { signature: o.signature, signatureRecovery: o.recovery ?? null });
      if (flippedParity && !o.json) console.log('Note: the recovery byte was the other parity; corrected.');
      await emitProof(ctx, { eventId: ticket.eventId, ticketId, challenge, intent, signature }, o);
    },
  );

writeOptions(
  checkin
    .command('present <ticketId>')
    .description('Fallback check-in: post the scanner challenge on-chain from your wallet (valid 10 minutes, costs gas)')
    .requiredOption('--challenge <code>', "the scanner's zylo-challenge:... code (or bare 0x challenge)"),
  'ticket holder (default: the signed-in Agentic Wallet)',
).action(async (id: string, o: { challenge: string; from?: string; prepareOnly?: boolean; json?: boolean }) => {
  const ctx = bookingContext();
  await runWrite(ctx, o, async () => {
    const ticket = await getTicket(ctx.client, ctx.t.booking, parseId(id, 'ticketId'));
    const { challenge, meta } = parseChallengeInput(readArg(o.challenge));
    const warnings = checkChallengeMeta(ctx, meta, ticket.eventId);
    return {
      call: preparePresentTicket(ctx.t, ticket.ticketId, challenge),
      details: [`Ticket #${ticket.ticketId}, event #${ticket.eventId}; challenge ${challenge}`, ...warnings],
      risks: ['Valid for 10 minutes; the venue scanner then redeems the ticket (once).', 'Costs gas; prefer `zylo checkin sign` when the wallet can sign EIP-712.'],
    };
  });
});

// ----------------------------------------------------------------------------------- scanner
const scanner = program.command('scanner').description('Venue side: issue challenges, verify proofs (read-only), redeem tickets');

scanner
  .command('challenge <eventId>')
  .description('Create a fresh zylo-challenge: code (+ terminal QR) for a holder to sign')
  .option('--ttl <seconds>', 'how long the holder has to sign', '300')
  .option('--no-qr', 'print the code as text only')
  .option('--json', 'machine-readable output')
  .action(async (id: string, o: { ttl: string; qr?: boolean; json?: boolean }) => {
    const { cfg, client, t } = bookingContext();
    const eventId = parseId(id, 'eventId');
    const e = await getEvent(client, t.booking, eventId);
    const { challenge, text } = newChallenge({
      chainId: cfg.chain.id,
      booking: t.booking,
      eventId,
      ttlSeconds: parseIntOption(o.ttl, '--ttl', 30, 3600),
      nowSeconds: await chainNow(client),
    });
    if (o.json) return printJson({ ...challenge, code: text });
    await printCode(`Challenge for event #${eventId} "${clean(e.name, 64)}" (expires ${fmtTime(challenge.expiresAt)})`, text, o.qr !== false);
    console.log(
      `Holder: show this to the Zylo app (linked phone), or: zylo checkin sign <ticketId> --challenge '${text}'\n` +
        `Then:   zylo scanner verify '<zylo-checkin:... or zylo-keycheckin:...>' --challenge ${challenge.challenge}`,
    );
  });

scanner
  .command('verify <proof>')
  .description('Read-only: verify a zylo-checkin: (wallet) or zylo-keycheckin: (linked phone) proof off-chain and against the contract')
  .option('--challenge <code>', 'the challenge you issued (strongly recommended)')
  .option('--scanner <address>', 'also check this scanner wallet may redeem it (role + simulated redeem)')
  .option('--json', 'machine-readable output')
  .action(async (proofArg: string, o: { challenge?: string; scanner?: string; json?: boolean }) => {
    const { client, t } = bookingContext();
    const decoded = decodeVenueProof(readArg(proofArg));
    const res = await verifyVenueProof(client, decoded, {
      booking: t.booking,
      target: t,
      ...(o.challenge ? { challenge: parseChallengeInput(readArg(o.challenge)).challenge } : {}),
      ...(o.scanner ? { scanner: getAddress(o.scanner) } : {}),
    });
    if (o.json) return printJson(res);
    const via = decoded.kind === 'key' ? `phone key ${decoded.proof.key}` : 'wallet signature';
    console.log(`Ticket #${res.ticketId} · event #${res.eventId} · holder ${res.holder} · ${via} · valid until ${fmtTime(res.deadline)}`);
    for (const c of res.checks) console.log(`  ${c.ok ? '✔' : '✖'} ${c.id.padEnd(17)} ${c.detail}`);
    if (!o.challenge) console.log('  ! challenge         not compared (pass --challenge to bind the proof to the code you issued)');
    console.log(res.ok ? '\nVALID — redeem with: zylo scanner redeem <proof>' : '\nNOT VALID — do not admit on this proof.');
    if (!res.ok) process.exitCode = 1;
  });

writeOptions(
  scanner
    .command('redeem <proof>')
    .description('Redeem a verified zylo-checkin: or zylo-keycheckin: proof from your scanner wallet (one-time)')
    .option('--challenge <code>', 'the challenge you issued'),
  'scanner wallet (default: the signed-in Agentic Wallet)',
).action(async (proofArg: string, o: { challenge?: string; from?: string; prepareOnly?: boolean; json?: boolean }) => {
  const ctx = bookingContext();
  const decoded = decodeVenueProof(readArg(proofArg));
  await runWrite(ctx, o, async (from: Address) => {
    const res = await verifyVenueProof(ctx.client, decoded, {
      booking: ctx.t.booking,
      target: ctx.t,
      scanner: from,
      ...(o.challenge ? { challenge: parseChallengeInput(readArg(o.challenge)).challenge } : {}),
    });
    const failed = res.checks.filter((c) => !c.ok);
    if (failed.length && !o.prepareOnly) {
      throw new Error(`Proof failed verification — nothing sent:\n  ${failed.map((c) => `${c.id}: ${c.detail}`).join('\n  ')}`);
    }
    return {
      call: prepareRedeemFromVenueProof(ctx.t, decoded),
      details: [
        `Ticket #${res.ticketId}, event #${res.eventId}, holder ${res.holder} (${decoded.kind === 'key' ? `linked phone key ${decoded.proof.key}` : 'wallet-signed'})`,
        `${res.checks.length - failed.length}/${res.checks.length} verification checks passed`,
      ],
      risks: ['Redemption is final: the ticket is marked used and cannot enter again.'],
      extra: { kind: res.kind, verification: res.checks },
    };
  });
});

writeOptions(
  scanner
    .command('redeem-presented <ticketId>')
    .description('Redeem a ticket whose holder ran `zylo checkin present` with your challenge')
    .requiredOption('--challenge <code>', 'the challenge you issued'),
  'scanner wallet (default: the signed-in Agentic Wallet)',
).action(async (id: string, o: { challenge: string; from?: string; prepareOnly?: boolean; json?: boolean }) => {
  const ctx = bookingContext();
  await runWrite(ctx, o, async () => {
    const ticket = await getTicket(ctx.client, ctx.t.booking, parseId(id, 'ticketId'));
    const { challenge } = parseChallengeInput(readArg(o.challenge));
    const live = ticket.presentation && ticket.presentation.challenge === challenge;
    return {
      call: prepareRedeemPresented(ctx.t, ticket.ticketId, challenge),
      details: [
        `Ticket #${ticket.ticketId}, event #${ticket.eventId}, holder ${ticket.holder ?? 'none'} (${ticket.status})`,
        live ? `Presented with your challenge, valid until ${fmtTime(ticket.presentation?.expiresAt)}` : 'No matching live presentation found',
      ],
      risks: ['Redemption is final: the ticket is marked used and cannot enter again.'],
    };
  });
});
