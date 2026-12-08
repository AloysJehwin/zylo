/**
 * One exchange with the agent: the guest's request, what the agent understood, the trace of the
 * work it did, and the result (a plan, a choice, events, tickets, help, or a booking that landed).
 */
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import type { TicketWithEvent } from '@zylo/sdk/browser';
import { EventCard, priceText, saleChip } from '../EventCard';
import { Button, Card, Icon, ListGroup, ListRow, Note, Txt } from '../ui';
import { formatDateTime, formatDay, plural } from '../../lib/format';
import { useAgent, type AgentResult, type AgentTurn } from '../../state/agent';
import { color, font, radius, space } from '../../theme/tokens';
import { SuggestionChip } from './Composer';
import { PlanCard } from './PlanCard';
import { Trace } from './Trace';

export function AgentMark({ label = 'Agent' }: { label?: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <View style={styles.mark}>
        <Icon name="zap" size={12} color={color.text} />
      </View>
      <Txt variant="caps">{label.toUpperCase()}</Txt>
    </View>
  );
}

function Notes({ lines }: { lines: string[] }) {
  if (lines.length === 0) return null;
  return (
    <View style={{ gap: 4 }}>
      {lines.map((l, i) => (
        <Txt key={i} variant="small">
          {l}
        </Txt>
      ))}
    </View>
  );
}

function ticketState(t: TicketWithEvent): { value: string; tone?: 'ok' | 'warn' | 'bad' } {
  if (t.status === 'Redeemed') return { value: 'Checked in', tone: 'ok' };
  if (t.status === 'Returned') return { value: 'Returned' };
  if (t.status === 'Refunded') return { value: 'Refunded' };
  if (t.canClaimRefund) return { value: 'Refund available', tone: 'bad' };
  return { value: 'Active', tone: 'ok' };
}

const EXAMPLES = ['Book 2 seats for the community call', 'Free events this weekend', 'Watch the launch and book when seats open', 'My tickets'];

function Result({ turn, result }: { turn: AgentTurn; result: AgentResult }) {
  const agent = useAgent();
  switch (result.kind) {
    case 'help':
      return (
        <Card style={{ gap: space.md }}>
          <Txt variant="heading">I book Zylo events for you</Txt>
          <View style={{ gap: 6 }}>
            <Txt variant="small">Tell me an event, how many seats and how you’d like to pay. I find it on chain and check every rule the contract enforces: your Agent ID, the sale window, the seats, your limit, your balance and the refund terms.</Txt>
            <Txt variant="small">If it can’t be booked yet, I watch it and tell you the moment it can.</Txt>
            <Txt variant="small">I run on this phone and never sign: you approve each booking once, in your own wallet.</Txt>
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
            {EXAMPLES.map((x) => (
              <SuggestionChip key={x} label={x} onPress={() => agent.ask(x)} />
            ))}
          </View>
        </Card>
      );
    case 'link':
      return (
        <Note tone="info" icon="smartphone" title="Link your phone first" action={<Button size="sm" title="Link your phone" icon="smartphone" onPress={() => router.push('/link')} />}>
          {result.reason}
        </Note>
      );
    case 'tickets': {
      const all = result.tickets;
      if (all.length === 0) {
        return (
          <Note tone="info" icon="tag" title="No tickets on this wallet yet" action={<Button size="sm" variant="secondary" title="Find events" icon="search" onPress={() => agent.ask('Upcoming events')} />}>
            Ask me to book one and it shows up here.
          </Note>
        );
      }
      const active = all.filter((t) => t.status === 'Active');
      const shown = [...active, ...all.filter((t) => t.status !== 'Active')].slice(0, 6);
      return (
        <View style={{ gap: space.md }}>
          <Txt variant="body">
            {`You hold ${plural(active.length, 'active ticket')}${all.length > active.length ? ` and ${plural(all.length - active.length, 'past one')}` : ''}.`}
          </Txt>
          <ListGroup>
            {shown.map((t) => {
              const s = ticketState(t);
              return (
                <ListRow
                  key={String(t.ticketId)}
                  icon="credit-card"
                  longLabel
                  label={`#${t.ticketId} · ${t.eventName}`}
                  value={s.value}
                  tone={s.tone}
                  detail={formatDateTime(t.startsAt)}
                  chevron
                  onPress={() => router.push(`/ticket/${t.ticketId}`)}
                />
              );
            })}
          </ListGroup>
          {all.length > shown.length && <Button size="sm" variant="secondary" title={`See all ${all.length} in Tickets`} onPress={() => router.push('/tickets')} />}
        </View>
      );
    }
    case 'find':
      return (
        <View style={{ gap: space.sm }}>
          <Notes lines={result.notes} />
          <View>
            {result.events.map((e) => (
              <View key={String(e.eventId)}>
                <EventCard e={e} />
                {!e.isPast && e.saleState !== 'canceled' && (
                  <View style={{ paddingBottom: space.md }}>
                    <Button size="sm" variant="secondary" icon="zap" title="Plan booking" accessibilityLabel={`Plan booking for ${e.name}`} onPress={() => agent.planEvent(e, result.intent)} />
                  </View>
                )}
              </View>
            ))}
          </View>
        </View>
      );
    case 'choose':
      return (
        <View style={{ gap: space.md }}>
          <Txt variant="heading">Which one?</Txt>
          <Notes lines={result.notes} />
          <ListGroup>
            {result.events.map((e) => (
              <ListRow
                key={String(e.eventId)}
                longLabel
                label={e.name}
                value={priceText(e)}
                detail={`${formatDay(e.startsAt)} · ${saleChip(e).label}`}
                chevron
                onPress={() => agent.planEvent(e, result.intent)}
              />
            ))}
          </ListGroup>
        </View>
      );
    case 'none':
      return (
        <Note tone="warn" icon="search" title="Nothing matched">
          <View style={{ gap: space.sm }}>
            <Notes lines={result.notes.length > 0 ? result.notes : ['No upcoming event fits that request.']} />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
              <SuggestionChip label="Events this week" onPress={() => agent.ask('Events this week')} />
              <SuggestionChip label="Upcoming events" onPress={() => agent.ask('Upcoming events')} />
            </View>
          </View>
        </Note>
      );
    case 'plan':
      return <PlanCard turn={turn} result={result} />;
    case 'booked': {
      const [first] = result.ticketIds;
      const ids = result.ticketIds.map((id) => `#${id}`);
      const title =
        ids.length === 0 ? `Booked: ${result.eventName}` : ids.length === 1 ? `Booked: Ticket ${ids[0]} for ${result.eventName}` : `Booked: Tickets ${ids.slice(0, -1).join(', ')} and ${ids[ids.length - 1]} for ${result.eventName}`;
      return (
        <Card style={{ gap: space.md, borderColor: color.ok }}>
          <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'center' }}>
            <View style={[styles.mark, { width: 32, height: 32, borderRadius: 16, backgroundColor: color.okSoft }]}>
              <Icon name="check" size={17} color={color.ok} />
            </View>
            <Txt variant="heading" style={{ flex: 1 }} accessibilityLiveRegion="polite">
              {title}
            </Txt>
          </View>
          <Txt variant="small">Your wallet confirmed it and the chain recorded it. The ticket stays in your wallet: it can’t be transferred or resold.</Txt>
          <Button title={ids.length > 1 ? 'Show first ticket' : 'Show ticket'} icon="credit-card" onPress={() => router.push(first != null ? `/ticket/${first}` : '/tickets')} />
        </Card>
      );
    }
    case 'failed':
      return (
        <Note tone="bad" title="That didn’t work" action={turn.spec ? <Button size="sm" variant="secondary" title="Try again" icon="refresh-cw" onPress={() => agent.retry(turn.id)} /> : undefined}>
          {result.message}
        </Note>
      );
  }
}

export function TurnView({ turn, latest }: { turn: AgentTurn; latest: boolean }) {
  const [open, setOpen] = useState<boolean | null>(null);
  const expanded = open ?? (latest || turn.running);
  const checks = turn.rows.filter((r) => r.key.startsWith('check:'));
  const passed = checks.filter((r) => r.status === 'ok').length;
  const summary = [plural(turn.rows.length, 'step'), checks.length > 0 ? `${passed} of ${checks.length} checks passed` : null].filter(Boolean).join(' · ');

  return (
    <View style={{ gap: space.md, marginTop: space.xxl }}>
      {turn.request !== null && (
        <View style={styles.request} accessibilityLabel={`You asked: ${turn.request}`}>
          <Txt variant="body">{turn.request}</Txt>
        </View>
      )}
      <AgentMark />
      {turn.understood && (
        <Txt variant="small">
          <Txt variant="small" style={{ fontFamily: font.semibold, color: color.text }}>
            Understood:{' '}
          </Txt>
          {turn.understood}
        </Txt>
      )}
      {turn.rows.length > 0 &&
        (expanded ? (
          <View style={{ gap: space.sm }}>
            <Trace rows={turn.rows} />
            {!turn.running && (
              <Pressable onPress={() => setOpen(false)} accessibilityRole="button" accessibilityLabel="Hide the steps" hitSlop={8} style={{ alignSelf: 'flex-start' }}>
                <Txt variant="label">Hide steps</Txt>
              </Pressable>
            )}
          </View>
        ) : (
          <Pressable
            onPress={() => setOpen(true)}
            accessibilityRole="button"
            accessibilityLabel={`Show the steps: ${summary}`}
            style={({ pressed }) => [styles.summary, pressed && { backgroundColor: color.surfacePressed }]}
          >
            <Icon name="list" size={15} />
            <Txt variant="small" style={{ flex: 1 }}>
              {summary}
            </Txt>
            <Txt variant="label" style={{ color: color.text }}>
              Show
            </Txt>
          </Pressable>
        ))}
      {turn.result && <Result turn={turn} result={turn.result} />}
    </View>
  );
}

const styles = StyleSheet.create({
  mark: { width: 22, height: 22, borderRadius: 11, backgroundColor: color.surfaceStrong, alignItems: 'center', justifyContent: 'center' },
  request: {
    alignSelf: 'flex-end',
    maxWidth: '86%',
    backgroundColor: color.surfaceStrong,
    borderRadius: radius.lg,
    borderBottomRightRadius: radius.sm,
    paddingHorizontal: space.lg,
    paddingVertical: 10,
  },
  summary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderRadius: radius.md,
    backgroundColor: color.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairline,
  },
});
