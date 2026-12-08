import { useEffect, useId, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { getAddress, isAddress, type Address, type TransactionReceipt } from 'viem';
import { ActionPanel } from '../components/ActionPanel.tsx';
import { Icon, type IconName } from '../components/Icon.tsx';
import { ConsoleShell, RequireSession } from '../components/Shell.tsx';
import { Select } from '../components/pickers.tsx';
import { AddressText, Avatar, ConfirmDialog, Countdown, Cover, CopyInline, Empty, humanLeft, LiveNumber, Note, Segmented, Skeleton, Stat, TabPanel, Tabs } from '../components/ui.tsx';
import { usePrepare } from '../components/usePrepare.ts';
import { zyloNetworkFlag } from '../lib/calls.ts';
import { channelName } from '../lib/config.ts';
import {
  coinSymbol,
  phaseOf,
  policyText,
  PHASE_LABEL,
  REDEEM_METHOD_LABEL,
  PHASE_TONE,
  readDoorStaff,
  readIsScanner,
  readLedger,
  readOverview,
  readPayoutsByCoin,
  readRooms,
  requireTarget,
  type CoinProceeds,
  type DoorStaff,
  type LedgerRow,
  type RoomStatus,
  type RoomView,
  type ZyloEvent,
} from '../lib/data.ts';
import { explainError } from '../lib/errors.ts';
import { addressEq, dateParts, formatCoinAmount, formatDateTime, formatDuration, formatMoney, percentBps, plural } from '../lib/format.ts';
import { useDocumentTitle, useLive, useNow, useUsdStablecoins } from '../lib/hooks.tsx';
import {
  BNB_TOKEN,
  coinList,
  decodeZyloEvents,
  formatPrice,
  formatUsd,
  knownStablecoinInfo,
  prepareCancel,
  prepareGrantScanner,
  preparePause,
  prepareRevokeScanner,
  prepareWithdraw,
  type PreparedCall,
  type TokenInfo,
} from '../lib/sdk.ts';
import { useSession } from '../lib/session.tsx';
import { tintOf } from '../lib/themes.ts';

type TabId = 'overview' | 'guests' | 'rooms' | 'staff';
const TAB_IDS: TabId[] = ['overview', 'guests', 'rooms', 'staff'];

export default function ManageEvent() {
  const { eventId } = useParams();
  const id = eventId && /^\d{1,12}$/.test(eventId) ? BigInt(eventId) : null;
  const ov = useLive(() => readOverview(id!), [id], id !== null);
  useDocumentTitle(ov.data ? `${ov.data.event.name} · Zylo console` : 'Event · Zylo console');
  const tint = ov.data ? tintOf(ov.data.event.display.theme) : undefined;
  return (
    <ConsoleShell tint={tint}>
      <RequireSession need="organizer">
        {id === null ? (
          <Empty title="No such event" icon="calendar">
            Event addresses look like /events/12.
          </Empty>
        ) : ov.loading ? (
          <div className="space-y-4">
            <Skeleton className="h-24" />
            <Skeleton className="h-64" />
          </div>
        ) : ov.error && !ov.data ? (
          <Note tone="bad">{explainError(ov.error).errorName === 'UnknownEvent' ? `There is no event #${id}.` : `Could not read event #${id}: ${explainError(ov.error).message}`}</Note>
        ) : (
          <Manage event={ov.data!.event} withdrawable={ov.data!.withdrawable} coins={ov.data!.coins} channels={ov.data!.channels} />
        )}
      </RequireSession>
    </ConsoleShell>
  );
}

/** "USDT, USDC or FDUSD" for a US-dollar event once its coins are known, else ''. */
function acceptedCoins(e: ZyloEvent, accepted: TokenInfo[] | undefined): string {
  return e.anyUsd && accepted && accepted.length > 0 ? coinList(accepted) : '';
}

function Manage({ event: e, withdrawable, coins, channels }: { event: ZyloEvent; withdrawable: bigint; coins: CoinProceeds[] | null; channels: { label: string; bookings: number }[] }) {
  const { session } = useSession();
  const accepted = useUsdStablecoins();
  const paidIn = acceptedCoins(e, accepted);
  const now = useNow();
  const [params, setParams] = useSearchParams();
  const raw = params.get('tab') as TabId | null;
  const tab: TabId = raw && TAB_IDS.includes(raw) ? raw : 'overview';
  const setTab = (t: TabId) => setParams(t === 'overview' ? {} : { tab: t }, { replace: true });
  const mine = addressEq(e.organizer, session!.wallet);
  const phase = phaseOf(e, now);
  const where = [e.display.venue, e.display.city].filter(Boolean).join(', ');

  return (
    <div>
      <Link to="/events" className="inline-flex items-center gap-1 text-sm text-[var(--t-muted)] no-underline hover:text-[var(--t-fg)]">
        <Icon name="chevronLeft" size={15} /> Events
      </Link>
      <header className="mt-4 flex flex-wrap items-start gap-5">
        <Cover theme={e.display.theme} seed={Number(e.eventId)} className="h-16 w-16 shrink-0 sm:h-28 sm:w-28" rounded="rounded-2xl" />
        <div className="min-w-[min(100%,14rem)] flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`chip ${PHASE_TONE[phase]}`}>{PHASE_LABEL[phase]}</span>
            <span className="text-xs text-[var(--t-faint)]">Event #{e.eventId.toString()}</span>
          </div>
          <h1 className="display mt-2 text-[2.1rem] sm:text-[2.5rem]">{e.name}</h1>
          <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-[var(--t-muted)]">
            <span className="inline-flex items-center gap-1.5">
              <Icon name="calendar" size={14} /> {formatDateTime(e.startsAt)}
            </span>
            {where && (
              <span className="inline-flex items-center gap-1.5">
                <Icon name="pin" size={14} /> {where}
              </span>
            )}
            <span className="inline-flex items-center gap-1.5">
              <Icon name="coins" size={14} /> {formatPrice(e)}
              {paidIn && <span className="text-[var(--t-faint)]">in {paidIn}</span>}
            </span>
          </p>
        </div>
        <Link to="/door" state={{ eventId: e.eventId.toString() }} className="btn btn-secondary btn-sm no-underline">
          <Icon name="scan" size={14} /> Open door
        </Link>
      </header>

      {!mine && (
        <Note tone="warn" className="mt-6">
          This event belongs to <AddressText address={e.organizer} />. You can read it, but only its organizer can pause, cancel, withdraw or manage door staff.
        </Note>
      )}

      <div className="mt-8">
        <Tabs<TabId>
          label="Event sections"
          scope="manage-"
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'overview', label: 'Overview' },
            { id: 'guests', label: `Guests · ${e.totalBooked}` },
            { id: 'rooms', label: 'Rooms' },
            { id: 'staff', label: 'Door staff' },
          ]}
        />
        {tab === 'overview' && (
          <TabPanel id="overview" scope="manage-">
            <Overview event={e} withdrawable={withdrawable} coins={coins} channels={channels} canAct={mine} />
          </TabPanel>
        )}
        {tab === 'guests' && (
          <TabPanel id="guests" scope="manage-">
            <Guests event={e} />
          </TabPanel>
        )}
        {tab === 'rooms' && (
          <TabPanel id="rooms" scope="manage-">
            <Rooms event={e} accepted={accepted} />
          </TabPanel>
        )}
        {tab === 'staff' && (
          <TabPanel id="staff" scope="manage-">
            <Staff event={e} canAct={mine} />
          </TabPanel>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ overview

function Overview({
  event: e,
  withdrawable,
  coins,
  channels,
  canAct,
}: {
  event: ZyloEvent;
  withdrawable: bigint;
  coins: CoinProceeds[] | null;
  channels: { label: string; bookings: number }[];
  canAct: boolean;
}) {
  const now = useNow();
  const pct = Math.round((e.held / Math.max(1, e.capacity)) * 100);
  // A US-dollar event holds several coins: show each one, with totals in dollars.
  const perCoin = coins !== null && e.anyUsd;
  return (
    <div className="space-y-8">
      <section aria-label="Numbers" className="grid grid-cols-2 gap-3 md:grid-cols-4 2xl:grid-cols-8">
        <Stat label="Booked" icon="ticket" value={<><LiveNumber value={e.held} /> <span className="text-sm font-normal text-[var(--t-muted)]">/ {e.capacity}</span></>} hint={`${pct}% full`} />
        <Stat label="Seats left" icon="users" value={<LiveNumber value={e.available} />} hint="After rooms and waitlist offers" />
        <Stat label="Held by open rooms" icon="room" value={<LiveNumber value={e.roomHeldSeats} />} hint={e.roomHeldSeats > 0 ? 'Released if a room dissolves' : 'No open rooms'} />
        <Stat label="Checked in" icon="door" value={<LiveNumber value={e.redeemed} />} hint={`${e.active} still to arrive`} />
        <Stat label="Returns" icon="undo" value={<LiveNumber value={e.returned} />} hint={e.returnFeeBps > 0 ? `${percentBps(e.returnFeeBps)} fee kept` : 'Full refunds'} />
        <Stat label="Waitlist" icon="hourglass" value={<LiveNumber value={e.waitlistLength} />} hint={e.reservedOffers > 0 ? `${plural(e.reservedOffers, 'offer')} out` : 'No offers out'} />
        <Stat label="In escrow" icon="lock" value={formatMoney(e.escrow, e.token)} hint={e.withdrawn > 0n ? `${formatMoney(e.withdrawn, e.token)} withdrawn` : 'Nothing withdrawn'} />
        <Stat label="Withdrawable" icon="coins" value={formatMoney(withdrawable, e.token)} hint={e.canceled ? 'After refunds owed' : now >= e.settlesAt ? 'Unlocked' : `Unlocks in ${humanLeft(e.settlesAt - now)}`} />
      </section>

      {/* Wide screens: money and sales on the left, actions and the policy on the right. */}
      <div className="grid grid-cols-1 items-start gap-8 xl:grid-cols-2 xl:gap-10">
        <div className="min-w-0 space-y-8">
          <Settlement event={e} withdrawable={withdrawable} />

          {perCoin && coins && <MoneyByCoin event={e} coins={coins} />}

          <section aria-labelledby="ch-h">
            <h2 id="ch-h" className="mb-3 text-sm font-medium text-[var(--t-muted)]">
              Sales by channel
            </h2>
            <ChannelBars channels={channels} total={e.totalBooked} />
          </section>
        </div>

        <div className="min-w-0 space-y-8">
          <Actions event={e} withdrawable={withdrawable} coins={coins} canAct={canAct} />

          <section aria-labelledby="pol-h">
            <h2 id="pol-h" className="mb-3 text-sm font-medium text-[var(--t-muted)]">
              Published policy
            </h2>
            <div className="rows text-sm">
              <InfoRow icon="undo" label="Refunds" value={policyText(e, formatDateTime, now)} wide />
              <InfoRow icon="shield" label="Limit per guest" value={`${plural(e.perWalletCap, 'ticket')} per Agent ID, across every channel`} />
              <InfoRow icon="hourglass" label="Waitlist offer window" value={formatDuration(e.offerWindow || 1800)} />
              <InfoRow icon="ticket" label="Sales" value={`${formatDateTime(e.salesStart)} → ${formatDateTime(e.salesEnd)}`} />
              <InfoRow
                icon="text"
                label="Details"
                value={e.details.hashMatches === true ? 'Matches the on-chain hash' : e.details.hashMatches === false ? 'Do not match the on-chain hash' : 'No hash to check'}
              />
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

function InfoRow({ icon, label, value, wide = false }: { icon: IconName; label: string; value: string; wide?: boolean }) {
  return (
    <div className={`row ${wide ? 'flex-wrap items-start' : ''}`}>
      <span className={`row-icon ${wide ? 'mt-0.5' : ''}`}>
        <Icon name={icon} size={16} />
      </span>
      <span className={wide ? 'w-full sm:w-auto sm:min-w-40' : 'flex-1'}>{label}</span>
      <span className={`text-[var(--t-muted)] ${wide ? 'flex-1' : 'text-right'}`}>{value}</span>
    </div>
  );
}

function Settlement({ event: e, withdrawable }: { event: ZyloEvent; withdrawable: bigint }) {
  const now = useNow();
  const steps = [
    { at: e.salesStart, label: 'Sales open' },
    { at: e.salesEnd, label: 'Sales close' },
    { at: e.returnsCloseAt, label: 'Returns close' },
    { at: e.settlesAt, label: 'You can withdraw', key: true },
    { at: e.startsAt, label: 'Event starts' },
  ].sort((a, b) => a.at - b.at);
  const unlocked = now >= e.settlesAt;
  return (
    <section aria-labelledby="pay-h" className="card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="pay-h" className="text-sm font-medium text-[var(--t-muted)]">
            Payout
          </h2>
          <p className="mt-1 text-xl font-semibold tracking-tight">
            {e.canceled ? (
              'Canceled: guests are refunded first'
            ) : unlocked ? (
              withdrawable > 0n ? (
                `${formatMoney(withdrawable, e.token)} ready to withdraw`
              ) : (
                'Unlocked'
              )
            ) : (
              <>
                Unlocks in <Countdown until={e.settlesAt} />
              </>
            )}
          </p>
          <p className="mt-1 text-sm text-[var(--t-muted)]">
            {e.canceled
              ? `Every active ticket can claim a full refund${e.anyUsd ? ', in the coin it was paid with' : ''}. Whatever is left over after that becomes withdrawable.`
              : e.withdrawn > 0n
                ? 'You have withdrawn proceeds, so this event can no longer be canceled. Tickets booked from now on have no cancellation refund.'
                : unlocked
                  ? 'Settled. Your first withdrawal also ends the option to cancel: after it, tickets booked while sales stay open have no cancellation refund.'
                  : `Settles ${formatDateTime(e.settlesAt)}. Until then the money stays in escrow, and a cancellation refunds every active ticket in full.`}
          </p>
        </div>
      </div>
      <ol className="mt-5 grid grid-cols-5 gap-1" aria-label="Timeline">
        {steps.map((s) => {
          const done = now >= s.at;
          return (
            <li key={s.label} className="min-w-0">
              <div className={`h-1 rounded-full ${done ? 'bg-[var(--t-accent)]' : 'bg-[var(--t-surface-3)]'}`} />
              <p className={`mt-2 truncate text-xs font-medium ${s.key ? 'text-[var(--t-fg)]' : 'text-[var(--t-muted)]'}`}>{s.label}</p>
              <p className="truncate text-[0.7rem] text-[var(--t-faint)]">
                {dateParts(s.at).month} {dateParts(s.at).day}, {dateParts(s.at).time}
              </p>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function MoneyByCoin({ event: e, coins }: { event: ZyloEvent; coins: CoinProceeds[] }) {
  const showPaidOut = e.withdrawn > 0n;
  const payouts = useLive(() => readPayoutsByCoin(e.eventId, e.withdrawn), [e.eventId, e.withdrawn], showPaidOut);
  const paidOut = (c: CoinProceeds): bigint | null => (payouts.data ? (payouts.data.get(c.token.address.toLowerCase()) ?? 0n) : null);
  const sum = (pick: (c: CoinProceeds) => bigint) => coins.reduce((s, c) => s + pick(c), 0n);
  const totalPaidOut = payouts.data ? sum((c) => paidOut(c) ?? 0n) : null;
  const cell = 'px-4 py-2.5 text-right tnum';
  const amount = (v: bigint | null, t: TokenInfo) => (v === null ? '—' : formatCoinAmount(v, t));
  const quiet = (v: bigint | number | null) => (v === null || v === 0n || v === 0 ? 'text-[var(--t-faint)]' : '');
  return (
    <section aria-labelledby="coin-h">
      <h2 id="coin-h" className="mb-3 text-sm font-medium text-[var(--t-muted)]">
        Money by coin
      </h2>
      <div className="card overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-xs text-[var(--t-muted)]">
            <tr className="border-b border-[var(--t-rule)]">
              <th scope="col" className="px-4 py-2.5 font-medium">
                Coin
              </th>
              <th scope="col" className="hidden px-4 py-2.5 text-right font-medium sm:table-cell">
                Active tickets
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                In escrow
              </th>
              {showPaidOut && (
                <th scope="col" className="hidden px-4 py-2.5 text-right font-medium sm:table-cell">
                  Paid out
                </th>
              )}
              <th scope="col" className="px-4 py-2.5 text-right font-medium">
                Withdrawable
              </th>
            </tr>
          </thead>
          <tbody>
            {coins.map((c) => (
              <tr key={c.token.address} className="border-b border-[var(--t-rule)]">
                <th scope="row" className="px-4 py-2.5 font-medium">
                  {c.token.symbol}
                  <span className="ml-2 hidden text-xs font-normal text-[var(--t-faint)] sm:inline">
                    <AddressText address={c.token.address} />
                  </span>
                </th>
                <td className={`hidden ${cell} sm:table-cell ${quiet(c.active)}`}>{c.active}</td>
                <td className={`${cell} ${quiet(c.escrow)}`}>{amount(c.escrow, c.token)}</td>
                {showPaidOut && <td className={`hidden ${cell} sm:table-cell ${quiet(paidOut(c))}`}>{amount(paidOut(c), c.token)}</td>}
                <td className={`${cell} ${quiet(c.amount)}`}>{amount(c.amount, c.token)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="font-semibold">
              <th scope="row" className="px-4 py-2.5">
                Total
              </th>
              <td className={`hidden ${cell} sm:table-cell`}>{coins.reduce((n, c) => n + c.active, 0)}</td>
              <td className={cell}>{formatUsd(sum((c) => c.escrow))}</td>
              {showPaidOut && <td className={`hidden ${cell} sm:table-cell`}>{totalPaidOut === null ? '—' : formatUsd(totalPaidOut)}</td>}
              <td className={cell}>{formatUsd(sum((c) => c.amount))}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="mt-2 text-xs text-[var(--t-faint)]">
        Priced in US dollars: each guest picks which coin pays. Returns and refunds go back in the coin a ticket was paid with, and you are paid out in every coin.
      </p>
      {showPaidOut && payouts.data === null && (
        <Note tone="info" className="mt-3">
          This RPC would not return payout logs, so amounts paid out per coin are not shown.
        </Note>
      )}
    </section>
  );
}

function ChannelBars({ channels, total }: { channels: { label: string; bookings: number }[]; total: number }) {
  const known = channels.filter((c) => c.bookings > 0).sort((a, b) => b.bookings - a.bookings);
  const counted = known.reduce((s, c) => s + c.bookings, 0);
  const other = Math.max(0, total - counted);
  const rows = other > 0 ? [...known, { label: 'other', bookings: other }] : known;
  if (rows.length === 0) return <p className="text-sm text-[var(--t-muted)]">No bookings yet.</p>;
  const max = Math.max(...rows.map((r) => r.bookings));
  return (
    <ul className="card space-y-3 p-5">
      {rows.map((r) => (
        <li key={r.label} className="grid grid-cols-[minmax(7rem,10rem)_1fr_auto] items-center gap-3 text-sm">
          <span className="truncate">{r.label === 'other' ? 'Other channels' : channelName(r.label)}</span>
          <span className="meter">
            <span style={{ width: `${(r.bookings / max) * 100}%` }} />
          </span>
          <span className="tnum w-16 text-right text-[var(--t-muted)]">
            {r.bookings} · {Math.round((r.bookings / Math.max(1, total)) * 100)}%
          </span>
        </li>
      ))}
      <li className="pt-1 text-xs text-[var(--t-faint)]">Channels are reported by the app that booked, lifetime bookings including returns.</li>
    </ul>
  );
}

type ActionId = 'pause' | 'resume' | 'withdraw' | 'cancel';

function Actions({ event: e, withdrawable, coins, canAct }: { event: ZyloEvent; withdrawable: bigint; coins: CoinProceeds[] | null; canAct: boolean }) {
  const { session } = useSession();
  const organizer = session!.wallet;
  const now = useNow();
  const prep = usePrepare();
  const [action, setAction] = useState<ActionId | null>(null);
  /** withdraw only this coin (withdrawProceedsIn); null = every coin */
  const [only, setOnly] = useState<TokenInfo | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const { prepare, reset } = prep;

  // Coins with something to withdraw now. With more than one, each can also be withdrawn alone.
  const ready = (coins ?? []).filter((c) => c.amount > 0n);
  const split = ready.length > 1;
  const readyText =
    e.anyUsd && ready.length === 1
      ? formatMoney(ready[0]!.amount, ready[0]!.token)
      : split
        ? `${formatMoney(withdrawable, e.token)} (${coinList(ready.map((c) => ({ symbol: formatMoney(c.amount, c.token) })), 'and')})`
        : formatMoney(withdrawable, e.token);

  const start = (a: ActionId, coin: TokenInfo | null = null) => {
    setAction(a);
    setOnly(coin);
    const t = requireTarget();
    const build: () => PreparedCall =
      a === 'pause'
        ? () => preparePause(t, e.eventId, true)
        : a === 'resume'
          ? () => preparePause(t, e.eventId, false)
          : a === 'withdraw'
            ? () => prepareWithdraw(t, e.eventId, coin ?? undefined)
            : () => prepareCancel(t, e.eventId);
    void prepare(build, organizer);
  };

  /** The CLI's --token value: the symbol when it names one coin of this event, else the address. */
  const coinArg = (c: TokenInfo) =>
    /^[A-Za-z0-9]{1,16}$/.test(c.symbol) && (coins ?? []).filter((x) => x.token.symbol.toLowerCase() === c.symbol.toLowerCase()).length === 1 ? c.symbol : c.address;
  const tokenOf = (addr: Address | undefined): TokenInfo => {
    if (!addr) return e.token;
    return (coins ?? []).find((c) => addressEq(c.token.address, addr))?.token ?? knownStablecoinInfo(addr) ?? (/^0x0{40}$/i.test(addr) ? BNB_TOKEN : e.token);
  };
  /** "Paid out $5 USDT and $7 USDC." from the withdraw receipt (ProceedsWithdrawn logs). */
  const paidOutText = (receipt: TransactionReceipt): string | null => {
    const outs = decodeZyloEvents(receipt)
      .filter((ev) => ev.eventName === 'ProceedsWithdrawn')
      .map((ev) => {
        const a = ev.args as { amount?: bigint; paymentToken?: Address };
        return { symbol: formatMoney(a.amount ?? 0n, tokenOf(a.paymentToken)) };
      });
    return outs.length > 0 ? `Paid out ${coinList(outs, 'and')}.` : null;
  };
  // A finished action clears itself once the chain reflects it.
  useEffect(() => {
    if ((action === 'pause' && e.paused) || (action === 'resume' && !e.paused) || (action === 'cancel' && e.canceled)) {
      setAction(null);
      reset();
    }
  }, [action, e.paused, e.canceled, reset]);

  const cli: Record<ActionId, string> = {
    pause: `zylo organizer pause ${e.eventId} --from ${organizer}${zyloNetworkFlag()}`,
    resume: `zylo organizer pause ${e.eventId} --resume --from ${organizer}${zyloNetworkFlag()}`,
    withdraw: `zylo organizer withdraw ${e.eventId}${only ? ` --token ${coinArg(only)}` : ''} --from ${organizer}${zyloNetworkFlag()}`,
    cancel: `zylo organizer cancel ${e.eventId} --from ${organizer}${zyloNetworkFlag()}`,
  };
  const prompt: Record<ActionId, string> = {
    pause: `Use the Zylo skill to pause new bookings for Zylo event #${e.eventId} from my organizer wallet ${organizer}. Show me the preview and wait for my yes.`,
    resume: `Use the Zylo skill to resume bookings for Zylo event #${e.eventId} from my organizer wallet ${organizer}. Show me the preview and wait for my yes.`,
    withdraw: only
      ? `Use the Zylo skill to withdraw only the ${only.symbol} proceeds of Zylo event #${e.eventId} to my organizer wallet ${organizer}. Show me the preview and wait for my yes.`
      : `Use the Zylo skill to withdraw the settled proceeds of Zylo event #${e.eventId}${e.anyUsd ? ' in every coin' : ''} to my organizer wallet ${organizer}. Show me the preview and wait for my yes.`,
    cancel: `Use the Zylo skill to cancel Zylo event #${e.eventId} from my organizer wallet ${organizer}. Every active ticket becomes fully refundable. Show me the preview and wait for my yes.`,
  };
  const ended = e.canceled || e.withdrawn > 0n;

  return (
    <section aria-labelledby="act-h">
      <h2 id="act-h" className="mb-3 text-sm font-medium text-[var(--t-muted)]">
        Actions
      </h2>
      <div className="rows">
        <ActionRow
          icon={e.paused ? 'play' : 'pause'}
          label={e.paused ? 'Resume sales' : 'Pause sales'}
          detail={e.paused ? 'Sales are paused. Returns, refunds and check-in still work.' : 'Stops new bookings and waitlist joins. Returns, refunds and check-in keep working.'}
          disabled={!canAct || e.canceled || now >= e.startsAt}
          active={action === 'pause' || action === 'resume'}
          onClick={() => start(e.paused ? 'resume' : 'pause')}
        />
        <ActionRow
          icon="coins"
          label={split ? 'Withdraw all' : 'Withdraw proceeds'}
          detail={
            withdrawable > 0n
              ? e.canceled
                ? `${readyText} is left after the refunds owed.`
                : e.withdrawn > 0n
                  ? `${readyText} is ready.`
                  : `${readyText} is ready. Withdrawing ends the option to cancel: tickets booked afterwards have no cancellation refund.`
              : e.canceled
                ? 'Nothing left after the refunds owed.'
                : e.withdrawn > 0n
                  ? `Nothing to withdraw right now. ${formatMoney(e.withdrawn, e.token)} paid out so far.`
                  : now >= e.settlesAt
                    ? 'Nothing to withdraw right now.'
                    : `Unlocks ${formatDateTime(e.settlesAt)}. Withdrawing then ends the option to cancel.`
          }
          disabled={!canAct || withdrawable === 0n}
          active={action === 'withdraw' && only === null}
          onClick={() => start('withdraw')}
        />
        {split &&
          ready.map((c) => (
            <ActionRow
              key={c.token.address}
              sub
              icon="coins"
              label={`Withdraw ${c.token.symbol} only`}
              detail={`${formatMoney(c.amount, c.token)} ready. Takes out just this coin, so a problem with another coin can't hold it up.`}
              disabled={!canAct}
              active={action === 'withdraw' && addressEq(only?.address, c.token.address)}
              onClick={() => start('withdraw', c.token)}
            />
          ))}
        <ActionRow
          icon="x"
          label="Cancel event"
          danger
          detail={ended ? (e.canceled ? 'Already canceled.' : 'Not possible any more: proceeds were withdrawn.') : `Permanent. ${plural(e.active, 'active ticket')} ${e.active === 1 ? 'becomes' : 'become'} fully refundable.`}
          disabled={!canAct || ended}
          active={action === 'cancel'}
          onClick={() => setConfirmCancel(true)}
        />
      </div>
      <ConfirmDialog
        open={confirmCancel}
        title={`Cancel “${e.name}”?`}
        confirmLabel="Prepare cancellation"
        danger
        onClose={() => setConfirmCancel(false)}
        onConfirm={() => {
          setConfirmCancel(false);
          start('cancel');
        }}
      >
        <p>
          This cannot be undone. Sales stop for good
          {e.active === 0
            ? '. No tickets are active, so no refunds are owed.'
            : `, and ${e.active === 1 ? 'the 1 active ticket' : `all ${e.active} active tickets`} can claim a full refund (${formatMoney(e.price * BigInt(e.active), e.token)} in total${e.anyUsd ? ', each in the coin it was paid with' : ''}).`}
        </p>
        <p className="mt-2">Nothing is sent yet: next you confirm it in your own wallet.</p>
      </ConfirmDialog>
      {action && (
        <div className="mt-4">
          {prep.state.kind === 'checking' && <p className="text-sm text-[var(--t-muted)]">Checking with the contract…</p>}
          {prep.state.kind === 'error' && <Note tone="bad">{prep.state.message}</Note>}
          {prep.state.kind === 'ready' && (
            <ActionPanel
              call={prep.state.call}
              from={prep.state.from}
              assistantPrompt={prompt[action]}
              cliCommand={cli[action]}
              watchingText="Watching the chain: the numbers above update as soon as it lands."
              describeReceipt={action === 'withdraw' ? paidOutText : undefined}
              footer={
                <button type="button" className="btn btn-ghost btn-sm mt-3" onClick={() => (setAction(null), setOnly(null), reset())}>
                  Close
                </button>
              }
            />
          )}
        </div>
      )}
    </section>
  );
}

function ActionRow({
  icon,
  label,
  detail,
  disabled,
  active,
  onClick,
  danger = false,
  sub = false,
}: {
  icon: IconName;
  label: string;
  detail: string;
  disabled: boolean;
  active: boolean;
  onClick(): void;
  danger?: boolean;
  /** an indented option under the row above (no icon) */
  sub?: boolean;
}) {
  return (
    <button type="button" className={`row disabled:cursor-not-allowed disabled:opacity-55 ${sub ? 'pl-[3.05rem]' : ''} ${active ? 'bg-[var(--t-surface-2)]' : ''}`} onClick={onClick} disabled={disabled} aria-pressed={active}>
      {!sub && (
        <span className={`row-icon ${danger ? 'text-[var(--t-bad)]' : ''}`}>
          <Icon name={icon} size={17} />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className={`block text-[0.95rem] ${danger ? 'text-[var(--t-bad)]' : ''}`}>{label}</span>
        <span className="block text-xs text-[var(--t-muted)]">{detail}</span>
      </span>
      <Icon name="chevronRight" size={16} className="text-[var(--t-faint)]" />
    </button>
  );
}

// ------------------------------------------------------------------ guests

type GuestFilter = 'all' | 'Active' | 'Redeemed' | 'Returned' | 'Refunded';
const STATUS_WORD: Record<string, string> = { Active: 'Active', Redeemed: 'Checked in', Returned: 'Returned', Refunded: 'Refunded', None: 'Unknown' };
const STATUS_TONE: Record<string, string> = { Active: 'chip-ok', Redeemed: 'chip-tint', Returned: '', Refunded: 'chip-warn', None: '' };

async function readGuests(eventId: bigint) {
  const rooms = await readRooms(eventId).catch(() => null);
  return { rooms, rows: await readLedger(eventId, rooms) };
}

/**
 * One CSV cell: quoted when it holds a comma, quote or line break (RFC 4180). Channel ids are chosen
 * by whichever app booked, so a cell that a spreadsheet would run as a formula gets a leading quote.
 */
function csvField(v: unknown): string {
  let t = String(v);
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}

function Guests({ event: e }: { event: ZyloEvent }) {
  const data = useLive(() => readGuests(e.eventId), [e.eventId]);
  const [filter, setFilter] = useState<GuestFilter>('all');
  const [q, setQ] = useState('');
  const searchId = useId();
  const rows = data.data?.rows ?? [];
  const count = (s: GuestFilter) => (s === 'all' ? rows.length : rows.filter((r) => r.status === s).length);
  const needle = q.trim().toLowerCase().replace(/^#/, '');
  const shown = rows.filter((r) => (filter === 'all' || r.status === filter) && (!needle || r.wallet.toLowerCase().includes(needle) || r.ticketId.toString() === needle));
  const noChannels = data.data && rows.length > 0 && rows.every((r) => r.channel === null);
  const checkedIn = rows.filter((r) => r.status === 'Redeemed');
  const noMethods = checkedIn.length > 0 && checkedIn.every((r) => r.checkIn === null);

  // US-dollar events: each ticket names the coin it was paid with (and refunded in).
  const showCoin = e.anyUsd;

  const download = () => {
    const header = 'ticket,wallet,status,check_in_method,channel,room,via_waitlist,paid_with';
    const lines = rows.map((r) =>
      [r.ticketId, r.wallet, r.status, r.checkIn ? REDEEM_METHOD_LABEL[r.checkIn.method] : '', r.channel ?? '', r.roomId ?? '', r.viaWaitlist, e.price === 0n ? '' : r.paidToken.symbol]
        .map(csvField)
        .join(','),
    );
    const blob = new Blob([[header, ...lines].join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `zylo-event-${e.eventId}-guests.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (data.loading) return <Skeleton className="h-64" />;
  if (data.error && !data.data) return <Note tone="bad">Could not read the guest list: {explainError(data.error).message}</Note>;
  if (rows.length === 0) return <Empty title="No guests yet" icon="users">Bookings from every app and assistant appear here the moment they land.</Empty>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented<GuestFilter>
          label="Filter by status"
          value={filter}
          onChange={setFilter}
          options={[
            { id: 'all', label: `All ${count('all')}` },
            { id: 'Active', label: `Active ${count('Active')}` },
            { id: 'Redeemed', label: `Checked in ${count('Redeemed')}` },
            { id: 'Returned', label: `Returned ${count('Returned')}` },
            { id: 'Refunded', label: `Refunded ${count('Refunded')}` },
          ]}
        />
        <div className="relative ml-auto w-full sm:w-56">
          <label htmlFor={searchId} className="sr-only">
            Search by wallet or ticket number
          </label>
          <Icon name="search" size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--t-faint)]" />
          <input id={searchId} className="input min-h-0 py-1.5 pl-8 text-sm" placeholder="Wallet or ticket #" value={q} onChange={(ev) => setQ(ev.target.value)} autoComplete="off" spellCheck={false} />
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={download}>
          <Icon name="download" size={14} /> CSV
        </button>
      </div>
      {noChannels && <Note tone="info">This RPC would not return booking logs for the whole range, so channels are not shown.</Note>}
      {noMethods && <Note tone="info">This RPC would not return check-in logs for the whole range, so check-in methods are not shown.</Note>}
      <div className="card overflow-hidden">
        <table className="w-full text-left text-sm">
          <thead className="text-xs text-[var(--t-muted)]">
            <tr className="border-b border-[var(--t-rule)]">
              <th scope="col" className="px-4 py-2.5 font-medium">
                Ticket
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Wallet
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Status
              </th>
              <th scope="col" className="hidden px-4 py-2.5 font-medium sm:table-cell">
                Channel
              </th>
              <th scope="col" className="hidden px-4 py-2.5 font-medium sm:table-cell">
                Room
              </th>
              {showCoin && (
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Paid in
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <GuestRow key={r.ticketId.toString()} row={r} showCoin={showCoin} />
            ))}
          </tbody>
        </table>
        {shown.length === 0 && <p className="px-4 py-6 text-center text-sm text-[var(--t-muted)]">No tickets match.</p>}
      </div>
      <p className="text-xs text-[var(--t-faint)]">
        Read in one call from eventTickets. Tickets cannot be transferred, so the wallet that booked is the holder while a ticket is active.
        {showCoin && ' Returns and refunds go back in the coin a ticket was paid with.'}
      </p>
    </div>
  );
}

function GuestRow({ row: r, showCoin }: { row: LedgerRow; showCoin: boolean }) {
  return (
    <tr className="border-b border-[var(--t-rule)] last:border-0">
      <td className="tnum px-4 py-2.5 font-mono">#{r.ticketId.toString()}</td>
      <td className="px-4 py-2.5">
        <span className="inline-flex items-center gap-2">
          <Avatar address={r.wallet} size={18} />
          <AddressText address={r.wallet} />
          <CopyInline text={r.wallet} label={`Copy wallet of ticket ${r.ticketId}`} />
        </span>
      </td>
      <td className="px-4 py-2.5">
        <span className={`chip ${STATUS_TONE[r.status] ?? ''}`}>{STATUS_WORD[r.status] ?? r.status}</span>
        {r.checkIn && <span className="ml-1.5 text-xs text-[var(--t-muted)]">{REDEEM_METHOD_LABEL[r.checkIn.method]}</span>}
      </td>
      <td className="hidden px-4 py-2.5 text-[var(--t-muted)] sm:table-cell">
        {r.channel === null ? '—' : channelName(r.channel)}
        {r.viaWaitlist && <span className="ml-1.5 text-xs">(waitlist)</span>}
      </td>
      <td className="hidden px-4 py-2.5 text-[var(--t-muted)] sm:table-cell">{r.roomId !== null ? `#${r.roomId}` : '—'}</td>
      {showCoin && <td className="px-4 py-2.5 text-[var(--t-muted)]">{r.paidToken.symbol}</td>}
    </tr>
  );
}

// ------------------------------------------------------------------ rooms

const ROOM_TONE: Record<RoomStatus, string> = { None: '', Open: 'chip-ok', Filled: 'chip-tint', Dissolved: '' };
const MEMBER_TONE: Record<string, string> = { Joined: 'chip-ok', Invited: '', Refunded: 'chip-warn', None: '' };

function Rooms({ event: e, accepted }: { event: ZyloEvent; accepted: TokenInfo[] | undefined }) {
  const rooms = useLive(() => readRooms(e.eventId), [e.eventId]);
  const [filter, setFilter] = useState<'all' | RoomStatus>('all');
  if (rooms.loading) return <Skeleton className="h-48" />;
  if (rooms.error && rooms.data === undefined) return <Note tone="bad">Could not read rooms: {explainError(rooms.error).message}</Note>;
  if (rooms.data === null) {
    return (
      <Empty title="Rooms are not on this deployment yet" icon="room">
        Rooms let friends book together, each paying their own share. This network has no ZyloRooms contract yet; once it is deployed, open, filled and dissolved rooms show here.
      </Empty>
    );
  }
  const list = rooms.data ?? [];
  if (list.length === 0) {
    return (
      <Empty title="No rooms yet" icon="room">
        When guests open a room for this event, its held seats, members and status show here. Rooms hold seats for up to 24 hours.
      </Empty>
    );
  }
  const n = (s: RoomStatus) => list.filter((r) => r.status === s).length;
  const shown = filter === 'all' ? list : list.filter((r) => r.status === filter);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented<'all' | RoomStatus>
          label="Filter rooms"
          value={filter}
          onChange={setFilter}
          options={[
            { id: 'all', label: `All ${list.length}` },
            { id: 'Open', label: `Open ${n('Open')}` },
            { id: 'Filled', label: `Filled ${n('Filled')}` },
            { id: 'Dissolved', label: `Dissolved ${n('Dissolved')}` },
          ]}
        />
        <p className="text-sm text-[var(--t-muted)]">{plural(e.roomHeldSeats, 'seat')} held by open rooms</p>
      </div>
      <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">
        {shown.map((r) => (
          <li key={r.roomId.toString()}>
            <RoomCard room={r} token={e.token} accepted={accepted} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function RoomCard({ room: r, token, accepted }: { room: RoomView; token: TokenInfo; accepted: TokenInfo[] | undefined }) {
  const now = useNow();
  const expired = r.status === 'Open' && now > r.expiresAt;
  const first = r.firstTicketId;
  return (
    <div className="card h-full p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="font-semibold">Room #{r.roomId.toString()}</p>
        <span className={`chip ${expired ? 'chip-warn' : ROOM_TONE[r.status]}`}>{expired ? 'Expired' : r.status}</span>
      </div>
      <p className="mt-1 text-sm text-[var(--t-muted)]">
        Host <AddressText address={r.host} /> · {r.pricePerSeat === 0n ? 'free' : `${formatMoney(r.pricePerSeat, token)} a seat`} · via {channelName(r.channelLabel)}
      </p>
      <div className="mt-3 flex items-center gap-3 text-sm">
        <span className="meter flex-1">
          <span style={{ width: `${(r.joined / Math.max(1, r.size)) * 100}%` }} />
        </span>
        <span className="tnum text-[var(--t-muted)]">
          {r.joined}/{r.size} paid
        </span>
      </div>
      <p className="mt-2 text-xs text-[var(--t-muted)]">
        {r.status === 'Open' ? (
          expired ? (
            'Past its deadline: anyone can dissolve it, then everyone claims their deposit back.'
          ) : (
            <>
              Holds {plural(r.size, 'seat')} for <Countdown until={r.expiresAt} />
            </>
          )
        ) : r.status === 'Filled' && first !== null ? (
          `Tickets #${first}–#${first + BigInt(r.size) - 1n} issued`
        ) : (
          `Seats went back to the waitlist first, then to sale; members claim their deposits${r.anyUsd ? ' in the coin they paid with' : ''}`
        )}
      </p>
      <ul className="mt-3 space-y-1.5">
        {r.members.map((m) => (
          <li key={m.address} className="flex items-center gap-2 text-sm">
            <Avatar address={m.address} size={18} />
            <AddressText address={m.address} />
            {m.isHost && <span className="text-xs text-[var(--t-faint)]">host</span>}
            {r.anyUsd && !/^0x0{40}$/i.test(m.token) && <span className="ml-auto text-xs text-[var(--t-muted)]">{coinSymbol(m.token, accepted)}</span>}
            <span className={`chip ${r.anyUsd && !/^0x0{40}$/i.test(m.token) ? '' : 'ml-auto'} ${MEMBER_TONE[m.state] ?? ''}`}>{m.state}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ------------------------------------------------------------------ door staff

function Staff({ event: e, canAct }: { event: ZyloEvent; canAct: boolean }) {
  const { session } = useSession();
  const organizer = session!.wallet;
  const staff = useLive(() => readDoorStaff(e.organizer), [e.organizer]);
  const meScanner = useLive(() => readIsScanner(e.eventId, organizer), [e.eventId, organizer]);
  const [draft, setDraft] = useState('');
  const [scope, setScope] = useState<'event' | 'all'>('event');
  const [pending, setPending] = useState<{ kind: 'grant' | 'revoke'; account: Address; all: boolean } | null>(null);
  const prep = usePrepare();
  const { prepare, reset } = prep;
  const inputId = useId();
  const scopeId = useId();

  const relevant = useMemo(() => (staff.data ?? []).filter((s) => s.eventId === null || s.eventId === e.eventId), [staff.data, e.eventId]);
  const valid = isAddress(draft.trim(), { strict: false });

  const begin = (kind: 'grant' | 'revoke', account: Address, all: boolean) => {
    setPending({ kind, account, all });
    const t = requireTarget();
    void prepare(() => (kind === 'grant' ? prepareGrantScanner(t, all ? null : e.eventId, account) : prepareRevokeScanner(t, all ? null : e.eventId, account)), organizer);
  };
  // Done once the staff list reflects it.
  useEffect(() => {
    if (!pending || !staff.data) return;
    const has = staff.data.some((s) => addressEq(s.account, pending.account) && (pending.all ? s.eventId === null : s.eventId === e.eventId));
    if ((pending.kind === 'grant' && has) || (pending.kind === 'revoke' && !has)) {
      setPending(null);
      setDraft('');
      reset();
    }
  }, [staff.data, pending, e.eventId, reset]);

  const scopeArg = (all: boolean) => (all ? 'all' : e.eventId.toString());
  return (
    <div className="space-y-6">
      <p className="text-sm text-[var(--t-muted)]">
        Door staff check guests in at the door, signed in here with their own wallet. You can always do it yourself while your organizer approval is active. The role lives in the shared OperatorRegistry: grant it for this event or for all your events.
      </p>
      {meScanner.data === false && canAct && (
        <Note tone="warn">Your organizer approval is not active, so neither you nor your door staff can check guests in until it is restored.</Note>
      )}

      <section aria-labelledby="staff-h">
        <h2 id="staff-h" className="mb-3 text-sm font-medium text-[var(--t-muted)]">
          Can scan this event
        </h2>
        <ul className="rows">
          <li className="row">
            <Avatar address={e.organizer} size={24} />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1">
                <AddressText address={e.organizer} chars={6} />
                {addressEq(e.organizer, organizer) && <span className="text-xs text-[var(--t-faint)]">you</span>}
              </span>
              <span className="block text-xs text-[var(--t-muted)]">Organizer · always, while approved</span>
            </span>
          </li>
          {staff.loading ? (
            <li className="row">
              <Skeleton className="h-8 w-full" />
            </li>
          ) : staff.data && relevant.length === 0 ? (
            <li className="row text-sm text-[var(--t-muted)]">No door team yet. Add the wallets your staff will sign in with.</li>
          ) : (
            relevant.map((s) => (
              <StaffRow key={`${s.scope}:${s.account}`} staff={s} canAct={canAct} busy={pending !== null} onRevoke={() => begin('revoke', s.account, s.eventId === null)} self={addressEq(s.account, organizer)} />
            ))
          )}
        </ul>
        {staff.data === null && <Note tone="info" className="mt-3">This RPC would not return role logs, so other door staff cannot be listed here.</Note>}
      </section>

      {canAct && (
        <section aria-labelledby="add-h" className="card p-4 sm:p-5">
          <h2 id="add-h" className="font-medium">
            Add door staff
          </h2>
          <form
            className="mt-3 flex flex-wrap items-end gap-2"
            onSubmit={(ev) => {
              ev.preventDefault();
              if (valid) begin('grant', getAddress(draft.trim()), scope === 'all');
            }}
          >
            <div className="min-w-[14rem] flex-1">
              <label htmlFor={inputId} className="field-label">
                Wallet address
              </label>
              <input id={inputId} className="input font-mono text-sm" placeholder="0x…" value={draft} onChange={(ev) => setDraft(ev.target.value)} spellCheck={false} autoComplete="off" aria-invalid={draft.trim() !== '' && !valid} />
            </div>
            <div>
              <label id={`${scopeId}-label`} htmlFor={scopeId} className="field-label">
                For
              </label>
              <Select<'event' | 'all'>
                id={scopeId}
                labelledBy={`${scopeId}-label`}
                className="input w-auto min-w-[11rem]"
                value={scope}
                onChange={setScope}
                options={[
                  { value: 'event', label: 'This event', description: `Only event #${e.eventId}` },
                  { value: 'all', label: 'All my events', description: 'Every event you organize, now and later' },
                ]}
              />
            </div>
            <button type="submit" className="btn btn-primary" disabled={!valid || prep.state.kind === 'checking'}>
              Add
            </button>
          </form>
          {draft.trim() !== '' && !valid && <p className="mt-2 text-sm text-[var(--t-bad)]">That is not a wallet address.</p>}
        </section>
      )}

      {pending && (
        <div>
          {prep.state.kind === 'checking' && <p className="text-sm text-[var(--t-muted)]">Checking with the contract…</p>}
          {prep.state.kind === 'error' && <Note tone="bad">{prep.state.message}</Note>}
          {prep.state.kind === 'ready' && (
            <ActionPanel
              call={prep.state.call}
              from={prep.state.from}
              assistantPrompt={
                pending.kind === 'grant'
                  ? `Use the Zylo skill to make ${pending.account} door staff (SCANNER role) for ${pending.all ? 'all my Zylo events' : `Zylo event #${e.eventId}`} from my organizer wallet ${organizer}. Show me the preview and wait for my yes.`
                  : `Use the Zylo skill to remove ${pending.account}'s door staff role (SCANNER) for ${pending.all ? 'all my Zylo events' : `Zylo event #${e.eventId}`} from my organizer wallet ${organizer}. Show me the preview and wait for my yes.`
              }
              cliCommand={`zylo organizer ${pending.kind === 'grant' ? 'grant-scanner' : 'revoke-scanner'} ${scopeArg(pending.all)} ${pending.account} --from ${organizer}${zyloNetworkFlag()}`}
              watchingText="Watching the registry: the list above updates when it lands."
              footer={
                <button type="button" className="btn btn-ghost btn-sm mt-3" onClick={() => (setPending(null), reset())}>
                  Close
                </button>
              }
            />
          )}
        </div>
      )}
    </div>
  );
}

function StaffRow({ staff: s, canAct, busy, onRevoke, self }: { staff: DoorStaff; canAct: boolean; busy: boolean; onRevoke(): void; self: boolean }) {
  return (
    <li className="row">
      <Avatar address={s.account} size={24} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1">
          <AddressText address={s.account} chars={6} />
          <CopyInline text={s.account} label="Copy staff wallet" />
          {self && <span className="text-xs text-[var(--t-faint)]">you</span>}
        </span>
        <span className="block text-xs text-[var(--t-muted)]">{s.eventId === null ? 'All your events' : `This event only`}</span>
      </span>
      {canAct && (
        <button type="button" className="btn btn-ghost btn-sm" onClick={onRevoke} disabled={busy}>
          Remove
        </button>
      )}
    </li>
  );
}
