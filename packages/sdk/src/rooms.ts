/**
 * Rooms (ZyloRooms, v0.3): friends book together. BROWSER/REACT-NATIVE-SAFE (viem only).
 *
 * The host opens a room for 2-6 seats and pays their own share; every invited friend joins from
 * their own Agent ID wallet and pays their own share. The join that completes the room mints one
 * ticket per member. If the room does not fill (expired, event canceled/paused, sales closed...),
 * it is dissolved and every member who paid claims their full deposit back. Nobody ever pays for
 * anyone else, and nothing moves without that member's own confirmed transaction.
 */
import { decodeFunctionResult, encodeFunctionData, getAddress, isAddress, type Address, type Hex, type PublicClient } from 'viem';
import { zyloBookingAbi, zyloRoomsAbi } from './generated/abis.ts';
import {
  assertPaymentToken,
  BNB_TOKEN,
  chainNow,
  channelId,
  channelLabel,
  formatAmount,
  formatPayment,
  isoTime,
  NATIVE_TOKEN,
  preparedCall,
  sanitizeText,
  settlementPolicy,
  simulateCall,
  toBigInt,
  type BookingTarget,
  type PreflightResult,
  type TokenInfo,
} from './booking.ts';
import type { PreparedCall } from './calls.ts';
import type { DecodedEvent } from './receipts.ts';
import { formatUsd, isAnyUsd, USD_PRICE } from './stablecoins.ts';

export const ROOM_STATUS = ['None', 'Open', 'Filled', 'Dissolved'] as const;
export type RoomStatusName = (typeof ROOM_STATUS)[number];
export const MEMBER_STATE = ['None', 'Invited', 'Joined', 'Refunded'] as const;
export type MemberStateName = (typeof MEMBER_STATE)[number];

export const MIN_ROOM_SIZE = 2;
export const MAX_ROOM_SIZE = 6;
/** A room stays open at most 24 h (and never past salesEnd). */
export const MAX_ROOM_TTL_SECONDS = 24 * 3600;
export const ROOM_LINK_PREFIX = 'zylo://room/';

// ------------------------------------------------------------------------------ types

export interface RoomMember {
  address: Address;
  state: MemberStateName;
  isHost: boolean;
  /** the coin this member paid with (address(0) for BNB, and for members who have not joined) */
  token: Address;
}

export interface Room {
  roomId: bigint;
  eventId: bigint;
  host: Address;
  /** unix seconds */
  expiresAt: number;
  size: number;
  /** members who have paid (host included) */
  joined: number;
  status: RoomStatusName;
  channel: Hex;
  channelLabel: string;
  /** first of `size` consecutive ticket ids, once filled */
  firstTicketId: bigint | null;
  /** event price at open: what each member pays (18-decimal dollars when anyUsd) */
  pricePerSeat: bigint;
  /** the event's paymentToken: address(0) = BNB, an ERC-20, or ANY_USD (each member picks a stablecoin) */
  paymentToken: Address;
  /** priced in US dollars: each member pays with one of the accepted stablecoins */
  anyUsd: boolean;
  /** host first, then friends in the order given */
  members: RoomMember[];
  /** invited friends who have not joined (paid) yet */
  waitingFor: Address[];
  /** Open and past expiresAt: anyone may dissolve it */
  expired: boolean;
  /** seconds until expiresAt (0 when expired or not open) */
  secondsLeft: number;
  /** chain time the view was computed at */
  now: number;
  /** deep link for the guest app: zylo://room/<id> */
  link: string;
}

// ------------------------------------------------------------------------------ helpers

/** The rooms contract of a target, or a clear error for pre-v0.3 deployments. */
export function requireRooms(t: Pick<BookingTarget, 'rooms' | 'chainId'>): Address {
  if (!t.rooms) throw new Error(`This deployment (chain ${t.chainId}) has no ZyloRooms contract: rooms need the v0.3 contracts.`);
  return t.rooms;
}

/** ZyloBooking.ROOMS(): find the rooms contract from the booking address alone. */
export async function roomsAddressOf(client: PublicClient, booking: Address): Promise<Address | null> {
  try {
    const a = await client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'ROOMS' });
    return a === NATIVE_TOKEN ? null : a;
  } catch {
    return null;
  }
}

/** zylo://room/<id> */
export function roomLink(roomId: bigint | number | string): string {
  return `${ROOM_LINK_PREFIX}${toBigInt(roomId, 'roomId')}`;
}

/** Accepts "zylo://room/12", "room/12", "#12" or "12". */
export function parseRoomLink(input: string): bigint {
  const t = input.trim();
  const m = /^(?:zylo:\/\/room\/|room\/|#)?(\d{1,30})\/?$/.exec(t);
  if (!m) throw new Error(`not a room id or ${ROOM_LINK_PREFIX}<id> link: "${sanitizeText(t, 60)}"`);
  const id = BigInt(m[1] as string);
  if (id === 0n) throw new Error('room ids start at 1');
  return id;
}

/** "2d 3h", "3h 12m", "12m 5s", "45s". */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

export interface RoomCountdown {
  secondsLeft: number;
  expired: boolean;
  /** "3h 12m left", "expired 5m ago", "filled", "dissolved" */
  text: string;
}

/** Countdown for UI timers; pass chain time when you have it. */
export function roomCountdown(room: Pick<Room, 'expiresAt' | 'status'>, nowSeconds: number = Math.floor(Date.now() / 1000)): RoomCountdown {
  if (room.status === 'Filled') return { secondsLeft: 0, expired: false, text: 'filled' };
  if (room.status === 'Dissolved') return { secondsLeft: 0, expired: false, text: 'dissolved' };
  const left = room.expiresAt - nowSeconds;
  return left >= 0
    ? { secondsLeft: left, expired: false, text: `${formatDuration(left)} left` }
    : { secondsLeft: 0, expired: true, text: `expired ${formatDuration(-left)} ago` };
}

/** Invited friends who still have to join (pay their share) before the room fills. */
export function roomWaitingFor(room: Pick<Room, 'members'>): Address[] {
  return room.members.filter((m) => m.state === 'Invited').map((m) => m.address);
}

/** expiresAt = 0 means this on-chain: min(now + 24 h, salesEnd). */
export function defaultRoomExpiry(nowSeconds: number, salesEnd: number): number {
  return Math.min(nowSeconds + MAX_ROOM_TTL_SECONDS, salesEnd);
}

/** Mirrors ZyloRooms.openRoom's input rules; returns human problems (empty = ok). */
export function validateRoomOpen(p: {
  host: Address;
  friends: readonly string[];
  /** 0 / undefined = default (min(now + 24 h, salesEnd)) */
  expiresAt?: number;
  nowSeconds: number;
  salesEnd: number;
  /** the event's paymentToken (kept for callers; every coin is supported since stablecoin payments) */
  paymentToken?: Address;
}): string[] {
  const problems: string[] = [];
  const host = getAddress(p.host);
  if (p.friends.length < MIN_ROOM_SIZE - 1 || p.friends.length > MAX_ROOM_SIZE - 1) {
    problems.push(`invite 1-${MAX_ROOM_SIZE - 1} friends (a room has ${MIN_ROOM_SIZE}-${MAX_ROOM_SIZE} seats including you)`);
  }
  const seen = new Set<string>();
  for (const f of p.friends) {
    if (!isAddress(f, { strict: false })) {
      problems.push(`"${sanitizeText(f, 60)}" is not a wallet address (invite by address; Zylo never looks wallets up by name)`);
      continue;
    }
    const a = getAddress(f);
    if (a === NATIVE_TOKEN) problems.push('the zero address cannot be invited');
    if (a === host) problems.push('do not invite yourself: the host always has a seat');
    if (seen.has(a)) problems.push(`${a} is listed twice`);
    seen.add(a);
  }
  const max = defaultRoomExpiry(p.nowSeconds, p.salesEnd);
  if (p.expiresAt && !(p.nowSeconds < p.expiresAt && p.expiresAt <= max)) {
    problems.push(`the room must expire after now and no later than ${isoTime(max)} (24 h and the end of sales)`);
  }
  if (max <= p.nowSeconds) problems.push('sales have ended: a room can no longer be opened');
  return problems;
}

// ------------------------------------------------------------------------------ reads

function toRoom(roomId: bigint, r: {
  eventId: bigint;
  host: Address;
  expiresAt: bigint;
  size: number;
  joined: number;
  status: number;
  channel: Hex;
  firstTicketId: bigint;
  pricePerSeat: bigint;
  members: readonly Address[];
  states: readonly number[];
  paymentToken: Address;
  tokens: readonly Address[];
}, now: number): Room {
  const status = ROOM_STATUS[r.status] ?? 'None';
  const members = r.members.map((address, i) => ({
    address: getAddress(address),
    state: MEMBER_STATE[r.states[i] ?? 0] ?? 'None',
    isHost: i === 0,
    token: getAddress(r.tokens[i] ?? NATIVE_TOKEN),
  }));
  const expiresAt = Number(r.expiresAt);
  const room: Room = {
    roomId,
    eventId: r.eventId,
    host: getAddress(r.host),
    expiresAt,
    size: Number(r.size),
    joined: Number(r.joined),
    status,
    channel: r.channel,
    channelLabel: channelLabel(r.channel),
    firstTicketId: r.firstTicketId === 0n ? null : r.firstTicketId,
    pricePerSeat: r.pricePerSeat,
    paymentToken: getAddress(r.paymentToken),
    anyUsd: isAnyUsd(r.paymentToken),
    members,
    waitingFor: [],
    expired: status === 'Open' && now > expiresAt,
    secondsLeft: status === 'Open' ? Math.max(0, expiresAt - now) : 0,
    now,
    link: roomLink(roomId),
  };
  room.waitingFor = status === 'Open' ? roomWaitingFor(room) : [];
  return room;
}

export async function getRoom(client: PublicClient, rooms: Address, roomId: bigint | number | string, ctx: { now?: number } = {}): Promise<Room> {
  const id = toBigInt(roomId, 'roomId');
  const [r, now] = await Promise.all([
    client.readContract({ address: rooms, abi: zyloRoomsAbi, functionName: 'getRoom', args: [id] }),
    ctx.now !== undefined ? Promise.resolve(ctx.now) : chainNow(client),
  ]);
  if (r.status === 0) throw new Error(`Room #${id} does not exist.`);
  return toRoom(id, r, now);
}

export async function roomCount(client: PublicClient, rooms: Address): Promise<number> {
  return Number(await client.readContract({ address: rooms, abi: zyloRoomsAbi, functionName: 'roomCount' }));
}

/** Room ids where `wallet` is the host or was invited. */
export async function roomsOf(client: PublicClient, rooms: Address, wallet: Address): Promise<bigint[]> {
  return [...(await client.readContract({ address: rooms, abi: zyloRoomsAbi, functionName: 'roomsOf', args: [getAddress(wallet)] }))];
}

/** A wallet's rooms, newest first. */
export async function listRooms(
  client: PublicClient,
  rooms: Address,
  wallet: Address,
  opts: { onlyOpen?: boolean; limit?: number } = {},
): Promise<Room[]> {
  const [ids, now] = await Promise.all([roomsOf(client, rooms, wallet), chainNow(client)]);
  const picked = [...ids].reverse().slice(0, Math.min(opts.limit ?? 50, 200));
  const out = await Promise.all(picked.map((id) => getRoom(client, rooms, id, { now })));
  return opts.onlyOpen ? out.filter((r) => r.status === 'Open') : out;
}

/** The host's open room for an event, or null. */
export async function openRoomOf(client: PublicClient, rooms: Address, eventId: bigint | number | string, host: Address): Promise<bigint | null> {
  const id = await client.readContract({ address: rooms, abi: zyloRoomsAbi, functionName: 'openRoomOf', args: [toBigInt(eventId, 'eventId'), getAddress(host)] });
  return id === 0n ? null : id;
}

export async function getMemberState(client: PublicClient, rooms: Address, roomId: bigint | number | string, wallet: Address): Promise<MemberStateName> {
  const s = await client.readContract({ address: rooms, abi: zyloRoomsAbi, functionName: 'memberState', args: [toBigInt(roomId, 'roomId'), getAddress(wallet)] });
  return MEMBER_STATE[s] ?? 'None';
}

export function canDissolve(client: PublicClient, rooms: Address, roomId: bigint | number | string, caller: Address): Promise<boolean> {
  return client.readContract({ address: rooms, abi: zyloRoomsAbi, functionName: 'canDissolve', args: [toBigInt(roomId, 'roomId'), getAddress(caller)] });
}

/** Seats of an event held by open rooms (ZyloBooking.roomHeldSeats). */
export async function getRoomHeldSeats(client: PublicClient, booking: Address, eventId: bigint | number | string): Promise<number> {
  return Number(await client.readContract({ address: booking, abi: zyloBookingAbi, functionName: 'roomHeldSeats', args: [toBigInt(eventId, 'eventId')] }));
}

export type RoomAction = 'join' | 'leave' | 'dissolve' | 'claim-refund';

/**
 * What `wallet` can do with a room right now (UI buttons). `canDissolveNow` comes from the
 * canDissolve view (it also covers paused/canceled events and closed sales).
 */
export function roomActions(room: Room, wallet: Address, canDissolveNow = false): RoomAction[] {
  const w = getAddress(wallet);
  const me = room.members.find((m) => m.address === w);
  const out: RoomAction[] = [];
  if (room.status === 'Open') {
    if (me?.state === 'Invited' && !room.expired) out.push('join');
    if (me?.state === 'Joined' && !me.isHost) out.push('leave');
    if (canDissolveNow || (me?.isHost ?? false) || room.expired) out.push('dissolve');
  }
  if (room.status === 'Dissolved' && me?.state === 'Joined') out.push('claim-refund');
  return out;
}

/**
 * Plain-language terms for a room preview (opening or joining). `p.token` is the coin this member
 * pays with (needed for US-dollar events; defaults to the event's coin otherwise).
 */
export function roomRisks(
  e: { price: bigint; returnFeeBps: number; returnDeadline: number; startsAt: number; settlesAt?: number; salesEnd: number; perWalletCap: number; token?: TokenInfo; paymentToken?: Address },
  p: { role: 'host' | 'friend'; size: number; expiresAt: number; token?: TokenInfo },
): string[] {
  const anyUsd = (e.paymentToken !== undefined && isAnyUsd(e.paymentToken)) || (e.token !== undefined && isAnyUsd(e.token.address));
  const coin = p.token ?? (anyUsd ? undefined : (e.token ?? BNB_TOKEN));
  const out = [
    e.price === 0n
      ? 'Free event: no payment, only gas.'
      : `You pay your own share now: ${formatPayment(e.price, coin ?? USD_PRICE)}. Every friend pays their own share from their own wallet; nobody pays for anyone else.`,
    `All ${p.size} people get a ticket at once when the last friend joins, or nobody does: if the room has not filled by ${isoTime(p.expiresAt)} it can be dissolved and everyone who paid claims a full refund (claimRoomRefund).`,
    `Your seat in the room counts against your per-wallet cap (${e.perWalletCap}) while the room is open.`,
  ];
  if (e.price > 0n && anyUsd && !coin) {
    out.push(`Priced in US dollars: each member picks which accepted stablecoin pays their share (${formatUsd(e.price)} is ${formatUsd(e.price).slice(1)} units of the coin they pick).`);
  }
  if (e.price > 0n && coin && !coin.native) {
    out.push(`Approve exactly ${formatAmount(e.price, coin)} to ZyloRooms first (an exact amount, never unlimited), or the ${p.role === 'host' ? 'open' : 'join'} reverts.`);
    out.push(`If you leave or the room is dissolved, your share comes back in ${coin.symbol}; a ticket's later return or cancellation refund is also paid in ${coin.symbol}.`);
  }
  if (p.role === 'friend') out.push('Before the room fills you can leave it and get your share back at once.');
  else out.push('As the host you cannot leave, but you can dissolve the room while it is open.');
  out.push('The last person to join pays a little more gas: that transaction issues every ticket.');
  out.push(`Once issued, tickets follow the event policy: ${settlementPolicy(e).text}`);
  out.push('Tickets are locked to each wallet (no transfer, no resale). Public chain: the room and its members are visible.');
  return out;
}

// ------------------------------------------------------------------------------ prepare

function roomsCall(t: BookingTarget, data: Hex, summary: string, value = 0n): PreparedCall {
  return preparedCall(t, requireRooms(t), data, value, summary);
}

/** The minimum an event must expose to open a room. A BookingEvent fits. */
export interface RoomQuote {
  eventId: bigint;
  name: string;
  price: bigint;
  paymentToken: Address;
  token?: TokenInfo;
}

function shareText(price: bigint, coin: TokenInfo | undefined): string {
  if (price === 0n) return 'free (gas only)';
  return coin ? `paying your share ${formatPayment(price, coin)}` : `paying your share of ${price} token units`;
}

/**
 * Host opens a room and pays their own share: openRoom, or openRoomWithToken when the event is
 * ANY_USD or a `token` is given (ANY_USD needs one). BNB goes in msg.value; an ERC-20 needs an
 * exact prior approve to ZyloRooms (planPayment / prepareApprove with spender t.rooms).
 */
export function prepareOpenRoom(
  t: BookingTarget,
  p: { event: RoomQuote; friends: readonly Address[]; expiresAt?: number; channel: string; token?: TokenInfo },
): PreparedCall {
  const friends = p.friends.map((f) => getAddress(f));
  if (friends.length < 1 || friends.length > MAX_ROOM_SIZE - 1) throw new Error(`invite 1-${MAX_ROOM_SIZE - 1} friends`);
  if (isAnyUsd(p.event.paymentToken) && !p.token) {
    throw new Error(`Pick which stablecoin pays your share: event #${p.event.eventId} is priced in US dollars (${formatUsd(p.event.price)} per seat).`);
  }
  if (p.token) assertPaymentToken(p.event, p.token);
  const channel = channelId(p.channel);
  const expiresAt = BigInt(p.expiresAt ?? 0);
  const native = p.token ? p.token.native : getAddress(p.event.paymentToken) === NATIVE_TOKEN;
  const coin = p.token ?? p.event.token ?? (native ? BNB_TOKEN : undefined);
  const what = `room of ${friends.length + 1} for "${sanitizeText(p.event.name, 96)}" (event #${p.event.eventId}) with ${friends.join(', ')}, ${shareText(p.event.price, coin)}; expires ${expiresAt === 0n ? 'in 24 h or at the end of sales' : isoTime(expiresAt)}`;
  const value = native ? p.event.price : 0n;
  return p.token
    ? roomsCall(
        t,
        encodeFunctionData({ abi: zyloRoomsAbi, functionName: 'openRoomWithToken', args: [p.event.eventId, friends, expiresAt, channel, getAddress(p.token.address)] }),
        `ZyloRooms.openRoomWithToken — ${what}`,
        value,
      )
    : roomsCall(t, encodeFunctionData({ abi: zyloRoomsAbi, functionName: 'openRoom', args: [p.event.eventId, friends, expiresAt, channel] }), `ZyloRooms.openRoom — ${what}`, value);
}

/**
 * Invited friend joins and pays their own share: joinRoom, or joinRoomWithToken when the room is
 * ANY_USD or a `token` is given (ANY_USD needs one). BNB goes in msg.value (room.pricePerSeat); an
 * ERC-20 needs an exact prior approve to ZyloRooms. A room without paymentToken is taken as BNB.
 */
export function prepareJoinRoom(
  t: BookingTarget,
  room: Pick<Room, 'roomId' | 'pricePerSeat' | 'eventId'> & { eventName?: string; paymentToken?: Address },
  token?: TokenInfo,
): PreparedCall {
  const paymentToken = room.paymentToken ?? NATIVE_TOKEN;
  if (isAnyUsd(paymentToken) && !token) {
    throw new Error(`Pick which stablecoin pays your share: room #${room.roomId} is priced in US dollars (${formatUsd(room.pricePerSeat)} per seat).`);
  }
  if (token) assertPaymentToken({ eventId: room.eventId, paymentToken }, token);
  const native = token ? token.native : getAddress(paymentToken) === NATIVE_TOKEN;
  const coin = token ?? (native ? BNB_TOKEN : undefined);
  const what = `join room #${room.roomId} for ${room.eventName ? `"${sanitizeText(room.eventName, 96)}" ` : ''}(event #${room.eventId}), ${shareText(room.pricePerSeat, coin)}`;
  const value = native ? room.pricePerSeat : 0n;
  return token
    ? roomsCall(t, encodeFunctionData({ abi: zyloRoomsAbi, functionName: 'joinRoomWithToken', args: [room.roomId, getAddress(token.address)] }), `ZyloRooms.joinRoomWithToken — ${what}`, value)
    : roomsCall(t, encodeFunctionData({ abi: zyloRoomsAbi, functionName: 'joinRoom', args: [room.roomId] }), `ZyloRooms.joinRoom — ${what}`, value);
}

export function prepareLeaveRoom(t: BookingTarget, roomId: bigint | number | string, info: { refund?: string } = {}): PreparedCall {
  const id = toBigInt(roomId, 'roomId');
  return roomsCall(
    t,
    encodeFunctionData({ abi: zyloRoomsAbi, functionName: 'leaveRoom', args: [id] }),
    `ZyloRooms.leaveRoom — leave room #${id} before it fills${info.refund ? `; ${info.refund} back at once` : '; your share comes back at once'}`,
  );
}

export function prepareDissolveRoom(t: BookingTarget, roomId: bigint | number | string): PreparedCall {
  const id = toBigInt(roomId, 'roomId');
  return roomsCall(
    t,
    encodeFunctionData({ abi: zyloRoomsAbi, functionName: 'dissolveRoom', args: [id] }),
    `ZyloRooms.dissolveRoom — dissolve room #${id}: held seats go back to the event and everyone who paid can claim a full refund`,
  );
}

export function prepareClaimRoomRefund(t: BookingTarget, roomId: bigint | number | string, info: { amount?: string } = {}): PreparedCall {
  const id = toBigInt(roomId, 'roomId');
  return roomsCall(
    t,
    encodeFunctionData({ abi: zyloRoomsAbi, functionName: 'claimRoomRefund', args: [id] }),
    `ZyloRooms.claimRoomRefund — take back your ${info.amount ?? 'full'} deposit from dissolved room #${id}`,
  );
}

export interface OpenRoomPreflight extends PreflightResult {
  call: PreparedCall;
  /** id the room would get (when ok) */
  roomId?: bigint;
}

/**
 * prepareOpenRoom + eth_call from the host: explains rejections (not enough seats, cap, no Agent
 * ID...). With an ERC-20 the approve to ZyloRooms must already be confirmed.
 */
export async function simulateOpenRoom(
  client: PublicClient,
  t: BookingTarget,
  p: { from: Address; event: RoomQuote; friends: readonly Address[]; expiresAt?: number; channel: string; token?: TokenInfo },
): Promise<OpenRoomPreflight> {
  const call = prepareOpenRoom(t, p);
  const res = await simulateCall(client, call, p.from);
  if (!res.ok || !res.returnData || res.returnData === '0x') return { ...res, call };
  const roomId = p.token
    ? decodeFunctionResult({ abi: zyloRoomsAbi, functionName: 'openRoomWithToken', data: res.returnData })
    : decodeFunctionResult({ abi: zyloRoomsAbi, functionName: 'openRoom', data: res.returnData });
  return { ...res, call, roomId };
}

/** Room id from a decoded receipt (RoomOpened / RoomJoined / RoomFilled ...). */
export function roomIdFromEvents(events: DecodedEvent[]): bigint | null {
  for (const e of events) if (e.eventName.startsWith('Room') && typeof e.args.roomId === 'bigint') return e.args.roomId;
  return null;
}

/**
 * Share-sheet text for inviting friends (data only: the deep link and the CLI command). `token`
 * formats the price (default: USD for US-dollar rooms, else BNB).
 */
export function roomInviteText(
  room: Pick<Room, 'roomId' | 'expiresAt' | 'pricePerSeat' | 'size'> & { anyUsd?: boolean },
  eventName: string,
  token?: TokenInfo,
): string {
  const unit = token ?? (room.anyUsd ? USD_PRICE : BNB_TOKEN);
  const price = room.pricePerSeat === 0n ? 'free' : `${formatAmount(room.pricePerSeat, unit)} each${room.anyUsd ? ', in any accepted USD stablecoin' : ''}`;
  return (
    `Join my Zylo room for "${sanitizeText(eventName, 96)}" (${room.size} seats, ${price}) before ${isoTime(room.expiresAt)}. ` +
    `Everyone pays their own share from their own wallet; if the room doesn't fill, everyone gets a full refund. ` +
    `${roomLink(room.roomId)}  ·  CLI: zylo room join ${room.roomId}`
  );
}
