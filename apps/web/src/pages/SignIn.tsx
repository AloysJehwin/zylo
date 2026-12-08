import { useId, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { getAddress, isAddress, isHex, type Address, type Hex } from 'viem';
import { Icon } from '../components/Icon.tsx';
import { ScanOrPaste } from '../components/ScanOrPaste.tsx';
import { ConsoleShell, NotDeployed, PageLoading } from '../components/Shell.tsx';
import { Select } from '../components/pickers.tsx';
import { AddressText, CopyBlock, CopyInline, Note, Segmented } from '../components/ui.tsx';
import { zyloNetworkFlag } from '../lib/calls.ts';
import { deployment, network } from '../lib/config.ts';
import { readAccess } from '../lib/data.ts';
import { explainError } from '../lib/errors.ts';
import { countdown, nowSec, plural } from '../lib/format.ts';
import { useDocumentTitle, useNow } from '../lib/hooks.tsx';
import { useSession, useSignInNonce, type Session } from '../lib/session.tsx';
import {
  buildSignIn,
  MAX_SIGNIN_TTL_SECONDS,
  SIGNIN_PREFIX,
  signInTypedData,
  signInTypedDataJson,
  verifyConsoleSignIn,
  type SignedSignIn,
  type SignInCheck,
  type SignInMessage,
} from '../lib/signin.ts';
import { ensureChain, signTypedDataWith, useWallet } from '../lib/wallet.tsx';

type Method = 'agentic' | 'browser' | 'dev';

/** Only same-site paths are followed after sign-in (no open redirects). */
function safeNext(raw: string | null, fallback: string, organizer = true): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/signin')) return fallback;
  // Door staff cannot open organizer pages, so a deep link there sends them to the door instead.
  if (!organizer && !(raw === '/events' || raw.startsWith('/events?') || raw.startsWith('/door'))) return fallback;
  return raw;
}

export default function SignIn() {
  useDocumentTitle('Sign in · Zylo console');
  const { status, role, endedReason } = useSession();
  const [params] = useSearchParams();
  if (!deployment) {
    return (
      <ConsoleShell>
        <NotDeployed />
      </ConsoleShell>
    );
  }
  if (status === 'loading') return <PageLoading />;
  if (status === 'signed-in' && role !== null) return <Navigate to={role === 'scanner' ? safeNext(params.get('next'), '/door', false) : safeNext(params.get('next'), '/events')} replace />;
  return (
    <ConsoleShell>
      <div className="mx-auto max-w-[34rem]">
        <h1 className="display text-[2.2rem]">Sign in to the console</h1>
        <p className="mt-3 text-[var(--t-muted)]">Prove which wallet you are by signing a one-time code. Signing is free, sends no transaction, and your session ends within 12 hours.</p>
        {endedReason === 'expired' && (
          <Note tone="info" icon="clock" className="mt-5">
            Your last session reached its end time. Sign in again to continue.
          </Note>
        )}
        <SignInFlow next={params.get('next')} />
      </div>
    </ConsoleShell>
  );
}

interface Outcome {
  checks: SignInCheck[];
  ok: boolean;
  wallet: Address | null;
}

function SignInFlow({ next }: { next: string | null }) {
  const nonce = useSignInNonce();
  const now = useNow();
  const session = useSession();
  const navigate = useNavigate();
  const [method, setMethod] = useState<Method>('agentic');
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [busy, setBusy] = useState(false);
  const codeExpired = now > nonce.expiresAt;

  /** Verify in the browser, check the role on chain, then open the session. */
  const finish = async (input: string | SignedSignIn, how: Session['method']) => {
    setBusy(true);
    try {
      const v = await verifyConsoleSignIn(input, { chainId: network.chainId, nonce: nonce.nonce, codeExpiresAt: nonce.expiresAt, now: nowSec() });
      const checks = [...v.checks];
      let ok = v.ok;
      let organizer = false;
      if (v.signIn) {
        try {
          const access = await readAccess(v.signIn.wallet);
          organizer = access.organizer;
          const roleOk = access.organizer || access.scannerEvents.length > 0;
          checks.push({
            id: 'role',
            label: 'Console role',
            ok: roleOk,
            detail: access.organizer
              ? 'Approved organizer'
              : roleOk
                ? `Door staff for ${plural(access.scannerEvents.length, 'event')}`
                : 'Not an approved organizer, and not door staff for any event.',
          });
          ok = ok && roleOk;
        } catch (e) {
          checks.push({ id: 'role', label: 'Console role', ok: false, detail: `Could not read the role: ${explainError(e).message}` });
          ok = false;
        }
      }
      setOutcome({ checks, ok, wallet: v.signIn?.wallet ?? null });
      if (ok && v.signIn) {
        const s = session.signIn(v.signIn, how);
        navigate(organizer ? safeNext(next, '/events') : safeNext(next, '/door', false), { replace: true, state: { signedInAs: s.wallet } });
      }
    } finally {
      setBusy(false);
    }
  };

  const onPasted = (text: string) => void finish(text, 'agentic');

  const options: { id: Method; label: string }[] = [
    { id: 'agentic', label: 'Agentic Wallet' },
    { id: 'browser', label: 'Browser wallet' },
  ];
  if (network.isLocal) options.push({ id: 'dev', label: 'Dev chain' });

  return (
    <div className="mt-8 space-y-6">
      <section aria-labelledby="code-h" className="card p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="code-h" className="text-sm font-medium text-[var(--t-muted)]">
            One-time code
          </h2>
          <span className={`text-xs ${codeExpired ? 'text-[var(--t-bad)]' : 'text-[var(--t-muted)]'}`}>
            {codeExpired ? 'Expired' : <>Valid for <span className="tnum">{countdown(nonce.expiresAt - now)}</span></>}
          </span>
        </div>
        <div className="mt-2 flex items-center gap-2">
          <code className="tnum min-w-0 flex-1 font-mono text-[1.6rem] font-semibold tracking-[0.12em]">{nonce.code}</code>
          <CopyInline text={nonce.code} label="Copy one-time code" />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              nonce.renew();
              setOutcome(null);
            }}
          >
            <Icon name="refresh" size={14} /> New code
          </button>
          <span className="text-xs text-[var(--t-faint)]">Made in this browser. It is only valid here, once.</span>
        </div>
      </section>

      <div>
        <Segmented<Method> label="How to sign" options={options} value={method} onChange={(m) => (setMethod(m), setOutcome(null))} />
        <div className="mt-4">
          {method === 'agentic' && <AgenticPath code={nonce.code} onPasted={onPasted} />}
          {method === 'browser' && <BrowserPath nonce={nonce.nonce} onSigned={(p) => finish(p, 'browser')} busy={busy} />}
          {method === 'dev' && <DevPath nonce={nonce.nonce} onSigned={(p) => finish(p, 'dev')} />}
        </div>
      </div>

      {busy && (
        <p className="flex items-center gap-2 text-sm text-[var(--t-muted)]" role="status">
          <span className="live-dot is-busy text-[var(--t-accent)]" aria-hidden="true" /> Checking the signature and your role…
        </p>
      )}
      {outcome && !busy && <OutcomeCard outcome={outcome} />}

      <p className="max-w-[29rem] text-xs text-[var(--t-faint)]">
        The console never asks you to scan a code to connect a wallet. The sign-in text only carries a signature; your keys stay in your wallet. The session is stored in this browser until it ends or you sign out.
      </p>
    </div>
  );
}

function OutcomeCard({ outcome }: { outcome: Outcome }) {
  return (
    <section aria-live="polite" className={`rounded-[var(--t-radius)] p-4 ${outcome.ok ? 'bg-[var(--t-ok-bg)]' : 'bg-[var(--t-bad-bg)]'}`}>
      <p className={`font-semibold ${outcome.ok ? 'text-[var(--t-ok)]' : 'text-[var(--t-bad)]'}`}>
        {outcome.ok ? 'Signed in' : 'Not signed in'}
        {outcome.wallet && (
          <span className="font-normal text-[var(--t-fg)]">
            {' '}
            · <AddressText address={outcome.wallet} link={false} />
          </span>
        )}
      </p>
      <ul className="mt-3 space-y-1.5 text-sm">
        {outcome.checks.map((c) => (
          <li key={c.id} className="grid grid-cols-[1.1rem_7.5rem_1fr] items-start gap-2">
            <Icon name={c.ok ? 'check' : 'x'} size={16} className={c.ok ? 'mt-0.5 text-[var(--t-ok)]' : 'mt-0.5 text-[var(--t-bad)]'} />
            <span className="font-medium">
              {c.label}
              <span className="sr-only">{c.ok ? ': passed' : ': failed'}</span>
            </span>
            <span className="text-[var(--t-muted)]">{c.detail}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function AgenticPath({ code, onPasted }: { code: string; onPasted(text: string): void }) {
  const command = `zylo signin --nonce ${code}${zyloNetworkFlag()}`;
  const prompt = `Use the Zylo skill to sign in to the Zylo organizer console with my Agentic Wallet. One-time code: ${code}. Show me exactly what I am signing and wait for my yes, then give me the zylo-signin text.`;
  return (
    <div className="space-y-5">
      <ol className="space-y-5">
        <li className="space-y-2">
          <p className="text-sm">
            <span className="mr-2 font-semibold">1</span>Sign the code in your terminal, or ask your assistant.
          </p>
          <CopyBlock label="Terminal" text={command} />
          <details className="text-sm">
            <summary className="cursor-pointer text-[var(--t-muted)] hover:text-[var(--t-fg)]">Ask your assistant instead</summary>
            <div className="mt-2">
              <CopyBlock text={prompt} />
            </div>
          </details>
          <p className="max-w-[29rem] text-xs text-[var(--t-muted)]">It runs baw sign-message with your Agentic Wallet. Approve it in the Binance app if asked. It signs a message, not a transaction.</p>
        </li>
        <li className="space-y-2">
          <p className="text-sm">
            <span className="mr-2 font-semibold">2</span>Paste the <code className="font-mono">{SIGNIN_PREFIX}</code> text it prints, or hold its terminal QR up to the camera.
          </p>
          <ScanOrPaste
            label="Signed text"
            prefix={SIGNIN_PREFIX}
            onValue={onPasted}
            placeholder={`${SIGNIN_PREFIX}{"v":1,"c":…,"w":"0x…","n":"0x…","i":…,"x":…,"sig":"0x…"}`}
            scanHint="Point the camera at the QR code zylo signin printed in the terminal."
            submitLabel="Sign in"
          />
        </li>
      </ol>
      {!network.bawChainId && (
        <Note tone="info">The Agentic Wallet works on BSC mainnet. On {network.label}, sign with a browser wallet{network.isLocal ? ' or the dev chain' : ''} instead.</Note>
      )}
    </div>
  );
}

const DURATIONS = [
  { hours: 1, label: '1 hour' },
  { hours: 8, label: '8 hours' },
  { hours: 12, label: '12 hours' },
] as const;

function BrowserPath({ nonce, onSigned, busy }: { nonce: Hex; onSigned(p: SignedSignIn): void; busy: boolean }) {
  const wallet = useWallet();
  const [hours, setHours] = useState<number>(8);
  const [error, setError] = useState<string | null>(null);
  const [signing, setSigning] = useState(false);
  const selectId = useId();

  const sign = async () => {
    if (!wallet.selected || !wallet.account) return;
    setError(null);
    setSigning(true);
    try {
      await ensureChain(wallet.selected.provider);
      const message = buildSignIn({ wallet: wallet.account, nonce, ttlSeconds: Math.min(hours * 3600, MAX_SIGNIN_TTL_SECONDS) });
      const signature = await signTypedDataWith(wallet.selected.provider, wallet.account, signInTypedData(network.chainId, message));
      onSigned({ version: 1, chainId: network.chainId, ...message, signature });
    } catch (e) {
      setError(explainError(e).message.replace('Nothing was sent.', 'You are not signed in.'));
    } finally {
      setSigning(false);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-[var(--t-muted)]">For staff whose organizer or scanner wallet is a normal browser wallet (MetaMask, Binance Web3 Wallet, Rabby…).</p>
      {!wallet.account ? (
        <>
          <button type="button" className="btn btn-primary" onClick={() => wallet.connect()} disabled={wallet.connecting}>
            <Icon name="wallet" /> {wallet.connecting ? 'Connecting…' : 'Connect browser wallet'}
          </button>
          {wallet.error && <Note tone="bad">{wallet.error}</Note>}
        </>
      ) : (
        <div className="rows">
          <div className="row">
            <span className="row-icon">
              <Icon name="wallet" />
            </span>
            <span className="flex-1 text-sm">Wallet</span>
            <span className="text-sm">
              <AddressText address={wallet.account} link={false} /> <span className="text-[var(--t-muted)]">· {wallet.selected?.info.name}</span>
            </span>
          </div>
          <div className="row">
            <span className="row-icon">
              <Icon name="clock" />
            </span>
            <label id={`${selectId}-label`} htmlFor={selectId} className="flex-1 text-sm">
              Stay signed in for
            </label>
            <Select
              id={selectId}
              labelledBy={`${selectId}-label`}
              align="end"
              value={String(hours)}
              onChange={(v) => setHours(Number(v))}
              options={DURATIONS.map((d) => ({ value: String(d.hours), label: d.label }))}
            />
          </div>
        </div>
      )}
      {wallet.account && (
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="btn btn-primary" onClick={sign} disabled={signing || busy}>
            {signing ? 'Confirm in your wallet…' : 'Sign in with this wallet'}
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={wallet.disconnect}>
            Use another wallet
          </button>
        </div>
      )}
      <p className="max-w-[29rem] text-xs text-[var(--t-muted)]">Your wallet shows a “Zylo Console” sign-in message with the code above. It is not a transaction and costs nothing.</p>
      {error && <Note tone="bad">{error}</Note>}
    </div>
  );
}

/** Anvil's public test accounts from scripts/dev-chain.sh (local dev chain only). */
const DEV_ACCOUNTS = [
  { address: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', label: '#0 organizer' },
  { address: '0x976EA74026E726554dB657fA54763abd0C3a0aa9', label: '#6 door scanner' },
] as const;

function DevPath({ nonce, onSigned }: { nonce: Hex; onSigned(p: SignedSignIn): void }) {
  const [account, setAccount] = useState<string>(DEV_ACCOUNTS[0].address);
  const [message, setMessage] = useState<SignInMessage | null>(null);
  const [sig, setSig] = useState('');
  const accountId = useId();
  const sigId = useId();
  const valid = isAddress(account);

  const freeze = () => {
    setMessage(buildSignIn({ wallet: getAddress(account), nonce, ttlSeconds: MAX_SIGNIN_TTL_SECONDS }));
    setSig('');
  };
  const cleaned = sig.trim().replace(/^"|"$/g, '');
  const sigOk = isHex(cleaned) && cleaned.length === 132;

  return (
    <div className="space-y-4">
      <p className="text-sm text-[var(--t-muted)]">Anvil’s dev accounts are unlocked, so the dev chain itself can sign for them. You run the command; the console only checks the result.</p>
      <div>
        <label htmlFor={accountId} className="field-label">
          Dev account
        </label>
        <div className="flex flex-wrap gap-2">
          <input id={accountId} className="input min-w-0 flex-1 font-mono text-sm" value={account} onChange={(e) => (setAccount(e.target.value), setMessage(null))} spellCheck={false} />
          <button type="button" className="btn btn-secondary" onClick={freeze} disabled={!valid}>
            Make command
          </button>
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {DEV_ACCOUNTS.map((a) => (
            <button key={a.address} type="button" className="chip hover:text-[var(--t-fg)]" onClick={() => (setAccount(a.address), setMessage(null))}>
              {a.label}
            </button>
          ))}
        </div>
      </div>
      {message && (
        <>
          <CopyBlock label="cast" text={`cast rpc eth_signTypedData_v4 ${message.wallet} '${signInTypedDataJson(network.chainId, message)}' --rpc-url ${network.rpcUrl}`} />
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (sigOk) onSigned({ version: 1, chainId: network.chainId, ...message, signature: cleaned.toLowerCase() as Hex });
            }}
          >
            <label htmlFor={sigId} className="field-label">
              Signature it printed
            </label>
            <input id={sigId} className="input font-mono text-sm" placeholder='"0x…"' value={sig} onChange={(e) => setSig(e.target.value)} spellCheck={false} autoComplete="off" />
            <button type="submit" className="btn btn-primary" disabled={!sigOk}>
              Sign in
            </button>
          </form>
        </>
      )}
    </div>
  );
}
