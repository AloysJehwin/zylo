/**
 * Open a room: the host picks 1–5 friends by address (typed, pasted or scanned; never looked
 * up by name), an expiry, and pays only their own share. Each friend joins from their own
 * wallet. All or nothing: tickets are issued when the last friend joins.
 */
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { View } from 'react-native';
import type { Address } from 'viem';
import { validateRoomOpen } from '@zylo/sdk/browser';
import { openRoomSteps } from '../../chain/actions';
import { MAX_ROOM_FRIENDS, MAX_ROOM_TTL_SECONDS } from '../../chain/limits';
import { isAgentIdHolder } from '../../chain/reads';
import { AddressField } from '../../components/AddressField';
import { Cover } from '../../components/Cover';
import { PayWithPicker } from '../../components/PayWithPicker';
import { Screen } from '../../components/Screen';
import { Button, Card, Chip, EmptyState, IconButton, ListGroup, ListRow, Loading, Note, SectionTitle, Txt } from '../../components/ui';
import { formatDateTime, formatDuration, parseAddressInput, parseId, plural, sameAddress } from '../../lib/format';
import { friendlyError } from '../../lib/errors';
import { money, priceOf } from '../../lib/money';
import { useHandoff } from '../../state/handoff';
import { useLive } from '../../state/live';
import { usePayWith } from '../../state/payWith';
import { useAllowance, useEvent, useRoomsSupported } from '../../state/queries';
import { deployment } from '../../config/network';
import { useSession } from '../../state/session';
import { color, radius, space } from '../../theme/tokens';

const EXPIRY_CHOICES = [
  { id: '1h', label: '1 hour', seconds: 3600 },
  { id: '6h', label: '6 hours', seconds: 6 * 3600 },
  { id: '24h', label: '24 hours', seconds: MAX_ROOM_TTL_SECONDS },
] as const;
type ExpiryId = (typeof EXPIRY_CHOICES)[number]['id'];

export default function NewRoomScreen() {
  const params = useLocalSearchParams<{ eventId: string }>();
  const eventId = parseId(params.eventId);
  const session = useSession();
  const handoff = useHandoff();
  const wallet = session.wallet;
  const ev = useEvent(eventId);
  const e = ev.data;
  const allowance = useAllowance(eventId, wallet);
  const roomsOk = useRoomsSupported();
  const [friends, setFriends] = useState<string[]>(['']);
  const [expiry, setExpiry] = useState<ExpiryId>('24h');
  // Your share is one seat at the event price, paid to ZyloRooms.
  const pay = usePayWith(e, wallet, deployment?.rooms ?? null, e?.price ?? 0n);
  const coin = pay.coin;
  const short = pay.selected?.enough === false;

  const parsed = friends.map((f) => parseAddressInput(f));
  const valid = parsed.filter((a): a is Address => a !== null);
  const expiresAt = e ? Math.min(e.now + EXPIRY_CHOICES.find((c) => c.id === expiry)!.seconds, e.salesEnd) : 0;

  const problems = useMemo(() => {
    if (!e || !wallet) return [];
    const p = validateRoomOpen({ host: wallet, friends: valid, expiresAt, nowSeconds: e.now, salesEnd: e.salesEnd, paymentToken: e.paymentToken });
    if (e.available < valid.length + 1) p.push(`only ${plural(e.available, 'seat')} left: a room of ${valid.length + 1} doesn’t fit`);
    if (allowance.data && allowance.data.remaining < 1) p.push('you are already at the ticket limit for this event');
    return p;
  }, [e, wallet, valid, expiresAt, allowance.data]);

  if (!eventId) {
    return (
      <Screen back>
        <EmptyState icon="alert-circle" title="Pick an event first" body="Open an event and tap Book with friends." />
      </Screen>
    );
  }
  if (!wallet || !session.signedIn) {
    return (
      <Screen back title="Book with friends">
        <EmptyState icon="smartphone" title="Link your phone first" body="Rooms are opened from your own wallet." action={<Button title="Link your phone" onPress={() => router.push('/link')} />} />
      </Screen>
    );
  }
  if (!e) {
    return (
      <Screen back>
        <Loading label="Reading the event…" />
      </Screen>
    );
  }
  if (roomsOk.data === false) {
    return (
      <Screen back title="Book with friends">
        <Note tone="warn" title="Rooms aren’t available here yet">This deployment has no rooms contract. Book your own ticket, and friends can book theirs.</Note>
      </Screen>
    );
  }

  const size = valid.length + 1;
  // A US-dollar event's coins load first: until then the button waits (disabled).
  const ready = valid.length === friends.length && valid.length >= 1 && problems.length === 0 && !!coin && !short;
  // "$5 USDT" once a coin is picked for a US-dollar event, else the event's own price ("0.01 BNB").
  const share = e.price === 0n ? null : coin && !coin.native && e.anyUsd ? money(e.price, coin) : priceOf(e);
  const friendsReady = valid.length === friends.length && valid.length >= 1 && problems.length === 0;
  const footerTitle = !friendsReady ? 'Add friends to continue' : short && coin ? `Not enough ${coin.symbol}` : `Review · pay your share ${share ?? '(free)'}`;

  const open = () => {
    if (!coin) return;
    // When the room shows up on chain, the room page opens behind the sheet ("Done" reveals it).
    handoff.open(openRoomSteps(e, wallet, valid, expiresAt, coin), {
      onDone: (r) => {
        if (r.roomId) router.replace(`/room/${r.roomId}`);
      },
    });
  };

  return (
    <Screen
      back
      tint={e.theme.tint}
      title="Book with friends"
      footer={<Button title={footerTitle} size="lg" full disabled={!ready} onPress={open} />}
    >
      <Card style={{ flexDirection: 'row', gap: space.md, alignItems: 'center' }}>
        <Cover theme={e.theme} size={56} radius={radius.md} />
        <View style={{ flex: 1 }}>
          <Txt variant="heading" numberOfLines={2}>
            {e.name}
          </Txt>
          <Txt variant="small">
            {formatDateTime(e.startsAt)} · {e.price === 0n ? 'Free' : `${priceOf(e)} each`}
          </Txt>
        </View>
      </Card>

      <View style={{ marginTop: space.lg }}>
        <Note tone="info" icon="users" title="All or nothing">
          Everyone gets a ticket when the last friend joins; otherwise everyone gets 100% back.
        </Note>
      </View>

      <SectionTitle right={<Txt variant="small">{`${valid.length} of ${MAX_ROOM_FRIENDS}`}</Txt>}>Friends</SectionTitle>
      <View style={{ gap: space.md }}>
        {friends.map((f, i) => (
          <View key={i} style={{ flexDirection: 'row', gap: space.sm, alignItems: 'flex-start' }}>
            <View style={{ flex: 1 }}>
              <AddressField value={f} onChange={(v) => setFriends((xs) => xs.map((x, j) => (j === i ? v : x)))} placeholder={`Friend ${i + 1}: 0x… address`} scanTitle="Scan your friend’s wallet QR" />
              {parsed[i] && <FriendStatus address={parsed[i]!} host={wallet} duplicate={parsed.findIndex((p) => p && sameAddress(p, parsed[i])) !== i} />}
            </View>
            {friends.length > 1 && <IconButton name="x" label={`Remove friend ${i + 1}`} onPress={() => setFriends((xs) => xs.filter((_, j) => j !== i))} style={{ marginTop: 4 }} />}
          </View>
        ))}
        {friends.length < MAX_ROOM_FRIENDS && (
          <Button title="Add another friend" icon="plus" variant="ghost" size="sm" onPress={() => setFriends((xs) => [...xs, ''])} style={{ alignSelf: 'flex-start' }} />
        )}
        <Txt variant="small">Ask friends to show their wallet QR (Profile → My wallet) or paste their address. Zylo never looks people up by name.</Txt>
      </View>

      <SectionTitle>Room closes after</SectionTitle>
      <View style={{ flexDirection: 'row', gap: space.sm }}>
        {EXPIRY_CHOICES.map((c) => {
          const on = c.id === expiry;
          return <Button key={c.id} title={c.label} size="sm" variant={on ? 'primary' : 'secondary'} onPress={() => setExpiry(c.id)} style={{ flex: 1 }} />;
        })}
      </View>
      <Txt variant="small" style={{ marginTop: space.sm }}>
        {expiresAt < e.now + EXPIRY_CHOICES.find((c) => c.id === expiry)!.seconds
          ? `Capped at the end of sales: ${formatDateTime(expiresAt)}.`
          : `Friends have until ${formatDateTime(expiresAt)} (${formatDuration(expiresAt - e.now)}).`}
      </Txt>

      {pay.multi && (
        <>
          <SectionTitle>Your share</SectionTitle>
          <PayWithPicker pay={pay} amount={e.price} hint="Priced in US dollars. Each friend picks their own coin when they join." />
        </>
      )}
      {e.anyUsd && !coin && !!pay.error && (
        <View style={{ marginTop: space.lg }}>
          <Note tone="bad" title="Couldn’t read the accepted coins">
            {friendlyError(pay.error)}
          </Note>
        </View>
      )}

      <SectionTitle>Summary</SectionTitle>
      <ListGroup>
        <ListRow icon="users" label="Seats held" value={`${size} (you + ${plural(valid.length, 'friend')})`} />
        <ListRow icon="credit-card" label="You pay now" value={share ?? 'Free'} detail="Only your own share. Each friend pays theirs from their own wallet." />
        <ListRow
          icon="rotate-ccw"
          label="If it doesn’t fill"
          value="100% back"
          detail={`After it closes anyone can dissolve the room; everyone who paid claims a full refund${e.anyUsd ? ', in the coin they paid with' : ''}.`}
        />
        <ListRow icon="user-check" label="Limits" value={`${e.perWalletCap} per wallet`} detail="Each seat counts against that person’s limit while the room is open." />
      </ListGroup>

      {problems.length > 0 && valid.length > 0 && (
        <View style={{ marginTop: space.lg }}>
          <Note tone="warn" title="Not ready yet">
            {problems.map((p) => `• ${p.charAt(0).toUpperCase()}${p.slice(1)}`).join('\n')}
          </Note>
        </View>
      )}
    </Screen>
  );
}

function FriendStatus({ address, host, duplicate }: { address: Address; host: Address; duplicate: boolean }) {
  const agent = useLive(`agent:${address}`, () => isAgentIdHolder(address), { minIntervalMs: 10_000 });
  if (sameAddress(address, host)) return <Chip label="That’s you: the host always has a seat" tone="warn" />;
  if (duplicate) return <Chip label="Listed twice" tone="warn" />;
  return (
    <View style={{ flexDirection: 'row', marginTop: 6 }}>
      {agent.data === undefined ? (
        <Chip label="Checking Agent ID…" />
      ) : agent.data ? (
        <Chip label="Agent ID verified" tone="ok" icon="check" />
      ) : (
        <Chip label="No Agent ID: they won’t be able to join" tone="bad" />
      )}
    </View>
  );
}
