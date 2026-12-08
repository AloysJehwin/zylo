/**
 * The booking agent's language layer: turns a guest's request ("book 2 seats for the community
 * call with BNB", "free events this weekend", "#4") into a structured intent, and finds the
 * event(s) it means among the events read from the chain.
 *
 * Pure and deterministic: no model, no server, no network, no clock unless passed in. Checking a
 * plan against the chain (Agent ID, per-wallet cap, seats, balance) and handing the booking to the
 * user's own wallet live in the apps. Nothing here signs or sends.
 *
 * BROWSER/REACT-NATIVE-SAFE: viem's formatUnits and the SDK's dollar formatting only.
 */
import { formatUnits } from 'viem';
import type { SaleState } from './booking.ts';
import { formatUsd, isAnyUsd } from './stablecoins.ts';

/** Bookings the agent prepares are labelled with this channel on-chain (attribution only). */
export const AGENT_CHANNEL = 'zylo-agent';

export type AgentIntentKind =
  /** book tickets for one event */
  | 'book'
  /** list / search events ("what's on this weekend", "free events") */
  | 'find'
  /** the guest's own tickets ("my tickets") */
  | 'tickets'
  /** book as soon as it becomes possible (sales open, a seat frees up) */
  | 'watch'
  /** greeting or "what can you do" */
  | 'help';

/** A time range in unix seconds, [from, to), with a short human label ("this weekend"). */
export interface AgentTimeWindow {
  from: number;
  to: number;
  label: string;
}

export interface AgentPriceLimit {
  amount: number;
  unit: 'USD' | 'BNB';
}

export interface AgentIntent {
  kind: AgentIntentKind;
  /** the request as typed, trimmed */
  text: string;
  /** tickets asked for; null when not said (the planner uses 1) */
  quantity: number | null;
  /** 'BNB' | 'USDT' | 'USDC' | 'USD1' | 'FDUSD' when the guest named a coin */
  coin: string | null;
  /** "free events", "something free" */
  free: boolean;
  /** "cheapest" */
  cheapest: boolean;
  /** "next event", "soonest", "earliest" */
  soonest: boolean;
  /** "under $5", "below 0.01 BNB" */
  maxPrice: AgentPriceLimit | null;
  /** "today", "tonight", "tomorrow", "this weekend", "this week", "next week", "on friday", "dec 11" */
  when: AgentTimeWindow | null;
  /** "#4", "event 4" */
  eventId: bigint | null;
  /** content words left for matching event names (lowercased, light-stemmed, no stop words) */
  words: string[];
}

/** The event fields the matcher reads (EventView / BookingEvent satisfy it). */
export interface AgentMatchable {
  eventId: bigint;
  name: string;
  venue?: string | null;
  description?: string | null;
  startsAt: number;
  price: bigint;
  anyUsd: boolean;
  token: { symbol: string; decimals: number; native: boolean; usd?: boolean };
  saleState: SaleState;
  isPast?: boolean;
  /**
   * Optional: BookingEvent.details. When `venue` / `description` are not set, the matcher reads
   * them (and `location`) from the details JSON instead.
   */
  details?: { json?: Record<string, unknown> | null; hashMatches?: boolean | null };
}

export interface AgentMatch<E> {
  /** the one event the request clearly means (book / watch), else null */
  picked: E | null;
  /** ranked: the options when ambiguous, or the results of a find (at most 8) */
  candidates: E[];
  /** plain lines for the UI: 'Matched “community call” in the name', 'Only free events' */
  reasons: string[];
  /** filters dropped because nothing matched them: 'No events this weekend, so I looked at all upcoming ones' */
  relaxed: string[];
}

// ------------------------------------------------------------------ display helpers (exported)

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

interface DateParts {
  weekday: string;
  day: string;
  month: string;
  hour: string;
  minute: string;
}

function dateParts(unixSeconds: number, timeZone?: string): DateParts {
  const d = new Date(unixSeconds * 1000);
  try {
    const fmt = new Intl.DateTimeFormat('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      ...(timeZone ? { timeZone } : {}),
    });
    if (typeof fmt.formatToParts === 'function') {
      const p: Partial<Record<string, string>> = {};
      for (const x of fmt.formatToParts(d)) p[x.type] = x.value;
      if (p.weekday && p.day && p.month && p.hour && p.minute) {
        return {
          weekday: p.weekday.replace(/\./g, '').slice(0, 3),
          day: String(Number(p.day)),
          // ICU writes "Sept" in en-GB: keep three letters
          month: p.month.replace(/\./g, '').slice(0, 3),
          hour: p.hour === '24' ? '00' : p.hour.padStart(2, '0'),
          minute: p.minute.padStart(2, '0'),
        };
      }
    }
  } catch {
    /* an engine without Intl, or an unknown time zone: fall back to the device's local time */
  }
  return {
    weekday: WEEKDAY_NAMES[d.getDay()] ?? '',
    day: String(d.getDate()),
    month: MONTH_NAMES[d.getMonth()] ?? '',
    hour: String(d.getHours()).padStart(2, '0'),
    minute: String(d.getMinutes()).padStart(2, '0'),
  };
}

/**
 * "Sat 19 Dec, 20:00": the agent's short date-time, in the device's local time zone. Pass
 * `timeZone` (an IANA name such as 'Asia/Kolkata') for a fixed zone, e.g. in tests.
 */
export function formatAgentTime(unixSeconds: number, timeZone?: string): string {
  const p = dateParts(unixSeconds, timeZone);
  return `${p.weekday} ${p.day} ${p.month}, ${p.hour}:${p.minute}`;
}

/** "Sat 19 Dec": the day only, in the device's local time zone (or `timeZone`). */
export function formatAgentDay(unixSeconds: number, timeZone?: string): string {
  const p = dateParts(unixSeconds, timeZone);
  return `${p.weekday} ${p.day} ${p.month}`;
}

type PriceUnit = Pick<AgentMatchable, 'anyUsd' | 'token'>;

/** An amount in an event's price unit: "0.0005 BNB", "$1" (US-dollar events), "2 USDT". */
export function formatAgentAmount(amount: bigint, event: PriceUnit): string {
  if (event.anyUsd) return formatUsd(amount, event.token.decimals);
  return `${formatUnits(amount, event.token.decimals)} ${event.token.symbol}`;
}

/** An event's ticket price: "Free", "0.0005 BNB", "$1", "2 USDT". */
export function formatAgentPrice(event: Pick<AgentMatchable, 'price' | 'anyUsd' | 'token'>): string {
  return event.price === 0n ? 'Free' : formatAgentAmount(event.price, event);
}

/** BNB left over after a BNB payment below this (0.00005 BNB) may not cover the network fee. */
export const AGENT_GAS_MARGIN_WEI = 50_000_000_000_000n;

// ------------------------------------------------------------------ text helpers

const NUMBER_WORDS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  single: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  couple: 2,
  pair: 2,
  dozen: 12,
};

const MAX_QUANTITY = 10;

/** "2", "two", "a couple of", "a pair of", "a dozen" → number, else null. */
function numberValue(raw: string): number | null {
  const v = raw.trim().replace(/^a\s+/, '').replace(/\s+of$/, '').trim();
  if (/^\d+$/.test(v)) return Number(v);
  if (v === '' && /^a\b/.test(raw.trim())) return 1;
  return NUMBER_WORDS[v] ?? null;
}

function capQuantity(n: number | null): number | null {
  if (n === null || !Number.isFinite(n) || n <= 0) return null;
  return Math.min(Math.floor(n), MAX_QUANTITY);
}

const STOP_WORDS = new Set(
  `a an the to for of on in at by with and or but from into onto about as via per off
i me my mine im ive ill we us our ours you your yours it its this that these those there here
is are be been being am was were do does did done doing have has had can could would will shall should may might must
please pls plz thanks thank thx ty ok okay yes yeah yep no nope not hmm hey hi hello hiya howdy yo gm sup
want wanna need needed like love gonna lemme gimme let know tell
what whats which who how when where why
show find list search browse look looking see view check display give
get got getting book booking booked reserve reserv reserved buy bought grab join attend attending register registered rsvp sign signup count save go going come coming take put purchase order secure snag hold
ticket tix tkt seat spot place pass passe event people person pax guest ppl adult entry entrie rsvps
free cheap cheapest cheaper price priced cost budget affordable inexpensive lowest least expensive
next soonest earliest upcoming first available closest nearest asap soon
today tonight tonite tomorrow tmrw tmr weekend week month day night evening morning afternoon time
watch notify notified alert remind ping waitlist wait waiting list open opens opening sale start started live free frees freed become becom up
help menu
so just only also too again now then them they he she him her
friend mate buddy partner wife husband gf bf girlfriend boyfriend colleague coworker brother sister mom mum dad plus
one two three four five six seven eight nine ten eleven twelve couple pair both few several many much more most less under below above over max maximum min
dollar buck usd stablecoin stable coin crypto token pay paying paid using use
something anything everything stuff thing happening new any some all every each other
x if whether else`
    .split(/\s+/)
    .filter(Boolean),
);

/** Multi-word names and their spellings, read as one token on both sides of a match. */
const PHRASES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bask me anything\b/g, ' ama '],
  [/\bq\s*(?:&|and|n)\s*a\b|\bqna\b/g, ' ama '],
  [/\bkick[\s-]?offs?\b/g, ' kickoff '],
  [/\bhands[\s-]?on\b/g, ' handson '],
  [/\bmeet[\s-]?ups?\b/g, ' meetup '],
  [/\boffice[\s-]?hours?\b/g, ' officehour '],
  [/\bdrop[\s-]?ins?\b/g, ' dropin '],
];

/** How a canonical token reads back to a guest. */
const DISPLAY: Record<string, string> = { officehour: 'office hours', handson: 'hands-on', dropin: 'drop-in', ama: 'AMA' };

/** Words that mean the same thing in an event name (light-stemmed forms). */
const SYNONYM_GROUPS: readonly (readonly string[])[] = [
  ['call', 'meetup', 'meet', 'hangout', 'sync'],
  ['workshop', 'class', 'handson', 'tutorial', 'lesson', 'course', 'bootcamp', 'train', 'lab'],
  ['ama', 'fireside', 'interview'],
  ['officehour', 'office', 'consult', 'consultation', 'clinic', 'dropin'],
  ['launch', 'kickoff', 'release', 'debut', 'premiere'],
];
const SYNONYMS = new Map<string, Set<string>>();
for (const group of SYNONYM_GROUPS) for (const w of group) SYNONYMS.set(w, new Set(group.filter((x) => x !== w)));

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’ʼ`´]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\bi'd\b/g, 'i would')
    .replace(/\bi'm\b/g, 'i am')
    .replace(/\bi'll\b/g, 'i will')
    .replace(/\bi've\b/g, 'i have')
    .replace(/\s+/g, ' ')
    .trim();
}

function canonPhrases(s: string): string {
  let out = s;
  for (const [re, to] of PHRASES) out = out.replace(re, to);
  return out;
}

function stem(w: string): string {
  if (w.length <= 3) return w;
  if (/(?:ss|sh|ch|x)es$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('ies') && w.length > 4) return `${w.slice(0, -3)}y`;
  if (w.endsWith('ing') && w.length > 5) return w.slice(0, -3);
  if (w.endsWith('s') && !/(?:ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}

/** Content tokens of a text: lowercased, phrases canonicalized, light-stemmed, no stop words or numbers. */
function contentTokens(text: string, alreadyCanonical = false): string[] {
  const base = alreadyCanonical ? text : canonPhrases(normalize(text));
  const out: string[] = [];
  for (const raw of base.replace(/'/g, '').split(/[^a-z0-9]+/)) {
    if (!raw || /\d/.test(raw) || STOP_WORDS.has(raw)) continue;
    const w = stem(raw);
    if (w.length < 2 || STOP_WORDS.has(w)) continue;
    if (!out.includes(w)) out.push(w);
  }
  return out;
}

/** Edit distance ≤ 1 (one insert, delete, substitution or swap of neighbours). */
function within1(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  if (a.length === b.length) {
    while (i < a.length && a[i] === b[i]) i++;
    if (a.slice(i + 1) === b.slice(i + 1)) return true;
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  }
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  while (i < s.length && s[i] === l[i]) i++;
  return s.slice(i) === l.slice(i + 1);
}

type HitKind = 'exact' | 'synonym' | 'typo' | 'prefix';
interface Hit {
  score: number;
  kind: HitKind;
  token: string;
}

function wordHit(w: string, tokens: readonly string[]): Hit | null {
  let best: Hit | null = null;
  const take = (h: Hit) => {
    if (!best || h.score > best.score) best = h;
  };
  for (const t of tokens) {
    if (t === w) return { score: 1, kind: 'exact', token: t };
    if (SYNONYMS.get(w)?.has(t)) take({ score: 0.8, kind: 'synonym', token: t });
    else if (w.length >= 5 && t.length >= 4 && within1(w, t)) take({ score: 0.8, kind: 'typo', token: t });
    else if (w.length >= 3 && t.length > w.length && t.startsWith(w)) take({ score: 0.6, kind: 'prefix', token: t });
    else if (t.length >= 4 && w.length > t.length && w.startsWith(t)) take({ score: 0.6, kind: 'prefix', token: t });
  }
  return best;
}

function displayWord(w: string): string {
  return DISPLAY[w] ?? w;
}

function displayWords(words: readonly string[]): string {
  return words.map(displayWord).join(' ');
}

function quote(s: string): string {
  return `“${s}”`;
}

function fmtNumber(n: number): string {
  if (Number.isInteger(n)) return String(n);
  return n.toFixed(8).replace(/\.?0+$/, '');
}

function limitText(l: AgentPriceLimit): string {
  if (l.unit === 'BNB') return `${fmtNumber(l.amount)} BNB`;
  // dollars read like the SDK's prices: "$5", "$1.50"
  if (Number.isInteger(l.amount)) return `$${l.amount}`;
  const cents = Math.abs(l.amount * 100 - Math.round(l.amount * 100)) < 1e-9;
  return `$${cents ? l.amount.toFixed(2) : fmtNumber(l.amount)}`;
}

/** A decimal limit in token units (up to 12 decimals of precision). */
function limitUnits(l: AgentPriceLimit, decimals: number): bigint {
  const fixed = l.amount.toFixed(Math.min(Math.max(decimals, 0), 12));
  const [whole = '0', frac = ''] = fixed.split('.');
  const fracUnits = decimals > 0 ? BigInt((frac + '0'.repeat(decimals)).slice(0, decimals) || '0') : 0n;
  return BigInt(whole) * 10n ** BigInt(decimals) + fracUnits;
}

/** A dollar limit compares with dollar prices (ANY_USD and USD stablecoins), a BNB limit with BNB prices. */
function limitApplies(e: PriceUnit, l: AgentPriceLimit): boolean {
  if (l.unit === 'USD') return e.anyUsd || e.token.usd === true;
  return e.token.native;
}

// ------------------------------------------------------------------ parsing

const MONTH_INDEX: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};
const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const WEEKDAY_INDEX: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const TICKET_NOUN = '(?:tickets?|tix|tkts?|seats?|spots?|places?|passes|pass|people|persons?|pax|guests?|ppl|adults?|entries|entry|rsvps?|of us)';
const NUM = '(\\d{1,3}|an?|one|single|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:a\\s+)?(?:couple|pair)(?:\\s+of)?|(?:a\\s+)?dozen)';
const SMALL_NUM = '(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)';
const COINS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(?:fdusd|first digital(?: usd)?)\b/, 'FDUSD'],
  [/\busd1\b/, 'USD1'],
  [/\b(?:usdc|usd coin)\b/, 'USDC'],
  [/\b(?:usdt|tether|bsc-usd)\b/, 'USDT'],
  [/\b(?:bnb|binance coin)\b/, 'BNB'],
];
const COIN_WORDS = /\b(?:fdusd|first digital(?: usd)?|usd1|usdc|usd coin|usdt|tether|bsc-usd|bnb|binance coin)\b/g;
const USD_UNITS = /^(?:\$|usd|dollars?|bucks|usdt|usdc|usd1|fdusd)$/;

const HELP_START = /^(?:hi+|hey+|hello+|hiya|howdy|yo|gm|sup|good (?:morning|afternoon|evening)|help|menu|start|\?+)(?![a-z])/;
const HELP_ANY = /\b(?:what can you do|what do you do|how does (?:this|it) work|how do i use|who are you|what are you)\b/;
const TICKETS_RE =
  /\b(?:my (?:tickets?|bookings?|reservations?|seats?|passes|orders?|qr)|what (?:did|have) i (?:book(?:ed)?|reserved?|buy|bought|get|got)|what i (?:have )?(?:booked|reserved|bought)|tickets? i (?:have|booked|own|hold|bought)|did i book|do i have (?:any )?tickets?|am i (?:booked|registered)|i am booked)\b/;
const BOOK_MY_RE = /\b(?:book|get|buy|reserve|grab|secure)\s+(?:me\s+)?my\s+(?:tickets?|seats?|spots?|place)\b/;
const WATCH_RE =
  /\b(?:watch|notify|alert me|remind me|ping me|let me know|tell me when|keep an eye|as soon as|once (?:it|they|sales?|tickets?|booking)|when (?:it|they|sales?|tickets?|booking|seats?|a seat|one)\s+(?:opens?|go(?:es)? live|starts?|launch(?:es)?|becomes? available|(?:is|are) (?:available|open|live|on sale)|frees? up|comes? up|open up)|if (?:a |any |one )?(?:seat|spot|ticket|place)s?\s+(?:frees?|opens?|becomes?|comes?|is|are|gets?)|frees? up|opens? up|wait ?list|waiting list|when available|when it'?s available|when there'?s a (?:seat|spot))/;
const BOOK_RE =
  /\b(?:book|booking|get|reserve|buy|grab|join|attend|register|rsvp|sign (?:me|us) up|sign up|signup|count (?:me|us) in|save (?:me|us) (?:a )?(?:seat|spot|place)|(?:want|like|love|going|plan|planning) to (?:go|attend|join|come)|wanna (?:go|attend|join|come)|take me|put me (?:down|in)|purchase|order|secure|snag|i will take|need (?:a |an |\d+ |one |two |three |four )?(?:tickets?|seats?|spots?))\b/;
const FIND_RE =
  /\b(?:what'?s on|what is on|what'?s happening|what is happening|what'?s (?:new|coming|next|up)|what events|which events|show|find|search|list|browse|look(?:ing)? for|any events?|events|anything|options|upcoming|recommend|suggest|explore|discover|what can i (?:book|attend|go to))\b/;
const FIND_VERB = /\b(?:find|search|look(?:ing)? for|show)\b/;
const CHEAPEST_RE = /\b(?:cheapest|cheap|cheaper|lowest[- ]priced?|least expensive|budget|affordable|inexpensive|lowest cost)\b/;
const SOONEST_RE = /\b(?:next|soonest|earliest|upcoming|first available|closest|nearest|asap|soon)\b/;

function startOfDay(d: Date, addDays = 0): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + addDays);
}

function unix(d: Date): number {
  return Math.floor(d.getTime() / 1000);
}

function dayWindow(day: Date, label: string): AgentTimeWindow {
  return { from: unix(startOfDay(day)), to: unix(startOfDay(day, 1)), label };
}

function onDay(day: Date): AgentTimeWindow {
  const from = unix(startOfDay(day));
  return { from, to: unix(startOfDay(day, 1)), label: `on ${formatAgentDay(from)}` };
}

/** A calendar date in local time: this year, or next year once it has passed. */
function calendarDate(now: Date, day: number, month: number, year?: number): Date | null {
  if (month < 0 || month > 11 || day < 1 || day > 31) return null;
  let y = year ?? now.getFullYear();
  if (y < 100) y += 2000;
  let d = new Date(y, month, day);
  if (year === undefined && d < startOfDay(now)) d = new Date(y + 1, month, day);
  return d.getMonth() === month && d.getDate() === day ? d : null;
}

/** A request string that recognized pieces are cut out of, so they don't feed the next steps. */
class Cutter {
  s: string;
  constructor(s: string) {
    this.s = s;
  }
  find(re: RegExp): RegExpExecArray | null {
    re.lastIndex = 0;
    return re.exec(this.s);
  }
  cut(m: RegExpExecArray): void {
    this.s = `${this.s.slice(0, m.index)} ${this.s.slice(m.index + m[0].length)}`;
  }
  cutAll(re: RegExp): void {
    this.s = this.s.replace(re, ' ');
  }
  /** The first rule whose regex matches and whose reader accepts the match (non-null); that match is cut. */
  first<T>(rules: ReadonlyArray<readonly [RegExp, (m: RegExpExecArray) => T | null]>): T | null {
    for (const [re, read] of rules) {
      const m = this.find(re);
      if (!m) continue;
      const v = read(m);
      if (v === null) continue;
      this.cut(m);
      return v;
    }
    return null;
  }
}

function monthWindow(now: Date, month: number): AgentTimeWindow {
  const today = startOfDay(now);
  const y = month < today.getMonth() ? today.getFullYear() + 1 : today.getFullYear();
  const start = y === today.getFullYear() && month === today.getMonth() ? today : new Date(y, month, 1);
  return { from: unix(start), to: unix(new Date(y, month + 1, 1)), label: `in ${MONTH_NAMES[month] ?? ''}` };
}

function parseWhen(c: Cutter, now: Date): AgentTimeWindow | null {
  const today = startOfDay(now);
  const dow = today.getDay();
  const saturday = startOfDay(today, dow === 6 ? 0 : dow === 0 ? -1 : 6 - dow);
  const nextMonday = startOfDay(today, (8 - dow) % 7 || 7);
  const at = (days: number, hour: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + days, hour);
  const weekend = (sat: Date, label: string): AgentTimeWindow => ({ from: unix(sat), to: unix(startOfDay(sat, 2)), label });
  return c.first<AgentTimeWindow>([
    // explicit dates first: "19 dec", "19th of december", "dec 19", "december 19th", "19/12", "19/12/2026"
    [new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?${MONTH_RE}\\b\\.?(?:\\s*(\\d{4}))?`), (m) => dateRule(now, Number(m[1]), m[2], m[3])],
    [new RegExp(`\\b${MONTH_RE}\\.?\\s*(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\s*${TICKET_NOUN})(?:,?\\s*(\\d{4}))?`), (m) => dateRule(now, Number(m[2]), m[1], m[3])],
    [
      /\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\b/,
      (m) => {
        let day = Number(m[1]);
        let month = Number(m[2]);
        if (month > 12 && day <= 12) [day, month] = [month, day];
        const d = calendarDate(now, day, month - 1, m[3] ? Number(m[3]) : undefined);
        return d ? onDay(d) : null;
      },
    ],
    [/\b(?:the\s+)?day after (?:tomorrow|tmrw|tmr)\b/, () => onDay(startOfDay(today, 2))],
    [/\b(?:tomorrow|tmrw|tmr|tmrow|tomorow|tommorow|tommorrow)(?:\s+(?:night|evening|morning|afternoon))?\b/, () => dayWindow(startOfDay(today, 1), 'tomorrow')],
    [/\b(?:tonight|tonite|this evening|today evening|this eve)\b/, () => ({ from: unix(at(0, 17)), to: unix(at(1, 4)), label: 'tonight' })],
    [/\b(?:today|this afternoon|this morning)\b/, () => dayWindow(today, 'today')],
    [/\b(?:next|the following)\s+weekend\b/, () => weekend(startOfDay(saturday, 7), 'next weekend')],
    [/\b(?:(?:this|the|over the|on the|coming)\s+)?weekend\b/, () => weekend(saturday, 'this weekend')],
    [/\bnext\s+week\b/, () => ({ from: unix(nextMonday), to: unix(startOfDay(nextMonday, 7)), label: 'next week' })],
    [/\b(?:this|the)\s+week\b/, () => ({ from: unix(today), to: unix(nextMonday), label: 'this week' })],
    [/\bnext\s+month\b/, () => monthWindow(now, (today.getMonth() + 1) % 12)],
    [/\b(?:this|the)\s+month\b/, () => ({ ...monthWindow(now, today.getMonth()), label: 'this month' })],
    [
      /\b(?:(this|next|coming|on)\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thur?s?|fri|sat|sun)\b/,
      (m) => {
        const prefix = m[1];
        const name = m[2] ?? '';
        if (!name.endsWith('day') && !prefix) return null; // "sat", "sun" alone are too ambiguous
        const target = WEEKDAY_INDEX[name.slice(0, 3)];
        if (target === undefined) return null;
        let delta = (target - dow + 7) % 7;
        if (prefix === 'next' && delta === 0) delta = 7;
        return onDay(startOfDay(today, delta));
      },
    ],
    [
      new RegExp(`\\bin\\s+${MONTH_RE}\\b`),
      (m) => {
        const month = MONTH_INDEX[(m[1] ?? '').slice(0, 3)];
        return month === undefined ? null : monthWindow(now, month);
      },
    ],
  ]);
}

function dateRule(now: Date, day: number, monthName: string | undefined, year: string | undefined): AgentTimeWindow | null {
  const month = MONTH_INDEX[(monthName ?? '').slice(0, 3)];
  if (month === undefined) return null;
  const d = calendarDate(now, day, month, year ? Number(year) : undefined);
  return d ? onDay(d) : null;
}

function parsePriceLimit(c: Cutter): AgentPriceLimit | null {
  const limitOf = (amountText: string | undefined, dollar: string | undefined, unit: string | undefined): AgentPriceLimit | null => {
    const amount = Number(amountText);
    if (!Number.isFinite(amount) || amount < 0) return null;
    const u = (unit ?? '').trim();
    if (dollar || USD_UNITS.test(u)) return { amount, unit: 'USD' };
    if (u === 'bnb') return { amount, unit: 'BNB' };
    return { amount, unit: amount < 0.1 ? 'BNB' : 'USD' };
  };
  const notTickets = `(?!\\s*${TICKET_NOUN})`;
  const units = '(\\$|usd|dollars?|bucks|bnb|usdt|usdc|usd1|fdusd)';
  return c.first<AgentPriceLimit>([
    [
      new RegExp(
        `\\b(?:under|below|less than|cheaper than|lower than|max(?:imum)?|at most|up to|upto|no more than|not more than|within|budget(?: of)?)\\s*(?:of\\s+)?(\\$|usd\\s*)?(\\d+(?:\\.\\d+)?|\\.\\d+)(?![\\d.])\\s*${units}?(?![a-z0-9])${notTickets}`,
      ),
      (m) => limitOf(m[2], m[1], m[3]),
    ],
    [
      new RegExp(`(\\$)?\\s*(\\d+(?:\\.\\d+)?)(?![\\d.])\\s*${units}?\\s*(?:or less|or under|or below|or cheaper|max(?:imum)?)\\b`),
      (m) => (m[1] || m[3] ? limitOf(m[2], m[1], m[3]) : null),
    ],
  ]);
}

function parseQuantity(c: Cutter): number | null {
  const n = c.first<number>([
    [
      new RegExp(`\\b${NUM}\\s*(?:x\\s*)?(?:more\\s+)?${TICKET_NOUN}\\b`),
      (m) => {
        const raw = m[1] ?? '';
        // "if a seat frees up" is about a seat, not a count
        if (/^an?$/.test(raw.trim()) && /^\s+(?:frees?|opens?|becomes?|comes?|is|are|gets?)\b/.test(c.s.slice(m.index + m[0].length))) return null;
        return numberValue(raw);
      },
    ],
    [
      /\b(?:me|myself)\s*(?:and|&|\+|plus)\s*(\d|two|three|four|five|six|seven|eight|nine)\s*(?:friends|mates|others|colleagues|people|guests|buddies|kids)\b/,
      (m) => (numberValue(m[1] ?? '') ?? 0) + 1,
    ],
    [
      /\b(?:me|myself)\s*(?:and|&|\+|n|plus)\s*(?:a|my|one|1)?\s*(?:friend|mate|buddy|partner|wife|husband|gf|bf|girlfriend|boyfriend|colleague|coworker|co-worker|brother|sister|mom|mum|dad|son|daughter|kid|plus\s*one|\+\s*1|guest|date|roommate|flatmate|cousin)\b/,
      () => 2,
    ],
    [/\b(?:both of us|the two of us|us two|us both|me and you|plus one)\b|\+1\b/, () => 2],
    [/\b(?:just me|only me|for myself|just myself|me alone|just one)\b/, () => 1],
    [new RegExp(`\\bfor\\s+${SMALL_NUM}\\b(?!\\s*(?:\\$|dollars?|bucks|bnb|usd\\w*|fdusd|pm|am|o'?clock|:|\\.\\d))`), (m) => numberValue(m[1] ?? '')],
    [
      new RegExp(`\\b(?:book|get|reserve|buy|grab|need|want|order|purchase|snag|secure|hold|save)\\s+(?:me\\s+|us\\s+)?${SMALL_NUM}\\b(?!\\s*(?:\\$|dollars?|bucks|bnb|usd\\w*|fdusd|\\.\\d))`),
      (m) => numberValue(m[1] ?? ''),
    ],
    [/\bx\s?(\d{1,2})\b|\b(\d{1,2})\s?x\b/, (m) => Number(m[1] ?? m[2])],
  ]);
  return capQuantity(n);
}

/** Parse a request. `now` sets "today" / "this weekend" (local time of the device); default: new Date(). */
export function parseAgentRequest(text: string, now: Date = new Date()): AgentIntent {
  const typed = (text ?? '').trim();
  const norm = normalize(typed);
  const c = new Cutter(` ${canonPhrases(norm)} `);

  // "#4", "event 4", "event number 4", "event #4"
  const idMatch = c.find(/(?:\bevent\s*(?:number|num|no\.?|id)?\s*#?\s*|#\s*)(\d{1,12})\b/);
  if (idMatch) c.cut(idMatch);
  const eventId = idMatch ? BigInt(idMatch[1] ?? '0') : null;

  const maxPrice = parsePriceLimit(c);

  // the coin to pay with ("with bnb", "in usdt"): the first one named; a price limit's unit was cut above
  let coin: string | null = null;
  let coinAt = Infinity;
  for (const [re, symbol] of COINS) {
    const m = c.find(re);
    if (m && m.index < coinAt) {
      coinAt = m.index;
      coin = symbol;
    }
  }
  // bare price mentions ("2 usdt", "$1") are not quantities
  c.cutAll(/\$\s*\d+(?:\.\d+)?|\b\d+(?:\.\d+)?\s*(?:\$|usd\b|dollars?\b|bucks\b|bnb\b|usdt\b|usdc\b|usd1\b|fdusd\b)/g);
  c.cutAll(COIN_WORDS);

  const when = parseWhen(c, now);
  const quantity = parseQuantity(c);

  c.cutAll(/\bas soon as\b/g);
  const free =
    (/\bfree\b(?!\s+(?:up|seats?|spots?|places?|slots?))/.test(norm) && !/\b(?:seats?|spots?|places?|one)\s+(?:is|are|gets?|becomes?|comes?)\s+free\b/.test(norm)) ||
    /\b(?:for nothing|no cost|zero cost|costs nothing|gratis)\b/.test(norm);
  const cheapest = CHEAPEST_RE.test(norm);
  const soonest = SOONEST_RE.test(c.s);
  const words = contentTokens(c.s, true);

  // kinds read the request with phrases canonicalized ("ask me anything" is an event, not "anything")
  const k = canonPhrases(norm);
  const hasTickets = TICKETS_RE.test(k) && !BOOK_MY_RE.test(k);
  const hasWatch = WATCH_RE.test(k);
  const hasBook = BOOK_RE.test(k);
  const hasFind = FIND_RE.test(k) || free || cheapest || ((when !== null || maxPrice !== null || soonest) && words.length === 0 && eventId === null);
  const named = eventId !== null || words.length > 0;

  let kind: AgentIntentKind;
  if (!/[a-z0-9]/.test(norm)) kind = 'help';
  else if (hasTickets) kind = 'tickets';
  else if (hasWatch) kind = 'watch';
  else if (HELP_ANY.test(k) && !hasBook && eventId === null) kind = 'help';
  else if (hasBook) kind = FIND_RE.test(k) && !named && quantity === null ? 'find' : 'book';
  else if (hasFind) kind = FIND_VERB.test(k) && quantity !== null && named ? 'book' : 'find';
  else if (named && !HELP_START.test(k)) kind = 'book';
  else kind = 'help';

  return { kind, text: typed, quantity, coin, free, cheapest, soonest, maxPrice, when, eventId, words };
}

// ------------------------------------------------------------------ matching

const CLOSED_STATES: readonly SaleState[] = ['canceled', 'sales-ended', 'organizer-revoked'];

function isOpenEvent(e: AgentMatchable, nowSec: number): boolean {
  return !e.isPast && e.startsAt > nowSec && !CLOSED_STATES.includes(e.saleState);
}

function closedNote(e: AgentMatchable, nowSec: number): string | null {
  if (e.saleState === 'canceled') return 'It was canceled.';
  if (e.saleState === 'organizer-revoked') return "Its organizer's access was revoked, so it can't be booked.";
  if (e.isPast || e.startsAt <= nowSec) return `It already started (${formatAgentTime(e.startsAt)}).`;
  if (e.saleState === 'sales-ended') return 'Its sales have ended.';
  return null;
}

function detailString(e: AgentMatchable, keys: readonly string[]): string {
  const json = e.details?.json;
  if (!json) return '';
  for (const k of keys) {
    const v = json[k];
    if (typeof v === 'string' && v.trim()) return v.slice(0, 500);
  }
  return '';
}

interface EventText {
  name: string[];
  venue: string[];
  description: string[];
}

function eventText(e: AgentMatchable): EventText {
  return {
    name: contentTokens(e.name),
    venue: contentTokens(e.venue ?? detailString(e, ['venue', 'location'])),
    description: contentTokens(e.description ?? detailString(e, ['description', 'summary'])),
  };
}

interface Scored<E> {
  event: E;
  /** nameScore plus the venue / description tie-breakers */
  score: number;
  /** evidence from the event's name; venue and description hits never count here */
  nameScore: number;
  /** user word → how it matched the name */
  nameHits: { word: string; hit: Hit }[];
  venueHits: string[];
  descHits: string[];
}

/** Venue and description hits only break ties: a name match always outranks them ("call", "online", "meet link"). */
const VENUE_WEIGHT = 0.05;
const DESCRIPTION_WEIGHT = 0.02;

function scoreEvents<E extends AgentMatchable>(words: readonly string[], events: readonly E[], texts: Map<E, EventText>): Scored<E>[] {
  const textOf = (e: E): EventText => {
    let t = texts.get(e);
    if (!t) texts.set(e, (t = eventText(e)));
    return t;
  };
  // a word in many names ("zylo") says little about which one is meant
  const df = new Map<string, number>();
  for (const w of words) df.set(w, events.filter((e) => wordHit(w, textOf(e).name)).length);
  return events.map((event) => {
    const t = textOf(event);
    const s: Scored<E> = { event, score: 0, nameScore: 0, nameHits: [], venueHits: [], descHits: [] };
    let tie = 0;
    for (const w of words) {
      const n = wordHit(w, t.name);
      const v = wordHit(w, t.venue);
      const d = wordHit(w, t.description);
      if (n) {
        s.nameScore += (3 * n.score) / Math.max(df.get(w) ?? 1, 1);
        s.nameHits.push({ word: w, hit: n });
      } else if (v) s.venueHits.push(w);
      else if (d) s.descHits.push(w);
      tie += Math.max(v ? VENUE_WEIGHT * v.score : 0, d ? DESCRIPTION_WEIGHT * d.score : 0);
    }
    if (words.length > 1 && s.nameHits.length === words.length) s.nameScore += 1;
    s.score = s.nameScore + tie;
    return s;
  });
}

function priceGroup(e: AgentMatchable): number {
  if (e.price === 0n) return 0;
  if (e.anyUsd || e.token.usd) return 1;
  if (e.token.native) return 2;
  return 3;
}

function price18(e: AgentMatchable): bigint {
  const d = e.token.decimals;
  return d <= 18 ? e.price * 10n ** BigInt(18 - d) : e.price / 10n ** BigInt(d - 18);
}

function cmpTime(a: AgentMatchable, b: AgentMatchable): number {
  return a.startsAt - b.startsAt || (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0);
}

function cmpPrice(a: AgentMatchable, b: AgentMatchable): number {
  const g = priceGroup(a) - priceGroup(b);
  if (g !== 0) return g;
  const pa = price18(a);
  const pb = price18(b);
  return pa < pb ? -1 : pa > pb ? 1 : 0;
}

const USD_COINS = ['USDT', 'USDC', 'USD1', 'FDUSD'];

function acceptsCoin(e: AgentMatchable, coin: string): boolean {
  if (e.price === 0n) return true;
  if (coin === 'BNB') return e.token.native;
  if (e.anyUsd) return USD_COINS.includes(coin);
  return e.token.symbol.toUpperCase() === coin;
}

function acceptedText(e: AgentMatchable): string {
  if (e.token.native) return 'only BNB';
  if (e.anyUsd) return 'US dollar stablecoins (USDT, USDC, USD1 or FDUSD)';
  return `only ${e.token.symbol}`;
}

/** "“Zylo community call #1” takes only BNB, so you'll pay in BNB" (the coin named is a preference). */
function coinNote(e: AgentMatchable, coin: string): string {
  if (e.token.native) return `${quote(e.name)} takes only BNB, so you'll pay in BNB`;
  if (e.anyUsd) return `${quote(e.name)} takes ${acceptedText(e)}, not ${coin}, so you'll pay in one of those`;
  return `${quote(e.name)} takes only ${e.token.symbol}, so you'll pay in ${e.token.symbol}`;
}

function matchReasons<E extends AgentMatchable>(s: Scored<E>): string[] {
  const out: string[] = [];
  if (s.nameHits.length) out.push(`Matched ${quote(displayWords(s.nameHits.map((h) => h.word)))} in the name`);
  for (const { word, hit } of s.nameHits) {
    if (hit.kind === 'typo') out.push(`Read ${quote(word)} as ${quote(displayWord(hit.token))}`);
    else if (hit.kind === 'synonym') out.push(`Took ${quote(displayWord(word))} to mean ${quote(displayWord(hit.token))}`);
  }
  if (s.venueHits.length) out.push(`Matched ${quote(displayWords(s.venueHits))} in the venue`);
  if (s.descHits.length) out.push(`Matched ${quote(displayWords(s.descHits))} in the description`);
  return out;
}

/**
 * Find the event(s) an intent means. Past, canceled, ended and revoked events are skipped unless
 * the guest named the event by id. `nowSec` defaults to Date.now()/1000.
 */
export function matchAgentEvents<E extends AgentMatchable>(intent: AgentIntent, events: readonly E[], nowSec?: number): AgentMatch<E> {
  const now = nowSec ?? Math.floor(Date.now() / 1000);
  const out: AgentMatch<E> = { picked: null, candidates: [], reasons: [], relaxed: [] };
  if (intent.kind === 'tickets' || intent.kind === 'help') return out;
  const wantsOne = intent.kind === 'book' || intent.kind === 'watch';
  const texts = new Map<E, EventText>();

  // named by id
  if (intent.eventId !== null) {
    const id = intent.eventId;
    const byId = events.find((e) => e.eventId === id) ?? null;
    // "community call #1": the number may be part of a name rather than an event id
    if (intent.words.length) {
      const hashRe = new RegExp(`#\\s*${id.toString()}(?!\\d)`);
      const withHash = events.filter((e) => e !== byId && hashRe.test(e.name));
      if (withHash.length) {
        const pool = byId ? [...withHash, byId] : withHash;
        const scored = scoreEvents(intent.words, pool, texts).sort((a, b) => b.score - a.score);
        const top = scored[0];
        const idScore = byId ? (scored.find((x) => x.event === byId)?.score ?? 0) : 0;
        if (top && top.event !== byId && top.score > idScore) {
          out.candidates = [top.event];
          if (wantsOne) out.picked = top.event;
          out.reasons.push(`Read ${quote(`#${id}`)} as part of the name ${quote(top.event.name)}`, ...matchReasons(top));
          const why = closedNote(top.event, now);
          if (why) out.reasons.push(why);
          if (intent.coin && !acceptsCoin(top.event, intent.coin)) out.reasons.push(coinNote(top.event, intent.coin));
          return out;
        }
      }
    }
    if (byId) {
      out.candidates = [byId];
      if (wantsOne) out.picked = byId;
      out.reasons.push(`You named event #${id}: ${quote(byId.name)}`);
      const why = closedNote(byId, now);
      if (why) out.reasons.push(why);
      if (intent.coin && !acceptsCoin(byId, intent.coin)) out.reasons.push(coinNote(byId, intent.coin));
      return out;
    }
    out.relaxed.push(`There's no event #${id}, so I looked at all upcoming events`);
  }

  const open = events.filter((e) => isOpenEvent(e, now));
  if (!open.length) {
    out.reasons.push(events.length ? 'Nothing coming up is open for booking right now' : 'There are no events yet');
    return out;
  }

  // the words first: they say which event; the filters then narrow (or are relaxed)
  let pool: E[] = open;
  let scores: Map<E, Scored<E>> | null = null;
  let nameMatched = false;
  if (intent.words.length) {
    const scored = scoreEvents(intent.words, open, texts).filter((s) => s.score > 0);
    // a name match beats any number of venue / description hits: those only break ties
    const byName = scored.filter((s) => s.nameScore > 0);
    nameMatched = byName.length > 0;
    const hits = nameMatched ? byName : scored;
    if (hits.length) {
      scores = new Map(hits.map((s) => [s.event, s]));
      pool = hits.map((s) => s.event);
    } else {
      out.relaxed.push(`Nothing matched ${quote(displayWords(intent.words))}, so I looked at everything coming up`);
    }
  }

  const single = (list: readonly E[]): E | null => (list.length === 1 ? (list[0] ?? null) : null);
  const filters: { on: boolean; keep: (e: E) => boolean; applied: string; relaxed: (list: readonly E[]) => string }[] = [
    {
      on: intent.when !== null,
      keep: (e) => !!intent.when && e.startsAt >= intent.when.from && e.startsAt < intent.when.to,
      applied: `Only events ${intent.when?.label ?? ''}`,
      relaxed: (list) => {
        const one = single(list);
        return one
          ? `${quote(one.name)} isn't ${intent.when?.label ?? ''} (it's ${formatAgentTime(one.startsAt)})`
          : `No events ${intent.when?.label ?? ''}, so I looked at all upcoming ones`;
      },
    },
    {
      on: intent.free,
      keep: (e) => e.price === 0n,
      applied: 'Only free events',
      relaxed: (list) => {
        const one = single(list);
        return one ? `${quote(one.name)} isn't free (${formatAgentPrice(one)})` : 'No free events matched, so I included paid ones';
      },
    },
    {
      on: intent.maxPrice !== null,
      keep: (e) => {
        const l = intent.maxPrice;
        if (!l || e.price === 0n || !limitApplies(e, l)) return true;
        return e.price <= limitUnits(l, e.token.decimals);
      },
      applied: intent.maxPrice ? `Only events up to ${limitText(intent.maxPrice)} a ticket` : '',
      relaxed: (list) => {
        const one = single(list);
        const l = intent.maxPrice ? limitText(intent.maxPrice) : '';
        return one ? `${quote(one.name)} costs ${formatAgentPrice(one)}, over ${l}` : `Nothing under ${l}, so I included pricier ones`;
      },
    },
    {
      // the coin narrows a search; for a booking whose name says which event, it is only a preference
      on: intent.coin !== null && (intent.kind === 'find' || !nameMatched),
      keep: (e) => !!intent.coin && acceptsCoin(e, intent.coin),
      applied: `Only events you can pay with ${intent.coin ?? ''}`,
      relaxed: (list) => {
        const one = single(list);
        return one ? `${quote(one.name)} takes ${acceptedText(one)}, not ${intent.coin ?? ''}` : `Nothing takes ${intent.coin ?? ''}, so I included events paid in other coins`;
      },
    },
  ];
  for (const f of filters) {
    if (!f.on) continue;
    const next = pool.filter(f.keep);
    if (next.length) {
      pool = next;
      out.reasons.push(f.applied);
    } else {
      out.relaxed.push(f.relaxed(pool));
    }
  }
  if (intent.maxPrice) {
    const l = intent.maxPrice;
    const unchecked = pool.filter((e) => e.price > 0n && !limitApplies(e, l));
    for (const e of unchecked.slice(0, 3)) out.reasons.push(`Can't compare ${quote(e.name)} (${formatAgentPrice(e)}) with ${limitText(l)}`);
  }

  // order
  const scoreOf = (e: E): number => scores?.get(e)?.score ?? 0;
  let ranked: E[];
  if (intent.kind === 'find') {
    ranked = [...pool].sort(intent.cheapest ? (a, b) => cmpPrice(a, b) || cmpTime(a, b) : cmpTime);
  } else if (scores) {
    ranked = [...pool].sort((a, b) => scoreOf(b) - scoreOf(a) || (intent.cheapest ? cmpPrice(a, b) : 0) || cmpTime(a, b));
  } else {
    ranked = [...pool].sort(intent.cheapest ? (a, b) => cmpPrice(a, b) || cmpTime(a, b) : cmpTime);
  }
  if (intent.cheapest) {
    out.reasons.push('Cheapest first');
    const groups = new Set(ranked.filter((e) => e.price > 0n).map(priceGroup));
    if (groups.size > 1) out.reasons.push("Dollar and BNB prices aren't compared directly: free first, then dollars, then BNB");
  } else if (intent.soonest || intent.kind === 'find') {
    out.reasons.push('Soonest first');
  }

  out.candidates = ranked.slice(0, 8);
  const top = ranked[0] ?? null;
  const second = ranked[1] ?? null;

  if (wantsOne && top) {
    let clear = second === null;
    if (!clear && scores) {
      const a = scoreOf(top);
      const b = scoreOf(second as E);
      clear = a >= 1.5 * b && a - b >= 0.5;
    } else if (!clear && intent.cheapest) {
      clear = priceGroup(top) === priceGroup(second as E) && cmpPrice(top, second as E) < 0;
    } else if (!clear && intent.soonest) {
      clear = top.startsAt < (second as E).startsAt;
    }
    if (clear) out.picked = top;
  }

  const lead = out.picked ?? (scores && top ? top : null);
  if (lead && scores) {
    const s = scores.get(lead);
    if (s) out.reasons.push(...matchReasons(s));
  }
  if (out.picked && intent.coin && !acceptsCoin(out.picked, intent.coin)) out.reasons.push(coinNote(out.picked, intent.coin));
  if (wantsOne && !out.picked && out.candidates.length > 1) {
    out.reasons.push(`${out.candidates.length} events could fit: pick one`);
  }
  return out;
}

/** One line restating what the agent understood: "Book 2 tickets · “community call” · pay with BNB". */
export function describeAgentIntent(intent: AgentIntent): string {
  if (intent.kind === 'help') return 'Show what I can do';
  if (intent.kind === 'tickets') return 'Show your tickets';
  const parts: string[] = [];
  const id = intent.eventId !== null ? `#${intent.eventId.toString()}` : null;
  const named = intent.words.length ? quote(displayWords(intent.words)) : null;
  const target = named && id ? `${named} (${id})` : named ?? (id ? `event ${id}` : null);
  if (intent.kind === 'find') {
    parts.push(intent.free ? 'Find free events' : 'Find events');
    if (target) parts.push(target);
  } else {
    const q = intent.quantity ?? 1;
    const tickets = `${q} ticket${q === 1 ? '' : 's'}`;
    parts.push(intent.kind === 'watch' ? `Watch and book ${tickets} when possible` : `Book ${tickets}`);
    if (target) parts.push(target);
    if (intent.free) parts.push('free');
  }
  if (intent.when) parts.push(intent.when.label);
  if (intent.maxPrice) parts.push(`up to ${limitText(intent.maxPrice)}`);
  if (intent.cheapest) parts.push('cheapest first');
  else if (intent.soonest) parts.push('soonest first');
  if (intent.coin) parts.push(`pay with ${intent.coin}`);
  return parts.join(' · ');
}

// ------------------------------------------------------------------ planning (pure; reads are passed in)

/** A coin the agent may pay with (TokenInfo satisfies `token`). */
export interface AgentCoin {
  address: string;
  symbol: string;
  decimals: number;
  native: boolean;
  usd?: boolean;
}

export interface AgentCoinOption {
  token: AgentCoin;
  /** the wallet's balance of it; null when unknown */
  balance: bigint | null;
}

/**
 * Which coin pays a US-dollar event: the coin the guest named when the event accepts it, else the
 * first with enough balance, else the first. `note` explains a fallback ("USDC isn't accepted
 * here, so I picked USDT").
 */
export function pickAgentCoin<T extends AgentCoinOption>(intent: AgentIntent, options: readonly T[], amount: bigint): { pick: T | null; note: string | null } {
  const first = options[0];
  if (!first) return { pick: null, note: null };
  const named = intent.coin ? options.find((o) => o.token.symbol.toUpperCase() === intent.coin) : undefined;
  if (named) return { pick: named, note: null };
  const unaccepted = intent.coin ? `${intent.coin} isn't accepted here` : null;
  if (options.length === 1) return { pick: first, note: unaccepted ? `${unaccepted}, so I'll pay with ${first.token.symbol}.` : null };
  if (amount <= 0n) return { pick: first, note: unaccepted ? `${unaccepted}, so I picked ${first.token.symbol}.` : null };
  const covering = options.find((o) => o.balance !== null && o.balance >= amount);
  const pick = covering ?? first;
  const sym = pick.token.symbol;
  if (unaccepted) {
    return { pick, note: covering ? `${unaccepted}, so I picked ${sym}, which your balance covers.` : `${unaccepted}, so I picked ${sym}.` };
  }
  if (covering && covering !== first) {
    const short = first.balance !== null ? `Your ${first.token.symbol} balance is short, so` : '';
    return { pick, note: short ? `${short} I picked ${sym}.` : `I picked ${sym} because your balance covers it.` };
  }
  if (!covering && options.some((o) => o.balance !== null)) {
    return { pick, note: `None of your coins covers this yet, so I picked ${sym}; top up before you confirm.` };
  }
  return { pick, note: null };
}

/** What the planner reads about the wallet for one event (BookingAllowance satisfies it). */
export interface AgentAllowance {
  isAgentIdHolder: boolean;
  perWalletCap: number;
  held: number;
  remaining: number;
}

/** The event fields the planner reads (EventView / BookingEvent satisfy it). */
export interface AgentPlannable extends AgentMatchable {
  capacity: number;
  available: number;
  perWalletCap: number;
  salesStart: number;
  salesEnd: number;
  returnsCloseAt: number;
  settlesAt: number;
  refundOnReturn: bigint;
  returnFeeBps: number;
  waitlistLength: number;
  canceled: boolean;
  paused: boolean;
  organizerActive: boolean;
  details: { hashMatches: boolean | null };
}

export type AgentCheckId = 'agent-id' | 'sale' | 'seats' | 'limit' | 'price' | 'balance' | 'refund' | 'details';
export type AgentCheckStatus = 'ok' | 'warn' | 'fail' | 'unknown';

/** One line of the agent's visible trace: "Agent ID · verified on this wallet". */
export interface AgentCheck {
  id: AgentCheckId;
  label: string;
  detail: string;
  status: AgentCheckStatus;
  /**
   * Set on 'fail' checks only: 'blocks' when this wallet can't book it at all (no Agent ID, at
   * the limit, canceled, ended, short balance), 'watch' when it can become possible (sales not
   * open yet, paused, sold out).
   */
  effect?: 'blocks' | 'watch';
}

export interface AgentPlanInput<E extends AgentPlannable> {
  intent: AgentIntent;
  event: E;
  /** null when no wallet is linked yet or it isn't read yet: the checks say so ('unknown') */
  allowance: AgentAllowance | null;
  /** the coin that pays: BNB, the event's token, or the pick for a US-dollar event; null while unknown */
  coin: AgentCoin | null;
  /** the wallet's balance of `coin`; null when unknown */
  balance: bigint | null;
  nowSec: number;
}

export interface AgentPlan {
  /** tickets planned: the ask (1 when unsaid), clamped to the wallet's limit and the seats left */
  quantity: number;
  /** price × quantity, in the price unit of the event */
  total: bigint;
  /** in a fixed order: agent-id, sale, seats, limit, price, balance, refund, details */
  checks: AgentCheck[];
  /**
   * ready: hand the booking to the wallet now. watch: not possible yet but can become possible
   * (sales not open yet, sold out). blocked: can't be booked by this wallet (no Agent ID, at the
   * limit, canceled, ended).
   */
  verdict: 'ready' | 'watch' | 'blocked';
  /** the plain reason when not ready ("Sales open Fri 11 Dec, 20:00") */
  reason: string | null;
  /** changes to the ask: 'You asked for 3; your limit is 2, so I planned 2.' */
  adjustments: string[];
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function coinAmount(amount: bigint, coin: AgentCoin): string {
  return `${formatUnits(amount, coin.decimals)} ${coin.symbol}`;
}

/** The event's total in the paying coin's units (US-dollar prices have 18 decimals; a coin may differ). */
function inCoinUnits(total: bigint, e: AgentPlannable, coin: AgentCoin): bigint {
  if (!e.anyUsd || coin.decimals === e.token.decimals) return total;
  return coin.decimals > e.token.decimals ? total * 10n ** BigInt(coin.decimals - e.token.decimals) : total / 10n ** BigInt(e.token.decimals - coin.decimals);
}

/** Check one booking against everything the chain will enforce, before the wallet sees it. */
export function planAgentBooking<E extends AgentPlannable>(input: AgentPlanInput<E>): AgentPlan {
  const { intent, event: e, allowance, coin, balance, nowSec } = input;
  const fmt = (s: number) => formatAgentTime(s);
  const amt = (x: bigint) => formatAgentAmount(x, e);
  const checks: AgentCheck[] = [];
  const adjustments: string[] = [];
  const add = (id: AgentCheckId, label: string, status: AgentCheckStatus, detail: string, effect?: 'blocks' | 'watch') =>
    checks.push({ id, label, detail, status, ...(status === 'fail' && effect ? { effect } : {}) });

  // quantity: the ask (1 when unsaid), clamped to the wallet's limit, the seats left and the cap
  const ask = Math.max(1, Math.floor(intent.quantity ?? 1));
  const cap = allowance?.perWalletCap || e.perWalletCap;
  let quantity = ask;
  if (allowance && allowance.isAgentIdHolder && allowance.remaining > 0 && quantity > allowance.remaining) {
    adjustments.push(
      allowance.held > 0
        ? `You asked for ${ask}; you already hold ${allowance.held} of ${cap}, so I planned ${allowance.remaining}.`
        : `You asked for ${ask}; your limit is ${allowance.remaining}, so I planned ${allowance.remaining}.`,
    );
    quantity = allowance.remaining;
  }
  if (e.available > 0 && quantity > e.available) {
    adjustments.push(`You asked for ${ask}; only ${plural(e.available, 'seat is', 'seats are')} left, so I planned ${e.available}.`);
    quantity = e.available;
  }
  if (cap > 0 && quantity > cap) {
    adjustments.push(`You asked for ${ask}; the limit is ${cap} per wallet, so I planned ${cap}.`);
    quantity = cap;
  }
  quantity = Math.max(1, quantity);
  const total = e.price * BigInt(quantity);

  // 1. Agent ID
  if (!allowance) add('agent-id', 'Agent ID', 'unknown', 'Link your phone so I can check your wallet');
  else if (!allowance.isAgentIdHolder) add('agent-id', 'Agent ID', 'fail', "This wallet has no Binance Agent ID, so it can't book", 'blocks');
  else add('agent-id', 'Agent ID', 'ok', 'Verified on this wallet');

  // 2. sale
  if (e.canceled) add('sale', 'Sale', 'fail', 'The organizer canceled this event', 'blocks');
  else if (!e.organizerActive) add('sale', 'Sale', 'fail', "The organizer's access was revoked, so this event can't be booked", 'blocks');
  else if (nowSec >= e.startsAt) add('sale', 'Sale', 'fail', `It already started (${fmt(e.startsAt)})`, 'blocks');
  else if (nowSec >= e.salesEnd) add('sale', 'Sale', 'fail', `Sales ended ${fmt(e.salesEnd)}`, 'blocks');
  else if (e.paused) add('sale', 'Sale', 'fail', 'The organizer paused sales for now', 'watch');
  else if (nowSec < e.salesStart) add('sale', 'Sale', 'fail', `Sales open ${fmt(e.salesStart)}`, 'watch');
  else add('sale', 'Sale', 'ok', `On sale until ${fmt(Math.min(e.salesEnd, e.startsAt))}`);

  // 3. seats
  if (e.available <= 0) {
    const queue = e.waitlistLength > 0 ? `${plural(e.waitlistLength, 'person is', 'people are')} on the waitlist` : 'the waitlist is empty';
    add('seats', 'Seats', 'fail', `Sold out; ${queue}`, 'watch');
  } else if (ask > e.available) {
    add('seats', 'Seats', 'warn', `Only ${e.available} of ${e.capacity} left`);
  } else {
    add('seats', 'Seats', 'ok', `${e.available} of ${e.capacity} left`);
  }

  // 4. the wallet's limit
  if (!allowance) add('limit', 'Your limit', 'unknown', `Up to ${cap} per wallet; I'll check yours once your phone is linked`);
  else if (!allowance.isAgentIdHolder) add('limit', 'Your limit', 'unknown', `Up to ${cap} per wallet once it holds an Agent ID`);
  else if (allowance.remaining <= 0) {
    add(
      'limit',
      'Your limit',
      'fail',
      allowance.held >= cap ? `You already hold ${allowance.held} of ${cap}` : `This wallet has used its limit of ${cap} for this event`,
      'blocks',
    );
  } else if (ask > allowance.remaining) {
    add('limit', 'Your limit', 'warn', `You can book ${allowance.remaining} more (you hold ${allowance.held} of ${cap})`);
  } else {
    add('limit', 'Your limit', 'ok', `You hold ${allowance.held} of ${cap}; this books ${quantity}`);
  }

  // 5. price
  if (e.price === 0n) add('price', 'Price', 'ok', 'Free: you pay only the network fee');
  else {
    const line = `${quantity} × ${amt(e.price)} = ${amt(total)}`;
    const l = intent.maxPrice;
    if (l && limitApplies(e, l) && total > limitUnits(l, e.token.decimals)) {
      add('price', 'Price', 'fail', `${line}, over your ${limitText(l)} limit`, 'blocks');
    } else if (l && !limitApplies(e, l)) {
      add('price', 'Price', 'ok', `${line} (priced in ${e.token.native ? 'BNB' : e.token.symbol}, so I can't compare it with ${limitText(l)})`);
    } else {
      add('price', 'Price', 'ok', line);
    }
  }

  // 6. balance
  if (e.price === 0n) add('balance', 'Balance', 'ok', 'Free: nothing to pay');
  else if (!coin || balance === null || isAnyUsd(coin.address)) add('balance', 'Balance', 'unknown', "Your wallet's preview checks the balance before you confirm");
  else {
    const need = inCoinUnits(total, e, coin);
    if (balance < need) add('balance', 'Balance', 'fail', `You have ${coinAmount(balance, coin)}; this needs ${coinAmount(need, coin)}`, 'blocks');
    else if (coin.native && balance - need < AGENT_GAS_MARGIN_WEI) {
      add('balance', 'Balance', 'warn', `You have ${coinAmount(balance, coin)}; after ${coinAmount(need, coin)} there may not be enough left for the network fee`);
    } else add('balance', 'Balance', 'ok', `You have ${coinAmount(balance, coin)}; this needs ${coinAmount(need, coin)}`);
  }

  // 7. refund
  const until = fmt(e.returnsCloseAt + 1);
  if (nowSec > e.returnsCloseAt) add('refund', 'Refund', 'warn', `Returns closed ${fmt(e.returnsCloseAt)}: this booking is final unless the organizer cancels`);
  else if (e.price === 0n) add('refund', 'Refund', 'ok', `Free: return it before ${until} to give the seat back`);
  else if (e.returnFeeBps === 0) add('refund', 'Refund', 'ok', `Full refund if you return it before ${until}`);
  else {
    const pct = (e.returnFeeBps / 100).toFixed(2).replace(/\.?0+$/, '');
    add('refund', 'Refund', 'ok', `Return it before ${until} to get ${amt(e.refundOnReturn * BigInt(quantity))} back (${pct}% return fee)`);
  }

  // 8. details
  const h = e.details.hashMatches;
  if (h === false) add('details', 'Details', 'warn', "The event details don't match their on-chain hash");
  else if (h === true) add('details', 'Details', 'ok', 'Event details match the on-chain hash');
  else add('details', 'Details', 'unknown', 'No on-chain hash to check the details against');

  const blocking = checks.find((c) => c.status === 'fail' && c.effect === 'blocks');
  const watching = checks.find((c) => c.status === 'fail' && c.effect === 'watch');
  const verdict: AgentPlan['verdict'] = blocking ? 'blocked' : watching ? 'watch' : 'ready';
  return { quantity, total, checks, verdict, reason: (blocking ?? watching)?.detail ?? null, adjustments };
}
