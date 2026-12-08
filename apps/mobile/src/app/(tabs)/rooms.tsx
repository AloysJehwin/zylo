import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, TextInput, View } from 'react-native';
import type { EventView, RoomView } from '../../chain/reads';
import { Countdown } from '../../components/Countdown';
import { Cover } from '../../components/Cover';
import { LinkBanner } from '../../components/LinkBanner';
import { ScanModal } from '../../components/ScanModal';
import { Screen } from '../../components/Screen';
import { Button, Card, Chip, EmptyState, IconButton, Loading, Note, SectionTitle, Txt } from '../../components/ui';
import { deployment, parseRoomShareLink, roomShareLink, unavailableCopy } from '../../config/network';
import { formatDay, sameAddress } from '../../lib/format';
import { eventMap, useEvents, useRoomsOf, useRoomsSupported } from '../../state/queries';
import { useSession } from '../../state/session';
import { color, font, radius, space } from '../../theme/tokens';
import { friendlyError } from '../../lib/errors';

function readRoomId(text: string): bigint | null {
  return parseRoomShareLink(text);
}

export default function RoomsScreen() {
  const session = useSession();
  const wallet = session.wallet;
  const supported = useRoomsSupported();
  const roomsOk = supported.data === true;
  const rooms = useRoomsOf(wallet, roomsOk);
  const events = useEvents();
  const byId = eventMap(events.data);
  const [link, setLink] = useState('');
  const [scan, setScan] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const go = (text: string) => {
    const id = readRoomId(text);
    if (!id) {
      setErr(`That isn’t a room link. Room links look like ${roomShareLink(12)}.`);
      return;
    }
    setErr(null);
    setLink('');
    router.push(`/room/${id}`);
  };

  const open = (rooms.data ?? []).filter((r) => r.status === 'Open');
  const done = (rooms.data ?? []).filter((r) => r.status !== 'Open');

  return (
    <Screen title="Rooms" subtitle="Book together. Everyone pays their own share." refreshing={rooms.refreshing} onRefresh={() => void rooms.refresh()}>
      {!deployment ? (
        <EmptyState icon="cloud-off" {...unavailableCopy()} />
      ) : supported.data === false ? (
        <Note tone="warn" title="Rooms aren’t available here yet">These contracts predate rooms. Book your own ticket from Discover; friends can book theirs.</Note>
      ) : (
        <>
          <LinkBanner reason="join rooms your friends invite you to" />

          <Card style={{ gap: space.md }}>
            <Txt variant="heading">Got an invite?</Txt>
            <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center' }}>
              <TextInput
                value={link}
                onChangeText={(t) => {
                  setLink(t);
                  setErr(null);
                }}
                onSubmitEditing={() => go(link)}
                placeholder={roomShareLink(12)}
                placeholderTextColor={color.textFaint}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                importantForAutofill="no"
                accessibilityLabel="Room link"
                style={{
                  flex: 1,
                  height: 44,
                  paddingHorizontal: space.md,
                  borderRadius: radius.md,
                  backgroundColor: color.surface,
                  borderWidth: 1,
                  borderColor: err ? color.bad : color.hairlineStrong,
                  color: color.text,
                  fontFamily: font.mono,
                  fontSize: 13,
                }}
              />
              <IconButton name="maximize" label="Scan a room QR" onPress={() => setScan(true)} />
              <Button title="Open" size="sm" disabled={!link.trim()} onPress={() => go(link)} />
            </View>
            {err && (
              <Txt variant="small" style={{ color: color.bad }}>
                {err}
              </Txt>
            )}
          </Card>

          {!wallet ? (
            <EmptyState icon="users" title="Your rooms show up here" body="Link your phone to see rooms you host or were invited to." action={<Button title="Link your phone" icon="smartphone" onPress={() => router.push('/link')} />} />
          ) : (
            <>
              {rooms.loading && <Loading label="Reading your rooms…" />}
              {!!rooms.error && !rooms.data && <Note tone="bad" title="Couldn’t load rooms">{friendlyError(rooms.error)}</Note>}
              {rooms.data && rooms.data.length === 0 && (
                <EmptyState
                  icon="users"
                  title="No rooms yet"
                  body="Open an event and tap “Book with friends” to hold seats for up to 5 friends. All or nothing: everyone gets a ticket when the last friend joins; otherwise everyone gets 100% back."
                  action={<Button title="Discover events" variant="secondary" onPress={() => router.push('/')} />}
                />
              )}
              {open.length > 0 && <SectionTitle>Open</SectionTitle>}
              {open.map((r) => (
                <RoomCard key={String(r.roomId)} r={r} wallet={wallet} name={byId.get(String(r.eventId))?.name} e={byId.get(String(r.eventId))} />
              ))}
              {done.length > 0 && <SectionTitle>Past</SectionTitle>}
              {done.map((r) => (
                <RoomCard key={String(r.roomId)} r={r} wallet={wallet} name={byId.get(String(r.eventId))?.name} e={byId.get(String(r.eventId))} />
              ))}
            </>
          )}
        </>
      )}
      <ScanModal
        visible={scan}
        title="Scan a room invite"
        hint="Point the camera at a room invite QR code."
        pastePlaceholder={roomShareLink(12)}
        onClose={() => setScan(false)}
        onResult={(text) => {
          const id = readRoomId(text);
          if (!id) return 'That QR code isn’t a Zylo room link.';
          setTimeout(() => router.push(`/room/${id}`), 300);
          return null;
        }}
      />
    </Screen>
  );
}

function RoomCard({ r, wallet, name, e }: { r: RoomView; wallet: string; name?: string; e?: EventView }) {
  const me = r.members.find((m) => sameAddress(m.address, wallet));
  const role = me?.isHost ? 'You host' : me?.state === 'Invited' ? 'Invited' : 'Friend';
  const needsYou = r.status === 'Open' && me?.state === 'Invited' && !r.expired;
  const refund = r.status === 'Dissolved' && me?.state === 'Joined';
  const chip =
    r.status === 'Filled'
      ? { label: 'Tickets issued', tone: 'ok' as const }
      : r.status === 'Dissolved'
        ? { label: refund ? 'Refund to claim' : 'Dissolved', tone: refund ? ('bad' as const) : ('neutral' as const) }
        : r.expired
          ? { label: 'Expired', tone: 'warn' as const }
          : needsYou
            ? { label: 'Your turn to join', tone: 'info' as const }
            : { label: `${r.joined} of ${r.size} joined`, tone: 'neutral' as const };
  return (
    <Pressable onPress={() => router.push(`/room/${r.roomId}`)} accessibilityRole="button" accessibilityLabel={`Room ${r.roomId}, ${name ?? ''}`} style={({ pressed }) => [{ marginBottom: space.md }, pressed && { opacity: 0.85 }]}>
    <Card padded={false}>
      <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'center', padding: space.md }}>
        {e ? <Cover theme={e.theme} size={56} radius={radius.md} /> : <View style={{ width: 56, height: 56, borderRadius: radius.md, backgroundColor: color.surfaceStrong }} />}
        <View style={{ flex: 1, gap: 3, minWidth: 0 }}>
          <Txt variant="caps">
            Room #{String(r.roomId)} · {role}
          </Txt>
          <Txt variant="heading" numberOfLines={1}>
            {name ?? `Event #${r.eventId}`}
          </Txt>
          <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <Chip label={chip.label} tone={chip.tone} />
            {r.status === 'Open' && !r.expired && <Countdown until={r.expiresAt} style={{ color: color.textMuted, fontSize: 12 }} />}
            {e && r.status !== 'Open' && <Txt variant="small">{formatDay(e.startsAt)}</Txt>}
          </View>
        </View>
        {/* The whole card is the button; this pill only shows what tapping it leads to. */}
        <View
          style={{
            height: 34,
            paddingHorizontal: 14,
            borderRadius: radius.pill,
            justifyContent: 'center',
            backgroundColor: needsYou || refund ? color.primary : color.surfaceStrong,
          }}
        >
          <Txt variant="label" style={{ fontFamily: font.semibold, color: needsYou || refund ? color.onPrimary : color.text }}>
            {needsYou ? 'Join' : refund ? 'Claim' : 'View'}
          </Txt>
        </View>
      </View>
    </Card>
    </Pressable>
  );
}
