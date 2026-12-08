import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, Navigate, NavLink, useLocation } from 'react-router';
import { deployment, network } from '../lib/config.ts';
import { formatDateTime, plural } from '../lib/format.ts';
import { useAppearance, useChainTick, useNow } from '../lib/hooks.tsx';
import { useSession, type Role } from '../lib/session.tsx';
import { THEMES } from '../lib/themes.ts';
import { Icon, type IconName } from './Icon.tsx';
import { AddressText, Avatar, CopyInline, humanLeft, Skeleton } from './ui.tsx';

export function ZyloMark({ className = '', title }: { className?: string; title?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} role={title ? 'img' : undefined} aria-hidden={title ? undefined : true} aria-label={title}>
      <path fill="currentColor" d="M8 10h48a4 4 0 0 1 4 4v12a6 6 0 0 0 0 12v12a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4V38a6 6 0 0 0 0-12V14a4 4 0 0 1 4-4Z" />
      <path fill="none" stroke="var(--t-bg)" strokeWidth="3" strokeLinecap="round" strokeDasharray="0.1 6" d="M44 16v32" />
      <path fill="none" stroke="var(--t-bg)" strokeWidth="5" strokeLinejoin="round" strokeLinecap="round" d="M15 22h17L15 42h17" />
    </svg>
  );
}

const WIDTH = { narrow: 'max-w-[44rem]', wide: 'max-w-[60rem]', full: 'max-w-6xl' } as const;

/**
 * Every console page: a minimal centered nav and one centered column. On an event page `tint` is
 * the event theme colour and lights a soft top glow; other pages keep a plain surface and use the
 * console violet only for focus rings and accents.
 */
export function ConsoleShell({ children, tint, width = 'narrow' }: { children: ReactNode; tint?: string; width?: keyof typeof WIDTH }) {
  return (
    <div className={`${tint ? 'page-glow' : 'bg-[var(--t-bg)]'} tinted flex min-h-dvh flex-col`} style={{ '--tint': tint ?? THEMES[0].tint } as CSSProperties}>
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-full focus:bg-[var(--t-primary-bg)] focus:px-4 focus:py-2 focus:text-[var(--t-primary-fg)]">
        Skip to content
      </a>
      <TopNav />
      <main id="main" className="flex-1">
        <div className={`mx-auto w-full ${WIDTH[width]} px-4 pb-20 pt-6 sm:px-6 sm:pt-10`}>{children}</div>
      </main>
      <Footer />
    </div>
  );
}

function NavItem({ to, icon, label }: { to: string; icon: IconName; label: string }) {
  return (
    <NavLink
      to={to}
      className={({ isActive }) =>
        `inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium no-underline transition-colors ${
          isActive ? 'text-[var(--t-fg)]' : 'text-[var(--t-muted)] hover:text-[var(--t-fg)]'
        }`
      }
    >
      <Icon name={icon} size={16} />
      <span className="max-[420px]:sr-only">{label}</span>
    </NavLink>
  );
}

function TopNav() {
  const { status, role } = useSession();
  const signedIn = status === 'signed-in';
  return (
    <header className="sticky top-0 z-20 border-b border-transparent backdrop-blur-md [background:color-mix(in_oklab,var(--t-bg)_72%,transparent)]">
      <div className="mx-auto grid h-14 max-w-6xl grid-cols-[1fr_auto_1fr] items-center gap-2 px-4 sm:px-6">
        <Link to={signedIn ? '/events' : '/'} className="flex items-center gap-2 justify-self-start no-underline" aria-label="Zylo console home">
          <ZyloMark className="h-6 w-6 text-[var(--t-fg)]" />
          <span className="text-[0.95rem] font-semibold tracking-tight max-sm:sr-only">Zylo</span>
        </Link>
        <nav aria-label="Console" className="flex items-center gap-0.5">
          {signedIn && (
            <>
              <NavItem to="/events" icon="calendar" label="Events" />
              <NavItem to="/door" icon="scan" label="Door" />
            </>
          )}
        </nav>
        <div className="flex items-center gap-2 justify-self-end">
          {signedIn ? (
            <>
              {role === 'organizer' && (
                <Link to="/create" className="btn btn-secondary btn-sm no-underline">
                  <Icon name="plus" size={15} />
                  <span className="max-sm:sr-only">Create event</span>
                </Link>
              )}
              <AccountMenu />
            </>
          ) : status === 'signed-out' ? (
            <Link to="/signin" className="btn btn-primary btn-sm no-underline">
              Sign in
            </Link>
          ) : null}
        </div>
      </div>
    </header>
  );
}

const ROLE_LINE: Record<Role, string> = {
  organizer: 'Approved organizer',
  scanner: 'Door staff',
  none: 'No console role',
};

function AccountMenu() {
  const { session, role, access, signOut } = useSession();
  const [open, setOpen] = useState(false);
  const [appearance, setAppearance] = useAppearance();
  const now = useNow();
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!session) return null;
  const scanCount = access?.scannerEvents.length ?? 0;
  return (
    <div ref={box} className="relative">
      <button type="button" className="grid h-9 w-9 place-items-center rounded-full hover:bg-[var(--t-surface-2)]" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} aria-label="Account">
        <Avatar address={session.wallet} size={28} />
      </button>
      {open && (
        <div className="menu" role="menu">
          <div className="flex items-center gap-3 px-3 py-2.5">
            <Avatar address={session.wallet} size={36} />
            <div className="min-w-0">
              <p className="flex items-center gap-1 text-sm font-medium">
                <AddressText address={session.wallet} chars={5} link={false} />
                <CopyInline text={session.wallet} label="Copy wallet address" />
              </p>
              <p className="text-xs text-[var(--t-muted)]">
                {role ? ROLE_LINE[role] : 'Checking role…'}
                {role && scanCount > 0 && ` · door for ${plural(scanCount, 'event')}`}
              </p>
            </div>
          </div>
          <div className="mx-1 my-1 h-px bg-[var(--t-rule)]" />
          <p className="px-3 py-1.5 text-xs text-[var(--t-muted)]">
            Signed in with {session.method === 'browser' ? 'a browser wallet' : session.method === 'dev' ? 'a dev-chain account' : 'the Agentic Wallet'} · ends in{' '}
            <span className="tnum text-[var(--t-fg)]">{humanLeft(session.expiresAt - now)}</span>
            <span className="sr-only"> ({formatDateTime(session.expiresAt)})</span>
          </p>
          <div className="flex items-center justify-between gap-2 px-3 py-1.5 text-sm">
            <span className="text-[var(--t-muted)]">Appearance</span>
            <div className="seg" role="group" aria-label="Appearance">
              <button type="button" aria-pressed={appearance === 'dark'} onClick={() => setAppearance('dark')} className="inline-flex items-center gap-1">
                <Icon name="moon" size={13} /> Dark
              </button>
              <button type="button" aria-pressed={appearance === 'light'} onClick={() => setAppearance('light')} className="inline-flex items-center gap-1">
                <Icon name="sun" size={13} /> Light
              </button>
            </div>
          </div>
          <div className="mx-1 my-1 h-px bg-[var(--t-rule)]" />
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center gap-2 rounded-[10px] px-3 py-2 text-left text-sm hover:bg-[var(--t-surface-2)]"
            onClick={() => {
              setOpen(false);
              signOut();
            }}
          >
            <Icon name="logout" size={16} /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}

function Footer() {
  const { block, online } = useChainTick();
  return (
    <footer className="mt-auto">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-6 text-xs text-[var(--t-faint)] sm:px-6">
        <span className="inline-flex items-center gap-2">
          <span className={`live-dot ${online ? 'text-[var(--t-ok)]' : 'text-[var(--t-bad)]'}`} aria-hidden="true" />
          {network.label}
          {deployment && online && block !== null && <span className="tnum">· block {block.toString()}</span>}
          {!online && ' · RPC unreachable'}
        </span>
        <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
          {deployment && (
            <span>
              Booking contract <AddressText address={deployment.booking} />
            </span>
          )}
          <span>The console never signs for you.</span>
        </span>
      </div>
    </footer>
  );
}

export function NotDeployed() {
  return (
    <div className="card p-6">
      <h2 className="text-lg font-semibold">Zylo is not deployed on {network.label} yet</h2>
      <p className="mt-2 text-sm text-[var(--t-muted)]">
        This build reads chain {network.chainId} ({network.rpcUrl}) but has no deployment file for it. Start the local dev chain (<code className="font-mono">scripts/dev-chain.sh</code>) or build with{' '}
        <code className="font-mono">VITE_ZYLO_NETWORK</code> set to a network that has one.
      </p>
    </div>
  );
}

export function PageLoading() {
  return (
    <div className="mx-auto max-w-[44rem] space-y-4 px-4 pt-16" role="status" aria-label="Loading">
      <Skeleton className="h-9 w-48" />
      <Skeleton className="h-28" />
      <Skeleton className="h-28" />
    </div>
  );
}

/**
 * Gate for console pages. Signed-out visitors go to sign-in (and come back afterwards).
 * `need` narrows a page to organizers; door pages accept organizers and door staff.
 */
export function RequireSession({ children, need = 'any' }: { children: ReactNode; need?: 'any' | 'organizer' }) {
  const { status, role, accessError } = useSession();
  const location = useLocation();
  if (!deployment) return <NotDeployed />;
  if (status === 'loading') return <PageLoading />;
  if (status === 'signed-out') return <Navigate to={`/signin?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  if (role === null) {
    return accessError ? (
      <div className="card p-6 text-sm text-[var(--t-muted)]">Could not read this wallet’s role from the chain. Check the network connection; the page retries on the next block.</div>
    ) : (
      <PageLoading />
    );
  }
  if (role === 'none') {
    return (
      <div className="card p-6">
        <h2 className="text-lg font-semibold">This wallet has no console role right now</h2>
        <p className="mt-2 text-sm text-[var(--t-muted)]">
          It is not an approved organizer, and no organizer has made it door staff for an event. If that changed recently, it updates by itself; otherwise sign out and sign in with another wallet.
        </p>
      </div>
    );
  }
  if (need === 'organizer' && role !== 'organizer') {
    return (
      <div className="card p-6">
        <h2 className="text-lg font-semibold">Organizers only</h2>
        <p className="mt-2 text-sm text-[var(--t-muted)]">
          You are signed in as door staff. Creating and managing events needs a wallet approved as an organizer in the OperatorRegistry.{' '}
          <Link to="/door">Go to the door</Link>.
        </p>
      </div>
    );
  }
  return <>{children}</>;
}
