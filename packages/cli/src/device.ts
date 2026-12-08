/** Phone check-in key: `zylo device link|revoke|status`. The phone generates the key; the wallet registers it. */
import { getAddress } from 'viem';
import {
  checkInKeyRisks,
  defaultCheckInKeyExpiry,
  getCheckInKey,
  isPhoneLinked,
  MAX_CHECK_IN_KEY_TTL_SECONDS,
  prepareRevokeCheckInKey,
  prepareSetCheckInKey,
  validateCheckInKey,
} from '@zylo/sdk';
import { bookingContext, fmtRelative, fmtTime, parseIntOption, printJson, program, resolveAddress } from './context.ts';
import { parseTime } from './organizer.ts';
import { runWrite, writeOptions } from './write.ts';

const device = program
  .command('device')
  .description('Link your phone (Zylo app) so it can check in your tickets at the door on its own; unlink it any time');

writeOptions(
  device
    .command('link <phoneKey>')
    .description('Register the phone\'s check-in key address shown by the Zylo app ("Approve this phone")')
    .option('--days <n>', 'how long the link lasts (1-90)', '30')
    .option('--expires <time>', 'explicit expiry instead of --days: +30d, unix seconds or ISO (max 90 days)'),
  'your wallet (default: the signed-in Agentic Wallet)',
).action(async (keyArg: string, o: { days: string; expires?: string; from?: string; prepareOnly?: boolean; json?: boolean }) => {
  const ctx = bookingContext();
  await runWrite(ctx, o, async (from) => {
    const status = await getCheckInKey(ctx.client, ctx.t.booking, from);
    const expiresAt = o.expires ? parseTime(o.expires, status.now) : defaultCheckInKeyExpiry(status.now, parseIntOption(o.days, '--days', 1, MAX_CHECK_IN_KEY_TTL_SECONDS / 86_400));
    const problems = validateCheckInKey({ wallet: from, key: keyArg, expiresAt, nowSeconds: status.now });
    if (problems.length) throw new Error(`Cannot link this phone — nothing sent:\n  - ${problems.join('\n  - ')}`);
    const key = getAddress(keyArg);
    return {
      call: prepareSetCheckInKey(ctx.t, key, expiresAt),
      details: [
        `Wallet ${from} → phone key ${key}, valid until ${fmtTime(expiresAt)} (${fmtRelative(expiresAt, status.now)})`,
        status.key
          ? `Replaces the current phone key ${status.key}${status.active ? ` (valid until ${fmtTime(status.expiresAt)})` : ' (expired)'}`
          : 'No phone is linked yet',
      ],
      risks: checkInKeyRisks(expiresAt),
      extra: { wallet: from, key, expiresAt, previousKey: status.key },
      after: async () => {
        const now = await getCheckInKey(ctx.client, ctx.t.booking, from);
        return [isPhoneLinked(now, key) ? 'Phone linked: the Zylo app will notice within a few seconds and can now check in your tickets.' : 'The chain does not show this key yet: run `zylo device status`.'];
      },
    };
  });
});

writeOptions(
  device.command('revoke').description('Unlink the phone: its key can no longer check in your tickets (do this at once for a lost phone)'),
  'your wallet (default: the signed-in Agentic Wallet)',
).action(async (o: { from?: string; prepareOnly?: boolean; json?: boolean }) => {
  const ctx = bookingContext();
  await runWrite(ctx, o, async (from) => {
    const status = await getCheckInKey(ctx.client, ctx.t.booking, from);
    if (!status.key && !o.prepareOnly) throw new Error(`No phone is linked to ${from} — nothing to unlink, nothing sent.`);
    return {
      call: prepareRevokeCheckInKey(ctx.t),
      details: [status.key ? `Unlinks phone key ${status.key} from ${from}` : `${from} has no phone key registered`],
      risks: ['Door check-in then needs the wallet itself (zylo checkin sign) or a newly linked phone.'],
    };
  });
});

device
  .command('status')
  .description('Read-only: the phone key registered for a wallet and whether it is still valid')
  .option('--address <address>', 'wallet (default: the signed-in Agentic Wallet)')
  .option('--key <phoneKey>', "also check that this phone's key is the linked one")
  .option('--json', 'machine-readable output')
  .action(async (o: { address?: string; key?: string; json?: boolean }) => {
    const { client, t, cfg } = bookingContext();
    const wallet = await resolveAddress(o.address, cfg);
    const status = await getCheckInKey(client, t.booking, wallet);
    const linked = o.key ? isPhoneLinked(status, getAddress(o.key)) : undefined;
    if (o.json) return printJson({ ...status, ...(o.key ? { phoneKey: getAddress(o.key), linked } : {}) });
    if (!status.key) console.log(`${wallet}: no phone linked. Link one with: zylo device link <phone key from the Zylo app>`);
    else {
      console.log(`${wallet}: phone key ${status.key}`);
      console.log(`  ${status.active ? 'valid' : 'EXPIRED'} until ${fmtTime(status.expiresAt)} (${fmtRelative(status.expiresAt ?? 0, status.now)})`);
    }
    if (o.key) console.log(linked ? `  ✔ ${getAddress(o.key)} is the linked phone` : `  ✖ ${getAddress(o.key)} is NOT the linked (unexpired) phone`);
  });
