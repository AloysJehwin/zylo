import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import type { Address, Hex } from 'viem';
import { ActionPanel } from '../components/ActionPanel.tsx';
import { Icon } from '../components/Icon.tsx';
import { QrCode } from '../components/QrCode.tsx';
import { ScanOrPaste } from '../components/ScanOrPaste.tsx';
import { ConsoleShell, RequireSession } from '../components/Shell.tsx';
import { Select } from '../components/pickers.tsx';
import { AddressText, CopyBlock, Countdown, Cover, Empty, LiveNumber, Note, Segmented, Skeleton, TabPanel, Tabs } from '../components/ui.tsx';
import { usePrepare } from '../components/usePrepare.ts';
import { zyloNetworkFlag } from '../lib/calls.ts';
import { publicClient } from '../lib/chain.ts';
import { network } from '../lib/config.ts';
import { readEvent, readEventsOf, readIsScanner, requireDeployment, requireTarget, type ZyloEvent } from '../lib/data.ts';
import { explainError } from '../lib/errors.ts';
import { addressEq, countdown, formatDateTime, nowSec, shortAddress } from '../lib/format.ts';
import { useDocumentTitle, useLive, useNow } from '../lib/hooks.tsx';
import {
  CHECKIN_PREFIX,
  decodeVenueProof,
  encodeChallenge,
  getTicket,
  KEYCHECKIN_PREFIX,
  MAX_CHECK_IN_TTL_SECONDS,
  newChallenge,
  prepareRedeemFromVenueProof,
  prepareRedeemPresented,
  verifyVenueProof,
  type CheckInChallenge,
  type TicketInfo,
  type VenueProof,
  type VerificationCheck,
} from '../lib/sdk.ts';
import { useSession, type Role } from '../lib/session.tsx';
import { tintOf } from '../lib/themes.ts';

/** A proof may answer a challenge that ran out moments ago (the guest read it at the last second). */
const GRACE = 60;
const TTL_CHOICES = [
  { id: '120', label: '2 min' },
  { id: '300', label: '5 min' },
] as const;
type TtlId = (typeof TTL_CHOICES)[number]['id'];
const ISSUED_KEY = 'zylo:door:issued';
const EVENT_KEY = 'zylo:door:event';

interface Issued {
  ch: Hex;
  e: string;
  x: number;
}

function loadIssued(): Issued[] {
  try {
    const raw = sessionStorage.getItem(ISSUED_KEY);
    const list = raw ? (JSON.parse(raw) as Issued[]) : [];
    const now = nowSec();
    return Array.isArray(list) ? list.filter((i) => typeof i.ch === 'string' && i.x + GRACE > now) : [];
  } catch {
    return [];
  }
}

function saveIssued(list: Issued[]) {
  try {
    sessionStorage.setItem(ISSUED_KEY, JSON.stringify(list));
  } catch {
    // session storage unavailable: challenges live in memory only
  }
}

function loadEventId(): bigint | null {
  try {
    const v = localStorage.getItem(EVENT_KEY);
    return v && /^\d+$/.test(v) ? BigInt(v) : null;
  } catch {
    return null;
  }
}

function pickDefault(events: ZyloEvent[], now: number): ZyloEvent | undefined {
  const live = events.filter((e) => !e.canceled);
  const soon = live.filter((e) => e.startsAt > now - 12 * 3600).sort((a, b) => a.startsAt - b.startsAt);
  return soon[0] ?? live[0] ?? events[0];
}

function issuedStatus(issued: Issued[], ch: Hex, eventId: bigint, now: number): { ok: boolean; detail: string } {
  const hit = issued.find((i) => i.ch === ch.toLowerCase());
  if (!hit) return { ok: false, detail: 'This screen did not issue that challenge. Show the current one and ask for a new proof.' };
  if (hit.e !== eventId.toString()) return { ok: false, detail: `That challenge was issued for event #${hit.e}.` };
  if (now > hit.x + GRACE) return { ok: false, detail: 'That challenge has expired. Ask the guest to read the current one.' };
  return { ok: true, detail: now <= hit.x ? `Issued by this screen, ${countdown(hit.x - now)} left` : 'Issued by this screen, expired seconds ago (within the 1-minute grace)' };
}

async function readDoorEvents(wallet: Address, role: Role, scannerEvents: bigint[]): Promise<ZyloEvent[]> {
  const own = role === 'organizer' ? await readEventsOf(wallet) : [];
  const have = new Set(own.map((e) => e.eventId));
  const extra = await Promise.all(scannerEvents.filter((id) => !have.has(id)).map(readEvent));
  return [...own, ...extra];
}

export default function Door() {
  useDocumentTitle('Door · Zylo console');
  const [tint, setTint] = useState<string | undefined>();
  return (
    <ConsoleShell tint={tint}>
      <RequireSession>
        <DoorPage onTint={setTint} />
      </RequireSession>
    </ConsoleShell>
  );
}

function DoorPage({ onTint }: { onTint(t: string | undefined): void }) {
  const { session, role, access } = useSession();
  const wallet = session!.wallet;
  const now = useNow();
  const location = useLocation();
  const fromState = (location.state as { eventId?: string } | null)?.eventId;
  const scannerKey = (access?.scannerEvents ?? []).join(',');
  const events = useLive(() => readDoorEvents(wallet, role ?? 'none', access?.scannerEvents ?? []), [wallet, role, scannerKey]);
  const [chosen, setChosen] = useState<bigint | null>(() => (fromState && /^\d+$/.test(fromState) ? BigInt(fromState) : loadEventId()));
  const list = useMemo(() => [...(events.data ?? [])].sort((a, b) => a.startsAt - b.startsAt), [events.data]);
  const event = list.find((e) => e.eventId === chosen) ?? pickDefault(list, now);
  const authorized = useLive(() => readIsScanner(event!.eventId, wallet), [event?.eventId, wallet], Boolean(event));
  const selectId = useId();

  const [issued, setIssued] = useState<Issued[]>(loadIssued);
  const [current, setCurrent] = useState<CheckInChallenge | null>(null);
  const [ttl, setTtl] = useState<TtlId>('120');
  const [mode, setMode] = useState<'proof' | 'presented'>('proof');

  const issue = useCallback((eventId: bigint, lifetime: number) => {
    const d = requireDeployment();
    const { challenge } = newChallenge({ chainId: network.chainId, booking: d.booking, eventId, ttlSeconds: lifetime });
    setCurrent(challenge);
    setIssued((prev) => {
      const t = nowSec();
      const next = [...prev.filter((i) => i.x + GRACE > t), { ch: challenge.challenge, e: eventId.toString(), x: challenge.expiresAt }].slice(-40);
      saveIssued(next);
      return next;
    });
  }, []);

  const eventId = event?.eventId;
  const theme = event?.display.theme;
  useEffect(() => onTint(theme ? tintOf(theme) : undefined), [theme, onTint]);
  useEffect(() => {
    if (eventId !== undefined) issue(eventId, Number(ttl));
  }, [eventId, ttl, issue]);
  // Keep a live challenge on screen: rotate as soon as the current one runs out.
  useEffect(() => {
    if (current && eventId !== undefined && now >= current.expiresAt) issue(eventId, Number(ttl));
  }, [now, current, eventId, ttl, issue]);

  const choose = (v: string) => {
    setChosen(BigInt(v));
    try {
      localStorage.setItem(EVENT_KEY, v);
    } catch {
      // ignore
    }
  };

  if (events.loading) return <Skeleton className="h-72" />;
  if (events.error && !events.data) return <Note tone="bad">Could not read events: {explainError(events.error).message}</Note>;
  if (!event) {
    return (
      <Empty title="No events to check in" icon="door">
        {role === 'organizer' ? (
          <>
            Publish an event first; its door opens here.
            <div className="mt-4">
              <Link to="/create" className="btn btn-primary no-underline">
                <Icon name="plus" size={16} /> Create event
              </Link>
            </div>
          </>
        ) : (
          'No organizer has made this wallet door staff yet.'
        )}
      </Empty>
    );
  }
  const mine = addressEq(event.organizer, wallet);

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center gap-4">
        <Cover theme={event.display.theme} seed={Number(event.eventId)} className="h-16 w-16 shrink-0" rounded="rounded-xl" />
        <div className="min-w-[min(100%,14rem)] flex-1">
          <label id={`${selectId}-label`} htmlFor={selectId} className="text-xs text-[var(--t-muted)]">
            Door for
          </label>
          <div>
            <Select
              id={selectId}
              labelledBy={`${selectId}-label`}
              className="input-bare display w-auto max-w-full text-[1.6rem] sm:text-[2rem]"
              chevron={22}
              value={event.eventId.toString()}
              onChange={choose}
              options={list.map((e) => ({
                value: e.eventId.toString(),
                label: `${e.name}${e.canceled ? ' (canceled)' : ''}`,
                description: `#${e.eventId} · ${formatDateTime(e.startsAt)} · ${e.redeemed} checked in`,
              }))}
            />
          </div>
          <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-[var(--t-muted)]">
            <span className="inline-flex items-center gap-1.5">
              <Icon name="calendar" size={14} /> {formatDateTime(event.startsAt)}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Icon name="door" size={14} />
              <span>
                <LiveNumber value={event.redeemed} className="font-semibold text-[var(--t-fg)]" /> checked in · {event.active} to arrive
              </span>
            </span>
          </p>
        </div>
        {authorized.data !== undefined && (
          <span className={`chip ${authorized.data ? 'chip-ok' : 'chip-warn'}`}>
            <Icon name={authorized.data ? 'shield' : 'alert'} size={14} /> {authorized.data ? 'You can check guests in' : 'Not door staff'}
          </span>
        )}
      </header>

      {event.canceled && <Note tone="bad">This event is canceled. Tickets cannot be checked in; guests claim refunds instead.</Note>}
      {authorized.data === false && (
        <Note tone="warn">
          {mine
            ? 'Your organizer approval is not active, so nobody can check guests in for this event right now. You can still verify proofs.'
            : `You can verify proofs, but checking a guest in needs the door staff role for this event. Ask the organizer (${shortAddress(event.organizer)}) to add ${shortAddress(wallet)}.`}
        </Note>
      )}

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,23rem)_minmax(0,1fr)]">
        <ChallengeCard challenge={current} ttl={ttl} onTtl={setTtl} onRenew={() => issue(event.eventId, Number(ttl))} />
        <section aria-labelledby="read-h" className="card min-w-0 space-y-4 p-4 sm:p-5">
          <h2 id="read-h" className="text-lg font-semibold">
            Check the guest
          </h2>
          <Tabs<'proof' | 'presented'>
            label="Check-in method"
            scope="door-"
            variant="pill"
            value={mode}
            onChange={setMode}
            tabs={[
              { id: 'proof', label: 'Phone or wallet', icon: 'qr' },
              { id: 'presented', label: 'On-chain', icon: 'key' },
            ]}
          />
          {mode === 'proof' ? (
            <TabPanel id="proof" scope="door-" className="pt-1">
              <ProofCheck event={event} issued={issued} scanner={wallet} />
            </TabPanel>
          ) : (
            <TabPanel id="presented" scope="door-" className="pt-1">
              <PresentedCheck event={event} issued={issued} scanner={wallet} current={current} />
            </TabPanel>
          )}
        </section>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ challenge

function ChallengeCard({ challenge, ttl, onTtl, onRenew }: { challenge: CheckInChallenge | null; ttl: TtlId; onTtl(t: TtlId): void; onRenew(): void }) {
  const now = useNow();
  const text = challenge ? encodeChallenge(challenge) : '';
  const left = challenge ? Math.max(0, challenge.expiresAt - now) : 0;
  return (
    <section aria-labelledby="challenge-h" className="card min-w-0 p-4 sm:p-5 lg:sticky lg:top-20">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="challenge-h" className="text-lg font-semibold">
          Show this to the guest
        </h2>
        <span className="tnum font-mono text-lg font-semibold" aria-label={`Expires in ${countdown(left)}`}>
          {countdown(left)}
        </span>
      </div>
      <div className="meter mt-3" aria-hidden="true">
        <span className="transition-[width] duration-1000 ease-linear" style={{ width: `${challenge ? (left / Number(ttl)) * 100 : 0}%` }} />
      </div>
      <div className="mt-4 rounded-[var(--t-radius-sm)] bg-white p-3">
        {challenge ? <QrCode text={text} label={`Door challenge for event ${challenge.eventId}`} /> : <div className="skeleton aspect-square w-full" />}
      </div>
      <p className="mt-3 text-sm text-[var(--t-muted)]">The guest reads this with the Zylo app (a linked phone answers by itself) or signs it with the wallet that holds the ticket. A new random challenge replaces it when it runs out.</p>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <button type="button" className="btn btn-secondary btn-sm" onClick={onRenew}>
          <Icon name="refresh" size={15} /> New challenge
        </button>
        <Segmented<TtlId> label="Challenge lifetime" value={ttl} onChange={onTtl} options={TTL_CHOICES.map((c) => ({ id: c.id, label: c.label }))} />
      </div>
      <p className="mt-2 text-xs text-[var(--t-faint)]">Use 5 min when guests sign with the Agentic Wallet CLI, which asks them to review first.</p>
      {challenge && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer text-[var(--t-muted)]">Challenge as text</summary>
          <div className="mt-2">
            <CopyBlock text={text} hint="For guests who paste instead of scanning." />
          </div>
        </details>
      )}
      <p className="mt-4 flex gap-2 text-xs text-[var(--t-muted)]">
        <Icon name="shield" size={14} className="mt-0.5 shrink-0" />
        <span>An answered challenge proves the person in front of you controls the ticket’s wallet or its linked phone right now. It does not prove who they are; check ID if your event needs it.</span>
      </p>
    </section>
  );
}

// ------------------------------------------------------------------ proof (wallet or phone key)

interface Check {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
}
interface Verdict {
  ok: boolean;
  title: 'Admit' | 'Do not admit' | 'Already checked in';
  reason: string;
  checks: Check[];
  decoded: VenueProof | null;
}

const CHECK_LABEL: Record<string, string> = {
  format: 'Proof',
  chain: 'Network',
  contract: 'Contract',
  event: 'Event',
  challenge: 'Challenge',
  'not-expired': 'Not expired',
  fresh: 'Lifetime',
  signature: 'Signature',
  ticket: 'Ticket',
  'ticket-event': 'Ticket event',
  'ticket-active': 'Ticket status',
  holder: 'Holder',
  'event-live': 'Event status',
  'nonce-unused': 'Not used before',
  'contract-verify': 'Contract check',
  'key-registered': 'Phone linked',
  'key-unexpired': 'Phone link valid',
};
const CHECK_ORDER = ['format', 'chain', 'contract', 'event', 'challenge', 'not-expired', 'fresh', 'signature', 'key-registered', 'key-unexpired', 'ticket', 'ticket-event', 'ticket-active', 'holder', 'nonce-unused', 'contract-verify', 'event-live'];

/** Door-staff wording for each SDK verification check. */
function humanize(c: VerificationCheck, v: VenueProof, event: ZyloEvent, ticket: TicketInfo | null): Check {
  const p = v.proof;
  const t = `#${p.ticketId}`;
  const signer = v.kind === 'key' ? v.proof.holder : v.proof.signer;
  const say = (pass: string, fail: string) => ({ id: c.id, label: CHECK_LABEL[c.id] ?? c.id, ok: c.ok, detail: c.ok ? pass : fail });
  switch (c.id) {
    case 'chain':
      return say(network.label, `Made for chain ${p.chainId}; this door reads ${network.label}.`);
    case 'contract':
      return say('Zylo booking contract', 'Made for a different contract.');
    case 'event':
      return say(`#${event.eventId} ${event.name}`, `The proof is for event #${p.eventId}; this door checks #${event.eventId}.`);
    case 'signature':
      return v.kind === 'key'
        ? say(`Signed by the phone key ${shortAddress(v.proof.key)}`, 'The signature was not made by the phone key it names.')
        : say(`Signed by ${shortAddress(signer)}`, 'The signature was not made by the wallet it names.');
    case 'ticket':
      return say('', `Ticket ${t} does not exist.`);
    case 'ticket-event':
      return say(`Ticket ${t} is for this event`, `Ticket ${t} belongs to event #${ticket?.eventId ?? '?'}.`);
    case 'ticket-active':
      return say('Active', ticket?.status === 'Redeemed' ? `Ticket ${t} was already checked in.` : `Ticket ${t} is ${(ticket?.status ?? 'not active').toLowerCase()}.`);
    case 'holder':
      return v.kind === 'key' ? say(`Held by ${shortAddress(signer)}`, `${shortAddress(signer)} does not hold ticket ${t}.`) : say('Held by the signer', `The signer does not hold ticket ${t}.`);
    case 'event-live':
      return say('Not canceled', 'The event is canceled; guests claim refunds instead.');
    case 'nonce-unused':
      return say('This proof is new', 'This exact proof was already used.');
    case 'contract-verify':
      return say('The contract accepts the signature', 'The contract rejects the signature.');
    case 'key-registered':
      return say(`The holder linked this phone`, 'This phone key is not linked to the holder’s wallet (or the link was revoked).');
    case 'key-unexpired':
      return say('Phone link not expired', 'The phone link has expired; the guest relinks it in the Zylo app.');
    default:
      return { id: c.id, label: CHECK_LABEL[c.id] ?? c.id, ok: c.ok, detail: c.detail };
  }
}

async function verifyProof(text: string, event: ZyloEvent, issued: Issued[]): Promise<Verdict> {
  let decoded: VenueProof;
  try {
    decoded = decodeVenueProof(text);
  } catch {
    const detail = 'This is not a readable Zylo check-in proof. Ask the guest to show it again.';
    return { ok: false, title: 'Do not admit', reason: detail, checks: [{ id: 'format', label: 'Proof', ok: false, detail }], decoded: null };
  }
  const d = requireDeployment();
  const p = decoded.proof;
  const [res, ticket] = await Promise.all([
    verifyVenueProof(publicClient, decoded, { booking: d.booking, eventId: event.eventId, target: requireTarget() }),
    getTicket(publicClient, d.booking, p.ticketId).catch(() => null),
  ]);
  // The SDK times these against the latest block, which lags on a dev chain that only mines on
  // demand. The redeeming block is stamped with the current time, so judge freshness by the clock.
  const now = nowSec();
  const checks = res.checks
    .filter((c) => c.id !== 'not-expired' && c.id !== 'fresh')
    .map((c) => humanize(c, decoded, event, ticket));
  checks.push({
    id: 'not-expired',
    label: CHECK_LABEL['not-expired']!,
    ok: p.deadline >= now,
    detail: p.deadline >= now ? `Valid for ${countdown(p.deadline - now)}` : 'The proof expired. Ask the guest for a new one.',
  });
  checks.push({
    id: 'fresh',
    label: CHECK_LABEL.fresh!,
    ok: p.deadline <= now + MAX_CHECK_IN_TTL_SECONDS + 30,
    detail: p.deadline <= now + MAX_CHECK_IN_TTL_SECONDS + 30 ? 'Within the 10-minute limit' : 'The proof claims a lifetime past the 10-minute limit.',
  });
  const iss = issuedStatus(issued, p.challenge, event.eventId, now);
  checks.push({ id: 'challenge', label: 'Challenge', ok: iss.ok, detail: iss.detail });
  checks.sort((a, b) => CHECK_ORDER.indexOf(a.id) - CHECK_ORDER.indexOf(b.id));

  const failed = checks.find((c) => !c.ok);
  const redeemed = ticket?.status === 'Redeemed';
  return { ok: !failed, title: failed ? (redeemed ? 'Already checked in' : 'Do not admit') : 'Admit', reason: failed?.detail ?? '', checks, decoded };
}

function VerdictBanner({ ok, title, sub, reason }: { ok: boolean; title: string; sub: ReactNode; reason?: string }) {
  return (
    <div role="status" aria-live="assertive" className={`rise-in rounded-[var(--t-radius)] p-5 ${ok ? 'bg-[var(--t-ok-bg)]' : 'bg-[var(--t-bad-bg)]'}`}>
      <div className="flex items-center gap-4">
        <span className={`grid h-14 w-14 shrink-0 place-items-center rounded-full text-[var(--t-bg)] ${ok ? 'bg-[var(--t-ok)]' : 'bg-[var(--t-bad)]'}`}>
          <Icon name={ok ? 'check' : 'x'} size={32} />
        </span>
        <div className="min-w-0">
          <p className={`display text-[2.2rem] leading-none sm:text-[2.6rem] ${ok ? 'text-[var(--t-ok)]' : 'text-[var(--t-bad)]'}`}>{title}</p>
          <p className="mt-1.5 text-sm text-[var(--t-fg)]">{sub}</p>
        </div>
      </div>
      {reason && <p className="mt-4 font-medium text-[var(--t-fg)]">{reason}</p>}
    </div>
  );
}

function CheckList({ checks }: { checks: Check[] }) {
  return (
    <ul className="rows text-sm">
      {checks.map((c) => (
        <li key={c.id} className="grid grid-cols-[1.25rem_minmax(6rem,8rem)_minmax(0,1fr)] items-start gap-2 px-3 py-2">
          <Icon name={c.ok ? 'check' : 'x'} size={17} className={c.ok ? 'text-[var(--t-ok)]' : 'text-[var(--t-bad)]'} />
          <span className="font-medium">
            {c.label}
            <span className="sr-only">{c.ok ? ': passed' : ': failed'}</span>
          </span>
          <span className="text-[var(--t-muted)]">{c.detail}</span>
        </li>
      ))}
    </ul>
  );
}

function prefersCamera(): boolean {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches);
}

function ProofCheck({ event, issued, scanner }: { event: ZyloEvent; issued: Issued[]; scanner: Address }) {
  const [text, setText] = useState<string | null>(null);
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [checking, setChecking] = useState(false);
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (!text) return;
    let live = true;
    setChecking(true);
    verifyProof(text, event, issued)
      .then((v) => live && setVerdict(v))
      .catch((e: unknown) => live && setVerdict({ ok: false, title: 'Do not admit', reason: `Could not verify: ${explainError(e).message}`, checks: [], decoded: null }))
      .finally(() => live && setChecking(false));
    return () => {
      live = false;
    };
    // Re-verify on demand (round) or when the door switches events, not on every new challenge.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, event.eventId, round]);

  const next = () => {
    setText(null);
    setVerdict(null);
  };

  if (!text) {
    return (
      <div className="space-y-3">
        <ScanOrPaste
          label="Guest’s proof"
          prefix={[CHECKIN_PREFIX, KEYCHECKIN_PREFIX]}
          onValue={setText}
          defaultMode={prefersCamera() ? 'scan' : 'paste'}
          scanHint="Point the camera at the proof QR on the guest’s phone."
          placeholder={`${KEYCHECKIN_PREFIX}{…} or ${CHECKIN_PREFIX}{…}`}
          submitLabel="Verify"
        />
        <p className="text-sm text-[var(--t-muted)]">Both kinds work: a linked phone’s key proof, or a proof signed by the wallet that holds the ticket. Verification runs in this browser and as free contract reads; nothing is sent until you check the guest in.</p>
      </div>
    );
  }

  const v = verdict?.decoded;
  const sub = v ? (
    <>
      Ticket #{v.proof.ticketId.toString()} · {v.kind === 'key' ? 'linked phone' : 'wallet signature'} · <AddressText address={v.kind === 'key' ? v.proof.holder : v.proof.signer} link={false} />
    </>
  ) : (
    'Unreadable code'
  );
  return (
    <div className="space-y-4">
      {checking && !verdict ? (
        <p className="flex items-center gap-2 text-[var(--t-muted)]" role="status">
          <span className="live-dot is-busy text-[var(--t-accent)]" aria-hidden="true" /> Verifying…
        </p>
      ) : verdict ? (
        <>
          <VerdictBanner ok={verdict.ok} title={verdict.title} sub={sub} reason={verdict.ok ? undefined : verdict.reason} />
          {verdict.ok && verdict.decoded && <RedeemProof decoded={verdict.decoded} proofText={text} event={event} scanner={scanner} />}
          {verdict.checks.length > 0 && (
            <details className="text-sm" open={!verdict.ok}>
              <summary className="cursor-pointer text-[var(--t-muted)]">
                What was checked ({verdict.checks.filter((c) => c.ok).length}/{verdict.checks.length} passed)
              </summary>
              <div className="mt-2">
                <CheckList checks={verdict.checks} />
              </div>
            </details>
          )}
        </>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-primary" onClick={next}>
          <Icon name="scan" size={17} /> Next guest
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => setRound((r) => r + 1)} disabled={checking}>
          <Icon name="refresh" size={15} /> Check again
        </button>
      </div>
    </div>
  );
}

function RedeemProof({ decoded, proofText, event, scanner }: { decoded: VenueProof; proofText: string; event: ZyloEvent; scanner: Address }) {
  const prep = usePrepare();
  const ticketId = decoded.proof.ticketId;
  const status = useLive(() => getTicket(publicClient, requireDeployment().booking, ticketId), [ticketId]);
  const redeemed = status.data?.status === 'Redeemed';
  const { prepare } = prep;

  useEffect(() => {
    void prepare(() => prepareRedeemFromVenueProof(requireTarget(), decoded), scanner);
  }, [decoded, scanner, prepare]);

  if (redeemed) {
    return (
      <Note tone="ok" icon="check">
        <strong className="block">Checked in.</strong>
        Ticket #{ticketId.toString()} is redeemed on-chain and cannot be used again.
      </Note>
    );
  }
  const kindWord = decoded.kind === 'key' ? 'phone' : 'check-in';
  return (
    <div className="space-y-3">
      <h3 className="font-semibold">Check the guest in</h3>
      {prep.state.kind === 'checking' && <p className="text-sm text-[var(--t-muted)]">Checking the check-in with the contract…</p>}
      {prep.state.kind === 'error' && <Note tone="bad">{prep.state.message}</Note>}
      {prep.state.kind === 'ready' && (
        <ActionPanel
          call={prep.state.call}
          from={prep.state.from}
          assistantPrompt={`Use the Zylo skill to redeem this ${kindWord} proof for Zylo event #${event.eventId} from my door staff wallet ${scanner}: ${proofText} — verify it first, show me the wallet preview and wait for my yes.`}
          cliCommand={`zylo scanner redeem '${proofText}' --challenge ${decoded.proof.challenge} --from ${scanner}${zyloNetworkFlag()}`}
          watchingText="Watching the ticket: this turns green the moment it is checked in."
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ on-chain presentation

function PresentedCheck({ event, issued, scanner, current }: { event: ZyloEvent; issued: Issued[]; scanner: Address; current: CheckInChallenge | null }) {
  const [draft, setDraft] = useState('');
  const [ticketId, setTicketId] = useState<bigint | null>(null);
  const inputId = useId();
  const now = useNow();
  const ticket = useLive(() => getTicket(publicClient, requireDeployment().booking, ticketId!), [ticketId], ticketId !== null);
  const prep = usePrepare();
  const { prepare, reset } = prep;

  const t = ticket.data;
  const p = t?.presentation ?? null;
  const live = Boolean(p && p.expiresAt >= now);
  const ch = p && live ? issuedStatus(issued, p.challenge, event.eventId, now) : null;

  const problem = useMemo(() => {
    if (!t) return null;
    if (t.status === 'None') return `Ticket #${t.ticketId} does not exist.`;
    if (t.eventId !== event.eventId) return `Ticket #${t.ticketId} belongs to event #${t.eventId}.`;
    if (t.status === 'Redeemed') return `Ticket #${t.ticketId} was already checked in.`;
    if (t.status !== 'Active') return `Ticket #${t.ticketId} is ${t.status.toLowerCase()}.`;
    if (!live) return null;
    if (ch && !ch.ok) return ch.detail;
    return null;
  }, [t, event.eventId, live, ch]);
  const ready = Boolean(t && live && !problem && ch?.ok);
  const presentedChallenge = p?.challenge;
  // Remember which ticket this screen admitted, so its redemption reads as success, not "already checked in".
  const [admitted, setAdmitted] = useState<bigint | null>(null);
  useEffect(() => {
    if (ready && ticketId !== null) setAdmitted(ticketId);
  }, [ready, ticketId]);
  const justRedeemed = ticketId !== null && admitted === ticketId && t?.status === 'Redeemed';

  useEffect(() => {
    if (ready && ticketId !== null && presentedChallenge) {
      void prepare(() => prepareRedeemPresented(requireTarget(), ticketId, presentedChallenge), scanner);
    } else reset();
  }, [ready, scanner, ticketId, presentedChallenge, prepare, reset]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const v = draft.trim().replace(/^#/, '');
    if (/^\d+$/.test(v)) setTicketId(BigInt(v));
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-[var(--t-muted)]">
        For wallets that cannot sign typed data: the guest posts this screen’s challenge on-chain from their wallet (<span className="font-mono text-xs">zylo checkin present</span>), then tells you the ticket number.
        {current && (
          <>
            {' '}
            Current challenge <span className="font-mono text-[var(--t-fg)]">{current.challenge.slice(0, 12)}…</span>
          </>
        )}
      </p>
      <form className="flex flex-col gap-2 sm:flex-row sm:items-end" onSubmit={submit}>
        <div className="flex-1">
          <label htmlFor={inputId} className="field-label">
            Ticket number
          </label>
          <input id={inputId} className="input font-mono" inputMode="numeric" placeholder="e.g. 12" value={draft} onChange={(e) => setDraft(e.target.value)} autoComplete="off" />
        </div>
        <button type="submit" className="btn btn-primary" disabled={!/^#?\d+$/.test(draft.trim())}>
          Look up
        </button>
      </form>

      {justRedeemed ? (
        <Note tone="ok" icon="check">
          <strong className="block">Checked in.</strong>
          Ticket #{ticketId!.toString()} is redeemed on-chain and cannot be used again.
        </Note>
      ) : (
        ticketId !== null &&
        (ticket.loading ? (
          <Skeleton className="h-24" />
        ) : ticket.error && !t ? (
          <Note tone="bad">{explainError(ticket.error).errorName === 'UnknownTicket' ? `Ticket #${ticketId} does not exist.` : explainError(ticket.error).message}</Note>
        ) : problem ? (
          <VerdictBanner ok={false} title={t?.status === 'Redeemed' ? 'Already checked in' : 'Do not admit'} sub={`Ticket #${ticketId} · ${event.name}`} reason={problem} />
        ) : !live ? (
          <div className="rounded-[var(--t-radius)] border border-dashed border-[var(--t-rule-strong)] p-5" role="status" aria-live="polite">
            <p className="flex items-center gap-2 font-medium">
              <span className="live-dot is-busy text-[var(--t-accent)]" aria-hidden="true" /> Waiting for ticket #{ticketId.toString()} to be posted…
            </p>
            <p className="mt-1 text-sm text-[var(--t-muted)]">This updates by itself when the guest’s transaction lands. A posted challenge lasts 10 minutes.</p>
          </div>
        ) : (
          <>
            <VerdictBanner
              ok
              title="Admit"
              sub={
                <>
                  Ticket #{ticketId.toString()} · posted by <AddressText address={t!.holder ?? ''} link={false} />
                </>
              }
            />
            <p className="text-sm text-[var(--t-muted)]">
              {ch?.detail}. Posted challenge valid for <Countdown until={p!.expiresAt} />.
            </p>
            {prep.state.kind === 'error' ? (
              <Note tone="bad">{prep.state.message}</Note>
            ) : prep.state.kind === 'ready' ? (
              <ActionPanel
                call={prep.state.call}
                from={prep.state.from}
                assistantPrompt={`Use the Zylo skill to redeem posted ticket #${ticketId} for Zylo event #${event.eventId} from my door staff wallet ${scanner}, challenge ${presentedChallenge}. Show me the preview and wait for my yes.`}
                cliCommand={`zylo scanner redeem-presented ${ticketId} --challenge ${presentedChallenge} --from ${scanner}${zyloNetworkFlag()}`}
                watchingText="Watching the ticket: this card updates when it is checked in."
              />
            ) : (
              <p className="text-sm text-[var(--t-muted)]">Checking the check-in with the contract…</p>
            )}
          </>
        ))
      )}
      {ticketId !== null && (
        <button type="button" className="btn btn-secondary" onClick={() => (setTicketId(null), setDraft(''), setAdmitted(null))}>
          <Icon name="scan" size={15} /> Next guest
        </button>
      )}
    </div>
  );
}
