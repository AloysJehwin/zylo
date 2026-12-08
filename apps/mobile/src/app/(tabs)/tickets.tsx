import { router } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import type { TicketWithEvent } from '@zylo/sdk/browser';
import { loadWaitlistEntries, type EventView } from '../../chain/reads';
import { Countdown } from '../../components/Countdown';
import { Cover } from '../../components/Cover';
import { LinkBanner } from '../../components/LinkBanner';
import { Screen } from '../../components/Screen';
import { Button, Chip, EmptyState, ListGroup, ListRow, Loading, Note, SectionTitle, Txt } from '../../components/ui';
import { deployment, unavailableCopy } from '../../config/network';
import { formatDay, formatTime, plural } from '../../lib/format';
import { useNow } from '../../state/chain';
import { useLive } from '../../state/live';
import { eventMap, useEvents, useRoomsOf, useRoomsSupported, useTickets } from '../../state/queries';
import { useSession } from '../../state/session';
import { dismissWaitMark, recordWaitState, rememberedEventIds, WAIT_COPY, type WaitMark } from '../../state/waitMemory';
import { color, font, radius, space } from '../../theme/tokens';
import { friendlyError } from '../../lib/errors';

type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'neutral';

/** "Paid $5 in USDT · refunds go back in USDT" for token payments (BNB tickets read as before). */
function payNote(t: TicketWithEvent): string | null {
  return !t.paidToken.native && t.price > 0n ? t.paymentNote : null;
}

function ticketChip(t: TicketWithEvent, e: EventView | undefined, now: number): { label: string; tone: Tone } {
  if (t.status === 'Redeemed') return { label: 'Checked in', tone: 'ok' };
  if (t.status === 'Returned') return { label: 'Returned', tone: 'neutral' };
  if (t.status === 'Refunded') return { label: 'Refunded', tone: 'neutral' };
  if (t.canClaimRefund || e?.canceled) return { label: 'Canceled · refund available', tone: 'bad' };
  if (now >= t.startsAt) return { label: 'Started', tone: 'warn' };
  return { label: 'Active', tone: 'ok' };
}

export default function TicketsScreen() {
  const session = useSession();
  const wallet = session.wallet;
  const now = useNow(15_000);
  const events = useEvents();
  const byId = eventMap(events.data);
  const tickets = useTickets(wallet);
  const roomsOk = useRoomsSupported().data === true;
  const rooms = useRoomsOf(wallet, roomsOk);
  const waits = useLive(wallet && events.data ? `waits:${wallet}` : null, () => loadWaitlistEntries(events.data!, wallet!), { minIntervalMs: 6_000 });
  const [marks, setMarks] = useState<{ eventId: bigint; mark: WaitMark }[]>([]);

  // Record what the chain says now, then turn remembered entries that vanished into
  // "no longer on the waitlist" notes (Queued → None is a skip, not an error).
  useEffect(() => {
    if (!wallet || !waits.data || !tickets.data) return;
    let live = true;
    const held = (id: bigint) => tickets.data!.filter((t) => t.eventId === id && (t.status === 'Active' || t.status === 'Redeemed')).length;
    void (async () => {
      for (const { event, status } of waits.data!) await recordWaitState(wallet, event.eventId, status.state, held(event.eventId));
      const onChain = new Set(waits.data!.map((x) => String(x.event.eventId)));
      const out: { eventId: bigint; mark: WaitMark }[] = [];
      for (const r of await rememberedEventIds(wallet)) {
        if (onChain.has(String(r.eventId))) continue;
        const m = await recordWaitState(wallet, r.eventId, 'None', held(r.eventId));
        if (m === 'Dropped' || m === 'OfferEnded') out.push({ eventId: r.eventId, mark: m });
      }
      if (live) setMarks(out);
    })();
    return () => {
      live = false;
    };
  }, [wallet, waits.data, tickets.data]);

  const { upcoming, past } = useMemo(() => {
    const all = tickets.data ?? [];
    const up = all.filter((t) => t.status === 'Active' && !byId.get(String(t.eventId))?.canceled && now < t.startsAt + 6 * 3600).sort((a, b) => a.startsAt - b.startsAt);
    const upIds = new Set(up.map((t) => t.ticketId));
    return { upcoming: up, past: all.filter((t) => !upIds.has(t.ticketId)) };
  }, [tickets.data, byId, now]);

  const refundable = past.filter((t) => t.canClaimRefund);
  const doorSoon = upcoming.find((t) => t.startsAt - now < 12 * 3600);
  const openRooms = (rooms.data ?? []).filter((r) => r.status === 'Open');

  const refresh = () => {
    void tickets.refresh();
    void events.refresh();
    void waits.refresh();
    void rooms.refresh();
  };

  if (!deployment) {
    return (
      <Screen title="Tickets">
        <EmptyState icon="cloud-off" {...unavailableCopy()} />
      </Screen>
    );
  }

  if (!wallet) {
    return (
      <Screen title="Tickets">
        <EmptyState
          icon="tag"
          title="Your tickets live in your wallet"
          body="Link this phone to your wallet to see your tickets, return them, and check in at the door."
          action={<Button title="Link your phone" icon="smartphone" onPress={() => router.push('/link')} />}
        />
      </Screen>
    );
  }

  return (
    <Screen title="Tickets" subtitle={tickets.data ? `${plural(upcoming.length, 'upcoming ticket')}` : undefined} refreshing={tickets.refreshing} onRefresh={refresh}>
      <LinkBanner reason="check in at the door with this phone" />

      {doorSoon && (
        <Pressable onPress={() => router.push({ pathname: '/checkin', params: { ticket: String(doorSoon.ticketId) } })} accessibilityRole="button" style={({ pressed }) => [styles.door, pressed && { opacity: 0.85 }]}>
          <View style={{ flex: 1, gap: 2 }}>
            <Txt variant="caps" style={{ color: color.bg }}>
              At the door?
            </Txt>
            <Txt variant="heading" style={{ color: color.bg }} numberOfLines={1}>
              Check in to {doorSoon.eventName}
            </Txt>
          </View>
          <View style={styles.doorIcon}>
            <Txt style={{ color: color.text, fontSize: 18 }}>→</Txt>
          </View>
        </Pressable>
      )}

      {refundable.length > 0 && (
        <View style={{ marginBottom: space.lg }}>
          <Note tone="bad" title={`${plural(refundable.length, 'refund')} waiting for you`}>
            An event you booked was canceled. Open the ticket to claim 100% back.
          </Note>
        </View>
      )}

      {marks.map((m) => {
        const e = byId.get(String(m.eventId));
        const copy = WAIT_COPY[m.mark as 'Dropped' | 'OfferEnded'];
        return (
          <View key={String(m.eventId)} style={{ marginBottom: space.md }}>
            <Note
              tone="info"
              title={`${copy.title}${e ? ` · ${e.name}` : ''}`}
              action={
                <View style={{ flexDirection: 'row', gap: space.sm }}>
                  {e && <Button size="sm" variant="secondary" title="View event" onPress={() => router.push(`/event/${m.eventId}`)} />}
                  <Button size="sm" variant="ghost" title="Dismiss" onPress={() => void dismissWaitMark(wallet, m.eventId).then(() => setMarks((x) => x.filter((y) => y.eventId !== m.eventId)))} />
                </View>
              }
            >
              {copy.body}
            </Note>
          </View>
        );
      })}

      {tickets.loading && <Loading label="Reading your tickets…" />}
      {!!tickets.error && !tickets.data && <Note tone="bad" title="Couldn’t load tickets">{friendlyError(tickets.error)}</Note>}

      {tickets.data && upcoming.length === 0 && (
        <EmptyState icon="tag" title="No upcoming tickets" body="Book from Discover. Tickets stay in your wallet and show up here." action={<Button title="Discover events" variant="secondary" onPress={() => router.push('/')} />} />
      )}

      {upcoming.map((t) => (
        <TicketCard key={String(t.ticketId)} t={t} e={byId.get(String(t.eventId))} now={now} />
      ))}

      {(waits.data?.length ?? 0) > 0 && (
        <>
          <SectionTitle>Waitlist</SectionTitle>
          <ListGroup>
            {waits.data!.map(({ event, status }) => (
              <ListRow
                key={String(event.eventId)}
                icon={status.state === 'Offered' ? 'gift' : 'list'}
                label={event.name}
                longLabel
                value={status.state === 'Queued' ? `#${status.position} of ${status.waitlistLength}` : status.offerLive ? null : 'Offer ended'}
                detail={
                  status.state === 'Queued'
                    ? 'You’ll get an exclusive offer when a ticket comes back.'
                    : status.offerLive
                      ? 'A seat is reserved for you. Claim it before the offer ends.'
                      : null
                }
                right={status.state === 'Offered' && status.offerLive && status.offerExpiry ? <Countdown until={status.offerExpiry} style={{ color: color.ok, fontFamily: font.semibold }} /> : undefined}
                chevron
                onPress={() => router.push(`/event/${event.eventId}`)}
              />
            ))}
          </ListGroup>
        </>
      )}

      {roomsOk && (
        <>
          <SectionTitle>Rooms</SectionTitle>
          <ListGroup>
            <ListRow
              icon="users"
              label="My rooms"
              value={rooms.data ? (openRooms.length > 0 ? `${openRooms.length} open` : rooms.data.length > 0 ? `${rooms.data.length}` : 'None yet') : '…'}
              detail={
                openRooms.length === 0
                  ? null
                  : openRooms.some((r) => !r.expired && r.members.some((m) => wallet && m.address.toLowerCase() === wallet.toLowerCase() && m.state === 'Invited'))
                    ? 'A friend invited you: join to get your ticket.'
                    : 'Waiting for friends to join.'
              }
              chevron
              onPress={() => router.push('/rooms')}
            />
          </ListGroup>
        </>
      )}

      {past.length > 0 && (
        <>
          <SectionTitle>Past, returned and refunded</SectionTitle>
          <ListGroup>
            {past.map((t) => {
              const c = ticketChip(t, byId.get(String(t.eventId)), now);
              return (
                <ListRow
                  key={String(t.ticketId)}
                  label={t.eventName || `Event #${t.eventId}`}
                  detail={[`Ticket #${t.ticketId} · ${formatDay(t.startsAt)}`, payNote(t)].filter(Boolean).join('\n')}
                  right={<Chip label={c.label} tone={c.tone} />}
                  chevron
                  onPress={() => router.push(`/ticket/${t.ticketId}`)}
                />
              );
            })}
          </ListGroup>
        </>
      )}
    </Screen>
  );
}

function TicketCard({ t, e, now }: { t: TicketWithEvent; e: EventView | undefined; now: number }) {
  const c = ticketChip(t, e, now);
  return (
    <Pressable onPress={() => router.push(`/ticket/${t.ticketId}`)} accessibilityRole="button" accessibilityLabel={`Ticket ${t.ticketId} for ${t.eventName}`} style={({ pressed }) => [styles.card, pressed && { opacity: 0.85 }]}>
      {e ? <Cover theme={e.theme} size={72} radius={radius.md} /> : <View style={{ width: 72, height: 72, borderRadius: radius.md, backgroundColor: color.surfaceStrong }} />}
      <View style={{ flex: 1, gap: 3, minWidth: 0 }}>
        <Txt variant="small" style={{ color: e?.theme.accent ?? color.textMuted }}>
          {formatDay(t.startsAt)} · {formatTime(t.startsAt)}
        </Txt>
        <Txt variant="cardTitle" numberOfLines={2}>
          {t.eventName || `Event #${t.eventId}`}
        </Txt>
        <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', marginTop: 2 }}>
          <Chip label={c.label} tone={c.tone} />
          <Txt variant="small">#{String(t.ticketId)}</Txt>
        </View>
        {payNote(t) && (
          <Txt variant="small" numberOfLines={2}>
            {payNote(t)}
          </Txt>
        )}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    gap: space.lg,
    alignItems: 'center',
    padding: space.md,
    marginBottom: space.md,
    borderRadius: radius.lg,
    backgroundColor: color.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairline,
  },
  door: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: space.lg,
    borderRadius: radius.lg,
    backgroundColor: color.primary,
    marginBottom: space.lg,
  },
  doorIcon: { width: 40, height: 40, borderRadius: 20, backgroundColor: color.bg, alignItems: 'center', justifyContent: 'center' },
});
