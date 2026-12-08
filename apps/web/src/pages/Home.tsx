import { Link, Navigate } from 'react-router';
import { Icon, type IconName } from '../components/Icon.tsx';
import { ConsoleShell, PageLoading } from '../components/Shell.tsx';
import { Cover, DateChip } from '../components/ui.tsx';
import { deployment } from '../lib/config.ts';
import { readAllEvents } from '../lib/data.ts';
import { formatDateTime } from '../lib/format.ts';
import { useDocumentTitle, useLive, useNow } from '../lib/hooks.tsx';
import { useSession } from '../lib/session.tsx';
import { THEMES } from '../lib/themes.ts';

const POINTS: { icon: IconName; title: string; body: string }[] = [
  {
    icon: 'users',
    title: 'One guest, one Agent ID',
    body: 'Only Binance Agent ID holders can book, and the per-guest limit holds across every app, assistant and partner at once. Spreading orders over channels gets a scalper nowhere.',
  },
  {
    icon: 'undo',
    title: 'Refunds you can promise',
    body: 'Choose “Full refund until 3 hours before the start”. The contract enforces it, and it shows everyone when you are paid.',
  },
  {
    icon: 'room',
    title: 'Friends book together',
    body: 'A room holds seats for a group. Each friend pays their own share from their own wallet: everyone gets a ticket, or everyone gets their money back.',
  },
  {
    icon: 'door',
    title: 'A door that cannot be faked',
    body: 'Your door shows a fresh challenge; the guest’s wallet or phone key answers it. Each ticket checks in once, so screenshots and replays fail.',
  },
];

export default function Home() {
  useDocumentTitle('Zylo console');
  const { status, role } = useSession();
  if (status === 'loading') return <PageLoading />;
  if (status === 'signed-in') return <Navigate to={role === 'scanner' ? '/door' : '/events'} replace />;
  return (
    <ConsoleShell width="wide">
      <section className="grid grid-cols-1 items-center gap-10 pt-4 md:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] md:pt-10">
        <div>
          <p className="chip chip-tint">Organizer console · BNB Chain</p>
          <h1 className="display mt-5 text-[2.6rem] sm:text-[3.4rem]">Host events where every guest is a real Agent ID.</h1>
          <p className="mt-5 max-w-xl text-[1.05rem] text-[var(--t-muted)]">
            Publish once, and every guest app, assistant and partner sells from the same on-chain ledger. Fair limits, refunds and your payout are written into the contract, so you can promise them.
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-3">
            <Link to="/signin" className="btn btn-primary btn-lg no-underline">
              Sign in
            </Link>
            <a href="#how" className="btn btn-secondary btn-lg no-underline">
              How sign-in works
            </a>
          </div>
          <p className="mt-4 text-sm text-[var(--t-faint)]">No account and no password. Your wallet signs a one-time code; nothing is sent and nothing is paid.</p>
        </div>
        <LivePreview />
      </section>

      <section aria-labelledby="what-h" className="mt-20">
        <h2 id="what-h" className="text-sm font-medium text-[var(--t-muted)]">
          What the console gives you
        </h2>
        <ul className="rows mt-3">
          {POINTS.map((p) => (
            <li key={p.title} className="row items-start py-4">
              <span className="row-icon mt-0.5">
                <Icon name={p.icon} size={18} />
              </span>
              <div>
                <p className="font-medium">{p.title}</p>
                <p className="mt-0.5 text-sm text-[var(--t-muted)]">{p.body}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section id="how" aria-labelledby="how-h" className="mt-14 scroll-mt-20">
        <h2 id="how-h" className="text-sm font-medium text-[var(--t-muted)]">
          Sign-in, without accounts
        </h2>
        <ol className="mt-3 grid gap-3 sm:grid-cols-3">
          {[
            ['Open Sign in', 'The console shows a one-time code made in your browser.'],
            ['Sign it with your wallet', 'Run zylo signin with your Agentic Wallet (or ask your assistant), or use a browser wallet.'],
            ['Paste the result', 'The browser checks the signature and your organizer or door role. You stay in for up to 12 hours.'],
          ].map(([title, body], i) => (
            <li key={title} className="card p-4">
              <span className="grid h-7 w-7 place-items-center rounded-full bg-[var(--t-surface-3)] text-sm font-semibold">{i + 1}</span>
              <p className="mt-3 font-medium">{title}</p>
              <p className="mt-1 text-sm text-[var(--t-muted)]">{body}</p>
            </li>
          ))}
        </ol>
        <p className="mt-6 text-sm text-[var(--t-muted)]">Guests book, join rooms and check in from the Zylo app on their phone. This console is for organizers, their teams and door staff.</p>
      </section>
    </ConsoleShell>
  );
}

/** Up to three upcoming events from the chain (public data), or the cover themes if there are none. */
function LivePreview() {
  const now = useNow();
  const events = useLive(readAllEvents, [], Boolean(deployment));
  const upcoming = (events.data ?? []).filter((e) => !e.canceled && e.startsAt > now).sort((a, b) => a.startsAt - b.startsAt).slice(0, 3);
  if (upcoming.length === 0) {
    return (
      <div className="grid grid-cols-4 gap-3" aria-hidden="true">
        {THEMES.map((t, i) => (
          <Cover key={t.id} theme={t.id} seed={i} className="aspect-square" rounded="rounded-2xl" />
        ))}
      </div>
    );
  }
  return (
    <div className="relative mx-auto w-full max-w-sm">
      <p className="mb-3 flex items-center gap-2 text-xs text-[var(--t-muted)]">
        <span className="live-dot text-[var(--t-ok)]" aria-hidden="true" /> Live on this network
      </p>
      <ul className="space-y-3">
        {upcoming.map((e, i) => (
          <li key={e.eventId.toString()} className="card flex items-center gap-3 p-3" style={{ marginLeft: `${i * 1.25}rem` }}>
            <Cover theme={e.display.theme} seed={Number(e.eventId)} className="h-14 w-14 shrink-0" rounded="rounded-xl" />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{e.name}</p>
              <p className="truncate text-xs text-[var(--t-muted)]">
                {formatDateTime(e.startsAt)} · {e.held} booked
              </p>
            </div>
            <DateChip at={e.startsAt} />
          </li>
        ))}
      </ul>
    </div>
  );
}
