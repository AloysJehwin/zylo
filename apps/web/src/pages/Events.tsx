import { useCallback, useState } from 'react';
import { Link } from 'react-router';
import type { Address } from 'viem';
import { Icon } from '../components/Icon.tsx';
import { ConsoleShell, RequireSession } from '../components/Shell.tsx';
import { Cover, DateChip, Empty, humanLeft, Note, Segmented, Sheet, Skeleton } from '../components/ui.tsx';
import { policyText, readEvent, readEventsOf, phaseOf, PHASE_LABEL, PHASE_TONE, type ZyloEvent } from '../lib/data.ts';
import { explainError } from '../lib/errors.ts';
import { dateParts, formatDateTime, plural, toDate } from '../lib/format.ts';
import { useDocumentTitle, useLive, useNow, useUsdStablecoins } from '../lib/hooks.tsx';
import { coinList, formatPrice, type TokenInfo } from '../lib/sdk.ts';
import { useSession } from '../lib/session.tsx';
import { tintOf } from '../lib/themes.ts';

/** An event stays "upcoming" until six hours after it starts. */
const LIVE_WINDOW = 6 * 3600;

export default function Events() {
  useDocumentTitle('Events · Zylo console');
  return (
    <ConsoleShell>
      <RequireSession>
        <EventList />
      </RequireSession>
    </ConsoleShell>
  );
}

function loadFor(role: 'organizer' | 'scanner', wallet: Address, scannerEvents: bigint[]): () => Promise<ZyloEvent[]> {
  if (role === 'organizer') return () => readEventsOf(wallet);
  return () => Promise.all(scannerEvents.map(readEvent));
}

const weekdayLong = new Intl.DateTimeFormat(undefined, { weekday: 'long' });
const dayKeyFmt = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

function EventList() {
  const { session, role, access } = useSession();
  const now = useNow();
  const [tab, setTab] = useState<'upcoming' | 'past'>('upcoming');
  const [preview, setPreview] = useState<ZyloEvent | null>(null);
  const organizer = role === 'organizer';
  const scannerKey = (access?.scannerEvents ?? []).join(',');
  const events = useLive(loadFor(organizer ? 'organizer' : 'scanner', session!.wallet, access?.scannerEvents ?? []), [session!.wallet, organizer, scannerKey]);
  const coins = useUsdStablecoins();
  const close = useCallback(() => setPreview(null), []);

  const all = events.data ?? [];
  const upcoming = all.filter((e) => e.startsAt + LIVE_WINDOW > now).sort((a, b) => a.startsAt - b.startsAt);
  const past = all.filter((e) => e.startsAt + LIVE_WINDOW <= now).sort((a, b) => b.startsAt - a.startsAt);
  const list = tab === 'upcoming' ? upcoming : past;

  // Group by calendar day for the timeline.
  const groups: { key: string; at: number; items: ZyloEvent[] }[] = [];
  for (const e of list) {
    const key = dayKeyFmt.format(toDate(e.startsAt));
    const g = groups.find((x) => x.key === key);
    if (g) g.items.push(e);
    else groups.push({ key, at: e.startsAt, items: [e] });
  }
  // Keep the open sheet in sync with live data.
  const live = preview ? (all.find((e) => e.eventId === preview.eventId) ?? preview) : null;

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="display text-[2.4rem]">Events</h1>
          {!organizer && <p className="mt-1 text-sm text-[var(--t-muted)]">You are door staff for these events.</p>}
        </div>
        <Segmented<'upcoming' | 'past'>
          label="Which events"
          value={tab}
          onChange={setTab}
          options={[
            { id: 'upcoming', label: `Upcoming${events.data ? ` · ${upcoming.length}` : ''}` },
            { id: 'past', label: `Past${events.data ? ` · ${past.length}` : ''}` },
          ]}
        />
      </div>

      <div className="mt-8">
        {events.loading ? (
          <div className="space-y-4">
            <Skeleton className="h-32" />
            <Skeleton className="h-32" />
          </div>
        ) : events.error && !events.data ? (
          <Note tone="bad">Could not read events: {explainError(events.error).message}</Note>
        ) : list.length === 0 ? (
          tab === 'upcoming' ? (
            <Empty title="No upcoming events">
              {organizer ? (
                <>
                  Publish your first event; guests can book it from every Zylo app at once.
                  <div className="mt-4">
                    <Link to="/create" className="btn btn-primary no-underline">
                      <Icon name="plus" size={16} /> Create event
                    </Link>
                  </div>
                </>
              ) : (
                'Nothing scheduled for the events you scan.'
              )}
            </Empty>
          ) : (
            <Empty title="No past events" icon="clock">
              Events move here six hours after they start.
            </Empty>
          )
        ) : (
          <ol className="space-y-8">
            {groups.map((g) => (
              <li key={g.key} className="grid grid-cols-1 gap-3 sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:gap-6 xl:grid-cols-[9rem_minmax(0,1fr)] xl:gap-8">
                <div className="flex items-baseline gap-2 sm:block sm:pt-3">
                  <p className="font-semibold">
                    {dateParts(g.at).month} {dateParts(g.at).day}
                  </p>
                  <p className="text-sm text-[var(--t-muted)]">{weekdayLong.format(toDate(g.at))}</p>
                </div>
                <ul className="relative space-y-3 sm:before:absolute sm:before:-left-[0.85rem] sm:before:bottom-2 sm:before:top-5 sm:before:border-l sm:before:border-dashed sm:before:border-[var(--t-rule-strong)]">
                  {g.items.map((e) => (
                    <li key={e.eventId.toString()}>
                      <EventCard event={e} now={now} coins={coins} onOpen={() => setPreview(e)} />
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        )}
      </div>

      <Sheet open={live !== null} onClose={close} label={live ? `Preview: ${live.name}` : 'Event preview'}>
        {live && <EventPreview event={live} now={now} organizer={organizer} coins={coins} onClose={close} />}
      </Sheet>
    </>
  );
}

/** "USDT, USDC or FDUSD" for a US-dollar event once the coins are known, else ''. */
function acceptedCoins(e: ZyloEvent, coins: TokenInfo[] | undefined): string {
  return e.anyUsd && e.price > 0n && coins && coins.length > 0 ? coinList(coins) : '';
}

function EventCard({ event: e, now, coins, onOpen }: { event: ZyloEvent; now: number; coins: TokenInfo[] | undefined; onOpen(): void }) {
  const paidIn = acceptedCoins(e, coins);
  const phase = phaseOf(e, now);
  const where = [e.display.venue, e.display.city].filter(Boolean).join(', ');
  const pct = Math.min(100, Math.round((e.held / Math.max(1, e.capacity)) * 100));
  const extras = [e.roomHeldSeats > 0 ? `${plural(e.roomHeldSeats, 'seat')} in rooms` : '', e.waitlistLength > 0 ? `${e.waitlistLength} waiting` : ''].filter(Boolean).join(' · ');
  // Phones: details with a small cover on the right. Tablets: cover on the left. Wide screens:
  // one row per event with booking, price and an arrow in their own columns.
  return (
    <button
      type="button"
      onClick={onOpen}
      className="card group grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-3 p-4 text-left transition-colors hover:bg-[var(--t-surface-2)] sm:p-5 md:grid-cols-[10rem_minmax(0,1fr)] xl:grid-cols-[12rem_minmax(0,1.6fr)_minmax(13rem,1fr)_minmax(9rem,0.6fr)_1.25rem]"
      aria-label={`${e.name}, ${formatDateTime(e.startsAt)}. Open preview`}
    >
      <Cover theme={e.display.theme} seed={Number(e.eventId)} className="order-last h-20 w-20 sm:h-24 sm:w-24 md:order-none md:aspect-[16/10] md:h-auto md:w-full" rounded="rounded-xl" />
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 text-sm text-[var(--t-muted)]">
          <span className="tnum">{dateParts(e.startsAt).time}</span>
          <span className={`chip ${PHASE_TONE[phase]}`}>{PHASE_LABEL[phase]}</span>
        </p>
        <p className="mt-1.5 text-[1.15rem] font-semibold leading-snug xl:text-[1.3rem]">{e.name}</p>
        {where && (
          <p className="mt-1.5 flex items-center gap-1.5 text-sm text-[var(--t-muted)]">
            <Icon name="pin" size={14} className="shrink-0" /> <span className="truncate">{where}</span>
          </p>
        )}
        <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[var(--t-muted)] xl:hidden">
          <span className="inline-flex items-center gap-1.5">
            <Icon name="ticket" size={14} />
            <span className="tnum">
              {e.held}/{e.capacity}
            </span>{' '}
            booked
          </span>
          {e.roomHeldSeats > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <Icon name="room" size={14} /> {plural(e.roomHeldSeats, 'seat')} in rooms
            </span>
          )}
          {e.waitlistLength > 0 && <span>{e.waitlistLength} waiting</span>}
          <span>
            {formatPrice(e)}
            {paidIn && <span className="text-[var(--t-faint)]"> in {paidIn}</span>}
          </span>
        </p>
      </div>
      <div className="min-w-0 max-xl:hidden">
        <p className="flex items-baseline justify-between gap-3 text-sm">
          <span className="text-[var(--t-muted)]">Booked</span>
          <span className="tnum font-semibold">
            {e.held} / {e.capacity}
          </span>
        </p>
        <div className="meter mt-2" aria-hidden="true">
          <span style={{ width: `${pct}%` }} />
        </div>
        <p className="mt-2 truncate text-xs text-[var(--t-muted)]">{extras || `${pct}% full`}</p>
      </div>
      <div className="min-w-0 text-right max-xl:hidden">
        <p className="tnum font-semibold">{formatPrice(e)}</p>
        <p className="mt-0.5 truncate text-xs text-[var(--t-faint)]">{paidIn ? `in ${paidIn}` : e.price > 0n ? 'per ticket' : 'no payment'}</p>
      </div>
      <Icon name="chevronRight" size={18} className="text-[var(--t-faint)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--t-fg)] max-xl:hidden" />
    </button>
  );
}

function EventPreview({ event: e, now, organizer, coins, onClose }: { event: ZyloEvent; now: number; organizer: boolean; coins: TokenInfo[] | undefined; onClose(): void }) {
  const phase = phaseOf(e, now);
  const paidIn = acceptedCoins(e, coins);
  const where = [e.display.venue, e.display.city].filter(Boolean).join(', ');
  const policy = policyText(e, formatDateTime, now);
  const p = dateParts(e.startsAt);
  return (
    <div className="tinted flex min-h-full flex-col" style={{ '--tint': tintOf(e.display.theme) } as React.CSSProperties}>
      <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-[var(--t-rule)] bg-[var(--t-elevated)] px-4 py-3">
        <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label="Close preview">
          <Icon name="chevronRight" size={18} />
        </button>
        <div className="ml-auto flex items-center gap-2">
          <Link to="/door" state={{ eventId: e.eventId.toString() }} className="btn btn-secondary btn-sm no-underline">
            <Icon name="scan" size={14} /> Door
          </Link>
          {organizer && (
            <Link to={`/events/${e.eventId}`} className="btn btn-primary btn-sm no-underline">
              Manage event <Icon name="arrowRight" size={14} />
            </Link>
          )}
        </div>
      </div>
      <div className="space-y-5 p-5">
        <Cover theme={e.display.theme} seed={Number(e.eventId)} className="aspect-[16/10] w-full" />
        <div>
          <span className={`chip ${PHASE_TONE[phase]}`}>{PHASE_LABEL[phase]}</span>
          <h2 className="display mt-3 text-[1.9rem]">{e.name}</h2>
        </div>
        <div className="space-y-3">
          <div className="flex items-center gap-3">
            <DateChip at={e.startsAt} />
            <div className="text-sm">
              <p className="font-medium">
                {weekdayLong.format(toDate(e.startsAt))}, {p.month} {p.day}
              </p>
              <p className="text-[var(--t-muted)]">Starts {p.time}</p>
            </div>
          </div>
          {where && (
            <div className="flex items-center gap-3">
              <span className="grid h-[2.9rem] w-11 place-items-center rounded-[10px] border border-[var(--t-rule)] text-[var(--t-muted)]">
                <Icon name="pin" size={18} />
              </span>
              <p className="text-sm font-medium">{where}</p>
            </div>
          )}
        </div>
        <div className="card p-4">
          <div className="flex items-baseline justify-between text-sm">
            <span className="text-[var(--t-muted)]">Booked</span>
            <span className="tnum font-semibold">
              {e.held} / {e.capacity}
            </span>
          </div>
          <div className="meter mt-2">
            <span style={{ width: `${Math.min(100, (e.held / Math.max(1, e.capacity)) * 100)}%` }} />
          </div>
          <dl className="mt-4 grid grid-cols-3 gap-3 text-sm">
            <div>
              <dt className="text-[var(--t-muted)]">Seats left</dt>
              <dd className="tnum font-semibold">{e.available}</dd>
            </div>
            <div>
              <dt className="text-[var(--t-muted)]">Checked in</dt>
              <dd className="tnum font-semibold">{e.redeemed}</dd>
            </div>
            <div>
              <dt className="text-[var(--t-muted)]">Waitlist</dt>
              <dd className="tnum font-semibold">{e.waitlistLength}</dd>
            </div>
          </dl>
        </div>
        <div className="rows text-sm">
          <div className="row items-start">
            <span className="row-icon mt-0.5">
              <Icon name="ticket" size={16} />
            </span>
            <span className="min-w-0 flex-1">
              Ticket price
              {paidIn && <span className="block text-xs text-[var(--t-muted)]">Guests pay with {paidIn}</span>}
            </span>
            <span className="tnum font-medium">{formatPrice(e)}</span>
          </div>
          <div className="row items-start">
            <span className="row-icon mt-0.5">
              <Icon name="undo" size={16} />
            </span>
            <p className="text-[var(--t-muted)]">{policy}</p>
          </div>
          <div className="row">
            <span className="row-icon">
              <Icon name="coins" size={16} />
            </span>
            <span className="flex-1">Payout</span>
            <span className="text-[var(--t-muted)]">{e.canceled ? 'Canceled' : now >= e.settlesAt ? 'Unlocked' : `in ${humanLeft(e.settlesAt - now)}`}</span>
          </div>
        </div>
        {e.display.description && <p className="whitespace-pre-line text-sm text-[var(--t-muted)]">{e.display.description}</p>}
      </div>
    </div>
  );
}
