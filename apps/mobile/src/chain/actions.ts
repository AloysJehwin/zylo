/**
 * Every write the guest can make, as a prepared (unsigned) call plus what to show around it:
 * facts, plain-language terms, a prompt for the user's own assistant, the `zylo` CLI command,
 * and a watcher that recognises the result on chain. Nothing here signs or sends.
 */
import { getAddress, type Address } from 'viem';
import {
  prepareBook,
  prepareClaimRefund,
  prepareClaimRoomRefund,
  prepareDeclineOffer,
  prepareDissolveRoom,
  prepareJoinRoom,
  prepareJoinWaitlist,
  prepareLeaveRoom,
  prepareOpenRoom,
  preparePresentTicket,
  prepareReturn,
  prepareRevokeCheckInKey,
  prepareSetCheckInKey,
  type PreparedCall,
} from '@zylo/sdk/browser';
import { APP_CHANNEL, deployment, network, zyloNetworkFlag } from '../config/network';
import { formatBnb, formatDateTime, formatSpan, percent, plural, shellQuote, shortAddress } from '../lib/format';
import { requireTarget } from './client';
import { cancelLine, isSettled, refundLine } from './policy';
import {
  checkInKeyOf,
  loadRoom,
  loadTickets,
  loadWaitlist,
  memberStateOf,
  openRoomOf,
  ticketIdsOf,
  type EventView,
  type RoomView,
} from './reads';

export interface DoneResult {
  title: string;
  detail?: string;
  ticketIds?: bigint[];
  roomId?: bigint;
}

export interface Fact {
  label: string;
  value: string;
}

export interface ActionSpec {
  kind:
    | 'book'
    | 'claim-offer'
    | 'join-waitlist'
    | 'decline-offer'
    | 'return'
    | 'refund'
    | 'present'
    | 'link-phone'
    | 'unlink-phone'
    | 'open-room'
    | 'join-room'
    | 'leave-room'
    | 'dissolve-room'
    | 'room-refund';
  title: string;
  call: PreparedCall;
  /** the wallet that must send it */
  from: Address;
  facts: Fact[];
  terms: string[];
  prompt: string;
  cli: string | null;
  waitingText: string;
  /** Called once before showing the handoff; returns the poll that detects completion. */
  watch(): Promise<() => Promise<DoneResult | null>>;
}

const flag = () => zyloNetworkFlag();

/** Lines appended to every assistant prompt: the exact raw call, for any wallet-capable assistant. */
function rawCallLines(call: PreparedCall, from: Address): string {
  return [
    '',
    `Exact call (${network.label}, chain ${call.chainId}):`,
    `  from  ${getAddress(from)}`,
    `  to    ${call.to}`,
    `  value ${call.value.toString()} wei${call.value > 0n ? ` (${formatBnb(call.value)})` : ''}`,
    `  data  ${call.data}`,
    'Preview it with the Binance Agentic Wallet skill (baw contract-call preview), show me the simulation and risks, and execute only after I say yes. Never send more than the value above.',
  ].join('\n');
}

function prompt(intro: string, call: PreparedCall, from: Address): string {
  return `${intro}\n${rawCallLines(call, from)}`;
}

function ticketsWord(q: number) {
  return q === 1 ? 'ticket' : 'tickets';
}

// ------------------------------------------------------------------ booking

export function bookAction(e: EventView, wallet: Address, quantity: number, viaOffer = false): ActionSpec {
  const t = requireTarget();
  const q = viaOffer ? 1 : quantity;
  const call = prepareBook(t, { event: e, quantity: q, channel: APP_CHANNEL });
  const total = e.price * BigInt(q);
  const free = total === 0n;
  const terms = [
    free
      ? 'Free event: you pay only the network fee (gas).'
      : isSettled(e)
        ? `You pay exactly ${formatBnb(total)}. The organizer can collect it right away.`
        : `You pay exactly ${formatBnb(total)}. The contract holds it in escrow; the organizer can only collect it from ${formatDateTime(e.settlesAt)}.`,
    `Tickets stay in this wallet: they can’t be transferred, sold or given away.`,
    e.now > e.returnsCloseAt
      ? 'Returns are already closed: this booking is final unless the organizer cancels.'
      : free
        ? `You can give the ticket back until ${formatDateTime(e.returnsCloseAt)} so the seat goes to the waitlist.`
        : e.returnFeeBps === 0
          ? `Full refund if you return it until ${formatDateTime(e.returnsCloseAt)}.`
          : `Return until ${formatDateTime(e.returnsCloseAt)} for ${formatBnb(e.refundOnReturn)} per ticket (${percent(e.returnFeeBps)} return fee).`,
    cancelLine(e),
    `Limit ${e.perWalletCap} per Agent ID wallet, counted across every app and assistant.`,
    'Bookings are public on BNB Chain and linked to your wallet address.',
  ];
  if (viaOffer) terms.unshift('This claims the seat reserved for you on the waitlist (exactly 1 ticket, original price).');
  if (e.details.hashMatches === false) terms.push('Warning: the event details don’t match their on-chain hash.');
  return {
    kind: viaOffer ? 'claim-offer' : 'book',
    title: viaOffer ? 'Claim your reserved seat' : `Book ${plural(q, 'ticket')}`,
    call,
    from: wallet,
    facts: [
      { label: 'Event', value: e.name },
      { label: 'Quantity', value: String(q) },
      { label: 'Total', value: free ? 'Free' : formatBnb(total) },
      { label: 'Starts', value: formatDateTime(e.startsAt) },
    ],
    terms,
    prompt: prompt(
      `Use the Zylo skill to book ${q} ${ticketsWord(q)} for Zylo event #${e.eventId} (“${e.name}”) on ${network.label} through channel "${APP_CHANNEL}" with my Agentic Wallet ${wallet}. ${
        free ? 'It is free: send no BNB.' : `Total ${formatBnb(total)}: do not pay more.`
      } Show me the price, the policy and the wallet preview, and wait for my yes before executing.`,
      call,
      wallet,
    ),
    cli: `zylo book ${e.eventId} --qty ${q} --channel ${APP_CHANNEL} --from ${wallet}${flag()}`,
    waitingText: 'Waiting for your wallet… your tickets appear here as soon as the booking is on chain.',
    async watch() {
      const before = new Set((await ticketIdsOf(wallet)).map(String));
      return async () => {
        const fresh = (await ticketIdsOf(wallet)).filter((id) => !before.has(String(id)));
        if (fresh.length === 0) return null;
        const mine = (await loadTickets(wallet)).filter((tk) => fresh.some((f) => f === tk.ticketId) && tk.eventId === e.eventId);
        if (mine.length === 0) return null;
        const ids = mine.map((m) => m.ticketId).sort((a, b) => (a < b ? -1 : 1));
        return {
          title: ids.length === 1 ? `Ticket #${ids[0]} is yours` : `${ids.length} tickets are yours`,
          detail: `Booked for “${e.name}”. They’re in My tickets.`,
          ticketIds: ids,
        };
      };
    },
  };
}

export function joinWaitlistAction(e: EventView, wallet: Address): ActionSpec {
  const call = prepareJoinWaitlist(requireTarget(), e.eventId, e.name);
  return {
    kind: 'join-waitlist',
    title: 'Join the waitlist',
    call,
    from: wallet,
    facts: [
      { label: 'Event', value: e.name },
      { label: 'Place in line', value: `#${e.waitlistLength + 1}` },
      { label: 'Pay now', value: 'Nothing (gas only)' },
    ],
    terms: [
      'Nothing is charged now.',
      `When a ticket comes back, the first wallet in line gets an exclusive offer for ${formatSpan(e.offerWindow)} at the original price (${e.price === 0n ? 'free' : formatBnb(e.price)}).`,
      'If you can’t claim when your turn comes (no Agent ID, or already at the limit), you are skipped and removed from the line.',
    ],
    prompt: prompt(
      `Use the Zylo skill to join the waitlist for Zylo event #${e.eventId} (“${e.name}”) on ${network.label} with my Agentic Wallet ${wallet}. Nothing is paid now. Show me the wallet preview and wait for my yes before executing.`,
      call,
      wallet,
    ),
    cli: `zylo waitlist join ${e.eventId} --from ${wallet}${flag()}`,
    waitingText: 'Waiting for your wallet… you’ll see your place in line here.',
    async watch() {
      return async () => {
        const w = await loadWaitlist(e.eventId, wallet);
        if (w.state === 'Queued') return { title: `You’re #${w.position} in line`, detail: 'We’ll show a claim button here when a seat comes back.' };
        if (w.state === 'Offered') return { title: 'A seat is already reserved for you', detail: 'Claim it before the offer ends.' };
        return null;
      };
    },
  };
}

export function declineOfferAction(e: EventView, wallet: Address): ActionSpec {
  const call = prepareDeclineOffer(requireTarget(), e.eventId);
  return {
    kind: 'decline-offer',
    title: 'Decline the reserved seat',
    call,
    from: wallet,
    facts: [{ label: 'Event', value: e.name }],
    terms: ['The seat moves to the next wallet in line right away.', 'You leave the waitlist. You can join again while the event is sold out.'],
    prompt: prompt(
      `Use the Zylo skill to decline my reserved waitlist seat for Zylo event #${e.eventId} (“${e.name}”) on ${network.label} with my Agentic Wallet ${wallet}. Show me the wallet preview and wait for my yes.`,
      call,
      wallet,
    ),
    cli: `zylo waitlist decline ${e.eventId} --from ${wallet}${flag()}`,
    waitingText: 'Waiting for your wallet…',
    async watch() {
      return async () => {
        const w = await loadWaitlist(e.eventId, wallet);
        return w.state !== 'Offered' ? { title: 'Offer declined', detail: 'The seat moved on to the next wallet in line.' } : null;
      };
    },
  };
}

// ------------------------------------------------------------------ tickets

export function returnAction(ticketId: bigint, e: EventView, wallet: Address): ActionSpec {
  const fee = e.price - e.refundOnReturn;
  const call = prepareReturn(requireTarget(), ticketId, { refund: formatBnb(e.refundOnReturn), eventName: e.name });
  return {
    kind: 'return',
    title: `Return ticket #${ticketId}`,
    call,
    from: wallet,
    facts: [
      { label: 'Event', value: e.name },
      { label: 'You get back', value: e.price === 0n ? 'Nothing to refund (free)' : formatBnb(e.refundOnReturn) },
      { label: 'Return fee', value: e.price === 0n ? 'None' : e.returnFeeBps === 0 ? 'None' : `${formatBnb(fee)} (${percent(e.returnFeeBps)})` },
      { label: 'Returns close', value: formatDateTime(e.returnsCloseAt) },
    ],
    terms: [
      'Returning is final: the ticket is burned and the seat goes to the next wallet on the waitlist (or back on sale).',
      e.price === 0n ? 'Free ticket: no money moves.' : `The refund goes straight back to ${shortAddress(wallet)} in the same transaction.`,
    ],
    prompt: prompt(
      `Use the Zylo skill to return Zylo ticket #${ticketId} (“${e.name}”) on ${network.label} from my Agentic Wallet ${wallet}. ${
        e.price === 0n ? 'It is a free ticket.' : `I expect ${formatBnb(e.refundOnReturn)} back after the ${percent(e.returnFeeBps)} return fee.`
      } Show me the preview and wait for my yes.`,
      call,
      wallet,
    ),
    cli: `zylo return ${ticketId} --from ${wallet}${flag()}`,
    waitingText: 'Waiting for your wallet…',
    async watch() {
      return async () => {
        const t = (await loadTickets(wallet)).find((x) => x.ticketId === ticketId);
        return t && t.status === 'Returned'
          ? { title: `Ticket #${ticketId} returned`, detail: e.price === 0n ? 'The seat went back to the line.' : `${formatBnb(e.refundOnReturn)} is back in your wallet.` }
          : null;
      };
    },
  };
}

export function refundAction(ticketId: bigint, e: EventView, wallet: Address): ActionSpec {
  const call = prepareClaimRefund(requireTarget(), ticketId);
  return {
    kind: 'refund',
    title: `Claim refund for #${ticketId}`,
    call,
    from: wallet,
    facts: [
      { label: 'Event', value: `${e.name} (canceled)` },
      { label: 'You get back', value: e.price === 0n ? 'Nothing to refund (free)' : `${formatBnb(e.price)} (100%)` },
    ],
    terms: ['The event was canceled, so the full ticket price comes back. No fee.'],
    prompt: prompt(
      `Use the Zylo skill to claim the full refund of Zylo ticket #${ticketId} (canceled event “${e.name}”) on ${network.label} with my Agentic Wallet ${wallet}. Show me the preview and wait for my yes.`,
      call,
      wallet,
    ),
    cli: `zylo refund ${ticketId} --from ${wallet}${flag()}`,
    waitingText: 'Waiting for your wallet…',
    async watch() {
      return async () => {
        const t = (await loadTickets(wallet)).find((x) => x.ticketId === ticketId);
        return t && t.status === 'Refunded' ? { title: 'Refunded', detail: `${formatBnb(e.price)} is back in your wallet.` } : null;
      };
    },
  };
}

/** Fallback check-in from the wallet: post the scanner's challenge on chain (gas). */
export function presentAction(ticketId: bigint, challenge: `0x${string}`, e: EventView, wallet: Address): ActionSpec {
  const call = preparePresentTicket(requireTarget(), ticketId, challenge);
  return {
    kind: 'present',
    title: `Show ticket #${ticketId} on chain`,
    call,
    from: wallet,
    facts: [
      { label: 'Event', value: e.name },
      { label: 'Valid for', value: '10 minutes' },
    ],
    terms: ['Use this only if the phone check-in doesn’t work: it posts the door code from your wallet (small gas fee).', 'Door staff then admit you from their scanner.'],
    prompt: prompt(
      `Use the Zylo skill to present Zylo ticket #${ticketId} on chain with the scanner challenge ${challenge} on ${network.label} from my Agentic Wallet ${wallet} (zylo checkin present). Show me the preview and wait for my yes.`,
      call,
      wallet,
    ),
    cli: `zylo checkin present ${ticketId} --challenge ${challenge} --from ${wallet}${flag()}`,
    waitingText: 'Waiting for your wallet… then show the door staff your screen.',
    async watch() {
      return async () => null; // the scanner side completes it; nothing further to wait for here
    },
  };
}

// ------------------------------------------------------------------ phone key

export function linkPhoneAction(wallet: Address, key: Address, expiresAt: number): ActionSpec {
  const d = deployment!;
  const call = prepareSetCheckInKey(requireTarget(), key, expiresAt);
  return {
    kind: 'link-phone',
    title: 'Approve this phone',
    call,
    from: wallet,
    facts: [
      { label: 'Wallet', value: shortAddress(wallet, 6) },
      { label: 'Phone key', value: shortAddress(key, 6) },
      { label: 'Expires', value: formatDateTime(expiresAt) },
      { label: 'Cost', value: 'Gas only' },
    ],
    terms: [
      'The phone key can only sign door check-ins for this wallet’s tickets.',
      'It can’t book, pay, return, transfer or approve anything.',
      'It never leaves this phone. Approving it replaces any older phone key.',
      'You can revoke it any time from Profile → Unlink this phone.',
    ],
    prompt: prompt(
      `Use the Zylo skill to approve my phone's Zylo check-in key on ${network.label}: call ZyloBooking.setCheckInKey(${key}, ${expiresAt}) on ${d.booking} from my Agentic Wallet ${wallet}. The key only signs door check-ins for my tickets and expires ${new Date(expiresAt * 1000).toISOString()}. No BNB is sent.`,
      call,
      wallet,
    ),
    cli: `zylo device link ${key} --expires ${expiresAt} --from ${wallet}${flag()}`,
    waitingText: 'Waiting for your wallet… this phone signs in as soon as the key is on chain.',
    async watch() {
      return async () => {
        const k = await checkInKeyOf(wallet);
        return k && k.key.toLowerCase() === key.toLowerCase() ? { title: 'This phone is linked', detail: `Signed in as ${shortAddress(wallet)}.` } : null;
      };
    },
  };
}

export function unlinkPhoneAction(wallet: Address, key: Address | null): ActionSpec {
  const d = deployment!;
  const call = prepareRevokeCheckInKey(requireTarget());
  return {
    kind: 'unlink-phone',
    title: 'Unlink this phone',
    call,
    from: wallet,
    facts: [
      { label: 'Wallet', value: shortAddress(wallet, 6) },
      ...(key ? [{ label: 'Phone key', value: shortAddress(key, 6) }] : []),
    ],
    terms: ['Door check-ins signed by this phone stop working immediately.', 'Your tickets stay in your wallet. Link a phone again any time.'],
    prompt: prompt(
      `Use the Zylo skill to revoke my phone's Zylo check-in key on ${network.label}: call ZyloBooking.revokeCheckInKey() on ${d.booking} from my Agentic Wallet ${wallet}. No BNB is sent.`,
      call,
      wallet,
    ),
    cli: `zylo device revoke --from ${wallet}${flag()}`,
    waitingText: 'Waiting for your wallet…',
    async watch() {
      return async () => ((await checkInKeyOf(wallet)) === null ? { title: 'Phone unlinked', detail: 'The check-in key is revoked on chain.' } : null);
    },
  };
}

// ------------------------------------------------------------------ rooms

const ALL_OR_NOTHING = 'All or nothing: everyone gets a ticket when the last friend joins; otherwise everyone gets 100% back.';

export function openRoomAction(e: EventView, host: Address, friends: Address[], expiresAt: number): ActionSpec {
  const call = prepareOpenRoom(requireTarget(), { event: e, friends, expiresAt, channel: APP_CHANNEL });
  const size = friends.length + 1;
  return {
    kind: 'open-room',
    title: `Open a room for ${size}`,
    call,
    from: host,
    facts: [
      { label: 'Event', value: e.name },
      { label: 'Seats held', value: `${size} (you + ${plural(friends.length, 'friend')})` },
      { label: 'You pay now', value: e.price === 0n ? 'Free' : formatBnb(e.price) },
      { label: 'Room expires', value: formatDateTime(expiresAt) },
    ],
    terms: [
      ALL_OR_NOTHING,
      'You pay only your own share. Each friend pays their own share from their own Agent ID wallet.',
      `Each seat counts against that person’s limit (${e.perWalletCap} per wallet) while the room is open.`,
      'You can dissolve the room any time while it’s open. After it expires, anyone can dissolve it, and every member claims a full refund.',
      `Once issued, tickets follow the event policy. ${refundLine(e)}`,
    ],
    prompt: prompt(
      `Use the Zylo skill to open a Zylo room for event #${e.eventId} (“${e.name}”) on ${network.label} from my Agentic Wallet ${host}, inviting ${friends.join(', ')}, expiring ${new Date(expiresAt * 1000).toISOString()}. I pay only my own share: ${
        e.price === 0n ? 'free, send no BNB' : `${formatBnb(e.price)}, do not pay more`
      }. Show me the wallet preview and wait for my yes.`,
      call,
      host,
    ),
    cli: `zylo room open ${e.eventId} --with ${friends.join(',')} --expires ${expiresAt} --channel ${APP_CHANNEL} --from ${host}${flag()}`,
    waitingText: 'Waiting for your wallet… the room page opens as soon as the room is on chain.',
    async watch() {
      return async () => {
        const id = await openRoomOf(e.eventId, host);
        return id !== null ? { title: `Room #${id} is open`, detail: 'Share it with your friends so they can join.', roomId: id } : null;
      };
    },
  };
}

export function joinRoomAction(room: RoomView, e: EventView, wallet: Address): ActionSpec {
  const call = prepareJoinRoom(requireTarget(), { ...room, eventName: e.name });
  const last = room.joined + 1 === room.size;
  return {
    kind: 'join-room',
    title: 'Join the room',
    call,
    from: wallet,
    facts: [
      { label: 'Event', value: e.name },
      { label: 'Your share', value: room.pricePerSeat === 0n ? 'Free' : formatBnb(room.pricePerSeat) },
      { label: 'Joined', value: `${room.joined} of ${room.size}` },
      { label: 'Room expires', value: formatDateTime(room.expiresAt) },
    ],
    terms: [
      ALL_OR_NOTHING,
      last ? 'You’re the last one: your join issues every member’s ticket at once (a bit more gas).' : 'Until the room fills you can leave and get your share back right away.',
      'Your seat counts against your per-wallet limit while the room is open.',
    ],
    prompt: prompt(
      `Use the Zylo skill to join Zylo room #${room.roomId} for event #${e.eventId} (“${e.name}”) on ${network.label} from my Agentic Wallet ${wallet}, paying only my share: ${
        room.pricePerSeat === 0n ? 'free, send no BNB' : `${formatBnb(room.pricePerSeat)}, do not pay more`
      }. Show me the wallet preview and wait for my yes.`,
      call,
      wallet,
    ),
    cli: `zylo room join ${room.roomId} --from ${wallet}${flag()}`,
    waitingText: 'Waiting for your wallet…',
    async watch() {
      return async () => {
        const r = await loadRoom(room.roomId);
        const me = r.members.find((m) => m.address.toLowerCase() === wallet.toLowerCase());
        if (r.status === 'Filled') return { title: 'Room filled: everyone has a ticket', detail: 'Your ticket is in My tickets.', roomId: r.roomId };
        return me?.state === 'Joined' ? { title: 'You’re in', detail: `${r.joined} of ${r.size} joined.`, roomId: r.roomId } : null;
      };
    },
  };
}

export function leaveRoomAction(room: RoomView, e: EventView, wallet: Address): ActionSpec {
  const call = prepareLeaveRoom(requireTarget(), room.roomId, { refund: room.pricePerSeat === 0n ? 'nothing (free)' : formatBnb(room.pricePerSeat) });
  return {
    kind: 'leave-room',
    title: 'Leave the room',
    call,
    from: wallet,
    facts: [
      { label: 'Event', value: e.name },
      { label: 'You get back', value: room.pricePerSeat === 0n ? 'Nothing to refund (free)' : `${formatBnb(room.pricePerSeat)} (100%)` },
    ],
    terms: ['Your full share comes back in the same transaction.', 'You can join again while the room is open.'],
    prompt: prompt(`Use the Zylo skill to leave Zylo room #${room.roomId} on ${network.label} from my Agentic Wallet ${wallet} (full refund of my share). Show me the preview and wait for my yes.`, call, wallet),
    cli: `zylo room leave ${room.roomId} --from ${wallet}${flag()}`,
    waitingText: 'Waiting for your wallet…',
    async watch() {
      return async () => ((await memberStateOf(room.roomId, wallet)) === 'Invited' ? { title: 'You left the room', detail: 'Your share is back in your wallet.' } : null);
    },
  };
}

export function dissolveRoomAction(room: RoomView, e: EventView, wallet: Address): ActionSpec {
  const call = prepareDissolveRoom(requireTarget(), room.roomId);
  return {
    kind: 'dissolve-room',
    title: 'Dissolve the room',
    call,
    from: wallet,
    facts: [
      { label: 'Event', value: e.name },
      { label: 'Joined so far', value: `${room.joined} of ${room.size}` },
    ],
    terms: ['The held seats go back to the event (waitlist first).', 'Everyone who paid, including the host, claims a 100% refund afterwards.'],
    prompt: prompt(`Use the Zylo skill to dissolve Zylo room #${room.roomId} on ${network.label} from my Agentic Wallet ${wallet}. Show me the preview and wait for my yes.`, call, wallet),
    cli: `zylo room dissolve ${room.roomId} --from ${wallet}${flag()}`,
    waitingText: 'Waiting for your wallet…',
    async watch() {
      return async () => ((await loadRoom(room.roomId)).status === 'Dissolved' ? { title: 'Room dissolved', detail: 'Members can now claim their full refund.', roomId: room.roomId } : null);
    },
  };
}

export function roomRefundAction(room: RoomView, e: EventView, wallet: Address): ActionSpec {
  const call = prepareClaimRoomRefund(requireTarget(), room.roomId, { amount: formatBnb(room.pricePerSeat) });
  return {
    kind: 'room-refund',
    title: 'Claim your refund',
    call,
    from: wallet,
    facts: [
      { label: 'Event', value: e.name },
      { label: 'You get back', value: room.pricePerSeat === 0n ? 'Nothing to refund (free)' : `${formatBnb(room.pricePerSeat)} (100%)` },
    ],
    terms: ['The room was dissolved, so your whole share comes back. No fee.'],
    prompt: prompt(`Use the Zylo skill to claim my refund from dissolved Zylo room #${room.roomId} on ${network.label} with my Agentic Wallet ${wallet}. Show me the preview and wait for my yes.`, call, wallet),
    cli: `zylo room claim ${room.roomId} --from ${wallet}${flag()}`,
    waitingText: 'Waiting for your wallet…',
    async watch() {
      return async () => ((await memberStateOf(room.roomId, wallet)) === 'Refunded' ? { title: 'Refunded', detail: 'Your share is back in your wallet.' } : null);
    },
  };
}

// ------------------------------------------------------------------ command text

/** `baw contract-call preview …` arguments (mainnet only: the Agentic Wallet has no testnets). */
export function bawPreviewCommand(call: PreparedCall, from: Address): string {
  return [
    'baw contract-call preview',
    `--binanceChainId ${call.bawChainId ?? '56'}`,
    `--from ${getAddress(from)}`,
    `--to ${call.to}`,
    `--value ${call.value.toString()}`,
    `--inputData ${call.data}`,
    '--json',
  ].join(' ');
}

/** Local anvil only: send the same call from an unlocked dev account with Foundry's cast. */
export function castSendCommand(call: PreparedCall, from: Address, rpcUrl: string): string {
  const parts = ['cast send', call.to, call.data, `--from ${getAddress(from)}`, '--unlocked', `--rpc-url ${shellQuote(rpcUrl)}`];
  if (call.value > 0n) parts.push(`--value ${call.value.toString()}`);
  return parts.join(' ');
}


