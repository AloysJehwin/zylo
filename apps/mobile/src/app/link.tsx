/**
 * Linking a phone is signing in. The guest enters (or scans) their wallet address, the phone
 * creates its own check-in key, and the wallet approves it on chain with setCheckInKey. When
 * checkInKeyOf(wallet) shows this phone's key, the phone is linked. Nothing is ever signed by
 * the app on the wallet's behalf.
 */
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import type { Address } from 'viem';
import { validateCheckInKey } from '@zylo/sdk/browser';
import { linkPhoneAction } from '../chain/actions';
import { DEFAULT_KEY_TTL_DAYS, MAX_KEY_TTL_DAYS } from '../chain/limits';
import { isAgentIdHolder, signingNow } from '../chain/reads';
import { AddressField } from '../components/AddressField';
import { Screen } from '../components/Screen';
import { Button, Card, Chip, Icon, ListGroup, ListRow, LiveDot, Loading, Note, Segmented, Txt } from '../components/ui';
import { deployment, network, unavailableCopy } from '../config/network';
import { formatDateTime, parseAddressInput, relative, sameAddress, shortAddress } from '../lib/format';
import { haptic } from '../lib/haptics';
import { useNow } from '../state/chain';
import { useHandoff } from '../state/handoff';
import { useLive } from '../state/live';
import { useSession } from '../state/session';
import { color, radius, space } from '../theme/tokens';
import { friendlyError } from '../lib/errors';

type Days = '7' | '30' | '90';

export default function LinkScreen() {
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

  // Close by itself once the chain shows this phone's key.
  const linkedNow = session.status === 'linked' && sameAddress(session.wallet, wallet);
  useEffect(() => {
    if (linkedNow) haptic.success();
  }, [linkedNow]);

  const startHandoff = (w: Address, key: Address, expiresAt: number) =>
    handoff.open(linkPhoneAction(w, key, expiresAt), {
      onDone: () => session.refresh(),
      doneAction: { label: 'Start exploring', onPress: () => router.replace('/') },
    });

  const approve = async () => {
    if (!wallet) return;
    setErr(null);
    setBusy(true);
    try {
      const sameWallet = sameAddress(session.wallet, wallet);
      const reuse = sameWallet && session.phoneKey && session.requestedExpiry && session.requestedExpiry > Math.floor(Date.now() / 1000) + 600;
      const { key, expiresAt } = reuse
        ? { key: session.phoneKey!, expiresAt: session.requestedExpiry! }
        : await session.startLink(wallet, Number(days));
      const problems = validateCheckInKey({ wallet, key, expiresAt, nowSeconds: (await signingNow()).now });
      if (problems.length) throw new Error(problems.join('; '));
      startHandoff(wallet, key, expiresAt);
    } catch (e) {
      setErr(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  if (!deployment) {
    return (
      <Screen title="Link your phone" back>
        <Note tone="bad" title={unavailableCopy().title}>{unavailableCopy().body}</Note>
      </Screen>
    );
  }

  if (session.status === 'loading' && session.wallet) {
    return (
      <Screen title="Link your phone" back>
        <Loading label="Checking this phone’s link on chain…" />
      </Screen>
    );
  }

  if (linkedNow || (session.status === 'wallet-only' && sameAddress(session.wallet, wallet))) {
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

  const pending = session.status === 'pending' && session.phoneKey && sameAddress(session.wallet, wallet);
  const unsupported = session.phoneKeysSupported === false;

  return (
    <Screen title="Link your phone" subtitle="Your wallet is your account. No email, no password." back>
      <View style={{ gap: space.lg }}>
        <Card style={{ gap: space.md }}>
          {[
            { icon: 'credit-card' as const, text: 'Enter or scan the address of your Binance Agentic Wallet. Zylo never asks for keys or recovery phrases.' },
            { icon: 'smartphone' as const, text: 'This phone creates its own check-in key. The private part never leaves the phone.' },
            { icon: 'check-circle' as const, text: 'Approve the key from your wallet (your assistant, the Zylo CLI or baw). The app notices on its own.' },
          ].map((s, i) => (
            <View key={s.text} style={{ flexDirection: 'row', gap: space.md }}>
              <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: color.surfaceStrong, alignItems: 'center', justifyContent: 'center' }}>
                <Txt variant="label" style={{ color: color.text }}>
                  {i + 1}
                </Txt>
              </View>
              <Txt variant="small" style={{ flex: 1, color: color.text }}>
                {s.text}
              </Txt>
            </View>
          ))}
        </Card>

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
              <Segmented<Days>
                options={[
                  { id: '7', label: '7 days' },
                  { id: '30', label: '30 days' },
                  { id: '90', label: `${MAX_KEY_TTL_DAYS} days` },
                ]}
                value={days}
                onChange={setDays}
              />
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

        <View style={{ padding: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: color.hairline, borderStyle: 'dashed' }}>
          <Txt variant="small">
            Zylo has no accounts and no servers. Your phone reads the public chain directly; every booking, return and approval happens in your own wallet, after your yes.
          </Txt>
        </View>
      </View>
    </Screen>
  );
}
