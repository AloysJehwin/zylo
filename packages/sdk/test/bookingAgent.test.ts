import { describe, expect, it } from 'vitest';
import { getAddress, parseEther, zeroHash, type Address } from 'viem';
import {
  AGENT_GAS_MARGIN_WEI,
  BNB_TOKEN,
  describeAgentIntent,
  formatAgentAmount,
  formatAgentDay,
  formatAgentPrice,
  formatAgentTime,
  matchAgentEvents,
  parseAgentRequest,
  pickAgentCoin,
  planAgentBooking,
  saleStateOf,
  USD_PRICE,
  ANY_USD,
  type AgentAllowance,
  type AgentCoinOption,
  type AgentIntent,
  type AgentPlannable,
  type BookingAllowance,
  type BookingEvent,
  type TokenInfo,
} from '../src/index.ts';

// ------------------------------------------------------------------ fixtures: the BSC mainnet events

const USDT: TokenInfo = { address: getAddress('0x55d398326f99059fF775485246999027B3197955'), symbol: 'USDT', decimals: 18, native: false, usd: true };
const USDC: TokenInfo = { address: getAddress('0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d'), symbol: 'USDC', decimals: 18, native: false, usd: true };
const USD1: TokenInfo = { address: getAddress('0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d'), symbol: 'USD1', decimals: 18, native: false, usd: true };
const ORGANIZER: Address = '0x00000000000000000000000000000000000a11ce';
const HOUR = 3600;
const DAY = 24 * HOUR;

/** Tue 8 Dec 2026, 18:00 IST: all five events are ahead and on sale. */
const NOW = 1796734800;

interface Fixture {
  id: number;
  name: string;
  token: TokenInfo;
  price: bigint;
  capacity: number;
  cap: number;
  startsAt: number;
  returnDeadline?: number;
  returnFeeBps?: number;
}

function makeEvent(f: Fixture, over: Partial<BookingEvent> = {}): BookingEvent {
  const anyUsd = f.token === USD_PRICE;
  const returnDeadline = f.returnDeadline ?? f.startsAt - DAY;
  const returnsCloseAt = Math.min(returnDeadline, f.startsAt - 1);
  const fee = (f.price * BigInt(f.returnFeeBps ?? 0)) / 10_000n;
  const base = {
    eventId: BigInt(f.id),
    name: f.name,
    organizer: ORGANIZER,
    organizerActive: true,
    paymentToken: anyUsd ? ANY_USD : f.token.address,
    token: f.token,
    anyUsd,
    price: f.price,
    priceFormatted: f.price === 0n ? 'free' : 'x',
    refundOnReturn: f.price - fee,
    capacity: f.capacity,
    perWalletCap: f.cap,
    returnFeeBps: f.returnFeeBps ?? 0,
    offerWindow: 1800,
    salesStart: NOW - 2 * DAY,
    salesEnd: f.startsAt - HOUR,
    returnDeadline,
    startsAt: f.startsAt,
    returnsCloseAt,
    settlesAt: Math.max(returnsCloseAt + 1, f.startsAt - DAY),
    roomHeldSeats: 0,
    held: 0,
    active: 0,
    redeemed: 0,
    returned: 0,
    totalBooked: 0,
    reservedOffers: 0,
    paused: false,
    canceled: false,
    escrow: 0n,
    withdrawn: 0n,
    detailsHash: zeroHash,
    detailsURI: 'data:application/json,{"venue":"Online"}',
    details: { uri: 'data:application/json,{"venue":"Online"}', json: { venue: 'Online' }, hashMatches: true },
    available: f.capacity,
    waitlistLength: 0,
    saleState: 'on-sale' as const,
    now: NOW,
    ...over,
  };
  return { ...base, saleState: over.saleState ?? saleStateOf(base, NOW) };
}

const LAUNCH = makeEvent({ id: 1, name: 'Zylo launch: book with your Agent ID', token: USD_PRICE, price: parseEther('1'), capacity: 100, cap: 2, startsAt: 1796999400 });
const WORKSHOP = makeEvent({
  id: 2,
  name: 'Workshop: build an agent that books for you',
  token: USDT,
  price: parseEther('2'),
  capacity: 40,
  cap: 2,
  startsAt: 1797165000,
  returnDeadline: 1797154200,
});
const OFFICE_HOURS = makeEvent({ id: 3, name: 'Zylo office hours for organizers', token: BNB_TOKEN, price: 0n, capacity: 30, cap: 1, startsAt: 1797348600 });
const CALL = makeEvent({
  id: 4,
  name: 'Zylo community call #1',
  token: BNB_TOKEN,
  price: parseEther('0.0005'),
  capacity: 100,
  cap: 2,
  startsAt: 1797690600,
  returnDeadline: 1797679800,
});
const AMA = makeEvent({ id: 5, name: "Agent ID builders' AMA", token: BNB_TOKEN, price: 0n, capacity: 200, cap: 1, startsAt: 1797082200 });
const EVENTS: BookingEvent[] = [LAUNCH, WORKSHOP, OFFICE_HOURS, CALL, AMA];

const NOW_DATE = new Date(NOW * 1000);
const parse = (text: string, now: Date = NOW_DATE) => parseAgentRequest(text, now);
const match = (text: string, events: readonly BookingEvent[] = EVENTS, now = NOW) => matchAgentEvents(parse(text, new Date(now * 1000)), events, now);
const ids = (list: readonly { eventId: bigint }[]) => list.map((e) => Number(e.eventId));

function allowance(over: Partial<BookingAllowance> = {}): BookingAllowance {
  return { eventId: 4n, wallet: ORGANIZER, isAgentIdHolder: true, perWalletCap: 2, held: 0, booked: 0, remaining: 2, ...over };
}

// ------------------------------------------------------------------ contract shapes

describe('contract', () => {
  it('BookingEvent and BookingAllowance satisfy the planner inputs', () => {
    const e: AgentPlannable = CALL;
    const a: AgentAllowance = allowance();
    expect(e.eventId).toBe(4n);
    expect(a.remaining).toBe(2);
  });
});

// ------------------------------------------------------------------ display helpers

describe('formatAgentTime / formatAgentDay', () => {
  it('formats in a given time zone', () => {
    expect(formatAgentTime(1797690600, 'Asia/Kolkata')).toBe('Sat 19 Dec, 20:00');
    expect(formatAgentTime(1796999400, 'Asia/Kolkata')).toBe('Fri 11 Dec, 20:00');
    expect(formatAgentTime(1797690600, 'UTC')).toBe('Sat 19 Dec, 14:30');
    expect(formatAgentDay(1797690600, 'Asia/Kolkata')).toBe('Sat 19 Dec');
  });

  it('uses the device zone by default and never prints 24:00', () => {
    const midnight = Math.floor(new Date(2026, 11, 20, 0, 0).getTime() / 1000);
    expect(formatAgentTime(midnight)).toBe('Sun 20 Dec, 00:00');
  });

  it('falls back to the device zone for an unknown zone', () => {
    expect(formatAgentTime(1797690600, 'Not/AZone')).toBe(formatAgentTime(1797690600));
  });

  it('formats prices like the rest of the SDK', () => {
    expect(formatAgentPrice(CALL)).toBe('0.0005 BNB');
    expect(formatAgentPrice(LAUNCH)).toBe('$1');
    expect(formatAgentPrice(WORKSHOP)).toBe('2 USDT');
    expect(formatAgentPrice(AMA)).toBe('Free');
    expect(formatAgentAmount(parseEther('2.5'), LAUNCH)).toBe('$2.50');
  });
});

// ------------------------------------------------------------------ parsing

describe('parseAgentRequest', () => {
  it('reads a full booking request', () => {
    const i = parse('book 2 tickets for the community call with bnb');
    expect(i).toMatchObject({ kind: 'book', quantity: 2, coin: 'BNB', eventId: null, words: ['community', 'call'], free: false, maxPrice: null, when: null });
    expect(i.text).toBe('book 2 tickets for the community call with bnb');
  });

  it('keeps the request as typed, trimmed', () => {
    expect(parse('  Book #4  ').text).toBe('Book #4');
  });

  it('reads event ids and never as quantities', () => {
    expect(parse('book #4')).toMatchObject({ kind: 'book', eventId: 4n, quantity: null });
    expect(parse('event 4').eventId).toBe(4n);
    expect(parse('book a ticket for event number 4')).toMatchObject({ eventId: 4n, quantity: 1 });
    expect(parse('event #5')).toMatchObject({ eventId: 5n, quantity: null });
    expect(parse('book 2 for event 4')).toMatchObject({ eventId: 4n, quantity: 2 });
  });

  it('reads quantities in digits and words', () => {
    expect(parse('2 tickets for the ama').quantity).toBe(2);
    expect(parse('two seats for the workshop').quantity).toBe(2);
    expect(parse('a ticket for the launch').quantity).toBe(1);
    expect(parse('one for the ama please').quantity).toBe(null);
    expect(parse('grab one for the meetup').quantity).toBe(1);
    expect(parse('pair of tickets for the call').quantity).toBe(2);
    expect(parse('a couple of seats for the call').quantity).toBe(2);
    expect(parse('me and a friend to the launch').quantity).toBe(2);
    expect(parse('me and 2 friends to the launch').quantity).toBe(3);
    expect(parse('for 3 of us to the community call').quantity).toBe(3);
    expect(parse('book the ama for 3').quantity).toBe(3);
    expect(parse('the community call').quantity).toBe(null);
  });

  it('caps quantities at 10 and ignores dates and prices', () => {
    expect(parse('book 15 tickets for the launch').quantity).toBe(10);
    expect(parse('book the call on dec 19').quantity).toBe(null);
    expect(parse('book the call on 19/12').quantity).toBe(null);
    expect(parse('events under $5').quantity).toBe(null);
    expect(parse('book the workshop for 2 usdt').quantity).toBe(null);
  });

  it('reads coins', () => {
    expect(parse('pay with tether').coin).toBe('USDT');
    expect(parse('book the launch with USDC').coin).toBe('USDC');
    expect(parse('book the launch in usd1').coin).toBe('USD1');
    expect(parse('launch with fdusd').coin).toBe('FDUSD');
    expect(parse('launch with BNB').coin).toBe('BNB');
    expect(parse('launch with dollars').coin).toBe(null);
    expect(parse('launch with a stablecoin').coin).toBe(null);
  });

  it('reads price limits without taking their unit as the coin', () => {
    expect(parse('events under $5').maxPrice).toEqual({ amount: 5, unit: 'USD' });
    expect(parse('anything below 0.01 bnb')).toMatchObject({ maxPrice: { amount: 0.01, unit: 'BNB' }, coin: null });
    expect(parse('less than 3 dollars').maxPrice).toEqual({ amount: 3, unit: 'USD' });
    expect(parse('max $2').maxPrice).toEqual({ amount: 2, unit: 'USD' });
    expect(parse('book max 2 tickets for the call')).toMatchObject({ maxPrice: null, quantity: 2 });
  });

  it('reads free, cheapest and soonest', () => {
    expect(parse('free events')).toMatchObject({ kind: 'find', free: true });
    expect(parse('cheapest event')).toMatchObject({ kind: 'find', cheapest: true });
    expect(parse('next event')).toMatchObject({ kind: 'find', soonest: true });
    expect(parse('earliest one')).toMatchObject({ soonest: true });
    expect(parse('let me know if a seat frees up for the workshop')).toMatchObject({ free: false, quantity: null });
  });

  it('reads time windows in local time', () => {
    const now = new Date(2026, 11, 8, 12, 0); // Tue 8 Dec, noon local
    const at = (d: number, h = 0) => Math.floor(new Date(2026, 11, d, h).getTime() / 1000);
    expect(parse('events this weekend', now).when).toEqual({ from: at(12), to: at(14), label: 'this weekend' });
    expect(parse('today', now).when).toMatchObject({ from: at(8), to: at(9), label: 'today' });
    expect(parse('tonight', now).when).toMatchObject({ from: at(8, 17), to: at(9, 4), label: 'tonight' });
    expect(parse('tomorrow', now).when).toMatchObject({ from: at(9), to: at(10), label: 'tomorrow' });
    expect(parse('this week', now).when).toMatchObject({ from: at(8), to: at(14), label: 'this week' });
    expect(parse('next week', now).when).toMatchObject({ from: at(14), to: at(21), label: 'next week' });
    expect(parse('this month', now).when).toMatchObject({ from: at(8), to: Math.floor(new Date(2027, 0, 1).getTime() / 1000), label: 'this month' });
    expect(parse('on friday', now).when).toMatchObject({ from: at(11), to: at(12) });
    expect(parse('saturday', now).when).toMatchObject({ from: at(12), to: at(13) });
    for (const t of ['dec 19', '19 dec', 'december 19', '19th of December', '19/12']) {
      expect(parse(`events ${t}`, now).when, t).toEqual({ from: at(19), to: at(20), label: `on ${formatAgentDay(at(19))}` });
    }
    // a date that has passed this year means next year
    expect(parse('dec 1', now).when?.from).toBe(Math.floor(new Date(2027, 11, 1).getTime() / 1000));
  });

  it('reads "this weekend" on a Saturday as the current weekend', () => {
    const sat = new Date(2026, 11, 12, 10, 0);
    expect(parse('this weekend', sat).when).toMatchObject({ from: Math.floor(new Date(2026, 11, 12).getTime() / 1000), to: Math.floor(new Date(2026, 11, 14).getTime() / 1000) });
  });

  it('tells the kinds apart', () => {
    const kinds: [string, AgentIntent['kind']][] = [
      ['book 2 tickets for the community call', 'book'],
      ['get me 5 seats for the ama', 'book'],
      ['reserve a spot at the launch', 'book'],
      ['I want to go to the office hours', 'book'],
      ['sign me up for the AMA', 'book'],
      ['join the community call', 'book'],
      ['comunity cal', 'book'],
      ['#4', 'book'],
      ['find me 2 tickets for the ama', 'book'],
      ['book my ticket for the ama', 'book'],
      ["what's on this weekend", 'find'],
      ['show me free events', 'find'],
      ['any events tomorrow', 'find'],
      ['events this weekend', 'find'],
      ['free events', 'find'],
      ['cheapest event', 'find'],
      ['list events', 'find'],
      ['my tickets', 'tickets'],
      ['what did I book', 'tickets'],
      ['show my bookings', 'tickets'],
      ['watch the launch and book when it opens', 'watch'],
      ['book the ama when sales open', 'watch'],
      ['notify me if a seat frees up for the workshop', 'watch'],
      ['book it as soon as it opens', 'watch'],
      ['hi', 'help'],
      ['Hello', 'help'],
      ['help', 'help'],
      ['what can you do', 'help'],
      ['', 'help'],
      ['???', 'help'],
    ];
    for (const [text, kind] of kinds) expect(parse(text).kind, text).toBe(kind);
  });

  it('keeps only content words, light-stemmed', () => {
    expect(parse('book the office hours').words).toEqual(['officehour']);
    expect(parse('ask me anything with the agent builders').words).toEqual(['ama', 'agent', 'builder']);
    expect(parse('Q&A please').words).toEqual(['ama']);
    expect(parse('notify me if a seat frees up for the workshop').words).toEqual(['workshop']);
    expect(parse('book 2 tickets with bnb tomorrow').words).toEqual([]);
  });
});

describe('describeAgentIntent', () => {
  it('restates the request in one line', () => {
    expect(describeAgentIntent(parse('book 2 tickets for the community call with bnb'))).toBe('Book 2 tickets · “community call” · pay with BNB');
    expect(describeAgentIntent(parse('free events this weekend'))).toBe('Find free events · this weekend');
    expect(describeAgentIntent(parse('my tickets'))).toBe('Show your tickets');
    expect(describeAgentIntent(parse('hi'))).toBe('Show what I can do');
    expect(describeAgentIntent(parse('book #4'))).toBe('Book 1 ticket · event #4');
    expect(describeAgentIntent(parse('office hours'))).toBe('Book 1 ticket · “office hours”');
    expect(describeAgentIntent(parse('events under $5'))).toBe('Find events · up to $5');
    expect(describeAgentIntent(parse('watch the launch and book 2 when it opens'))).toBe('Watch and book 2 tickets when possible · “launch”');
  });
});

// ------------------------------------------------------------------ matching

describe('matchAgentEvents', () => {
  it('picks the community call by name', () => {
    const m = match('book 2 tickets for the community call with bnb');
    expect(m.picked?.eventId).toBe(4n);
    expect(m.reasons).toContain('Matched “community call” in the name');
    expect(m.relaxed).toEqual([]);
  });

  it('picks by id, even a past or canceled event', () => {
    expect(match('book #4').picked?.eventId).toBe(4n);
    const canceled = { ...CALL, canceled: true, saleState: 'canceled' as const };
    const m = match('book #4', [LAUNCH, canceled]);
    expect(m.picked).toBe(canceled);
    expect(m.reasons).toContain('It was canceled.');
  });

  it('reads "#1" in a name as part of the name, not an id', () => {
    expect(match('book zylo community call #1').picked?.eventId).toBe(4n);
  });

  it('says so when the id does not exist', () => {
    const m = match('book event 9');
    expect(m.picked).toBe(null);
    expect(m.relaxed[0]).toMatch(/no event #9/);
  });

  it('tolerates typos and prefixes', () => {
    const m = match('comunity cal');
    expect(m.picked?.eventId).toBe(4n);
    expect(m.reasons).toContain('Read “comunity” as “community”');
    expect(match('book the wokrshop').picked?.eventId).toBe(2n);
  });

  it('understands synonyms', () => {
    expect(match('book the meetup').picked?.eventId).toBe(4n);
    expect(match('book the hands-on class').picked?.eventId).toBe(2n);
    expect(match('ask me anything').picked?.eventId).toBe(5n);
    expect(match('q&a with builders').picked?.eventId).toBe(5n);
    expect(match('the kickoff').picked?.eventId).toBe(1n);
    expect(match('office hours').picked?.eventId).toBe(3n);
  });

  it('lists free events', () => {
    const m = match('free events');
    expect(ids(m.candidates)).toEqual([5, 3]);
    expect(m.picked).toBe(null);
    expect(m.reasons).toContain('Only free events');
  });

  it('sorts the cheapest first, free, then dollars, then BNB', () => {
    const m = match('cheapest event');
    expect(ids(m.candidates)).toEqual([5, 3, 1, 2, 4]);
    expect(m.reasons).toContain('Cheapest first');
  });

  it('finds the events this weekend', () => {
    const now = Math.floor(new Date(2026, 11, 8, 12, 0).getTime() / 1000);
    const m = match('events this weekend', EVENTS, now);
    expect(ids(m.candidates)).toEqual([5, 2]);
    expect(m.reasons).toContain('Only events this weekend');
  });

  it('relaxes a time filter that leaves nothing', () => {
    const now = Math.floor(new Date(2026, 11, 8, 12, 0).getTime() / 1000);
    const m = match('events tomorrow', EVENTS, now);
    expect(m.candidates.length).toBe(5);
    expect(m.relaxed).toEqual(['No events tomorrow, so I looked at all upcoming ones']);
  });

  it('keeps a picked event when the coin is not accepted, and says why', () => {
    const m = match('book the workshop with usdc');
    expect(m.picked?.eventId).toBe(2n);
    expect(m.relaxed).toEqual([]);
    expect(m.reasons).toContain("“Workshop: build an agent that books for you” takes only USDT, so you'll pay in USDT");
  });

  it('treats the coin as a preference when the name says which event (mainnet regression)', () => {
    // generic words in other events' venues and descriptions ("call", "Google Meet link")
    const withText = (e: BookingEvent, venue: string, description: string): BookingEvent & { venue: string; description: string } => ({ ...e, venue, description });
    const events = [
      withText(LAUNCH, 'Online (Google Meet call link)', 'Join the call to see the launch'),
      withText(WORKSHOP, 'Online call', 'A hands-on call: bring a laptop'),
      withText(OFFICE_HOURS, 'Google Meet', 'An open call for organizers'),
      withText(CALL, 'Online', 'Monthly community call'),
      withText(AMA, 'Online call', 'Ask the builders anything on the call'),
    ];
    const intent = parse('book 3 seats for the community call with usdt');
    expect(intent).toMatchObject({ kind: 'book', quantity: 3, coin: 'USDT' });
    const m = matchAgentEvents(intent, events, NOW);
    expect(m.picked?.eventId).toBe(4n);
    expect(m.relaxed).toEqual([]);
    expect(m.reasons).toContain("“Zylo community call #1” takes only BNB, so you'll pay in BNB");
    // the coin pick and the planner follow the event: BNB, clamped to the cap
    const { pick, note } = pickAgentCoin(intent, [{ token: BNB_TOKEN, balance: parseEther('1') }], CALL.price * 3n);
    expect(pick?.token.symbol).toBe('BNB');
    expect(note).toBe("USDT isn't accepted here, so I'll pay with BNB.");
    const p = planAgentBooking({ intent, event: CALL, allowance: allowance(), coin: BNB_TOKEN, balance: parseEther('1'), nowSec: NOW });
    expect(p).toMatchObject({ verdict: 'ready', quantity: 2 });
  });

  it('never lets venue or description words outrank or tie a name match', () => {
    const events = [{ ...LAUNCH, venue: 'Community call room', description: 'A community call about the launch' }, { ...CALL, venue: 'Online', description: null }];
    const m = matchAgentEvents(parse('book the community call'), events, NOW);
    expect(m.picked?.eventId).toBe(4n);
    expect(ids(m.candidates)).toEqual([4]);
    // with no name match at all, venue words still find events (a weak signal)
    const v = matchAgentEvents(parse('book the online one'), [{ ...CALL, venue: 'Online' }, { ...AMA, venue: 'Hall 2' }], NOW);
    expect(v.picked?.eventId).toBe(4n);
    expect(v.reasons).toContain('Matched “online” in the venue');
  });

  it('still filters by coin for a booking that names no event', () => {
    const m = match('book something with bnb');
    expect(ids(m.candidates)).toEqual([5, 3, 4]);
    expect(m.reasons).toContain('Only events you can pay with BNB');
  });

  it('filters by coin: a BNB event cannot be paid in USDT, a US-dollar event takes any stablecoin', () => {
    expect(ids(match('events i can pay with usdc').candidates)).toEqual([1, 5, 3]);
    expect(ids(match('events i can pay with usdt').candidates)).toEqual([1, 5, 2, 3]);
    expect(ids(match('events with bnb').candidates)).toEqual([5, 3, 4]);
  });

  it('compares a price limit only with like units', () => {
    const m = match('events under $1.50');
    expect(ids(m.candidates)).toEqual([1, 5, 3, 4]);
    expect(m.reasons.some((r) => r.includes('Zylo community call #1') && r.includes("Can't compare"))).toBe(true);
    expect(ids(match('events below 0.0001 bnb').candidates)).toEqual([1, 5, 2, 3]);
  });

  it('skips past, canceled, ended and revoked events', () => {
    const past = { ...LAUNCH, startsAt: NOW - HOUR, isPast: true };
    const canceled = { ...WORKSHOP, canceled: true, saleState: 'canceled' as const };
    const ended = { ...OFFICE_HOURS, saleState: 'sales-ended' as const };
    const revoked = { ...AMA, organizerActive: false, saleState: 'organizer-revoked' as const };
    expect(ids(match('list events', [past, canceled, ended, revoked, CALL]).candidates)).toEqual([4]);
    expect(match('book the launch', [past, CALL]).picked?.eventId).not.toBe(1n);
  });

  it('asks which one when the request is ambiguous', () => {
    const m = match('book the agent event');
    expect(m.picked).toBe(null);
    expect(ids(m.candidates).sort()).toEqual([1, 2, 5]);
  });

  it('picks the only candidate', () => {
    expect(match('book a ticket', [CALL]).picked?.eventId).toBe(4n);
    expect(match('book the free event this weekend', EVENTS, Math.floor(new Date(2026, 11, 8, 12).getTime() / 1000)).picked?.eventId).toBe(5n);
  });

  it('picks the soonest when asked', () => {
    expect(match('book the next event').picked?.eventId).toBe(1n);
  });

  it('returns nothing for tickets and help', () => {
    expect(match('my tickets')).toEqual({ picked: null, candidates: [], reasons: [], relaxed: [] });
    expect(match('hi')).toEqual({ picked: null, candidates: [], reasons: [], relaxed: [] });
  });

  it('watches the launch', () => {
    const i = parse('watch the launch and book when it opens');
    expect(i.kind).toBe('watch');
    expect(matchAgentEvents(i, EVENTS, NOW).picked?.eventId).toBe(1n);
  });

  it('matches the venue from the details JSON', () => {
    const m = match('online events');
    expect(m.candidates.length).toBe(5);
    expect(m.reasons).toContain('Matched “online” in the venue');
  });
});

// ------------------------------------------------------------------ coin pick

describe('pickAgentCoin', () => {
  const usd = (balances: (bigint | null)[]): AgentCoinOption[] => [USDT, USDC, USD1].map((token, i) => ({ token, balance: balances[i] ?? null }));

  it('takes the named coin when the event accepts it', () => {
    const opts = usd([parseEther('5'), parseEther('5'), null]);
    expect(pickAgentCoin(parse('launch with usdc'), opts, parseEther('1'))).toEqual({ pick: opts[1], note: null });
  });

  it('falls back to the first coin that covers the amount', () => {
    const opts = usd([parseEther('0.5'), parseEther('3'), null]);
    const r = pickAgentCoin(parse('book the launch'), opts, parseEther('1'));
    expect(r.pick?.token.symbol).toBe('USDC');
    expect(r.note).toBe('Your USDT balance is short, so I picked USDC.');
  });

  it('explains a named coin the event does not take', () => {
    const opts = usd([parseEther('0.5'), parseEther('3'), null]);
    const r = pickAgentCoin(parse('launch with fdusd'), opts, parseEther('1'));
    expect(r.pick?.token.symbol).toBe('USDC');
    expect(r.note).toBe("FDUSD isn't accepted here, so I picked USDC, which your balance covers.");
  });

  it('returns a single option, with a note when another coin was named', () => {
    const only: AgentCoinOption[] = [{ token: USDT, balance: null }];
    expect(pickAgentCoin(parse('book the workshop'), only, parseEther('2'))).toEqual({ pick: only[0], note: null });
    const r = pickAgentCoin(parse('book the workshop with usdc'), only, parseEther('2'));
    expect(r.pick).toBe(only[0]);
    expect(r.note).toBe("USDC isn't accepted here, so I'll pay with USDT.");
  });

  it('picks the first when nothing covers it, and the first when balances are unknown', () => {
    const r = pickAgentCoin(parse('book the launch'), usd([0n, 0n, 0n]), parseEther('1'));
    expect(r.pick?.token.symbol).toBe('USDT');
    expect(r.note).toMatch(/None of your coins covers this yet/);
    expect(pickAgentCoin(parse('book the launch'), usd([null, null, null]), parseEther('1'))).toMatchObject({ note: null });
    expect(pickAgentCoin(parse('book the launch'), [], 1n)).toEqual({ pick: null, note: null });
  });
});

// ------------------------------------------------------------------ planning

describe('planAgentBooking', () => {
  const plan = (text: string, event: BookingEvent, a: AgentAllowance | null, balance: bigint | null = parseEther('1'), nowSec = NOW, coin: TokenInfo | null = BNB_TOKEN) =>
    planAgentBooking({ intent: parse(text), event, allowance: a, coin, balance, nowSec });
  const byId = (p: ReturnType<typeof plan>) => Object.fromEntries(p.checks.map((c) => [c.id, c]));

  it('is ready for 2 community call tickets with BNB', () => {
    const p = plan('book 2 tickets for the community call with bnb', CALL, allowance());
    expect(p.verdict).toBe('ready');
    expect(p.reason).toBe(null);
    expect(p.quantity).toBe(2);
    expect(p.total).toBe(parseEther('0.001'));
    expect(p.checks.map((c) => c.id)).toEqual(['agent-id', 'sale', 'seats', 'limit', 'price', 'balance', 'refund', 'details']);
    const c = byId(p);
    expect(c['agent-id']).toMatchObject({ status: 'ok', label: 'Agent ID' });
    expect(c.sale?.status).toBe('ok');
    expect(c.sale?.detail).toMatch(/^On sale until /);
    expect(c.seats).toMatchObject({ status: 'ok', detail: '100 of 100 left' });
    expect(c.price).toMatchObject({ status: 'ok', detail: '2 × 0.0005 BNB = 0.001 BNB' });
    expect(c.balance).toMatchObject({ status: 'ok', detail: 'You have 1 BNB; this needs 0.001 BNB' });
    expect(c.refund).toMatchObject({ status: 'ok', detail: `Full refund if you return it before ${formatAgentTime(1797679801)}` });
    expect(c.details).toMatchObject({ status: 'ok', detail: 'Event details match the on-chain hash' });
    expect(p.adjustments).toEqual([]);
  });

  it('leaves wallet checks unknown without a linked phone (never blocking)', () => {
    const p = plan('book the community call', CALL, null, null, NOW, null);
    expect(p.verdict).toBe('ready');
    const c = byId(p);
    expect(c['agent-id']).toMatchObject({ status: 'unknown', detail: 'Link your phone so I can check your wallet' });
    expect(c.limit?.status).toBe('unknown');
    expect(c.balance).toMatchObject({ status: 'unknown', detail: "Your wallet's preview checks the balance before you confirm" });
  });

  it('clamps 5 AMA seats to the cap of 1', () => {
    const p = plan('get me 5 seats for the ama', AMA, null);
    expect(p.quantity).toBe(1);
    expect(p.total).toBe(0n);
    expect(p.adjustments).toEqual(['You asked for 5; the limit is 1 per wallet, so I planned 1.']);
    const c = byId(p);
    expect(c.price).toMatchObject({ status: 'ok', detail: 'Free: you pay only the network fee' });
    expect(c.balance?.status).toBe('ok');
  });

  it('clamps to what the wallet may still book', () => {
    const p = plan('book 2 for the community call', CALL, allowance({ held: 1, booked: 1, remaining: 1 }));
    expect(p.quantity).toBe(1);
    expect(p.verdict).toBe('ready');
    expect(p.adjustments).toEqual(['You asked for 2; you already hold 1 of 2, so I planned 1.']);
    expect(byId(p).limit).toMatchObject({ status: 'warn', detail: 'You can book 1 more (you hold 1 of 2)' });
  });

  it('clamps to the seats left', () => {
    const p = plan('book 2 for the community call', { ...CALL, available: 1 }, allowance());
    expect(p.quantity).toBe(1);
    expect(byId(p).seats?.status).toBe('warn');
    expect(p.adjustments).toEqual(['You asked for 2; only 1 seat is left, so I planned 1.']);
  });

  it('watches when sales are not open yet', () => {
    const e = { ...LAUNCH, salesStart: NOW + DAY };
    const p = plan('watch the launch and book when it opens', e, allowance(), null, NOW, null);
    expect(p.verdict).toBe('watch');
    expect(p.reason).toBe(`Sales open ${formatAgentTime(NOW + DAY)}`);
    expect(byId(p).sale).toMatchObject({ status: 'fail', effect: 'watch' });
  });

  it('watches a sold-out event and mentions the waitlist', () => {
    const p = plan('book the ama', { ...AMA, available: 0, waitlistLength: 3 }, allowance({ perWalletCap: 1, remaining: 1 }));
    expect(p.verdict).toBe('watch');
    expect(p.reason).toBe('Sold out; 3 people are on the waitlist');
    expect(p.quantity).toBe(1);
  });

  it('watches a paused sale', () => {
    expect(plan('book the call', { ...CALL, paused: true }, allowance()).verdict).toBe('watch');
  });

  it('blocks a wallet without an Agent ID', () => {
    const p = plan('book the call', CALL, allowance({ isAgentIdHolder: false, remaining: 0 }));
    expect(p.verdict).toBe('blocked');
    expect(byId(p)['agent-id']).toMatchObject({ status: 'fail', effect: 'blocks' });
    expect(byId(p).limit?.status).toBe('unknown');
    expect(p.reason).toMatch(/no Binance Agent ID/);
  });

  it('blocks a wallet at its limit', () => {
    const p = plan('book the call', CALL, allowance({ held: 2, booked: 2, remaining: 0 }));
    expect(p.verdict).toBe('blocked');
    expect(p.reason).toBe('You already hold 2 of 2');
  });

  it('blocks a canceled event, a revoked organizer and an ended sale', () => {
    expect(plan('book #4', { ...CALL, canceled: true }, allowance()).reason).toBe('The organizer canceled this event');
    expect(plan('book #4', { ...CALL, organizerActive: false }, allowance()).verdict).toBe('blocked');
    const ended = plan('book #4', CALL, allowance(), parseEther('1'), CALL.salesEnd);
    expect(ended.verdict).toBe('blocked');
    expect(ended.reason).toBe(`Sales ended ${formatAgentTime(CALL.salesEnd)}`);
    expect(plan('book #4', CALL, allowance(), parseEther('1'), CALL.startsAt).verdict).toBe('blocked');
  });

  it('blocks a balance that does not cover the total', () => {
    const p = plan('book 2 for the call', CALL, allowance(), parseEther('0.0008'));
    expect(p.verdict).toBe('blocked');
    expect(p.reason).toBe('You have 0.0008 BNB; this needs 0.001 BNB');
  });

  it('warns when a BNB payment leaves too little for gas', () => {
    const p = plan('book 2 for the call', CALL, allowance(), parseEther('0.001') + AGENT_GAS_MARGIN_WEI - 1n);
    expect(p.verdict).toBe('ready');
    expect(byId(p).balance?.status).toBe('warn');
  });

  it('blocks a total over the guest’s limit, in like units only', () => {
    const over = plan('book 2 for the launch under $1.50', LAUNCH, allowance(), parseEther('5'), NOW, USDT);
    expect(over.verdict).toBe('blocked');
    expect(over.reason).toBe('2 × $1 = $2, over your $1.50 limit');
    const bnb = plan('book 2 for the call under $1', CALL, allowance());
    expect(bnb.verdict).toBe('ready');
    expect(byId(bnb).price?.detail).toMatch(/can't compare/);
    expect(plan('book 2 for the call under 0.0008 bnb', CALL, allowance()).verdict).toBe('blocked');
  });

  it('pays a US-dollar event with the picked stablecoin', () => {
    const p = plan('book 2 for the launch', LAUNCH, allowance(), parseEther('1.5'), NOW, USDT);
    expect(p.reason).toBe('You have 1.5 USDT; this needs 2 USDT');
    expect(plan('book 2 for the launch', LAUNCH, allowance(), parseEther('10'), NOW, USDC).verdict).toBe('ready');
  });

  it('describes return fees and closed returns', () => {
    const fee = makeEvent({ id: 6, name: 'Fee', token: BNB_TOKEN, price: parseEther('1'), capacity: 10, cap: 2, startsAt: NOW + 10 * DAY, returnFeeBps: 500 });
    const p = plan('book 2 for event 6', fee, allowance(), parseEther('5'));
    expect(byId(p).refund?.detail).toBe(`Return it before ${formatAgentTime(fee.returnsCloseAt + 1)} to get 1.9 BNB back (5% return fee)`);
    const closed = plan('book the workshop', WORKSHOP, allowance(), parseEther('5'), 1797154200 + 1, USDT);
    expect(byId(closed).refund?.status).toBe('warn');
    expect(closed.verdict).toBe('ready');
  });

  it('warns when the details do not match their hash', () => {
    const p = plan('book the call', { ...CALL, details: { ...CALL.details, hashMatches: false } }, allowance());
    expect(byId(p).details?.status).toBe('warn');
    expect(p.verdict).toBe('ready');
    expect(byId(plan('book the call', { ...CALL, details: { ...CALL.details, hashMatches: null } }, allowance())).details?.status).toBe('unknown');
  });

  it('runs end to end: parse, match, pick a coin, plan', () => {
    const intent = parse('book the workshop with usdc');
    const m = matchAgentEvents(intent, EVENTS, NOW);
    const e = m.picked;
    if (!e) throw new Error('no pick');
    const { pick, note } = pickAgentCoin(intent, [{ token: USDT, balance: parseEther('3') }], e.price);
    expect(note).toBe("USDC isn't accepted here, so I'll pay with USDT.");
    const p = planAgentBooking({ intent, event: e, allowance: allowance(), coin: pick?.token ?? null, balance: pick?.balance ?? null, nowSec: NOW });
    expect(p).toMatchObject({ verdict: 'ready', quantity: 1, total: parseEther('2') });
    expect(byId(p).price?.detail).toBe('1 × 2 USDT = 2 USDT');
  });
});
