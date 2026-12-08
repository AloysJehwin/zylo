import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { roomActions, roomInviteText } from '@zylo/sdk/browser';
import { dissolveRoomAction, joinRoomSteps, leaveRoomAction, roomRefundAction } from '../../chain/actions';
import { Countdown } from '../../components/Countdown';
import { Cover } from '../../components/Cover';
import { acceptedCoinsLine, PayWithPicker } from '../../components/PayWithPicker';
import { Screen } from '../../components/Screen';
import { Avatar, Button, Card, Chip, CopyBlock, EmptyState, ListGroup, ListRow, Loading, Note, SectionTitle, Txt } from '../../components/ui';
import { deployment, roomShareLink } from '../../config/network';
import { formatDateTime, parseId, sameAddress, shortAddress } from '../../lib/format';
import { coinAt, money, paidIn } from '../../lib/money';
import { shareText } from '../../lib/share';
import { useHandoff } from '../../state/handoff';
import { usePayWith } from '../../state/payWith';
import { useCanDissolve, useEvent, useRoom, useRoomsSupported } from '../../state/queries';
import { useSession } from '../../state/session';
import { color, radius, space } from '../../theme/tokens';
import { friendlyError } from '../../lib/errors';

const ALL_OR_NOTHING = 'All or nothing: everyone gets a ticket when the last friend joins; otherwise everyone gets 100% back.';

export default function RoomScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const roomId = parseId(params.id);
  const session = useSession();
  const handoff = useHandoff();
  const wallet = session.wallet;
  const roomsOk = useRoomsSupported();
  const room = useRoom(roomId, roomsOk.data === true);
  const r = room.data;
  const ev = useEvent(r?.eventId ?? null);
  const e = ev.data;
  const [shareNote, setShareNote] = useState<string | null>(null);
  const dissolvable = useCanDissolve(roomId, wallet, roomsOk.data === true && r?.status === 'Open');
  // Joining pays one seat (the price fixed when the room opened) to ZyloRooms, in the coin you pick.
  const pay = usePayWith(e, wallet, deployment?.rooms ?? null, r?.pricePerSeat ?? 0n);

  if (!deployment || !roomId) {
    return (
      <Screen back>
        <EmptyState icon="alert-circle" title="Room not found" body={`Room links look like ${roomShareLink(12)}.`} />
      </Screen>
    );
  }
  if (roomsOk.data === false) {
    return (
      <Screen back title={`Room #${roomId}`}>
        <Note tone="warn" title="Rooms aren’t available here yet">This deployment has no rooms contract.</Note>
      </Screen>
    );
  }
  if (!r) {
    return (
      <Screen back>
        {room.error ? (
          <EmptyState icon="alert-circle" title={`Room #${roomId} not found`} body={friendlyError(room.error)} />
        ) : (
          <Loading label="Reading the room…" />
        )}
      </Screen>
    );
  }

  const me = wallet ? r.members.find((m) => sameAddress(m.address, wallet)) : undefined;
  const actions = wallet ? roomActions(r, wallet, dissolvable.data === true) : [];
  const canAct = session.signedIn && !!wallet && !!e;
  const link = roomShareLink(r.roomId);
  // The SDK's invite text carries the zylo:// link; swap in the link this build can share.
  const share = e ? roomInviteText(r, e.name).replace(r.link, link) : link;
  const statusChip =
    r.status === 'Filled'
      ? { label: 'Filled · tickets issued', tone: 'ok' as const }
      : r.status === 'Dissolved'
        ? { label: 'Dissolved', tone: 'neutral' as const }
        : r.expired
          ? { label: 'Expired · can be dissolved', tone: 'warn' as const }
          : { label: 'Open', tone: 'info' as const };

  const open = (spec: Parameters<typeof handoff.open>[0]) => handoff.open(spec);

  // Prices: the event's unit ("0.01 BNB", "$5"); a member's own money in the coin they paid ("$5 USDT").
  const unit = e?.token;
  const each = r.pricePerSeat === 0n ? 'Free' : unit ? money(r.pricePerSeat, unit) : '…';
  const coinOf = (token: `0x${string}`) => (r.anyUsd ? coinAt(token, pay.choices.map((c) => c.token)) : (unit ?? coinAt(token, undefined)));
  const myCoin = me ? coinOf(me.token) : unit;
  const joinCoin = pay.coin;
  const joinShort = pay.selected?.enough === false;
  const joining = canAct && actions.includes('join');

  let footer = null;
  if (joining) {
    // A US-dollar room's coins load first: until then the button waits (disabled).
    const title =
      joinShort && joinCoin
        ? `Not enough ${joinCoin.symbol}`
        : `Join · pay your share ${r.pricePerSeat === 0n ? '(free)' : r.anyUsd && joinCoin ? money(r.pricePerSeat, joinCoin) : each}`;
    footer = <Button title={title} size="lg" full disabled={joinShort || !joinCoin} onPress={() => joinCoin && open(joinRoomSteps(r, e!, wallet!, joinCoin))} />;
  } else if (canAct && actions.includes('claim-refund')) {
    footer = (
      <Button
        title={`Claim your refund${r.pricePerSeat > 0n && myCoin ? ` · ${money(r.pricePerSeat, myCoin)}` : ''}`}
        size="lg"
        full
        onPress={() => open(roomRefundAction(r, e!, wallet!, myCoin))}
      />
    );
  } else if (!session.signedIn && me) {
    footer = <Button title="Link your phone to join" icon="smartphone" size="lg" full onPress={() => router.push('/link')} />;
  }

  return (
    <Screen back tint={e?.theme.tint} refreshing={room.refreshing} onRefresh={() => void room.refresh()} footer={footer}>
      <Txt variant="caps">Room #{String(r.roomId)}</Txt>
      <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'center', marginTop: space.sm }}>
        {e && <Cover theme={e.theme} size={64} radius={radius.md} />}
        <View style={{ flex: 1, gap: 2 }}>
          <Txt variant="title" numberOfLines={2}>
            {e?.name ?? `Event #${r.eventId}`}
          </Txt>
          {e && <Txt variant="small">{formatDateTime(e.startsAt)}</Txt>}
        </View>
      </View>

      <Card style={{ marginTop: space.xl, gap: space.md }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Chip label={statusChip.label} tone={statusChip.tone} />
          {r.status === 'Open' && !r.expired && (
            <Txt variant="small">
              closes in <Countdown until={r.expiresAt} style={{ color: color.text, fontFamily: 'Inter_600SemiBold', fontSize: 13 }} />
            </Txt>
          )}
        </View>
        <View>
          <Txt variant="hero">
            {r.joined}
            <Txt variant="title" style={{ color: color.textMuted }}>
              {' '}
              of {r.size} joined
            </Txt>
          </Txt>
          <View style={styles.dots}>
            {r.members.map((m) => (
              <View key={m.address} style={[styles.dot, { backgroundColor: m.state === 'Joined' || r.status === 'Filled' ? color.ok : m.state === 'Refunded' ? color.textFaint : color.surfaceStrong }]} />
            ))}
          </View>
        </View>
        <Txt variant="small">{ALL_OR_NOTHING}</Txt>
        {r.status === 'Open' && <Txt variant="small">The last friend to join pays a little more gas: that join issues everyone’s ticket.</Txt>}
      </Card>

      {joining && pay.multi && (
        <View style={{ marginTop: space.lg }}>
          <PayWithPicker pay={pay} amount={r.pricePerSeat} hint={`Your share is ${each}, in US dollars. Pay with the stablecoin you hold.`} />
        </View>
      )}

      {r.status === 'Filled' && (
        <View style={{ marginTop: space.lg }}>
          <Note tone="ok" title="Everyone has a ticket" action={me ? <Button size="sm" variant="secondary" title="See my tickets" onPress={() => router.push('/tickets')} /> : undefined}>
            {r.firstTicketId ? `Tickets #${r.firstTicketId}–#${r.firstTicketId + BigInt(r.size - 1)} were issued at once to every member.` : 'Tickets were issued at once to every member.'}
          </Note>
        </View>
      )}
      {r.status === 'Dissolved' && (
        <View style={{ marginTop: space.lg }}>
          <Note tone="info" title="This room was dissolved">
            {me?.state === 'Joined'
              ? `You paid your share, so you can claim it back in full${r.pricePerSeat > 0n && myCoin && !myCoin.native ? `: ${paidIn(r.pricePerSeat, myCoin)}` : ''}.`
              : me?.state === 'Refunded'
                ? 'Your share was refunded.'
                : `The held seats went back to the event. Everyone who paid gets 100% back${r.anyUsd ? ', in the coin they paid with' : ''}.`}
          </Note>
        </View>
      )}
      {wallet && !me && (
        <View style={{ marginTop: space.lg }}>
          <Note tone="warn" title="You’re not in this room">{`Only the wallets the host invited can join. This phone is signed in as ${shortAddress(wallet)}.`}</Note>
        </View>
      )}

      <SectionTitle>Members</SectionTitle>
      <ListGroup>
        {r.members.map((m) => {
          const you = wallet && sameAddress(m.address, wallet);
          const paid = m.state === 'Joined' || r.status === 'Filled';
          const st =
            r.status === 'Filled'
              ? { label: 'Ticket issued', tone: 'ok' as const }
              : m.state === 'Joined'
                ? { label: r.status === 'Dissolved' ? 'Refund to claim' : 'Joined', tone: r.status === 'Dissolved' ? ('warn' as const) : ('ok' as const) }
                : m.state === 'Refunded'
                  ? { label: 'Refunded', tone: 'neutral' as const }
                  : r.status === 'Dissolved' || r.expired
                    ? { label: 'Didn’t join', tone: 'neutral' as const }
                    : { label: 'Waiting', tone: 'warn' as const };
          return (
            <View key={m.address} style={styles.member}>
              <Avatar address={m.address} size={34} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Txt variant="mono" numberOfLines={1}>
                  {shortAddress(m.address, 6)}
                </Txt>
                <Txt variant="small">
                  {[m.isHost ? 'Host' : 'Friend', you ? 'you' : null, r.anyUsd && paid && !/^0x0{40}$/i.test(m.token) ? `paid in ${coinOf(m.token).symbol}` : null].filter(Boolean).join(' · ')}
                </Txt>
              </View>
              <Chip label={st.label} tone={st.tone} />
            </View>
          );
        })}
      </ListGroup>

      {r.status === 'Open' && (
        <>
          <SectionTitle>Invite</SectionTitle>
          <View style={{ gap: space.md }}>
            <CopyBlock label="Room link" text={link} />
            <Button
              title="Share invite"
              icon="share"
              variant="secondary"
              onPress={() => void shareText(share, `Room #${r.roomId}`).then((res) => setShareNote(res === 'copied' ? 'Invite copied. Paste it to your friends.' : res === 'failed' ? 'Couldn’t share. Copy the link above instead.' : null))}
            />
            {shareNote && <Txt variant="small" style={{ color: color.ok }}>{shareNote}</Txt>}
            <Txt variant="small">Friends open the link (or paste it on the Rooms tab), then join from their own wallet.</Txt>
          </View>
        </>
      )}

      {canAct && (actions.includes('leave') || actions.includes('dissolve')) && (
        <>
          <SectionTitle>Manage</SectionTitle>
          <ListGroup>
            {actions.includes('leave') && (
              <ListRow
                icon="log-out"
                label="Leave the room"
                detail={`Your full share${r.pricePerSeat > 0n && myCoin ? ` (${paidIn(r.pricePerSeat, myCoin)})` : ''} comes back at once.`}
                chevron
                onPress={() => open(leaveRoomAction(r, e!, wallet!, myCoin))}
              />
            )}
            {actions.includes('dissolve') && (
              <ListRow
                icon="x-circle"
                label="Dissolve the room"
                tone="bad"
                detail={me?.isHost && !r.expired ? 'As the host you can close it any time. Everyone who paid claims 100% back.' : 'It can no longer fill. Anyone may close it so everyone can claim 100% back.'}
                chevron
                onPress={() => open(dissolveRoomAction(r, e!, wallet!))}
              />
            )}
          </ListGroup>
        </>
      )}

      <SectionTitle>Details</SectionTitle>
      <ListGroup>
        <ListRow icon="credit-card" label="Each pays" value={each} detail={r.anyUsd && r.pricePerSeat > 0n ? `${acceptedCoinsLine(pay) ?? 'Any accepted stablecoin'}, each member’s pick.` : null} />
        <ListRow icon="clock" label="Closes" value={formatDateTime(r.expiresAt)} />
        <ListRow icon="user" label="Host" value={shortAddress(r.host, 6)} />
        {e && <ListRow icon="calendar" label="Event page" chevron onPress={() => router.push(`/event/${e.eventId}`)} />}
      </ListGroup>
    </Screen>
  );
}

const styles = StyleSheet.create({
  dots: { flexDirection: 'row', gap: 6, marginTop: space.md },
  dot: { flex: 1, height: 6, borderRadius: 3 },
  member: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.hairline },
});
