import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { bookSteps, declineOfferAction, joinWaitlistAction } from '../../chain/actions';
import { cancelLine, isSettled, NO_REFUNDS, refundLine } from '../../chain/policy';
import type { EventView } from '../../chain/reads';
import { Countdown } from '../../components/Countdown';
import { Cover } from '../../components/Cover';
import { DateChip } from '../../components/DateChip';
import { priceText, saleChip } from '../../components/EventCard';
import { acceptedCoinsLine, PayWithPicker } from '../../components/PayWithPicker';
import { Screen } from '../../components/Screen';
import { Button, Card, Chip, EmptyState, ListGroup, ListRow, Loading, Note, SectionTitle, Stepper, Txt } from '../../components/ui';
import { deployment } from '../../config/network';
import { formatDateTime, formatSpan, formatLongDate, formatTime, parseId, percent, plural, shortAddress } from '../../lib/format';
import { money } from '../../lib/money';
import { useNow } from '../../state/chain';
import { useHandoff } from '../../state/handoff';
import { usePayWith } from '../../state/payWith';
import { useAllowance, useEvent, useOpenRoomOf, useRoomsOf, useRoomsSupported, useTickets, useWaitlist } from '../../state/queries';
import { useSession } from '../../state/session';
import { dismissWaitMark, recordWaitState, WAIT_COPY, type WaitMark } from '../../state/waitMemory';
import { color, radius, space } from '../../theme/tokens';
import { friendlyError } from '../../lib/errors';

export default function EventScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const eventId = parseId(params.id);
  const ev = useEvent(eventId);
  const e = ev.data;

  if (!deployment || !eventId) {
    return (
      <Screen back>
        <EmptyState icon="alert-circle" title="Event not found" body="This link doesn’t point to a Zylo event." />
      </Screen>
    );
  }
  if (!e) {
    return (
      <Screen back>
        {ev.error ? (
          <EmptyState icon="alert-circle" title="Couldn’t load this event" body={friendlyError(ev.error)} action={<Button title="Try again" variant="secondary" onPress={() => void ev.refresh()} />} />
        ) : (
          <Loading label="Reading the event from the chain…" />
        )}
      </Screen>
    );
  }
  return <EventBody e={e} refreshing={ev.refreshing} onRefresh={() => void ev.refresh()} />;
}

function EventBody({ e, refreshing, onRefresh }: { e: EventView; refreshing: boolean; onRefresh(): void }) {
  const session = useSession();
  const handoff = useHandoff();
  const now = useNow();
  const wallet = session.wallet;
  const allowance = useAllowance(e.eventId, wallet);
  const waitlist = useWaitlist(e.eventId, wallet);
  const tickets = useTickets(wallet);
  const roomsOk = useRoomsSupported().data === true;
  const openRoom = useOpenRoomOf(e.eventId, wallet, roomsOk);
  const myRooms = useRoomsOf(wallet, roomsOk);
  // heldBy / remainingAllowance count paid seats in open rooms too: say so instead of a mystery.
  const roomSeats = (myRooms.data ?? []).filter(
    (r) => r.eventId === e.eventId && r.status === 'Open' && r.members.some((m) => wallet && m.address.toLowerCase() === wallet.toLowerCase() && m.state === 'Joined'),
  );
  const [qty, setQty] = useState(1);
  const [mark, setMark] = useState<WaitMark | null>(null);

  const mine = useMemo(() => (tickets.data ?? []).filter((t) => t.eventId === e.eventId), [tickets.data, e.eventId]);
  const activeMine = mine.filter((t) => t.status === 'Active' || t.status === 'Redeemed');
  const a = allowance.data;
  const w = waitlist.data;
  const s = saleChip(e);
  const settled = isSettled(e);
  const maxQty = Math.max(0, Math.min(a?.remaining ?? 0, e.available));
  const offerLive = w?.state === 'Offered' && w.offerLive;
  // What the next booking costs (a waitlist claim is exactly 1 ticket), and the coin that pays it.
  const buyQty = offerLive ? 1 : qty;
  const pay = usePayWith(e, wallet, deployment?.booking ?? null, e.price * BigInt(buyQty));
  const coin = pay.coin;
  const short = pay.selected?.enough === false;

  useEffect(() => {
    if (qty > Math.max(1, maxQty)) setQty(Math.max(1, maxQty));
  }, [maxQty, qty]);

  // Remember waitlist states so a silent removal reads as "no longer on the waitlist".
  useEffect(() => {
    if (!wallet || !w || !a) return;
    let live = true;
    void recordWaitState(wallet, e.eventId, w.state, a.held).then((m) => live && setMark(m));
    return () => {
      live = false;
    };
  }, [wallet, w, a, e.eventId]);

  const goTickets = { label: 'See my tickets', onPress: () => router.push('/tickets') };
  const book = () => wallet && coin && handoff.open(bookSteps(e, wallet, qty, false, coin), { doneAction: goTickets });
  const claim = () => wallet && coin && handoff.open(bookSteps(e, wallet, 1, true, coin), { doneAction: goTickets });
  const joinWait = () => wallet && handoff.open(joinWaitlistAction(e, wallet));
  const decline = () => wallet && handoff.open(declineOfferAction(e, wallet));

  const canAct = session.signedIn && !!wallet;
  const holder = a?.isAgentIdHolder ?? session.agentId;
  const roomCapable = roomsOk && e.saleState === 'on-sale' && (a?.remaining ?? 0) >= 1 && e.available >= 2;
  const buying = canAct && (offerLive || (e.saleState === 'on-sale' && maxQty > 0));
  const coinsLine = e.anyUsd ? acceptedCoinsLine(pay) : null;
  // A US-dollar event's coins load first: until then the buttons wait (disabled).
  const notEnough = short && coin ? `Not enough ${coin.symbol}` : null;

  // ---------------------------------------------------------------- primary action (footer)
  let footer: ReactNode = null;
  if (!session.signedIn && e.saleState !== 'canceled' && !e.isPast) {
    footer = <Button title={session.wallet ? 'Finish linking to book' : 'Link your phone to book'} icon="smartphone" size="lg" full onPress={() => router.push('/link')} />;
  } else if (canAct && offerLive) {
    footer = <Button title={notEnough ?? `Claim reserved seat · ${priceText(e)}`} size="lg" full disabled={short || !coin} onPress={claim} />;
  } else if (canAct && e.saleState === 'on-sale' && maxQty > 0) {
    const total = e.price * BigInt(qty);
    footer = (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
        <View style={{ flex: 1 }}>
          <Txt variant="caps">{`${plural(qty, 'ticket')}${e.anyUsd && coin ? ` · ${coin.symbol}` : ''}`}</Txt>
          <Txt variant="heading">{total === 0n ? 'Free' : money(total, e.token)}</Txt>
        </View>
        <Button title={notEnough ?? 'Book'} size="lg" disabled={short || !coin} onPress={book} style={{ minWidth: 150 }} />
      </View>
    );
  } else if (canAct && e.saleState === 'sold-out' && w?.state === 'None' && holder && (a?.remaining ?? 0) > 0) {
    footer = <Button title="Join the waitlist" icon="list" size="lg" full onPress={joinWait} />;
  }

  return (
    <Screen back bleedTop tint={e.theme.tint} refreshing={refreshing} onRefresh={onRefresh} footer={footer}>
      <View style={{ marginHorizontal: -space.xl }}>
        <Cover theme={e.theme} radius={0} />
      </View>

      <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'center', marginTop: -36 }}>
        <DateChip at={e.startsAt} accent={e.theme.accent} size="lg" />
      </View>

      <View style={{ gap: 8, marginTop: space.lg }}>
        <Txt variant="hero" accessibilityRole="header">
          {e.name}
        </Txt>
        <Txt variant="bodyMuted">
          {formatLongDate(e.startsAt)} · {formatTime(e.startsAt)}
          {e.venue ? `\n${e.venue}` : ''}
        </Txt>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
          <Chip label={priceText(e)} fg={color.text} bg={color.surfaceStrong} />
          <Chip label={s.label} tone={s.tone} />
          {!e.isPast && e.saleState !== 'canceled' && <Chip label={e.available > 0 ? `${e.available} of ${e.capacity} left` : 'No seats left'} />}
        </View>
        {coinsLine && !(buying && pay.multi) && <Txt variant="small">{coinsLine}</Txt>}
      </View>

      {e.description && (
        <Txt variant="body" style={{ marginTop: space.xl, color: color.textMuted }}>
          {e.description}
        </Txt>
      )}

      {/* ------------------------------------------------ state notes */}
      <View style={{ gap: space.md, marginTop: space.xl }}>
        {e.canceled && (
          <Note tone="bad" icon="x-octagon" title="This event was canceled">
            {settled ? cancelLine(e) : activeMine.length > 0 ? 'Every unused ticket gets 100% back. Claim yours from My tickets.' : 'Every unused ticket gets 100% back.'}
          </Note>
        )}
        {settled && !e.canceled && !e.isPast && e.price > 0n && <Note tone="warn" icon="alert-circle" title={NO_REFUNDS}>{`Settlement started ${formatDateTime(e.settlesAt)}: new bookings are final, even if the event is canceled.`}</Note>}
        {e.paused && !e.canceled && <Note tone="warn" title="Sales are paused">The organizer paused sales. Existing tickets are unaffected.</Note>}
        {!e.organizerActive && !e.canceled && <Note tone="bad" title="Organizer no longer approved">New bookings are stopped. Existing tickets keep their refund rights.</Note>}
        {e.details.hashMatches === false && <Note tone="bad" title="Details don’t match">The event details don’t match the hash the organizer published on chain. Treat the description with care.</Note>}
        {e.saleState === 'upcoming' && (
          <Card style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
            <Txt variant="body" style={{ flex: 1 }}>
              Sales open {formatDateTime(e.salesStart)}
            </Txt>
            <Countdown until={e.salesStart} style={{ color: color.info, fontFamily: 'Inter_600SemiBold' }} expired="now" />
          </Card>
        )}
        {mark && (mark === 'Dropped' || mark === 'OfferEnded') && (
          <Note
            tone="info"
            icon="info"
            title={WAIT_COPY[mark].title}
            action={
              <Button
                size="sm"
                variant="ghost"
                title="OK"
                onPress={() => {
                  if (wallet) void dismissWaitMark(wallet, e.eventId).then(() => setMark(null));
                }}
              />
            }
          >
            {WAIT_COPY[mark].body}
          </Note>
        )}
      </View>

      {/* ------------------------------------------------ you */}
      {wallet && (
        <>
          <SectionTitle>You</SectionTitle>
          <View style={{ gap: space.md }}>
            {holder === false && (
              <Note tone="bad" icon="slash" title="No Agent ID on this wallet">
                Only wallets holding an Agent ID can book Zylo events. That’s what keeps bots and scalpers out.
              </Note>
            )}

            {offerLive && w?.offerExpiry && (
              <Card style={{ gap: space.md, borderColor: color.ok }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
                  <View style={{ flex: 1 }}>
                    <Txt variant="heading">A seat is reserved for you</Txt>
                    <Txt variant="small">Claim exactly 1 ticket at the original price before the offer ends, or it moves to the next wallet.</Txt>
                  </View>
                  <Countdown until={w.offerExpiry} style={{ color: color.ok, fontFamily: 'Inter_600SemiBold', fontSize: 17 }} expired="ended" />
                </View>
                {canAct && (
                  <View style={{ flexDirection: 'row', gap: space.sm }}>
                    <Button title="Claim seat" disabled={short || !coin} onPress={claim} style={{ flex: 1 }} />
                    <Button title="Decline" variant="secondary" onPress={decline} style={{ flex: 1 }} />
                  </View>
                )}
              </Card>
            )}
            {w?.state === 'Offered' && !w.offerLive && <Note tone="warn" title="Your offer ran out">The reserved seat moves to the next wallet in line.</Note>}
            {w?.state === 'Queued' && (
              <Card style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
                <View style={{ width: 44, height: 44, borderRadius: radius.md, backgroundColor: color.infoSoft, alignItems: 'center', justifyContent: 'center' }}>
                  <Txt variant="heading" style={{ color: color.info }}>
                    #{w.position}
                  </Txt>
                </View>
                <View style={{ flex: 1 }}>
                  <Txt variant="heading">You’re on the waitlist</Txt>
                  <Txt variant="small">
                    {w.position} of {w.waitlistLength} in line. When a ticket comes back you get {formatSpan(e.offerWindow)} to claim it.
                  </Txt>
                </View>
              </Card>
            )}

            <ListGroup>
              <ListRow icon="shield" label="Agent ID" value={holder === null ? '…' : holder ? 'Verified' : 'Not found'} tone={holder ? 'ok' : holder === false ? 'bad' : undefined} />
              {a && (
                <ListRow
                  icon="tag"
                  label="Your tickets"
                  value={`${a.held} of ${a.perWalletCap}`}
                  detail={[
                    roomSeats.length > 0 ? `${plural(roomSeats.length, 'seat')} held in your room` : null,
                    !a.isAgentIdHolder
                      ? 'booking needs a wallet that holds an Agent ID'
                      : a.remaining <= 0
                      ? 'you’re at the limit for this event'
                      : offerLive
                        ? 'claim your reserved seat above'
                        : e.available === 0
                        ? `your limit allows ${plural(a.remaining, 'more ticket')}, but it’s sold out right now`
                        : `you can book ${plural(a.remaining, 'more ticket')}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')
                    .replace(/^./, (c) => c.toUpperCase())}
                />
              )}
              {activeMine.map((t) => (
                <ListRow key={String(t.ticketId)} icon="credit-card" label={`Ticket #${t.ticketId}`} value={t.status === 'Redeemed' ? 'Checked in' : 'Active'} tone={t.status === 'Redeemed' ? 'ok' : undefined} chevron onPress={() => router.push(`/ticket/${t.ticketId}`)} />
              ))}
              {openRoom.data != null && <ListRow icon="users" label="Your open room" value={`#${openRoom.data}`} chevron onPress={() => router.push(`/room/${openRoom.data}`)} />}
            </ListGroup>

            {canAct && e.saleState === 'on-sale' && maxQty > 1 && !offerLive && (
              <Card style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
                <View style={{ flex: 1 }}>
                  <Txt variant="heading">Quantity</Txt>
                  <Txt variant="small">Up to {maxQty} for this wallet</Txt>
                </View>
                <Stepper value={qty} min={1} max={maxQty} onChange={setQty} label="Tickets" />
              </Card>
            )}
            {buying && <PayWithPicker pay={pay} amount={e.price * BigInt(buyQty)} hint="Priced in US dollars. Pay with the stablecoin you hold." />}
            {buying && e.anyUsd && !coin && !!pay.error && (
              <Note tone="bad" title="Couldn’t read the accepted coins">
                {friendlyError(pay.error)}
              </Note>
            )}
            {canAct && roomCapable && openRoom.data == null && (
              <Card style={{ gap: space.md }}>
                <View style={{ gap: 4 }}>
                  <Txt variant="heading">Book with friends</Txt>
                  <Txt variant="small">Hold seats for up to 5 friends. Each pays their own share from their own wallet. All or nothing: everyone gets a ticket when the last friend joins; otherwise everyone gets 100% back.</Txt>
                </View>
                <Button title="Open a room" icon="users" variant="secondary" onPress={() => router.push({ pathname: '/room/new', params: { eventId: String(e.eventId) } })} />
              </Card>
            )}
            {canAct && e.saleState === 'sold-out' && w?.state === 'None' && (a?.remaining ?? 0) === 0 && holder && (
              <Note tone="info">You already hold the maximum for this event, so you can’t join the waitlist.</Note>
            )}
          </View>
        </>
      )}

      {/* ------------------------------------------------ policy */}
      <SectionTitle>Details</SectionTitle>
      <ListGroup>
        <ListRow icon="calendar" label="Starts" value={formatDateTime(e.startsAt)} />
        {e.venue && <ListRow icon="map-pin" label="Where" value={e.venue} />}
        <ListRow
          icon="tag"
          label="Price"
          value={priceText(e)}
          detail={e.price > 0n ? `${coinsLine ? `${coinsLine}. ` : ''}Paid into escrow on the contract, not to the organizer directly.` : null}
        />
        <ListRow
          icon="users"
          label="Seats"
          value={`${e.available} of ${e.capacity} left`}
          detail={[e.roomHeld > 0 ? `${e.roomHeld} held by open rooms` : null, e.reservedOffers > 0 ? `${e.reservedOffers} reserved for the waitlist` : null].filter(Boolean).join(' · ') || null}
        />
        <ListRow icon="user-check" label="Limit" value={`${e.perWalletCap} per Agent ID wallet`} detail="Counted across every app, website and assistant." />
        <ListRow icon="clock" label="Sales" value={`${formatDateTime(e.salesStart)} – ${formatDateTime(e.salesEnd)}`} />
      </ListGroup>

      <SectionTitle>Refunds and returns</SectionTitle>
      <ListGroup>
        <ListRow icon="rotate-ccw" label="Policy" detail={refundLine(e)} tone={settled ? 'warn' : undefined} />
        <ListRow icon="corner-down-left" label="Returns close" value={formatDateTime(e.returnsCloseAt)} detail={now > e.returnsCloseAt ? 'The return window has closed.' : null} />
        <ListRow
          icon="percent"
          label="Return fee"
          value={e.price === 0n ? 'None (free)' : e.returnFeeBps === 0 ? 'None' : percent(e.returnFeeBps)}
          detail={e.price > 0n ? `You get ${money(e.refundOnReturn, e.token)} back per returned ticket${e.anyUsd ? ', in the coin you paid with' : ''}.` : null}
        />
        <ListRow icon="dollar-sign" label="Organizer is paid" value={formatDateTime(e.settlesAt)} detail={settled ? 'The organizer may withdraw the money now.' : 'Until then the money stays in escrow.'} />
        <ListRow icon="alert-triangle" label="If canceled" value={settled ? 'No refund' : '100% back'} tone={settled ? 'warn' : undefined} detail={settled ? NO_REFUNDS : 'Every unused ticket gets a full refund, no fee.'} />
        <ListRow icon="list" label="Waitlist" value={e.waitlistLength > 0 ? `${e.waitlistLength} waiting` : 'Open when sold out'} detail={`Returned seats go to the first wallet in line, who gets ${formatSpan(e.offerWindow)} to claim. Wallets that can’t claim are skipped.`} />
        <ListRow icon="lock" label="Transfers" value="Not allowed" detail="Tickets stay in the wallet that booked them. No resale." />
      </ListGroup>

      <SectionTitle>On chain</SectionTitle>
      <ListGroup>
        <ListRow icon="hash" label="Event" value={`#${e.eventId}`} />
        <ListRow icon="user" label="Organizer" value={shortAddress(e.organizer, 6)} detail={e.organizerActive ? 'Approved organizer' : 'No longer approved'} />
        <ListRow
          icon="file-text"
          label="Details"
          value={e.details.hashMatches === true ? 'Verified' : e.details.hashMatches === false ? 'Mismatch' : 'Not verified'}
          tone={e.details.hashMatches === true ? 'ok' : e.details.hashMatches === false ? 'bad' : undefined}
        />
      </ListGroup>
    </Screen>
  );
}
