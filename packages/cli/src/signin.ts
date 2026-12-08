/**
 * Organizer-console sign-in: `zylo signin --nonce <code>` signs the EIP-712 SignIn with the
 * Agentic Wallet (baw sign-message) and prints the `zylo-signin:` text plus a terminal QR.
 * The same command assembles a text from a signature obtained elsewhere (--signature) and,
 * with --verify, checks a text like the console does (read-only).
 */
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { getAddress } from 'viem';
import {
  assertDevModeActive,
  bawRead,
  bawSignInArg,
  buildSignIn,
  DEFAULT_SIGNIN_TTL_SECONDS,
  executeSignMessage,
  MAX_SIGNIN_TTL_SECONDS,
  previewSignTypedData,
  signInDigest,
  signInEip712Json,
  signInFromWalletSignature,
  signInNonceFromCode,
  summarizeRisks,
  verifySignIn,
  type SignInMessage,
} from '@zylo/sdk';
import { bookingContext, fmtTime, net, parseIntOption, printJson, program, resolveAddress } from './context.ts';
import { printCode } from './qr.ts';

interface SignInFlags {
  nonce?: string;
  ttl: string;
  from?: string;
  issuedAt?: string;
  expiresAt?: string;
  signature?: string;
  recovery?: string;
  verify?: string;
  roles?: boolean;
  prepareOnly?: boolean;
  qr?: boolean;
  json?: boolean;
}

function readArg(value: string): string {
  if (value === '-') return readFileSync(0, 'utf8').trim();
  if (value.startsWith('@')) return readFileSync(value.slice(1), 'utf8').trim();
  return value.trim();
}

async function emit(chainId: number, msg: SignInMessage, raw: { signature: string; signatureRecovery?: string | null }, o: SignInFlags) {
  const { signIn, text, flippedParity } = await signInFromWalletSignature(chainId, msg, raw);
  if (o.json) return printJson({ signin: text, wallet: signIn.wallet, expiresAt: signIn.expiresAt });
  if (flippedParity) console.log('Note: the recovery byte was the other parity; corrected.');
  await printCode(`Console sign-in for ${signIn.wallet} (valid until ${fmtTime(signIn.expiresAt)}) — paste it into the console or scan the QR`, text, o.qr !== false);
}

program
  .command('signin')
  .description('Sign in to the Zylo organizer console: sign the console\'s one-time code (EIP-712 SignIn, moves no funds)')
  .option('--nonce <code>', "the console's one-time code (or its 0x nonce)")
  .option('--ttl <seconds>', `session length (60-${MAX_SIGNIN_TTL_SECONDS})`, String(DEFAULT_SIGNIN_TTL_SECONDS))
  .option('--from <address>', 'wallet to sign in as (default: the signed-in Agentic Wallet)')
  .option('--prepare-only', 'do not sign: print the typed data + exact `baw sign-message preview` arguments')
  .option('--issued-at <unix>', 'assemble: issuedAt of the prepared typed data')
  .option('--expires-at <unix>', 'assemble: expiresAt of the prepared typed data')
  .option('--signature <hex>', 'assemble: signature from baw (with or without 0x)')
  .option('--recovery <hex>', 'assemble: signatureRecovery from baw, e.g. 01')
  .option('--verify <text>', 'read-only: check a zylo-signin: text like the console does (@file or - for stdin)')
  .option('--roles', 'with --verify: also check organizer / scanner roles on-chain')
  .option('--no-qr', 'print the sign-in text only')
  .option('--json', 'machine-readable output')
  .action(async (o: SignInFlags) => {
    if (!o.nonce) throw new Error('Pass --nonce <code>: the one-time code the console shows.');
    const nonce = signInNonceFromCode(o.nonce);

    // ------------------------------------------------------------- verify (console side)
    if (o.verify) {
      const cfg = net();
      const ctx = o.roles ? bookingContext() : null;
      const res = await verifySignIn(readArg(o.verify), {
        expectedNonce: nonce,
        chainId: cfg.chain.id,
        ...(ctx ? { client: ctx.client, target: ctx.t } : {}),
      });
      if (o.json) return printJson(res);
      console.log(`Sign-in for ${res.wallet ?? 'unknown wallet'}${res.expiresAt ? ` · until ${fmtTime(res.expiresAt)}` : ''}`);
      for (const c of res.checks) console.log(`  ${c.ok ? '✔' : '✖'} ${c.id.padEnd(12)} ${c.detail}`);
      console.log(res.ok ? '\nVALID' : '\nNOT VALID — do not open a console session.');
      if (!res.ok) process.exitCode = 1;
      return;
    }

    const cfg = net();
    const wallet = await resolveAddress(o.from, cfg, '--from');

    // ------------------------------------------------------------- assemble
    if (o.signature) {
      if (!o.issuedAt || !o.expiresAt) throw new Error('Assembling needs --issued-at and --expires-at from the prepared typed data.');
      const msg: SignInMessage = {
        wallet: getAddress(wallet),
        nonce,
        issuedAt: parseIntOption(o.issuedAt, '--issued-at'),
        expiresAt: parseIntOption(o.expiresAt, '--expires-at'),
      };
      return emit(cfg.chain.id, msg, { signature: o.signature, signatureRecovery: o.recovery ?? null }, o);
    }

    // ------------------------------------------------------------- prepare / sign
    const msg = buildSignIn({ wallet, nonce, ttlSeconds: parseIntOption(o.ttl, '--ttl', 60, MAX_SIGNIN_TTL_SECONDS) });
    const message = bawSignInArg(cfg.chain.id, msg);
    const assemble = (sig: string, rec: string) =>
      `zylo signin --nonce ${o.nonce} --from ${msg.wallet} --issued-at ${msg.issuedAt} --expires-at ${msg.expiresAt} --signature ${sig} --recovery ${rec}`;

    if (o.prepareOnly) {
      return printJson({
        action: `Sign in to the Zylo organizer console as ${msg.wallet} until ${fmtTime(msg.expiresAt)} — proves wallet control to the console; moves no funds and grants no on-chain rights`,
        typedData: signInEip712Json(cfg.chain.id, msg),
        digest: signInDigest(cfg.chain.id, msg),
        bawSignMessage: cfg.bawChainId
          ? {
              args: ['sign-message', 'preview', '--binanceChainId', cfg.bawChainId, '--signType', 'EIP712', '--message', message, '--json'],
              command: `baw sign-message preview --binanceChainId ${cfg.bawChainId} --signType EIP712 --message '${message}' --json`,
            }
          : null,
        next: [
          'Show the user the parsedMessage from the baw preview (SignIn, domain "Zylo Console", wallet, expiry) and get an explicit yes.',
          'baw sign-message execute --requestId <id> --json',
          `Then: ${assemble('<signature>', '<signatureRecovery>')}`,
        ],
      });
    }

    if (!cfg.bawChainId) {
      throw new Error(`The Binance Agentic Wallet only supports BSC mainnet. On ${cfg.network} use --prepare-only and sign the typed data with another wallet (eth_signTypedData_v4).`);
    }
    if (!process.stdin.isTTY) throw new Error('Signing needs an interactive terminal to confirm. Agents: use --prepare-only.');
    assertDevModeActive(await bawRead.settings());
    const preview = await previewSignTypedData(cfg.bawChainId, message);
    console.log(`\nSign:      SignIn to the Zylo organizer console (domain "Zylo Console", chain ${cfg.chain.id})`);
    console.log(`Wallet:    ${msg.wallet}`);
    console.log(`Code:      ${o.nonce}`);
    console.log(`Valid to:  ${fmtTime(msg.expiresAt)}`);
    console.log('Effect:    lets that console show your organizer / scanner screens; it cannot move funds or act on-chain (every write still needs your wallet).');
    console.log('Check:     sign only a code that the console in front of you is showing right now.');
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
    await emit(cfg.chain.id, msg, { signature: res.signature, signatureRecovery: res.signatureRecovery ?? null }, o);
  });
