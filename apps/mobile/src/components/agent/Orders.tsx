/**
 * Standing orders on the Agent tab: a highlighted card for each one that can be booked now, and
 * the list of everything the agent is watching. Approving still goes through the wallet handoff.
 */
import { router } from 'expo-router';
import { View } from 'react-native';
import { Button, Card, ListGroup, ListRow, LiveDot, SectionTitle, Txt } from '../ui';
import { plural, relative } from '../../lib/format';
import { money } from '../../lib/money';
import { useAgent } from '../../state/agent';
import { useSession } from '../../state/session';
import { color, space } from '../../theme/tokens';

export function ReadyOrders() {
  const agent = useAgent();
  const session = useSession();
  if (agent.ready.length === 0) return null;
  const signedIn = session.signedIn && !!session.wallet;
  return (
    <View style={{ gap: space.md, marginBottom: space.xl }} accessibilityLiveRegion="polite">
      {agent.ready.map((o) => {
        const c = agent.checks[o.id];
        const e = c?.event;
        const plan = c?.plan;
        if (!e || !plan) return null;
        const total = plan.total === 0n ? 'free' : money(plan.total, e.token);
        return (
          <Card key={o.id} style={{ gap: space.md, borderColor: color.ok, backgroundColor: color.okSoft }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <LiveDot />
              <Txt variant="caps" style={{ color: color.ok }}>
                SEATS ARE OPEN
              </Txt>
            </View>
            <View style={{ gap: 4 }}>
              <Txt variant="heading" accessibilityRole="header">{`Seats are open for ${e.name}`}</Txt>
              <Txt variant="small">{`${plural(plan.quantity, 'ticket')} · ${total}${c.coin && e.anyUsd ? ` in ${c.coin.symbol}` : ''}. I re-checked everything on the latest block. You asked: “${o.request}”`}</Txt>
            </View>
            {signedIn ? (
              <View style={{ flexDirection: 'row', gap: space.sm }}>
                <Button title="Approve booking" icon="check" onPress={() => agent.approve(e, plan.quantity, c.coin)} style={{ flex: 1 }} />
                <Button title="Stop" variant="secondary" onPress={() => agent.stopWatching(o.id)} accessibilityLabel={`Stop watching ${e.name}`} />
              </View>
            ) : (
              <Button title="Finish linking to book" icon="smartphone" full onPress={() => router.push('/link')} />
            )}
          </Card>
        );
      })}
    </View>
  );
}

export function WatchingList() {
  const agent = useAgent();
  const waiting = agent.orders.filter((o) => !agent.ready.includes(o));
  if (waiting.length === 0) return null;
  const now = Math.floor(Date.now() / 1000);
  return (
    <View>
      <SectionTitle>{`Watching · ${waiting.length}`}</SectionTitle>
      <ListGroup>
        {waiting.map((o) => {
          const c = agent.checks[o.id];
          const v = c?.plan?.verdict;
          const value = c?.error ? 'Can’t check' : v === 'blocked' ? 'Can’t book' : v === 'watch' ? 'Waiting' : 'Checking…';
          const tone = c?.error ? 'warn' : v === 'blocked' ? 'bad' : undefined;
          const reason = c?.error ?? c?.plan?.reason ?? null;
          return (
            <ListRow
              key={o.id}
              icon="eye"
              longLabel
              label={c?.event?.name ?? o.eventName}
              value={value}
              tone={tone}
              detail={[reason, `${plural(o.quantity, 'ticket')} · asked ${relative(Math.floor(o.createdAt / 1000), now)}`].filter(Boolean).join('\n')}
              right={<Button size="sm" variant="ghost" title="Stop" accessibilityLabel={`Stop watching ${o.eventName}`} onPress={() => agent.stopWatching(o.id)} />}
            />
          );
        })}
      </ListGroup>
      <Txt variant="small" style={{ marginTop: space.sm }}>
        I re-check these on new blocks while Zylo is open and tell you here when one can be booked. Nothing is sent without your yes.
      </Txt>
    </View>
  );
}
