/**
 * Linking a phone is signing in, and the guest never types or scans their wallet address:
 *
 * 1. The phone makes its own check-in key at once and shows the command / assistant prompt
 *    that approves it (setCheckInKey). Any wallet may send it.
 * 2. The phone watches CheckInKeySet logs for its own key from the block it made the key, and
 *    re-reads checkInKeyOf(wallet) before trusting a log.
 * 3. It shows the wallet it found ("Linked to 0x3300…4c38 · Agent ID holder ✓") and asks the
 *    guest to confirm it is theirs: someone who saw the key on screen could register it too.
 *    Cancel deletes the key from the phone.
 *
 * Typing the address remains as a small fallback ("Enter address instead"), and is the only
 * way on deployments that predate phone keys. Nothing is ever signed by the app on the wallet's
 * behalf, and the app never connects to the wallet.
 */
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import { zeroAddress, type Address } from 'viem';
import { validateCheckInKey, type CheckInKeyMatch } from '@zylo/sdk/browser';
import { linkPhoneAction, linkPhoneCommand } from '../chain/actions';
import { DEFAULT_KEY_TTL_DAYS, MAX_KEY_TTL_DAYS } from '../chain/limits';
import { isAgentIdHolder, signingNow } from '../chain/reads';
import { AddressField } from '../components/AddressField';
import { Screen } from '../components/Screen';
import { Avatar, Button, Card, Chip, CopyBlock, Icon, ListGroup, ListRow, LiveDot, Loading, Note, Segmented, Txt } from '../components/ui';
import { deployment, network, unavailableCopy } from '../config/network';
import { friendlyError } from '../lib/errors';
import { formatDateTime, parseAddressInput, relative, sameAddress, shortAddress } from '../lib/format';
import { haptic } from '../lib/haptics';
import { useNow } from '../state/chain';
import { useHandoff } from '../state/handoff';
import { useKeyRegistration } from '../state/keyRegistration';
import { useLive } from '../state/live';
import { useSession } from '../state/session';
import { color, radius, space } from '../theme/tokens';

type Days = '7' | '30' | '90';

const DAY_OPTIONS: { id: Days; label: string }[] = [
  { id: '7', label: '7 days' },
  { id: '30', label: '30 days' },
  { id: '90', label: `${MAX_KEY_TTL_DAYS} days` },
];

/** The option closest to the time a key has left. */
function nearestDays(secondsLeft: number): Days {
  const left = secondsLeft / 86_400;
  return DAY_OPTIONS.map((o) => o.id).reduce((best, id) => (Math.abs(Number(id) - left) < Math.abs(Number(best) - left) ? id : best));
}

export default function LinkScreen() {
  const session = useSession();
  const [mode, setMode] = useState<'auto' | 'manual' | null>(null);

  useEffect(() => {
    if (session.status === 'linked') haptic.success();
  }, [session.status]);

  if (!deployment) {
    return (
      <Screen title="Link your phone" back>
        <Note tone="bad" title={unavailableCopy().title}>{unavailableCopy().body}</Note>
      </Screen>
    );
  }

  if (!session.ready || (session.status === 'loading' && session.wallet)) {
    return (
      <Screen title="Link your phone" back>
        <Loading label="Checking this phone’s link on chain…" />
      </Screen>
    );
  }

  if (session.signedIn) return <Linked />;

  if (session.phoneKeysSupported === null) {
    return (
      <Screen title="Link your phone" back>
        <Loading label={`Checking Zylo on ${network.label}…`} />
      </Screen>
    );
  }

  // An address-based link already under way (typed earlier) stays in that flow until the guest switches.
  const resumeManual = session.status === 'pending' && !!session.phoneKey && !session.pendingLink;
  const manual = session.phoneKeysSupported === false || (mode ?? (resumeManual ? 'manual' : 'auto')) === 'manual';
  return manual ? <ManualLink onAuto={session.phoneKeysSupported ? () => setMode('auto') : null} /> : <FindWallet onManual={() => setMode('manual')} />;
}

function Linked() {
  const session = useSession();
  return (
    <Screen back tint="rgba(91,214,154,0.16)">
      <View style={{ alignItems: 'center', gap: space.md, paddingTop: space.xxxl }}>
        <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: color.ok, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="check" size={34} color={color.bg} />
        </View>
        <Txt variant="title" style={{ textAlign: 'center', alignSelf: 'stretch' }}>
          {session.status === 'linked' ? 'This phone is linked' : 'Wallet saved'}
        </Txt>
        <Txt variant="bodyMuted" style={{ textAlign: 'center' }}>
          {session.status === 'linked'
            ? `Signed in as ${shortAddress(session.wallet)}. The phone key works until ${formatDateTime(session.onchain?.expiresAt ?? 0)}.`
            : 'This deployment has no phone check-in keys yet, so you can browse and book, but door check-in happens from your wallet.'}
        </Txt>
      </View>
      <View style={{ gap: space.sm, marginTop: space.xxl }}>
        <Button title="Discover events" size="lg" full onPress={() => router.replace('/')} />
        <Button title="My tickets" size="lg" variant="secondary" full onPress={() => router.replace('/tickets')} />
      </View>
    </Screen>
  );
}

function Steps({ steps }: { steps: string[] }) {
  return (
    <Card style={{ gap: space.md }}>
      {steps.map((text, i) => (
        <View key={text} style={{ flexDirection: 'row', gap: space.md }}>
          <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: color.surfaceStrong, alignItems: 'center', justifyContent: 'center' }}>
            <Txt variant="label" style={{ color: color.text }}>
              {i + 1}
            </Txt>
          </View>
          <Txt variant="small" style={{ flex: 1, color: color.text }}>
            {text}
          </Txt>
        </View>
      ))}
    </Card>
  );
}

function SmallLink({ label, onPress }: { label: string; onPress(): void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} hitSlop={8} style={{ alignSelf: 'center', paddingVertical: space.xs }}>
      <Txt variant="small" style={{ color: color.text, textDecorationLine: 'underline' }}>
        {label}
      </Txt>
    </Pressable>
  );
}

function NoServers() {
  return (
    <View style={{ padding: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: color.hairline, borderStyle: 'dashed' }}>
      <Txt variant="small">
        Zylo has no accounts and no servers. Your phone reads the public chain directly; every booking, return and approval happens in your own wallet, after your yes.
      </Txt>
    </View>
  );
}

// ------------------------------------------------------------------ the usual way: no address to enter

function FindWallet({ onManual }: { onManual(): void }) {
  const session = useSession();
  const handoff = useHandoff();
  const now = useNow();
  const pending = session.pendingLink;
  const [days, setDays] = useState<Days>(String(DEFAULT_KEY_TTL_DAYS) as Days);
  const [err, setErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [confirming, setConfirming] = useState<Address | null>(null);
  const making = useRef(false);
  const attempts = useRef(0);
  const watch = useKeyRegistration(pending);
  const found = watch.matches;

  const create = async (d: Days) => {
    if (making.current) return;
    making.current = true;
    setErr(null);
    setCreating(true);
    try {
      await session.startPendingLink(Number(d));
    } catch (e) {
      setErr(friendlyError(e));
    } finally {
      making.current = false;
      setCreating(false);
    }
  };

  // Make the key as soon as the screen opens, and again whenever the screen is left without one
  // (a key that never reached the screen, or one close to its expiry, which is replaced). A few
  // tries at most, then the guest gets the error and a button.
  const stale = !!pending && pending.expiresAt <= Math.floor(Date.now() / 1000) + 600;
  useEffect(() => {
    if (stale) {
      void session.cancelPendingLink();
      return;
    }
    if (pending) {
      attempts.current = 0;
      return;
    }
    if (creating || err) return;
    if (attempts.current >= 3) {
      setErr('This phone couldn’t set up its key. Check the connection and try again.');
      return;
    }
    attempts.current += 1;
    void create(days);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, stale, creating, err]);

  // Found: the approval sheet (if open) gives way to the confirm step on this screen.
  const anyFound = found.length > 0;
  useEffect(() => {
    if (!anyFound) return;
    handoff.close();
    haptic.success();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anyFound]);

  const pickDays = (d: Days) => {
    setDays(d);
    if (pending) session.setPendingExpiry(Number(d)).catch((e: unknown) => setErr(friendlyError(e)));
  };

  const askAssistant = async () => {
    if (!pending) return;
    setErr(null);
    try {
      // Any wallet may send it; check the key and the expiry against chain time (refreshing the expiry if needed).
      const valid = (p: { key: Address; expiresAt: number }, nowSeconds: number) =>
        validateCheckInKey({ wallet: zeroAddress, key: p.key, expiresAt: p.expiresAt, nowSeconds }).length === 0;
      let p: { key: Address; expiresAt: number } = pending;
      if (!valid(p, (await signingNow()).now)) p = await session.setPendingExpiry(Number(nearestDays(pending.expiresAt - now)));
      handoff.open(linkPhoneAction(null, p.key, p.expiresAt));
    } catch (e) {
      setErr(friendlyError(e));
    }
  };

  const confirm = async (m: CheckInKeyMatch) => {
    setErr(null);
    setConfirming(m.wallet);
    try {
      await session.confirmPendingLink(m.wallet, m.status.expiresAt ?? m.expiresAt);
    } catch (e) {
      setErr(friendlyError(e));
    } finally {
      setConfirming(null);
    }
  };

  const notMine = async () => {
    setErr(null);
    setCancelled(true);
    await session.cancelPendingLink().catch((e: unknown) => setErr(friendlyError(e)));
  };

  if (anyFound && pending) {
    return (
      <Screen title="Is this your wallet?" subtitle="A wallet approved this phone’s key on chain." back>
        <View style={{ gap: space.lg }}>
          {found.length > 1 && (
            <Note tone="warn" title={`${found.length} wallets approved this key`}>
              Someone may have copied it from your screen. Pick your own wallet, or cancel to delete this key and make a new one.
            </Note>
          )}
          {found.map((m) => (
            <Candidate key={m.wallet} match={m} single={found.length === 1} busy={confirming === m.wallet} disabled={!!confirming} onConfirm={() => void confirm(m)} />
          ))}
          {session.wallet && !found.some((m) => sameAddress(m.wallet, session.wallet)) && (
            <Note tone="info">{`This phone was set up for ${shortAddress(session.wallet)}. Confirming switches the app to the wallet above.`}</Note>
          )}
          {err && <Note tone="bad">{err}</Note>}
          <Button title={found.length === 1 ? 'Cancel: not my wallet' : 'Cancel: none of these'} variant="secondary" size="lg" full disabled={!!confirming} onPress={() => void notMine()} />
          <Txt variant="small" style={{ textAlign: 'center' }}>
            Cancel deletes this key from the phone, so it can’t check in anyone’s tickets. Nothing changes in any wallet.
          </Txt>
        </View>
      </Screen>
    );
  }

  return (
    <Screen title="Link your phone" subtitle="Your wallet is your account. No email, no password, no address to type." back>
      <View style={{ gap: space.lg }}>
        <Steps
          steps={[
            'This phone made its own check-in key. The private part never leaves the phone.',
            'Approve the key from your Binance Agentic Wallet: ask your assistant, or run the command below.',
            'The phone finds your wallet on chain by itself and asks you to confirm it.',
          ]}
        />

        {cancelled && <Note tone="info">The old key is deleted from this phone. Approve this new one from your own wallet.</Note>}
        {session.status === 'expired' && session.wallet && (
          <Note tone="warn" title="Your phone key expired">{`Approve this new key from ${shortAddress(session.wallet)} to keep checking in.`}</Note>
        )}
        {session.status === 'replaced' && session.wallet && (
          <Note tone="warn" title="Another phone is linked">{`${shortAddress(session.wallet)} approved a different phone. Approving this key replaces it.`}</Note>
        )}

        {!pending ? (
          creating || !err ? (
            <Loading label="Making this phone’s key…" />
          ) : (
            <>
              <Note tone="bad">{err}</Note>
              <Button
                title="Try again"
                icon="refresh-cw"
                size="lg"
                full
                onPress={() => {
                  attempts.current = 0;
                  void create(days);
                }}
              />
            </>
          )
        ) : (
          <>
            <Card style={{ gap: space.md }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }} accessibilityLiveRegion="polite">
                <LiveDot tint={color.warn} />
                <Txt variant="body" style={{ flex: 1 }}>
                  Waiting for your wallet to approve this phone…
                </Txt>
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                <Chip label={`Phone key ${shortAddress(pending.key, 6)}`} />
                <Chip label={`Expires ${relative(pending.expiresAt, now)}`} />
              </View>
              {!!watch.error && <Txt variant="small">{`Can’t reach ${network.label} right now. Still watching…`}</Txt>}
            </Card>

            <View style={{ gap: space.sm }}>
              <Txt variant="label">Keep this phone linked for</Txt>
              <Segmented<Days> options={DAY_OPTIONS} value={nearestDays(pending.expiresAt - now)} onChange={pickDays} />
            </View>

            <CopyBlock label="On your computer (prepares, previews, asks you to confirm)" text={linkPhoneCommand(pending.key, pending.expiresAt)} />
            {err && <Note tone="bad">{err}</Note>}
            <Button title={network.isLocal ? 'Approve from the dev chain' : 'Ask your assistant'} icon="message-circle" size="lg" full onPress={() => void askAssistant()} />
            <Txt variant="small" style={{ textAlign: 'center' }}>
              The key can only sign door check-ins for your tickets. It can’t book, pay, return or transfer anything. You can unlink it any time from Profile.
            </Txt>
          </>
        )}

        <SmallLink label="Enter address instead" onPress={onManual} />
        <NoServers />
      </View>
    </Screen>
  );
}

function Candidate({ match, single, busy, disabled, onConfirm }: { match: CheckInKeyMatch; single: boolean; busy: boolean; disabled: boolean; onConfirm(): void }) {
  const agent = useLive(`agent:${match.wallet}`, () => isAgentIdHolder(match.wallet), { minIntervalMs: 5_000 });
  const agentText = agent.data === undefined ? (agent.error ? 'Agent ID unknown' : 'checking Agent ID…') : agent.data ? 'Agent ID holder ✓' : 'no Agent ID';
  return (
    <Card style={{ gap: space.md }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
        <Avatar address={match.wallet} size={40} />
        <Txt variant="body" style={{ flex: 1, color: color.text }} accessibilityLiveRegion="polite">
          {`Linked to ${shortAddress(match.wallet)} · ${agentText}${single ? ' — is this your wallet?' : ''}`}
        </Txt>
      </View>
      <Txt selectable variant="mono" style={{ color: color.textMuted }}>
        {match.wallet}
      </Txt>
      {agent.data === false && <Txt variant="small">You can link and browse, but booking needs a wallet that holds an Agent ID.</Txt>}
      {single && (
        <Txt variant="small">
          Check the whole address against your Agentic Wallet. Only continue if it’s yours: anyone who saw the key on your screen could approve it from their own wallet.
        </Txt>
      )}
      <Button title={single ? 'Yes, that’s my wallet' : 'This one is mine'} icon="check" size={single ? 'lg' : 'md'} full loading={busy} disabled={disabled} onPress={onConfirm} />
    </Card>
  );
}

// ------------------------------------------------------------------ fallback: enter the address

function ManualLink({ onAuto }: { onAuto: (() => void) | null }) {
  const session = useSession();
  const handoff = useHandoff();
  const now = useNow();
  const [input, setInput] = useState(session.wallet ?? '');
  const [days, setDays] = useState<Days>(String(DEFAULT_KEY_TTL_DAYS) as Days);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const wallet = parseAddressInput(input);
  const agent = useLive(deployment && wallet ? `agent:${wallet}` : null, () => isAgentIdHolder(wallet!), { minIntervalMs: 5_000 });

  useEffect(() => {
    if (!input && session.wallet) setInput(session.wallet);
  }, [session.wallet, input]);

  const approve = async () => {
    if (!wallet) return;
    setErr(null);
    setBusy(true);
    try {
      const sameWallet = sameAddress(session.wallet, wallet);
      const reuse = sameWallet && session.phoneKey && session.requestedExpiry && session.requestedExpiry > Math.floor(Date.now() / 1000) + 600;
      const { key, expiresAt } = reuse ? { key: session.phoneKey!, expiresAt: session.requestedExpiry! } : await session.startLink(wallet, Number(days));
      const problems = validateCheckInKey({ wallet, key, expiresAt, nowSeconds: (await signingNow()).now });
      if (problems.length) throw new Error(problems.join('; '));
      handoff.open(linkPhoneAction(wallet, key, expiresAt), {
        onDone: () => session.refresh(),
        doneAction: { label: 'Start exploring', onPress: () => router.replace('/') },
      });
    } catch (e) {
      setErr(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  const pending = session.status === 'pending' && session.phoneKey && sameAddress(session.wallet, wallet);
  const unsupported = session.phoneKeysSupported === false;

  return (
    <Screen title="Link your phone" subtitle="Your wallet is your account. No email, no password." back>
      <View style={{ gap: space.lg }}>
        <Steps
          steps={[
            'Enter or scan the address of your Binance Agentic Wallet. Zylo never asks for keys or recovery phrases.',
            'This phone creates its own check-in key. The private part never leaves the phone.',
            'Approve the key from your wallet (your assistant, the Zylo CLI or baw). The app notices on its own.',
          ]}
        />

        <AddressField label="Wallet address" value={input} onChange={setInput} scanTitle="Scan your wallet address" />

        {wallet && (
          <ListGroup>
            <ListRow
              icon="shield"
              label="Agent ID"
              value={agent.data === undefined ? (agent.error ? 'Couldn’t check' : 'Checking…') : agent.data ? 'Verified' : 'Not found'}
              tone={agent.data ? 'ok' : agent.data === false ? 'warn' : undefined}
              detail={agent.data === false ? 'You can link and browse, but booking needs a wallet that holds an Agent ID.' : null}
            />
            {session.status === 'replaced' && sameAddress(session.wallet, wallet) && (
              <ListRow icon="alert-triangle" label="Linked device" value="Another phone" tone="warn" detail="Approving this phone replaces the other phone’s key." />
            )}
            {session.status === 'expired' && sameAddress(session.wallet, wallet) && <ListRow icon="clock" label="Phone key" value="Expired" tone="warn" detail="Approve it again to keep checking in." />}
          </ListGroup>
        )}

        {unsupported ? (
          <>
            <Note tone="warn" title="Phone check-in isn’t available here yet">
              {`The Zylo contracts on ${network.label} predate phone keys. You can still browse, book and manage tickets with this wallet; check-in at the door happens from the wallet itself.`}
            </Note>
            <Button
              title="Continue with this wallet"
              size="lg"
              full
              disabled={!wallet}
              onPress={() => {
                if (wallet) void session.continueWalletOnly(wallet).then(() => router.replace('/'));
              }}
            />
          </>
        ) : (
          <>
            <View style={{ gap: space.sm }}>
              <Txt variant="label">Keep this phone linked for</Txt>
              <Segmented<Days> options={DAY_OPTIONS} value={days} onChange={setDays} />
              <Txt variant="small">You can unlink it any time from Profile. After it expires, approve the phone again.</Txt>
            </View>

            {pending && (
              <Card style={{ gap: space.md }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
                  <LiveDot tint={color.warn} />
                  <Txt variant="body" style={{ flex: 1 }}>
                    Waiting for your wallet to approve this phone…
                  </Txt>
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  <Chip label={`Phone key ${shortAddress(session.phoneKey, 6)}`} />
                  {session.requestedExpiry && <Chip label={`Expires ${relative(session.requestedExpiry, now)}`} />}
                </View>
              </Card>
            )}

            {err && <Note tone="bad">{err}</Note>}
            <Button title={pending ? 'Show approval steps again' : 'Create phone key and approve'} icon="smartphone" size="lg" full loading={busy} disabled={!wallet || busy} onPress={() => void approve()} />
            <Txt variant="small" style={{ textAlign: 'center' }}>
              The key can only sign door check-ins for your tickets. It can’t book, pay, return or transfer anything.
            </Txt>
          </>
        )}

        {session.wallet && !sameAddress(session.wallet, wallet) && wallet && (
          <Note tone="info">{`This phone was set up for ${shortAddress(session.wallet)}. Linking ${shortAddress(wallet)} switches the app to the new wallet.`}</Note>
        )}

        {onAuto && <SmallLink label="Find my wallet automatically instead" onPress={onAuto} />}
        <NoServers />
      </View>
    </Screen>
  );
}
