/**
 * `zylo ask`: the booking agent in the terminal. A request in plain words → the event it means →
 * every check the contract will enforce for this wallet → the exact `zylo book` command.
 * Reads only. `--book` continues into the normal `zylo book` flow (pre-flight, baw preview, the
 * user types "yes"); there is no other way to send, and no auto-yes.
 */
import { getAddress, type Address } from 'viem';
import { AGENT_CHANNEL, sanitizeText, type AgentCheckStatus } from '@zylo/sdk';
import { askAgent, askJson, totalText, type AskResult } from './agentPlan.ts';
import { printTickets, runBook } from './booking.ts';
import { bookingContext, clean, fmtTime, printJson, program, resolveAddress, table } from './context.ts';

const ICON: Record<AgentCheckStatus, string> = { ok: '✔', warn: '!', fail: '✖', unknown: '–' };

export const ASK_EXAMPLES = [
  'zylo ask "book 2 tickets for the community call with bnb" --from <wallet>',
  'zylo ask "free events this weekend"',
  "zylo ask 'cheapest event under $5'",
  'zylo ask "book #4 pay with usdt" --from <wallet>',
  'zylo ask "my tickets" --from <wallet>',
  'zylo ask "book the community call as soon as sales open" --from <wallet>',
];

interface AskFlags {
  from?: string;
  book?: boolean;
  json?: boolean;
}

program
  .command('ask <request...>')
  .description('Booking agent: a request in plain words → the event, every check for your wallet, the exact `zylo book` command (reads only)')
  .option('--from <address>', 'your wallet: adds the Agent ID, limit and balance checks (default: the signed-in Agentic Wallet, if any)')
  .option('--book', 'if the plan is ready, continue into `zylo book` (pre-flight → baw preview → you type "yes")')
  .option('--json', 'machine-readable output: {intent, match, plan, command, ...} for assistants')
  .addHelpText('after', `\nExamples:\n${ASK_EXAMPLES.map((x) => `  ${x}`).join('\n')}\n\nUse single quotes when the request contains a $ amount. Bookings it plans use channel "${AGENT_CHANNEL}".`)
  .action(async (words: string[], o: AskFlags) => {
    const text = words.join(' ').trim();
    if (!text) throw new Error('Say what you want, e.g. zylo ask "book 2 tickets for the community call"');
    if (o.book && o.json) throw new Error('--book is interactive (your wallet previews the booking and you type "yes"); it does not combine with --json.');
    const ctx = bookingContext();
    // --book needs a real wallet (errors surface); otherwise a missing baw just leaves checks open
    const wallet = o.from
      ? getAddress(o.from)
      : async (): Promise<Address | null> => (o.book ? resolveAddress(undefined, ctx.cfg, '--from') : resolveAddress(undefined, ctx.cfg, '--from').catch(() => null));
    const r = await askAgent(ctx, text, { wallet });
    if (o.json) return printJson(askJson(r, 'cli'));
    printAsk(r);
    if (!o.book) return;

    const kind = r.intent.kind;
    if ((kind !== 'book' && kind !== 'watch') || !r.plan || !r.book || !r.coin || !r.event) {
      console.log('\nNothing to book from this request. Nothing was sent.');
      process.exitCode = 1;
      return;
    }
    if (r.plan.verdict !== 'ready') {
      console.log(`\nNot booking: ${clean(r.plan.reason ?? r.plan.verdict, 300).replace(/\.$/, '')}. Nothing was sent.`);
      process.exitCode = 1;
      return;
    }
    console.log(`\nContinuing with: ${r.command}`);
    await runBook(String(r.book.eventId), {
      qty: String(r.book.quantity),
      channel: r.book.channel,
      // the address, not the symbol: unambiguous even if two coins share a symbol
      ...(r.book.payWith ? { payWith: r.coin.token.address } : {}),
      maxTotal: r.book.maxTotal,
      ...(r.book.from ? { from: r.book.from } : {}),
    });
  });

function line(key: string, value: string) {
  console.log(`  ${key.padEnd(13)} ${value}`);
}

function printAsk(r: AskResult) {
  console.log(`Understood: ${clean(r.understood, 300)}`);
  const kind = r.intent.kind;

  if (kind === 'help') {
    console.log('\nAsk for what you want in plain words. Zylo finds the event, checks it against everything the');
    console.log('contract enforces for your wallet, and prints the exact `zylo book` command. Nothing is sent');
    console.log('until your own wallet previews it and you type "yes".\n');
    for (const x of ASK_EXAMPLES) console.log(`  ${x}`);
    return;
  }

  if (kind === 'tickets') {
    if (!r.wallet) {
      console.log('\nWhose tickets? Pass --from <wallet> (or sign in to baw).');
      process.exitCode = 1;
      return;
    }
    console.log('');
    printTickets(r.wallet, r.tickets ?? []);
    return;
  }

  const m = r.match;
  if (!m) return;
  for (const x of m.reasons) line('Why', clean(x, 300));
  for (const x of m.relaxed) line('Relaxed', clean(x, 300));

  if (kind === 'find' || !m.picked) {
    if (!m.candidates.length) {
      console.log(`\nNo events matched on ${r.network}. See everything: zylo events --open`);
      return;
    }
    if (kind !== 'find') console.log('\nWhich one? More than one event fits:');
    const rows = [['ID', 'NAME', 'PRICE', 'SEATS', 'STATE', 'STARTS']];
    for (const e of m.candidates) rows.push([String(e.eventId), clean(e.name, 40), e.priceFormatted, `${e.available}/${e.capacity} left`, e.saleState, fmtTime(e.startsAt)]);
    console.log(`\n${table(rows)}`);
    console.log(`\n${m.candidates.length} match(es) on ${r.network} · plan one: zylo ask "book #<id>" · details: zylo event <id>`);
    return;
  }

  const e = m.picked;
  console.log(`\nEvent #${e.eventId}  ${clean(e.name, 96)}`);
  line('When', `${fmtTime(e.startsAt)}${e.venue ? ` · ${clean(e.venue, 60)}` : ''}`);
  line('Price', `${e.price === 0n ? 'free (gas only)' : `${e.priceFormatted} per ticket`}${r.coin ? ` · pay with ${r.coin.token.symbol}` : ''}`);
  line('Wallet', r.wallet ?? 'none given (pass --from <wallet>)');
  const plan = r.plan;
  if (!plan) return;
  for (const c of plan.checks) console.log(`  ${ICON[c.status]} ${clean(c.label, 24).padEnd(11)} ${clean(c.detail, 300)}`);
  for (const a of plan.adjustments) line('Adjusted', clean(a, 300));
  for (const n of r.notes) line('Note', clean(n, 300));
  const verdict =
    plan.verdict === 'ready'
      ? `ready · ${plan.quantity} ticket(s) · ${totalText(r)}`
      : `${plan.verdict} — ${sanitizeText(plan.reason ?? 'see the checks above', 300)}`;
  line('Verdict', verdict);
  if (r.command) line('Command', r.command);

  if (plan.verdict === 'ready') {
    console.log(
      r.wallet
        ? '\nNothing was sent. Run the command (or add --book) to preview it in your wallet; it is sent only after you type "yes".'
        : '\nNothing was sent. Add --from <wallet> to check Agent ID, limit and balance before booking.',
    );
  } else if (plan.verdict === 'watch') {
    console.log('\nNothing was sent. Not possible yet: ask again later. The Zylo app\'s Agent tab can keep checking while it is open.');
  } else {
    console.log('\nNothing was sent. This wallet cannot book this event now.');
  }
}
