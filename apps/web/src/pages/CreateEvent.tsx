import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { formatUnits, parseEther, type Address } from 'viem';
import { ActionPanel } from '../components/ActionPanel.tsx';
import { Icon, type IconName } from '../components/Icon.tsx';
import { ConsoleShell, RequireSession } from '../components/Shell.tsx';
import { DateTimeField, Select } from '../components/pickers.tsx';
import { Cover, humanLeft, Note } from '../components/ui.tsx';
import { usePrepare } from '../components/usePrepare.ts';
import { shellQuote, zyloNetworkFlag } from '../lib/calls.ts';
import { readEventCount, readEventsOf, requireTarget } from '../lib/data.ts';
import { formatDateTime, formatMoney, nowSec, plural } from '../lib/format.ts';
import { useDocumentTitle, useLive, useNow, useUsdStablecoins } from '../lib/hooks.tsx';
import {
  ANY_USD,
  BNB_TOKEN,
  coinList,
  computeSettlesAt,
  detailsDataURI,
  MAX_EVENT_NAME_BYTES,
  MAX_RETURN_FEE_BPS,
  parseUsd,
  prepareCreateEvent,
  returnsCloseAt,
  settlementPolicy,
  USD_PRICE,
  validateEventParams,
  type TokenInfo,
} from '../lib/sdk.ts';
import { useSession } from '../lib/session.tsx';
import { DEFAULT_THEME, THEMES, tintOf, type ThemeId } from '../lib/themes.ts';

export default function CreateEvent() {
  useDocumentTitle('Create event · Zylo console');
  const [theme, setTheme] = useState<ThemeId>(DEFAULT_THEME);
  return (
    <ConsoleShell tint={tintOf(theme)}>
      <RequireSession need="organizer">
        <CreateForm theme={theme} setTheme={setTheme} />
      </RequireSession>
    </ConsoleShell>
  );
}

// ------------------------------------------------------------------ form model

interface Form {
  name: string;
  startsAt: string;
  salesOpen: 'now' | 'at';
  salesStart: string;
  salesClose: 'start' | 'at';
  salesEnd: string;
  venue: string;
  city: string;
  description: string;
  url: string;
  free: boolean;
  /** what the price is in: BNB, or US dollars (guests pay with any accepted stablecoin) */
  currency: 'bnb' | 'usd';
  /** BNB price */
  price: string;
  /** US-dollar price */
  priceUsd: string;
  capacity: string;
  cap: string;
  refund: 'preset' | 'custom';
  refundHours: string;
  feePct: string;
  returnDeadline: string;
  offerMinutes: string;
}

function toLocalInput(sec: number): string {
  const d = new Date(sec * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromLocalInput(v: string): number | null {
  if (!v) return null;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? Math.floor(t / 1000) : null;
}

function defaultForm(): Form {
  const d = new Date();
  d.setDate(d.getDate() + 14);
  d.setHours(19, 30, 0, 0);
  const start = Math.floor(d.getTime() / 1000);
  return {
    name: '',
    startsAt: toLocalInput(start),
    salesOpen: 'now',
    salesStart: toLocalInput(nowSec() + 3600),
    salesClose: 'start',
    salesEnd: toLocalInput(start - 3600),
    venue: '',
    city: '',
    description: '',
    url: '',
    free: false,
    currency: 'bnb',
    price: '0.01',
    priceUsd: '5',
    capacity: '100',
    cap: '2',
    refund: 'preset',
    refundHours: '3',
    feePct: '10',
    returnDeadline: toLocalInput(start - 2 * 86_400),
    offerMinutes: '30',
  };
}

interface Derived {
  startsAt: number | null;
  salesStart: number | null;
  salesEnd: number | null;
  returnDeadline: number | null;
  returnFeeBps: number;
  /** priced in US dollars (never for free events: they stay BNB at 0) */
  usd: boolean;
  /** per ticket: wei, or 18-decimal dollars when usd */
  price: bigint | null;
  capacity: number;
  cap: number;
  offerWindow: number;
}

function derive(f: Form, now: number): Derived {
  const startsAt = fromLocalInput(f.startsAt);
  const salesStart = f.salesOpen === 'now' ? now : fromLocalInput(f.salesStart);
  const salesEnd = f.salesClose === 'start' ? startsAt : fromLocalInput(f.salesEnd);
  const hours = Number(f.refundHours);
  const returnDeadline = f.refund === 'preset' ? (startsAt !== null && Number.isFinite(hours) ? startsAt - Math.round(hours * 3600) : null) : fromLocalInput(f.returnDeadline);
  const returnFeeBps = f.refund === 'preset' ? 0 : Math.round(Number(f.feePct) * 100);
  const usd = !f.free && f.currency === 'usd';
  let price: bigint | null = 0n;
  if (usd) {
    try {
      price = parseUsd(f.priceUsd);
    } catch {
      price = null;
    }
  } else if (!f.free) {
    try {
      price = /^\d+(\.\d{1,18})?$/.test(f.price.trim()) ? parseEther(f.price.trim()) : null;
    } catch {
      price = null;
    }
  }
  return {
    startsAt,
    salesStart,
    salesEnd,
    returnDeadline,
    returnFeeBps,
    usd,
    price,
    capacity: Number(f.capacity),
    cap: Number(f.cap),
    offerWindow: Math.round(Number(f.offerMinutes) * 60),
  };
}

type Field = keyof Form;

function validate(f: Form, d: Derived, now: number, coins: readonly TokenInfo[] | undefined): Partial<Record<Field, string>> {
  const e: Partial<Record<Field, string>> = {};
  const nameBytes = new TextEncoder().encode(f.name.trim()).length;
  if (nameBytes === 0) e.name = 'Give the event a name.';
  else if (nameBytes > MAX_EVENT_NAME_BYTES) e.name = `Keep the name under ${MAX_EVENT_NAME_BYTES} bytes (now ${nameBytes}).`;
  if (d.startsAt === null) e.startsAt = 'Pick when the event starts.';
  else if (d.startsAt <= now + 300) e.startsAt = 'The event must start in the future.';
  if (f.salesOpen === 'at' && d.salesStart === null) e.salesStart = 'Pick when sales open.';
  if (f.salesClose === 'at') {
    if (d.salesEnd === null) e.salesEnd = 'Pick when sales close.';
    else if (d.startsAt !== null && d.salesEnd > d.startsAt) e.salesEnd = 'Sales must close by the time the event starts.';
    else if (d.salesEnd <= now) e.salesEnd = 'Sales must close in the future.';
  }
  if (d.salesStart !== null && d.salesEnd !== null && d.salesStart >= d.salesEnd) e.salesStart = 'Sales must open before they close.';
  if (d.usd) {
    if (coins !== undefined && coins.length === 0) e.price = 'Prices in US dollars are not available on this network. Price the event in BNB.';
    else if (d.price === null) e.price = 'Enter a price in US dollars, like 5 or 4.50.';
    else if (d.price <= 0n) e.price = 'A price in US dollars must be above $0. For a free event, switch on Free event.';
  } else if (!f.free && (d.price === null || d.price <= 0n)) e.price = 'Enter a price in BNB, like 0.01, or make the event free.';
  if (!Number.isInteger(d.capacity) || d.capacity < 1 || d.capacity > 1_000_000) e.capacity = 'Capacity is a whole number of seats, at least 1.';
  if (!Number.isInteger(d.cap) || d.cap < 1 || d.cap > 65_535) e.cap = 'The limit is a whole number, at least 1.';
  else if (Number.isInteger(d.capacity) && d.cap > d.capacity) e.cap = 'The per-guest limit cannot exceed the capacity.';
  if (f.refund === 'preset') {
    const h = Number(f.refundHours);
    if (!Number.isFinite(h) || h < 0 || h > 24 * 60) e.refundHours = 'Use a number of hours between 0 and 1440.';
  } else {
    const pct = Number(f.feePct);
    if (!Number.isFinite(pct) || pct < 0 || pct * 100 > MAX_RETURN_FEE_BPS) e.feePct = `The return fee can be 0–${MAX_RETURN_FEE_BPS / 100}%.`;
    if (d.returnDeadline === null) e.returnDeadline = 'Pick the last moment for returns.';
    else if (d.startsAt !== null && d.returnDeadline > d.startsAt) e.returnDeadline = 'Returns must close by the start.';
  }
  const ow = Number(f.offerMinutes);
  if (!Number.isFinite(ow) || ow < 5 || ow > 7 * 24 * 60) e.offerMinutes = 'Between 5 minutes and 7 days (10080 minutes).';
  const url = f.url.trim();
  if (url && !/^https:\/\/[^\s]+$/i.test(url)) e.url = 'Use a full https:// link.';
  return e;
}

// ------------------------------------------------------------------ page

function CreateForm({ theme, setTheme }: { theme: ThemeId; setTheme(t: ThemeId): void }) {
  const { session } = useSession();
  const organizer = session!.wallet;
  const now = useNow();
  const [f, setF] = useState<Form>(defaultForm);
  const [tried, setTried] = useState(false);
  const prep = usePrepare();
  const coins = useUsdStablecoins();
  const [submittedAt, setSubmittedAt] = useState<number | null>(null);
  const [sdkProblems, setSdkProblems] = useState<string[]>([]);
  const set = <K extends Field>(k: K, v: Form[K]) => {
    setF((p) => ({ ...p, [k]: v }));
    if (prep.state.kind !== 'idle') prep.reset();
  };

  const d = useMemo(() => derive(f, now), [f, now]);
  const errors = validate(f, d, now, coins);
  // US dollars is offered only where the deployment accepts stablecoins (or it was already picked).
  const offerUsd = !f.free && ((coins?.length ?? 0) > 0 || f.currency === 'usd');
  const unit: TokenInfo = d.usd ? USD_PRICE : BNB_TOKEN;
  const shown = tried ? errors : {};
  const policyWindow = d.startsAt !== null && d.returnDeadline !== null ? { startsAt: d.startsAt, returnDeadline: d.returnDeadline } : null;
  const settlesAt = policyWindow ? computeSettlesAt(policyWindow) : null;
  const refundUntil = policyWindow ? returnsCloseAt(policyWindow) : null;

  const details = useMemo(() => {
    const obj: Record<string, string> = { theme };
    if (f.venue.trim()) obj.venue = f.venue.trim();
    if (f.city.trim()) obj.city = f.city.trim();
    if (f.description.trim()) obj.description = f.description.trim();
    if (f.url.trim()) obj.url = f.url.trim();
    return { json: JSON.stringify(obj), ...detailsDataURI(obj) };
  }, [theme, f.venue, f.city, f.description, f.url]);

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setTried(true);
    if (Object.keys(errors).length > 0) {
      document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    const at = nowSec();
    const params = {
      name: f.name.trim(),
      detailsURI: details.uri,
      detailsHash: details.hash,
      paymentToken: d.usd ? ANY_USD : undefined,
      price: d.price ?? 0n,
      capacity: d.capacity,
      perWalletCap: d.cap,
      returnFeeBps: d.returnFeeBps,
      salesStart: f.salesOpen === 'now' ? at : d.salesStart!,
      salesEnd: d.salesEnd!,
      returnDeadline: d.returnDeadline!,
      startsAt: d.startsAt!,
      offerWindow: d.offerWindow,
    };
    const problems = validateEventParams(params, at);
    setSdkProblems(problems);
    if (problems.length > 0) {
      prep.reset();
      return;
    }
    setSubmittedAt(at);
    await prep.prepare(() => prepareCreateEvent(requireTarget(), params), organizer);
  };

  const cli = useMemo(() => {
    if (prep.state.kind !== 'ready' || submittedAt === null) return '';
    return [
      'zylo organizer create-event',
      `--name ${shellQuote(f.name.trim())}`,
      `--details-json ${shellQuote(details.json)}`,
      d.usd && d.price !== null ? `--price ${formatUnits(d.price, 18)} --currency usd` : `--price ${f.free ? '0' : f.price.trim()}`,
      `--capacity ${d.capacity}`,
      `--cap ${d.cap}`,
      `--return-fee-bps ${d.returnFeeBps}`,
      `--sales-start ${f.salesOpen === 'now' ? 'now' : d.salesStart}`,
      `--sales-end ${d.salesEnd}`,
      `--return-deadline ${d.returnDeadline}`,
      `--starts-at ${d.startsAt}`,
      `--offer-window ${d.offerWindow}`,
      `--from ${organizer}${zyloNetworkFlag()}`,
    ].join(' \\\n  ');
  }, [prep.state.kind, submittedAt, f, d, details.json, organizer]);

  return (
    <form onSubmit={submit} noValidate className="grid grid-cols-1 gap-8 md:grid-cols-[18rem_minmax(0,1fr)] lg:grid-cols-[20rem_minmax(0,1fr)]">
      <aside className="space-y-4 md:sticky md:top-20 md:self-start">
        <Cover theme={theme} seed={f.name.length} title={f.name.trim() || 'Event name'} className="aspect-[2/1] w-full md:aspect-square" />
        <fieldset>
          <legend className="mb-2 flex items-center gap-1.5 text-sm text-[var(--t-muted)]">
            <Icon name="palette" size={15} /> Theme
          </legend>
          <div className="grid grid-cols-4 gap-2 sm:grid-cols-8 md:grid-cols-4">
            {THEMES.map((t, i) => (
              <label key={t.id} className="group cursor-pointer text-center">
                <input type="radio" name="theme" value={t.id} aria-label={t.name} className="peer sr-only" checked={theme === t.id} onChange={() => setTheme(t.id)} />
                <Cover theme={t.id} seed={i} className="aspect-square w-full ring-2 ring-transparent ring-offset-2 ring-offset-[var(--t-bg)] transition group-hover:ring-[var(--t-rule-strong)] peer-checked:ring-[var(--t-fg)] peer-focus-visible:ring-[var(--t-focus)]" rounded="rounded-xl" />
                <span className="mt-1 block text-[0.7rem] text-[var(--t-muted)] peer-checked:text-[var(--t-fg)]">{t.name}</span>
              </label>
            ))}
          </div>
          <p className="mt-2 text-xs text-[var(--t-faint)]">Covers are drawn from the theme; only its name is stored with the event.</p>
        </fieldset>
      </aside>

      <div className="min-w-0 space-y-6">
        <div>
          <label htmlFor="ev-name" className="sr-only">
            Event name
          </label>
          <textarea
            id="ev-name"
            rows={1}
            className="input-bare display resize-none overflow-hidden text-[2.4rem] [field-sizing:content]"
            placeholder="Event name"
            value={f.name}
            onChange={(e) => set('name', e.target.value.replace(/\n/g, ' '))}
            aria-invalid={Boolean(shown.name)}
            aria-describedby={shown.name ? 'ev-name-err' : undefined}
            maxLength={120}
          />
          {shown.name && (
            <p id="ev-name-err" className="mt-1 text-sm text-[var(--t-bad)]">
              {shown.name}
            </p>
          )}
        </div>

        {/* Wide screens: when and where on the left, tickets and refunds on the right. */}
        <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-2 xl:gap-8">
          <div className="min-w-0 space-y-6">
            <div className="rows">
              <DateRow icon="calendar" label="Starts" value={f.startsAt} onChange={(v) => set('startsAt', v)} error={shown.startsAt} id="ev-start" />
              <ChoiceRow
                icon="ticket"
                label="Sales open"
                choice={f.salesOpen}
                options={[
                  ['now', 'Right away'],
                  ['at', 'At a set time'],
                ]}
                onChoice={(v) => set('salesOpen', v as Form['salesOpen'])}
                date={f.salesOpen === 'at' ? f.salesStart : null}
                onDate={(v) => set('salesStart', v)}
                error={shown.salesStart}
              />
              <ChoiceRow
                icon="lock"
                label="Sales close"
                choice={f.salesClose}
                options={[
                  ['start', 'When it starts'],
                  ['at', 'At a set time'],
                ]}
                onChoice={(v) => set('salesClose', v as Form['salesClose'])}
                date={f.salesClose === 'at' ? f.salesEnd : null}
                onDate={(v) => set('salesEnd', v)}
                error={shown.salesEnd}
              />
            </div>

            <div className="rows">
              <TextRow icon="pin" label="Venue" placeholder="Add a venue" value={f.venue} onChange={(v) => set('venue', v)} maxLength={120} />
              <TextRow icon="map" label="City" placeholder="City" value={f.city} onChange={(v) => set('city', v)} maxLength={80} />
              <TextRow icon="link" label="Link" placeholder="https://" value={f.url} onChange={(v) => set('url', v)} error={shown.url} maxLength={300} type="url" />
              <div className="row items-start">
                <span className="row-icon mt-1.5">
                  <Icon name="text" size={17} />
                </span>
                <label htmlFor="ev-desc" className="sr-only">
                  Description
                </label>
                <textarea id="ev-desc" rows={3} className="input-bare min-h-[4.5rem] flex-1 resize-y py-1 text-[0.95rem]" placeholder="Add a description" value={f.description} onChange={(e) => set('description', e.target.value)} maxLength={2000} />
              </div>
            </div>
          </div>

          <section aria-labelledby="opts-h" className="min-w-0">
            <h2 id="opts-h" className="mb-2 text-sm font-medium text-[var(--t-muted)]">
              Event options
            </h2>
            <div className="rows">
              <div className="row">
                <span className="row-icon">
                  <Icon name="coins" size={17} />
                </span>
                <label htmlFor="ev-price" className="flex-1 text-[0.95rem]">
                  Ticket price
                </label>
                <Toggle label="Free event" checked={f.free} onChange={(v) => set('free', v)} />
                {!f.free && (
                  <span className="inline-flex items-center gap-1.5">
                    {d.usd && <span className="text-sm text-[var(--t-muted)]">$</span>}
                    <input
                      id="ev-price"
                      className="input w-24 min-h-0 py-1 text-right tnum"
                      inputMode="decimal"
                      value={d.usd ? f.priceUsd : f.price}
                      onChange={(e) => set(d.usd ? 'priceUsd' : 'price', e.target.value)}
                      aria-invalid={Boolean(shown.price)}
                      aria-describedby={offerUsd ? 'ev-currency-hint' : undefined}
                      autoComplete="off"
                    />
                    {!d.usd && <span className="text-sm text-[var(--t-muted)]">BNB</span>}
                  </span>
                )}
              </div>
              {offerUsd && (
                <div className="row flex-wrap pl-[3.05rem] text-sm">
                  <div className="min-w-0 flex-1">
                    <label id="ev-currency-label" htmlFor="ev-currency" className="text-[var(--t-muted)]">
                      Price in
                    </label>
                    <p id="ev-currency-hint" className="text-xs text-[var(--t-faint)]">
                      {d.usd ? (coins && coins.length > 0 ? `Guests pay with ${coinList(coins)}` : 'Guests pay with US-dollar coins') : 'Guests pay in BNB'}
                    </p>
                  </div>
                  <Select<Form['currency']>
                    id="ev-currency"
                    labelledBy="ev-currency-label"
                    align="end"
                    value={f.currency}
                    onChange={(v) => set('currency', v)}
                    options={[
                      { value: 'bnb', label: 'BNB', description: 'Guests pay in BNB' },
                      { value: 'usd', label: 'US dollars', description: 'Guests pay with a US-dollar stablecoin' },
                    ]}
                  />
                </div>
              )}
              {shown.price && <RowError>{shown.price}</RowError>}
              <NumberRow icon="users" label="Capacity" suffix="seats" id="ev-cap" value={f.capacity} onChange={(v) => set('capacity', v)} error={shown.capacity} />
              <NumberRow icon="shield" label="Limit per guest" hint="Per Agent ID, across every channel" suffix="tickets" id="ev-limit" value={f.cap} onChange={(v) => set('cap', v)} error={shown.cap} />
              <div className="row flex-wrap">
                <span className="row-icon">
                  <Icon name="undo" size={17} />
                </span>
                <label id="ev-refund-label" htmlFor="ev-refund" className="flex-1 text-[0.95rem]">
                  Refunds
                </label>
                <Select<Form['refund']>
                  id="ev-refund"
                  labelledBy="ev-refund-label"
                  align="end"
                  value={f.refund}
                  onChange={(v) => set('refund', v)}
                  options={[
                    { value: 'preset', label: 'Full refund until N hours before start', description: 'Guests get everything back until a few hours before' },
                    { value: 'custom', label: 'Refund minus a fee, until a set time', description: 'You keep a percentage of each return' },
                  ]}
                />
              </div>
              {f.refund === 'preset' ? (
                <div className="row pl-[3.05rem] text-sm">
                  <label htmlFor="ev-hours" className="flex-1 text-[var(--t-muted)]">
                    Guests get 100% back until
                  </label>
                  <input id="ev-hours" className="input w-20 min-h-0 py-1 text-right tnum" inputMode="decimal" value={f.refundHours} onChange={(e) => set('refundHours', e.target.value)} aria-invalid={Boolean(shown.refundHours)} autoComplete="off" />
                  <span className="text-[var(--t-muted)]">hours before start</span>
                </div>
              ) : (
                <>
                  <div className="row pl-[3.05rem] text-sm">
                    <label htmlFor="ev-fee" className="flex-1 text-[var(--t-muted)]">
                      Return fee kept
                    </label>
                    <input id="ev-fee" className="input w-20 min-h-0 py-1 text-right tnum" inputMode="decimal" value={f.feePct} onChange={(e) => set('feePct', e.target.value)} aria-invalid={Boolean(shown.feePct)} autoComplete="off" />
                    <span className="text-[var(--t-muted)]">%</span>
                  </div>
                  <div className="row flex-wrap pl-[3.05rem] text-sm">
                    <label id="ev-rd-label" htmlFor="ev-rd" className="flex-1 text-[var(--t-muted)]">
                      Returns accepted until
                    </label>
                    <DateTimeField id="ev-rd" labelledBy="ev-rd-label" label="Returns accepted until" value={f.returnDeadline} onChange={(v) => set('returnDeadline', v)} invalid={Boolean(shown.returnDeadline)} />
                  </div>
                </>
              )}
              {(shown.refundHours || shown.feePct || shown.returnDeadline) && <RowError>{shown.refundHours ?? shown.feePct ?? shown.returnDeadline}</RowError>}
              <NumberRow icon="hourglass" label="Waitlist offer window" hint="Time a waiting guest has to claim a returned seat" suffix="min" id="ev-offer" value={f.offerMinutes} onChange={(v) => set('offerMinutes', v)} error={shown.offerMinutes} />
              <div className="row items-start">
                <span className="row-icon mt-0.5">
                  <Icon name="lock" size={17} />
                </span>
                <div className="flex-1">
                  <p className="text-[0.95rem]">You are paid</p>
                  <p className="text-xs text-[var(--t-muted)]">Escrow releases once returns close, and never earlier than 24 hours before the start.</p>
                </div>
                <p className="text-right text-sm">
                  {settlesAt !== null && d.startsAt !== null ? (
                    <>
                      {formatDateTime(settlesAt)}
                      <span className="block text-xs text-[var(--t-muted)]">{d.startsAt - settlesAt >= 60 ? `${humanLeft(Math.round((d.startsAt - settlesAt) / 60) * 60)} before the start` : 'at the start'}</span>
                    </>
                  ) : (
                    <span className="text-[var(--t-muted)]">—</span>
                  )}
                </p>
              </div>
            </div>
          </section>
        </div>

        {policyWindow && d.price !== null && refundUntil !== null && (
          <Note tone="info" icon="info">
            <p>{settlementPolicy({ price: d.price, returnFeeBps: d.returnFeeBps, returnDeadline: policyWindow.returnDeadline, startsAt: policyWindow.startsAt }, formatDateTime).text}</p>
            <p className="mt-1 text-[var(--t-muted)]">
              {plural(Number.isInteger(d.capacity) ? d.capacity : 0, 'seat')}, at most {plural(Number.isInteger(d.cap) ? d.cap : 0, 'ticket')} per Agent ID{d.price > 0n ? `, ${formatMoney(d.price, unit)} each` : ', free'}. The policy cannot be changed after publishing.
            </p>
            {d.usd && d.price > 0n && coins && coins.length > 0 && (
              <p className="mt-1 text-[var(--t-muted)]">
                Guests pay with {coinList(coins)}. Returns and refunds go back in the coin they paid with.
              </p>
            )}
          </Note>
        )}

        {tried && Object.keys(errors).length > 0 && <Note tone="bad">Fix the highlighted fields to continue.</Note>}
        {sdkProblems.length > 0 && (
          <Note tone="bad">
            The contract would reject these settings: {sdkProblems.join('; ')}.
          </Note>
        )}

        {prep.state.kind === 'ready' ? (
          <Publish call={prep.state} organizer={organizer} name={f.name.trim()} cli={cli} onEdit={prep.reset} />
        ) : (
          <div className="space-y-3">
            {prep.state.kind === 'error' && <Note tone="bad">{prep.state.message}</Note>}
            <button type="submit" className="btn btn-primary btn-lg w-full" disabled={prep.state.kind === 'checking'}>
              {prep.state.kind === 'checking' ? 'Checking with the contract…' : 'Create event'}
            </button>
            <p className="text-center text-xs text-[var(--t-faint)]">You review and confirm in your own wallet. Nothing is published until then.</p>
          </div>
        )}
      </div>
    </form>
  );
}

function Publish({ call, organizer, name, cli, onEdit }: { call: { call: import('../lib/calls.ts').PreparedCall; from: Address }; organizer: Address; name: string; cli: string; onEdit(): void }) {
  const [baseline] = useState<Promise<number>>(() => readEventCount());
  const [base, setBase] = useState<number | null>(null);
  useEffect(() => {
    void baseline.then(setBase);
  }, [baseline]);
  const mine = useLive(() => readEventsOf(organizer), [organizer, base], base !== null);
  const published = base !== null ? (mine.data ?? []).filter((e) => Number(e.eventId) > base && e.name === name).sort((a, b) => Number(b.eventId - a.eventId))[0] : undefined;

  if (published) {
    return (
      <div className="card rise-in p-5">
        <p className="flex items-center gap-2 font-semibold text-[var(--t-ok)]">
          <Icon name="check" size={18} /> Published on-chain
        </p>
        <p className="mt-1 text-sm text-[var(--t-muted)]">
          Event #{published.eventId.toString()} “{published.name}” is live. Guest apps and assistants can book it now.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Link to={`/events/${published.eventId}`} className="btn btn-primary no-underline">
            Manage event <Icon name="arrowRight" size={15} />
          </Link>
          <Link to="/events" className="btn btn-secondary no-underline">
            All events
          </Link>
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <ActionPanel
        call={call.call}
        from={call.from}
        assistantPrompt={`Use the Zylo skill to create this event from my organizer wallet ${organizer}. Prepare it, show me the wallet preview and wait for my yes:\n${cli.replace(/ \\\n {2}/g, ' ')}`}
        cliCommand={cli}
        watchingText="Watching the chain: this turns into a link to the new event as soon as it is published."
      />
      <button type="button" className="btn btn-ghost btn-sm" onClick={onEdit}>
        <Icon name="chevronLeft" size={14} /> Edit details
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ rows

function RowError({ children }: { children: ReactNode }) {
  return (
    <p className="px-4 py-2 pl-[3.05rem] text-sm text-[var(--t-bad)]" role="alert">
      {children}
    </p>
  );
}

function DateRow({ icon, label, value, onChange, error, id }: { icon: IconName; label: string; value: string; onChange(v: string): void; error?: string; id: string }) {
  return (
    <>
      <div className="row flex-wrap">
        <span className="row-icon">
          <Icon name={icon} size={17} />
        </span>
        <label id={`${id}-label`} htmlFor={id} className="flex-1 text-[0.95rem]">
          {label}
        </label>
        <DateTimeField id={id} labelledBy={`${id}-label`} label={label} value={value} onChange={onChange} invalid={Boolean(error)} />
      </div>
      {error && <RowError>{error}</RowError>}
    </>
  );
}

function ChoiceRow({
  icon,
  label,
  choice,
  options,
  onChoice,
  date,
  onDate,
  error,
}: {
  icon: IconName;
  label: string;
  choice: string;
  options: [string, string][];
  onChoice(v: string): void;
  date: string | null;
  onDate(v: string): void;
  error?: string;
}) {
  const id = useId();
  return (
    <>
      <div className="row flex-wrap">
        <span className="row-icon">
          <Icon name={icon} size={17} />
        </span>
        <label id={`${id}-label`} htmlFor={id} className="flex-1 text-[0.95rem]">
          {label}
        </label>
        <Select id={id} labelledBy={`${id}-label`} align="end" value={choice} onChange={onChoice} options={options.map(([v, l]) => ({ value: v, label: l }))} />
        {date !== null && <DateTimeField label={`${label}: time`} value={date} onChange={onDate} invalid={Boolean(error)} />}
      </div>
      {error && <RowError>{error}</RowError>}
    </>
  );
}

function TextRow({ icon, label, placeholder, value, onChange, error, maxLength, type = 'text' }: { icon: IconName; label: string; placeholder: string; value: string; onChange(v: string): void; error?: string; maxLength: number; type?: string }) {
  const id = useId();
  return (
    <>
      <div className="row">
        <span className="row-icon">
          <Icon name={icon} size={17} />
        </span>
        <label htmlFor={id} className="sr-only">
          {label}
        </label>
        <input id={id} type={type} className="input-bare flex-1 py-1 text-[0.95rem]" placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} maxLength={maxLength} aria-invalid={Boolean(error)} autoComplete="off" />
      </div>
      {error && <RowError>{error}</RowError>}
    </>
  );
}

function NumberRow({ icon, label, hint, suffix, id, value, onChange, error }: { icon: IconName; label: string; hint?: string; suffix: string; id: string; value: string; onChange(v: string): void; error?: string }) {
  return (
    <>
      <div className="row">
        <span className="row-icon">
          <Icon name={icon} size={17} />
        </span>
        <div className="flex-1">
          <label htmlFor={id} className="text-[0.95rem]">
            {label}
          </label>
          {hint && <p className="text-xs text-[var(--t-muted)]">{hint}</p>}
        </div>
        <input id={id} className="input w-24 min-h-0 py-1 text-right tnum" inputMode="numeric" value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={Boolean(error)} autoComplete="off" />
        <span className="w-12 text-sm text-[var(--t-muted)]">{suffix}</span>
      </div>
      {error && <RowError>{error}</RowError>}
    </>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange(v: boolean): void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="inline-flex items-center gap-2 rounded-full px-1 py-1 text-sm text-[var(--t-muted)] hover:text-[var(--t-fg)]"
    >
      {label}
      <span className={`relative inline-block h-5 w-9 rounded-full transition-colors ${checked ? 'bg-[var(--t-accent)]' : 'bg-[var(--t-surface-3)]'}`} aria-hidden="true">
        <span className={`absolute left-0 top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-[1.125rem]' : 'translate-x-0.5'}`} />
      </span>
    </button>
  );
}
