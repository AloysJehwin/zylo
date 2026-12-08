import { router, useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { cancelLine, isSettled, NO_REFUNDS, refundLine } from '../../chain/policy';
import { refundAction, returnAction } from '../../chain/actions';
import { Countdown } from '../../components/Countdown';
import { Cover } from '../../components/Cover';
import { Screen } from '../../components/Screen';
import { Button, Card, Chip, EmptyState, Icon, ListGroup, ListRow, Loading, Note, SectionTitle, Txt } from '../../components/ui';
import { formatDateTime, formatLongDate, formatTime, parseId, percent, shortAddress } from '../../lib/format';
import { money } from '../../lib/money';
import { useNow } from '../../state/chain';
import { useHandoff } from '../../state/handoff';
import { useEvent, useTickets } from '../../state/queries';
import { useSession } from '../../state/session';
import { color, radius, space } from '../../theme/tokens';

export default function TicketScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const ticketId = parseId(params.id);
  const session = useSession();
  const handoff = useHandoff();
  const now = useNow();
  const wallet = session.wallet;
  const tickets = useTickets(wallet);
  const t = tickets.data?.find((x) => x.ticketId === ticketId);
  const ev = useEvent(t?.eventId ?? null);
  const e = ev.data;

  if (!ticketId) {
    return (
      <Screen back>
        <EmptyState icon="alert-circle" title="Ticket not found" />
      </Screen>
    );
  }
  if (!wallet) {
    return (
      <Screen back>
        <EmptyState icon="smartphone" title="Link your phone first" body="Tickets are read from your wallet." action={<Button title="Link your phone" onPress={() => router.push('/link')} />} />
      </Screen>
    );
  }
  if (!t) {
    return (
      <Screen back>
        {tickets.data ? (
          <EmptyState icon="tag" title={`Ticket #${ticketId} isn’t in this wallet`} body={`Signed in as ${shortAddress(wallet)}. Tickets can’t be transferred, so only the wallet that booked it can see it.`} />
        ) : (
          <Loading label="Reading your tickets…" />
        )}
      </Screen>
    );
  }

  const canceled = e?.canceled ?? t.canClaimRefund;
  const active = t.status === 'Active';
  const returnsOpen = active && !canceled && now <= t.returnsCloseAt && t.canReturn;
  const canAct = session.signedIn;
  // Returns and refunds go back in the coin the ticket was paid with.
  const coin = t.paidToken;

  const statusText =
    t.status === 'Redeemed' ? 'Checked in' : t.status === 'Returned' ? 'Returned' : t.status === 'Refunded' ? 'Refunded' : canceled ? 'Event canceled' : 'Active';
  const statusTone = t.status === 'Redeemed' ? 'ok' : t.status === 'Active' ? (canceled ? 'bad' : 'ok') : 'neutral';

  const footer =
    canAct && active && !canceled && e ? (
      <Button
        title="Check in at the door"
        icon="maximize"
        size="lg"
        full
        onPress={() => router.push({ pathname: '/checkin', params: { ticket: String(t.ticketId) } })}
      />
    ) : canAct && active && canceled && e ? (
      <Button title={`Claim 100% refund${e.price > 0n ? ` · ${money(e.price, coin)}` : ''}`} size="lg" full onPress={() => handoff.open(refundAction(t.ticketId, e, wallet, coin))} />
    ) : null;

  return (
    <Screen back tint={e?.theme.tint} refreshing={tickets.refreshing} onRefresh={() => void tickets.refresh()} footer={footer}>
      <Card padded={false} style={{ overflow: 'hidden' }}>
        <View style={{ flexDirection: 'row', gap: space.lg, padding: space.lg, alignItems: 'center' }}>
          {e && <Cover theme={e.theme} size={84} radius={radius.md} />}
          <View style={{ flex: 1, gap: 4 }}>
            <Txt variant="caps">Ticket #{String(t.ticketId)}</Txt>
            <Txt variant="cardTitle" numberOfLines={3}>
              {t.eventName || `Event #${t.eventId}`}
            </Txt>
            <Chip label={statusText} tone={statusTone} />
          </View>
        </View>
        <View style={{ borderTopWidth: 1, borderStyle: 'dashed', borderColor: color.hairlineStrong }} />
        <View style={{ padding: space.lg, gap: 4 }}>
          <Txt variant="heading">{formatLongDate(t.startsAt)}</Txt>
          <Txt variant="bodyMuted">
            {formatTime(t.startsAt)}
            {e?.venue ? ` · ${e.venue}` : ''}
          </Txt>
          {!coin.native && t.price > 0n && (
            <Txt variant="small" style={{ marginTop: 6, color: color.text }}>
              {t.paymentNote}
            </Txt>
          )}
          <Txt variant="small" style={{ marginTop: 6 }}>
            Held by {shortAddress(wallet, 6)}. Only this wallet can attend or return it.
          </Txt>
        </View>
      </Card>

      <View style={{ gap: space.md, marginTop: space.xl }}>
        {t.status === 'Redeemed' && <Note tone="ok" icon="check-circle" title="You’re checked in">This ticket was used at the door. Enjoy the event.</Note>}
        {t.status === 'Returned' && <Note tone="info" title="Returned">You returned this ticket and the seat went back to the line.</Note>}
        {t.status === 'Refunded' && (
          <Note tone="info" title="Refunded">{`The event was canceled and this ticket was refunded in full${!coin.native && t.price > 0n ? ` in ${coin.symbol}` : ''}.`}</Note>
        )}
        {active && canceled && (
          <Note tone="bad" title="The event was canceled">{`This ticket gets 100% back${!coin.native && t.price > 0n ? ` in ${coin.symbol}` : ''}, no fee. Claim it from your wallet below.`}</Note>
        )}
        {!canAct && active && (
          <Note tone="warn" title="This phone isn’t linked" action={<Button size="sm" variant="secondary" title="Link phone" onPress={() => router.push('/link')} />}>
            Link this phone to return the ticket or check in.
          </Note>
        )}
      </View>

      {active && !canceled && e && (
        <>
          <SectionTitle>Return</SectionTitle>
          {returnsOpen ? (
            <Card style={{ gap: space.md }}>
              <ListGroup style={{ backgroundColor: 'transparent', borderWidth: 0 }}>
                <ListRow label="You get back" value={e.price === 0n ? 'Nothing (free ticket)' : money(e.refundOnReturn, coin)} tone="ok" />
                <ListRow label="Return fee" value={e.price === 0n || e.returnFeeBps === 0 ? 'None' : `${money(e.price - e.refundOnReturn, coin)} (${percent(e.returnFeeBps)})`} />
                <ListRow label="Returns close" value={formatDateTime(t.returnsCloseAt)} right={<Countdown until={t.returnsCloseAt} style={{ color: color.textMuted, fontSize: 13 }} expired="closed" />} />
              </ListGroup>
              <Txt variant="small">
                {`Returning is final. The seat goes to the next wallet on the waitlist, or back on sale.${e.price > 0n && !coin.native ? ` Your refund comes back in ${coin.symbol}.` : ''}`}
              </Txt>
              {canAct && <Button title="Return this ticket" variant="secondary" icon="corner-down-left" onPress={() => handoff.open(returnAction(t.ticketId, e, wallet, coin))} />}
            </Card>
          ) : (
            <Note tone="info" icon="lock" title="Returns are closed">
              {`The return window ended ${formatDateTime(t.returnsCloseAt)}. The ticket stays valid. ${cancelLine(e)}`}
            </Note>
          )}
        </>
      )}

      {e && (
        <>
          <SectionTitle>Policy</SectionTitle>
          <ListGroup>
            <ListRow icon="rotate-ccw" label="Refunds" detail={refundLine(e)} />
            {active && <ListRow icon="alert-triangle" label="If canceled" value={isSettled(e) ? 'No refund' : '100% back'} detail={isSettled(e) ? NO_REFUNDS : null} />}
            <ListRow icon="lock" label="Transfers" value="Not allowed" />
            <ListRow icon="calendar" label="Event page" chevron onPress={() => router.push(`/event/${e.eventId}`)} />
          </ListGroup>
        </>
      )}

      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', marginTop: space.xl }}>
        <Icon name="info" size={14} color={color.textFaint} />
        <Txt variant="small" style={{ flex: 1, color: color.textFaint }}>
          Ticket records are public on BNB Chain and tied to your wallet address.
        </Txt>
      </View>
    </Screen>
  );
}
