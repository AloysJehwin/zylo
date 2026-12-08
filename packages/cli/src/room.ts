/** Rooms (group bookings where everyone pays their own share): open, join, leave, dissolve, claim, show, list. */
import { getAddress, isAddress, type Address } from 'viem';
import {
  BNB_TOKEN,
  canDissolve,
  formatAmount,
  formatPayment,
  getEvent,
  getRoom,
  resolveTokenInfo,
  listRooms,
  parseRoomLink,
  prepareClaimRoomRefund,
  prepareDissolveRoom,
  prepareJoinRoom,
  prepareLeaveRoom,
  prepareOpenRoom,
  roomActions,
  roomCountdown,
  roomIdFromEvents,
  roomInviteText,
  roomRisks,
  roomsAddressOf,
  validateRoomOpen,
  type Room,
  type TokenInfo,
} from '@zylo/sdk';
import { approveSteps, choosePayment } from './booking.ts';
import { bookingContext, clean, fmtTime, parseId, parseIntOption, printJson, program, resolveAddress, table, type BookingContext } from './context.ts';
import { parseTime } from './organizer.ts';
import { printCode } from './qr.ts';
import { runWrite, writeOptions } from './write.ts';

/** bookingContext() with the rooms address resolved (deployment file, else ZyloBooking.ROOMS()). */
async function roomsContext(): Promise<BookingContext & { rooms: Address }> {
  const ctx = bookingContext();
  const rooms = ctx.t.rooms ?? (await roomsAddressOf(ctx.client, ctx.t.booking));
  if (!rooms) throw new Error(`Rooms are not enabled on ${ctx.cfg.network}: ZyloBooking ${ctx.t.booking} has no ZyloRooms contract (v0.3).`);
  ctx.t = { ...ctx.t, rooms };
  return { ...ctx, rooms };
}

function roomJson(r: Room, extra: Record<string, unknown> = {}) {
  return { ...r, countdown: roomCountdown(r, r.now).text, ...extra };
}

/** The coin each member paid with (one read per distinct coin). */
async function memberCoins(ctx: BookingContext, r: Room): Promise<Map<string, TokenInfo>> {
  const out = new Map<string, TokenInfo>();
  const coins = [...new Set(r.members.filter((m) => m.state !== 'Invited' && m.state !== 'None').map((m) => m.token))];
  await Promise.all(coins.map(async (c) => out.set(c, await resolveTokenInfo(ctx.client, ctx.t.booking, c))));
  return out;
}

function memberLine(r: Room, m: Room['members'][number], coins: Map<string, TokenInfo>): string {
  const role = m.isHost ? 'host' : 'friend';
  const state = m.state === 'Joined' ? (r.status === 'Filled' ? 'ticket issued' : 'paid') : m.state === 'Invited' ? 'has not joined yet' : m.state.toLowerCase();
  const coin = m.state === 'Joined' || m.state === 'Refunded' ? coins.get(m.token) : undefined;
  return `${m.address}  ${role.padEnd(6)} ${state}${coin && r.pricePerSeat > 0n ? ` (${coin.symbol})` : ''}`;
}

// ------------------------------------------------------------------------------------- room
const room = program.command('room').description('Rooms: book together, each friend pays their own share; all tickets are issued when the room fills');

writeOptions(
  room
    .command('open <eventId>')
    .description('Open a room (2-6 seats) for an event and pay your own share; friends join with their own Agent ID wallets')
    .requiredOption('--with <addresses>', 'comma-separated wallet addresses of the friends to invite (1-5)')
    .option('--expires <time>', 'when an unfilled room can be dissolved: +2h, unix seconds or ISO (default and max: 24 h, never after sales close)')
    .option('--channel <label>', 'booking channel label', 'cli')
    .option('--pay-with <coin>', 'coin that pays your share, symbol or address (required for US-dollar events: USDT, USDC, ...)'),
  'host wallet (default: the signed-in Agentic Wallet)',
).action(async (id: string, o: { with: string; expires?: string; channel: string; payWith?: string; from?: string; prepareOnly?: boolean; json?: boolean }) => {
  const ctx = await roomsContext();
  await runWrite(ctx, o, async (from) => {
    const e = await getEvent(ctx.client, ctx.t.booking, parseId(id, 'eventId'));
    const { coin } = await choosePayment(ctx.client, ctx.t.booking, e, o.payWith, `zylo room open ${e.eventId}`);
    const token = e.anyUsd ? coin : undefined;
    const friendsRaw = o.with.split(',').map((s) => s.trim()).filter(Boolean);
    const expiresAt = o.expires ? parseTime(o.expires, e.now) : undefined;
    const problems = validateRoomOpen({ host: from, friends: friendsRaw, nowSeconds: e.now, salesEnd: e.salesEnd, paymentToken: e.paymentToken, ...(expiresAt ? { expiresAt } : {}) });
    if (problems.length) throw new Error(`Cannot open this room — nothing sent:\n  - ${problems.join('\n  - ')}`);
    const friends = friendsRaw.filter((f) => isAddress(f, { strict: false })).map((f) => getAddress(f));
    const size = friends.length + 1;
    const effectiveExpiry = expiresAt ?? Math.min(e.now + 24 * 3600, e.salesEnd);
    const before = await approveSteps(ctx.client, ctx.t, {
      wallet: from,
      coin,
      spender: ctx.rooms,
      amount: e.price,
      purpose: `for your share of a room for "${clean(e.name, 96)}" (event #${e.eventId})`,
    });
    return {
      call: prepareOpenRoom(ctx.t, { event: e, friends, channel: o.channel, ...(expiresAt ? { expiresAt } : {}), ...(token ? { token } : {}) }),
      kind: 'open-room',
      before,
      details: [
        `Event #${e.eventId} "${clean(e.name, 96)}" · ${e.available} of ${e.capacity} seats available · cap ${e.perWalletCap} per wallet`,
        `Room of ${size}: you (host) + ${friends.join(', ')}`,
        `Each pays ${e.price === 0n ? 'nothing (free event)' : e.anyUsd ? `${formatAmount(e.price, e.token)} in any accepted stablecoin; you pay ${formatPayment(e.price, coin)}` : formatAmount(e.price, coin)}; the room holds ${size} seats until ${fmtTime(effectiveExpiry)}`,
        ...(before.length ? [`Two steps: 1) approve exactly ${formatAmount(e.price, coin)} to ZyloRooms, 2) open the room`] : []),
      ],
      risks: roomRisks(e, { role: 'host', size, expiresAt: effectiveExpiry, token: coin }),
      token: [coin, e.token],
      extra: { eventId: e.eventId, friends, size, expiresAt: effectiveExpiry, payWith: coin },
      after: async (rc) => {
        const roomId = roomIdFromEvents(rc.events);
        if (roomId === null) return [];
        const r = await getRoom(ctx.client, ctx.rooms, roomId);
        return [`Room #${roomId} · ${r.link}`, `Invite: ${roomInviteText(r, e.name, e.token)}`, `Status: zylo room show ${roomId}`];
      },
    };
  });
});

writeOptions(
  room
    .command('join <room>')
    .description('Join a room you were invited to and pay your own share (room id or zylo://room/<id>)')
    .option('--pay-with <coin>', 'coin that pays your share, symbol or address (required for US-dollar rooms: USDT, USDC, ...)'),
  'your wallet (default: the signed-in Agentic Wallet)',
).action(async (ref: string, o: { payWith?: string; from?: string; prepareOnly?: boolean; json?: boolean }) => {
  const ctx = await roomsContext();
  await runWrite(ctx, o, async (from) => {
    const r = await getRoom(ctx.client, ctx.rooms, parseRoomLink(ref));
    const e = await getEvent(ctx.client, ctx.t.booking, r.eventId);
    const { coin } = await choosePayment(ctx.client, ctx.t.booking, e, o.payWith, `zylo room join ${r.roomId}`);
    const me = r.members.find((m) => m.address === from);
    const warnings: string[] = [];
    if (r.status !== 'Open') warnings.push(`the room is ${r.status.toLowerCase()}`);
    else if (r.expired) warnings.push('the room has expired: it can no longer be joined (ask the host to open a new one)');
    if (!me) warnings.push(`${from} is not invited to this room`);
    else if (me.state !== 'Invited') warnings.push(`you are already ${me.state.toLowerCase()} in this room`);
    if (warnings.length && !o.prepareOnly) throw new Error(`Cannot join room #${r.roomId} — nothing sent:\n  - ${warnings.join('\n  - ')}`);
    const fills = r.joined + 1 === r.size;
    const before = await approveSteps(ctx.client, ctx.t, {
      wallet: from,
      coin,
      spender: ctx.rooms,
      amount: r.pricePerSeat,
      purpose: `for your share of room #${r.roomId} (event #${e.eventId})`,
    });
    return {
      call: prepareJoinRoom(ctx.t, { ...r, eventName: e.name }, r.anyUsd ? coin : undefined),
      kind: 'join-room',
      before,
      details: [
        `Room #${r.roomId} for event #${e.eventId} "${clean(e.name, 96)}" · host ${r.host}`,
        `Your share: ${r.pricePerSeat === 0n ? 'free' : formatPayment(r.pricePerSeat, coin)}`,
        `${r.joined}/${r.size} paid · ${roomCountdown(r, r.now).text}${fills ? ' · your join FILLS the room and issues every ticket' : ''}`,
        ...(before.length ? [`Two steps: 1) approve exactly ${formatAmount(r.pricePerSeat, coin)} to ZyloRooms, 2) join`] : []),
        ...warnings.map((w) => `Warning: ${w}`),
      ],
      risks: roomRisks(e, { role: 'friend', size: r.size, expiresAt: r.expiresAt, token: coin }),
      token: [coin, e.token],
      after: async () => {
        const after = await getRoom(ctx.client, ctx.rooms, r.roomId);
        return after.status === 'Filled'
          ? [`Room filled: tickets #${after.firstTicketId}-#${(after.firstTicketId ?? 0n) + BigInt(after.size) - 1n} issued. See: zylo tickets`]
          : [`Waiting for: ${after.waitingFor.join(', ')} (${roomCountdown(after, after.now).text})`];
      },
    };
  });
});

writeOptions(
  room.command('leave <room>').description('Leave a room before it fills; your share comes back at once (friends only, not the host)'),
  'your wallet (default: the signed-in Agentic Wallet)',
).action(async (ref: string, o: { from?: string; prepareOnly?: boolean; json?: boolean }) => {
  const ctx = await roomsContext();
  await runWrite(ctx, o, async (from) => {
    const r = await getRoom(ctx.client, ctx.rooms, parseRoomLink(ref));
    const me = r.members.find((m) => m.address === from);
    const coin = me ? await resolveTokenInfo(ctx.client, ctx.t.booking, me.token) : BNB_TOKEN;
    const refund = r.pricePerSeat === 0n ? 'nothing to refund (free event)' : formatPayment(r.pricePerSeat, coin);
    return {
      call: prepareLeaveRoom(ctx.t, r.roomId, { refund }),
      details: [
        `Room #${r.roomId} (${r.status}, ${r.joined}/${r.size} paid, ${roomCountdown(r, r.now).text})`,
        me ? `You are ${me.isHost ? 'the host (hosts cannot leave: use `zylo room dissolve`)' : me.state.toLowerCase()}` : `${from} is not in this room`,
      ],
      risks: [
        `Refund: ${refund}, sent back in the same transaction; your pending seat stops counting against your cap.`,
        'You stay invited: you may rejoin while the room is open. The room cannot fill until you do (or the host dissolves it).',
      ],
      token: coin,
    };
  });
});

writeOptions(
  room.command('dissolve <room>').description('Dissolve an open room (host any time; anyone once expired, paused, canceled or sales closed); everyone who paid claims a refund'),
  'your wallet (default: the signed-in Agentic Wallet)',
).action(async (ref: string, o: { from?: string; prepareOnly?: boolean; json?: boolean }) => {
  const ctx = await roomsContext();
  await runWrite(ctx, o, async (from) => {
    const r = await getRoom(ctx.client, ctx.rooms, parseRoomLink(ref));
    const allowed = r.status === 'Open' ? await canDissolve(ctx.client, ctx.rooms, r.roomId, from) : false;
    return {
      call: prepareDissolveRoom(ctx.t, r.roomId),
      details: [
        `Room #${r.roomId} (${r.status}, ${r.joined}/${r.size} paid, ${roomCountdown(r, r.now).text})`,
        allowed ? `${from} may dissolve it now` : `${from} may NOT dissolve it now (only the host while it is open; anyone once it expired or the event stopped selling)`,
      ],
      risks: [
        'Dissolving cannot be undone: nobody in the room gets a ticket and the held seats go back to the event.',
        'Everyone who paid then claims their full share with `zylo room claim` (it is not sent automatically).',
      ],
    };
  });
});

writeOptions(
  room.command('claim <room>').description('Claim your full refund from a dissolved room'),
  'your wallet (default: the signed-in Agentic Wallet)',
).action(async (ref: string, o: { from?: string; prepareOnly?: boolean; json?: boolean }) => {
  const ctx = await roomsContext();
  await runWrite(ctx, o, async (from) => {
    const r = await getRoom(ctx.client, ctx.rooms, parseRoomLink(ref));
    const me = r.members.find((m) => m.address === from);
    const coin = me ? await resolveTokenInfo(ctx.client, ctx.t.booking, me.token) : BNB_TOKEN;
    const amount = formatPayment(r.pricePerSeat, coin);
    return {
      call: prepareClaimRoomRefund(ctx.t, r.roomId, { amount }),
      details: [`Room #${r.roomId} (${r.status}) · you: ${me ? me.state.toLowerCase() : 'not a member'} · refund ${amount}`],
      risks: [`Sends your full share back to your wallet in ${coin.symbol}, the coin you paid with; each member claims once.`],
      token: coin,
    };
  });
});

room
  .command('show <room>')
  .description('Read-only: a room, its members, who still has to join, countdown and what you can do')
  .option('--address <address>', 'show the actions available to this wallet')
  .option('--qr', 'also print the zylo://room link as a terminal QR')
  .option('--json', 'machine-readable output')
  .action(async (ref: string, o: { address?: string; qr?: boolean; json?: boolean }) => {
    const ctx = await roomsContext();
    const r = await getRoom(ctx.client, ctx.rooms, parseRoomLink(ref));
    const e = await getEvent(ctx.client, ctx.t.booking, r.eventId, { now: r.now });
    const wallet = o.address ? getAddress(o.address) : null;
    const actions = wallet ? roomActions(r, wallet, r.status === 'Open' ? await canDissolve(ctx.client, ctx.rooms, r.roomId, wallet) : false) : null;
    const coins = await memberCoins(ctx, r);
    if (o.json) {
      return printJson(
        roomJson(r, {
          eventName: clean(e.name, 96),
          price: r.pricePerSeat === 0n ? 'free' : formatAmount(r.pricePerSeat, e.token),
          memberCoins: Object.fromEntries(r.members.map((m) => [m.address, coins.get(m.token)?.symbol ?? null])),
          ...(actions ? { wallet, actions } : {}),
        }),
      );
    }
    console.log(`Room #${r.roomId}  ${r.status.toUpperCase()}  ·  event #${e.eventId} "${clean(e.name, 96)}"`);
    console.log(`  Seats         ${r.joined}/${r.size} paid · ${r.pricePerSeat === 0n ? 'free' : `${formatAmount(r.pricePerSeat, e.token)} each${r.anyUsd ? ' (any accepted USD stablecoin: --pay-with)' : ''}`}`);
    console.log(`  Expires       ${fmtTime(r.expiresAt)} (${roomCountdown(r, r.now).text})`);
    if (r.firstTicketId) console.log(`  Tickets       #${r.firstTicketId}-#${r.firstTicketId + BigInt(r.size) - 1n}`);
    console.log('  Members');
    for (const m of r.members) console.log(`    ${memberLine(r, m, coins)}`);
    if (r.status === 'Open') console.log(`  Waiting for   ${r.waitingFor.length ? r.waitingFor.join(', ') : 'nobody'}`);
    if (r.expired) console.log('  !             expired: anyone may dissolve it; then everyone who paid claims a refund');
    if (actions) console.log(`  You can       ${actions.length ? actions.join(', ') : 'nothing right now'}`);
    if (o.qr) await printCode('Room link', r.link, true);
    else console.log(`  Link          ${r.link}`);
  });

room
  .command('list')
  .description("Read-only: a wallet's rooms (hosted or invited), newest first")
  .option('--address <address>', 'wallet (default: the signed-in Agentic Wallet)')
  .option('--open', 'only rooms that are still open')
  .option('--limit <n>', 'max rooms', '50')
  .option('--json', 'machine-readable output')
  .action(async (o: { address?: string; open?: boolean; limit: string; json?: boolean }) => {
    const ctx = await roomsContext();
    const who = await resolveAddress(o.address, ctx.cfg);
    const rooms = await listRooms(ctx.client, ctx.rooms, who, { onlyOpen: !!o.open, limit: parseIntOption(o.limit, '--limit', 1, 200) });
    if (o.json) return printJson({ wallet: who, rooms: rooms.map((r) => roomJson(r)) });
    if (!rooms.length) return console.log(`No ${o.open ? 'open ' : ''}rooms for ${who}.`);
    const rows = [['ROOM', 'EVENT', 'ROLE', 'YOU', 'PAID', 'STATUS', 'EXPIRES']];
    for (const r of rooms) {
      const me = r.members.find((m) => m.address === who);
      rows.push([String(r.roomId), `#${r.eventId}`, me?.isHost ? 'host' : 'friend', me?.state ?? '-', `${r.joined}/${r.size}`, r.status === 'Open' ? roomCountdown(r, r.now).text : r.status, fmtTime(r.expiresAt)]);
    }
    console.log(table(rows));
    console.log('\nDetails: zylo room show <room> --address <wallet>');
  });
