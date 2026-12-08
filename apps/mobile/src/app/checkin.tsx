/**
 * Door check-in from the phone. The staff scanner shows a `zylo-challenge:` QR; the phone signs
 * EIP-712 KeyCheckIn(ticketId, challenge, deadline) with its linked check-in key (no wallet, no
 * network needed) and shows the `zylo-keycheckin:` proof as a big QR. The scanner verifies it
 * and redeems the ticket on chain. Valid ~10 minutes, one use.
 */
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, useWindowDimensions, View } from 'react-native';
import type { Hex } from 'viem';
import { presentAction } from '../chain/actions';
import { readChallenge, signKeyCheckIn, type KeyCheckInProof } from '../chain/phoneKey';
import { signingNow } from '../chain/reads';
import { Countdown } from '../components/Countdown';
import { QrCode } from '../components/QrCode';
import { ScanModal } from '../components/ScanModal';
import { Screen } from '../components/Screen';
import { Button, Card, Chip, CopyBlock, EmptyState, Icon, Loading, Note, SectionTitle, Txt } from '../components/ui';
import { formatDay, formatTime, parseId, shortAddress } from '../lib/format';
import { haptic } from '../lib/haptics';
import { useNow } from '../state/chain';
import { useHandoff } from '../state/handoff';
import { eventMap, useEvents, useTickets } from '../state/queries';
import { useSession } from '../state/session';
import { color, radius, space } from '../theme/tokens';

export default function CheckInScreen() {
  const params = useLocalSearchParams<{ ticket?: string }>();
  const session = useSession();
  const handoff = useHandoff();
  const now = useNow();
  const { width } = useWindowDimensions();
  const wallet = session.wallet;
  const tickets = useTickets(wallet);
  const events = useEvents();
  const byId = eventMap(events.data);
  const [picked, setPicked] = useState<bigint | null>(parseId(params.ticket));
  const [scanning, setScanning] = useState(false);
  const [proof, setProof] = useState<{ proof: KeyCheckInProof; text: string } | null>(null);
  const [challenge, setChallenge] = useState<Hex | null>(null);
  const [clock, setClock] = useState<'chain' | 'device'>('device');

  const usable = useMemo(
    () =>
      (tickets.data ?? [])
        .filter((t) => t.status === 'Active' && !t.canClaimRefund && !byId.get(String(t.eventId))?.canceled)
        .sort((a, b) => a.startsAt - b.startsAt),
    [tickets.data, byId],
  );
  const ticket = usable.find((t) => t.ticketId === picked) ?? usable[0];
  const redeemedNow = proof ? tickets.data?.find((t) => t.ticketId === proof.proof.ticketId)?.status === 'Redeemed' : false;

  useEffect(() => {
    if (redeemedNow) haptic.success();
  }, [redeemedNow]);

  const linked = session.status === 'linked';

  const onScan = async (text: string): Promise<string | null> => {
    if (!ticket || !wallet) return 'Pick a ticket first.';
    try {
      const t = await signingNow();
      const ch = readChallenge(text, ticket.eventId, t.now);
      const signed = await signKeyCheckIn({ wallet, eventId: ticket.eventId, ticketId: ticket.ticketId, challenge: ch, nowSeconds: t.now });
      setClock(t.source);
      setChallenge(ch.challenge);
      setProof(signed);
      haptic.success();
      return null;
    } catch (e) {
      haptic.error();
      return e instanceof Error ? e.message : String(e);
    }
  };

  // ------------------------------------------------------------------ not linked
  if (!wallet || (!linked && session.status !== 'wallet-only')) {
    return (
      <Screen back title="Check in">
        {session.status === 'loading' ? (
          <Loading label="Checking this phone’s link…" />
        ) : (
          <>
            <EmptyState
              icon="smartphone"
              title={session.status === 'expired' ? 'Your phone key expired' : session.status === 'replaced' ? 'Another phone is linked' : 'Link this phone to check in'}
              body="At the door, this phone signs a one-time code with its own check-in key. Your wallet has to approve that key once (it can only sign check-ins, never pay or transfer)."
              action={<Button title={session.wallet ? 'Approve this phone' : 'Link your phone'} icon="smartphone" onPress={() => router.replace('/link')} />}
            />
            <Card style={{ gap: space.sm, marginTop: space.lg }}>
              <Txt variant="heading">No phone key? Check in from your wallet</Txt>
              <Txt variant="small">
                On your computer: <Txt variant="mono">zylo checkin sign {'<ticketId>'} --challenge {'<door code>'}</Txt>, then show the code it prints. Or post the door code on chain with{' '}
                <Txt variant="mono">zylo checkin present</Txt>.
              </Txt>
            </Card>
          </>
        )}
      </Screen>
    );
  }

  // ------------------------------------------------------------------ checked in
  if (proof && redeemedNow) {
    return (
      <Screen back tint="rgba(91,214,154,0.20)">
        <View style={{ alignItems: 'center', gap: space.md, paddingTop: space.xxxl }} accessibilityLiveRegion="polite">
          <View style={{ width: 88, height: 88, borderRadius: 44, backgroundColor: color.ok, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="check" size={42} color={color.bg} />
          </View>
          {/* Stretch, don't shrink-wrap: Android under-measures the display font and clips the last word. */}
          <Txt variant="hero" style={{ textAlign: 'center', alignSelf: 'stretch' }}>
            You’re in
          </Txt>
          <Txt variant="bodyMuted" style={{ textAlign: 'center' }}>
            Ticket #{String(proof.proof.ticketId)} was checked in. Enjoy {byId.get(String(proof.proof.eventId))?.name ?? 'the event'}.
          </Txt>
        </View>
        <Button title="Done" size="lg" full style={{ marginTop: space.xxl }} onPress={() => (router.canGoBack() ? router.back() : router.replace('/tickets'))} />
      </Screen>
    );
  }

  // ------------------------------------------------------------------ proof
  if (proof) {
    const left = proof.proof.deadline - now;
    const expired = left <= 0;
    const e = byId.get(String(proof.proof.eventId));
    const qrSize = Math.min(width - space.xl * 2 - 32, 360);
    return (
      <Screen back tint={e?.theme.tint}>
        <View style={{ alignItems: 'center', gap: space.md }}>
          <Txt variant="caps">Show this to the door staff</Txt>
          <Txt variant="title" style={{ textAlign: 'center', alignSelf: 'stretch' }} numberOfLines={2}>
            {e?.name ?? `Event #${proof.proof.eventId}`}
          </Txt>
          <View style={{ padding: 16, borderRadius: radius.xl, backgroundColor: '#fff', opacity: expired ? 0.25 : 1 }}>
            <QrCode value={proof.text} size={qrSize} ecl="L" />
          </View>
          <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
            <Chip label={`Ticket #${proof.proof.ticketId}`} fg={color.text} bg={color.surfaceStrong} />
            <Chip label="One use" />
            {expired ? <Chip label="Expired" tone="bad" /> : <Chip label="Waiting for the scanner" tone="info" />}
          </View>
          {expired ? (
            <Note tone="warn" title="This code expired">
              Codes last about 10 minutes. Scan a fresh door code to make a new one.
            </Note>
          ) : (
            <Txt variant="bodyMuted" style={{ textAlign: 'center' }}>
              Valid for <Countdown until={proof.proof.deadline} style={{ color: color.text, fontFamily: 'Inter_600SemiBold' }} /> · signed by this phone, no wallet needed
            </Txt>
          )}
        </View>

        <View style={{ gap: space.sm, marginTop: space.xl }}>
          <Button title="Scan a new door code" icon="maximize" variant={expired ? 'primary' : 'secondary'} full onPress={() => setScanning(true)} />
        </View>

        <SectionTitle>If the scanner can’t read it</SectionTitle>
        <CopyBlock label="Check-in code (paste into the scanner)" text={proof.text} share maxLines={3} />
        {clock === 'device' && <Txt variant="small" style={{ marginTop: space.sm }}>Signed offline with this phone’s clock.</Txt>}
        {challenge && ticket && e && (
          <Card style={{ gap: space.sm, marginTop: space.lg }}>
            <Txt variant="heading">Still not accepted?</Txt>
            <Txt variant="small">Post the same door code on chain from your wallet instead (small gas fee). The staff then admit you from their scanner.</Txt>
            <Button title="Show ticket on chain" variant="secondary" size="sm" onPress={() => handoff.open(presentAction(proof.proof.ticketId, challenge, e, wallet))} />
          </Card>
        )}
        <ScanModal visible={scanning} title="Scan the door code" hint="Point the camera at the QR code on the staff’s scanner screen." pastePlaceholder="zylo-challenge:…" onClose={() => setScanning(false)} onResult={onScan} />
      </Screen>
    );
  }

  // ------------------------------------------------------------------ pick + scan
  return (
    <Screen back title="Check in" subtitle={linked ? `Signed in as ${shortAddress(wallet)}` : undefined} refreshing={tickets.refreshing} onRefresh={() => void tickets.refresh()}>
      {session.status === 'wallet-only' && (
        <View style={{ marginBottom: space.lg }}>
          <Note tone="warn" title="Phone check-in isn’t available on this deployment">
            These contracts predate phone keys. Scan the door code and post it on chain from your wallet instead.
          </Note>
        </View>
      )}
      {tickets.loading && <Loading label="Reading your tickets…" />}
      {tickets.data && usable.length === 0 && (
        <EmptyState icon="tag" title="No ticket to check in" body="Active tickets for upcoming events show up here." action={<Button title="Discover events" variant="secondary" onPress={() => router.replace('/')} />} />
      )}
      {usable.length > 0 && ticket && (
        <>
          <Txt variant="caps" style={{ marginBottom: space.sm }}>
            Ticket
          </Txt>
          <View style={{ gap: space.sm }}>
            {usable.map((t) => {
              const on = t.ticketId === ticket.ticketId;
              const e = byId.get(String(t.eventId));
              return (
                <Pressable key={String(t.ticketId)} onPress={() => setPicked(t.ticketId)} accessibilityRole="radio" accessibilityState={{ checked: on }}>
                  <Card style={{ borderColor: on ? color.text : color.hairline, flexDirection: 'row', alignItems: 'center', gap: space.md }}>
                    <View style={{ flex: 1 }}>
                      <Txt variant="heading" numberOfLines={1}>
                        {t.eventName}
                      </Txt>
                      <Txt variant="small">
                        #{String(t.ticketId)} · {formatDay(t.startsAt)} {formatTime(t.startsAt)}
                        {e?.venue ? ` · ${e.venue}` : ''}
                      </Txt>
                    </View>
                    <Icon name={on ? 'check-circle' : 'circle'} color={on ? color.text : color.textFaint} />
                  </Card>
                </Pressable>
              );
            })}
          </View>

          <Card style={{ gap: space.md, marginTop: space.xl }}>
            {[
              'Ask the door staff to show their Zylo scanner code.',
              linked ? 'Scan it. This phone signs a one-time check-in code, even offline.' : 'Scan it, then post it on chain from your wallet.',
              'Show the code that appears. The staff scan it and you’re in.',
            ].map((s, i) => (
              <View key={s} style={{ flexDirection: 'row', gap: space.md }}>
                <Txt variant="label" style={{ width: 18, color: color.textFaint }}>
                  {i + 1}.
                </Txt>
                <Txt variant="small" style={{ flex: 1, color: color.text }}>
                  {s}
                </Txt>
              </View>
            ))}
          </Card>

          <Button title="Scan the door code" icon="maximize" size="lg" full style={{ marginTop: space.xl }} onPress={() => setScanning(true)} />
        </>
      )}

      <ScanModal
        visible={scanning}
        title="Scan the door code"
        hint="Point the camera at the QR code on the staff’s scanner screen."
        pastePlaceholder="zylo-challenge:…"
        onClose={() => setScanning(false)}
        onResult={
          linked
            ? onScan
            : async (text) => {
                // Wallet-only deployments: hand the door code to the wallet as an on-chain presentation.
                if (!ticket) return 'Pick a ticket first.';
                const e = byId.get(String(ticket.eventId));
                if (!e) return 'Event details are still loading. Try again in a moment.';
                try {
                  const t = await signingNow();
                  const ch = readChallenge(text, ticket.eventId, t.now);
                  // let the scanner sheet close before the handoff sheet opens
                  setTimeout(() => handoff.open(presentAction(ticket.ticketId, ch.challenge, e, wallet)), 400);
                  return null;
                } catch (err) {
                  return err instanceof Error ? err.message : String(err);
                }
              }
        }
      />
    </Screen>
  );
}
