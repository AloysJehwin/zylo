import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { sortForDiscover } from '../../chain/reads';
import { AskAgentEntry } from '../../components/agent/AskAgentEntry';
import { EventCard } from '../../components/EventCard';
import { LinkBanner } from '../../components/LinkBanner';
import { Screen } from '../../components/Screen';
import { Avatar, Button, EmptyState, Loading, Note, SectionTitle, Txt } from '../../components/ui';
import { deployment, network, unavailableCopy } from '../../config/network';
import { useChain } from '../../state/chain';
import { useEvents } from '../../state/queries';
import { useSession } from '../../state/session';
import { color } from '../../theme/tokens';
import { friendlyError } from '../../lib/errors';

export default function Discover() {
  const session = useSession();
  const { online } = useChain();
  const events = useEvents();
  const [showPast, setShowPast] = useState(false);
  const { upcoming, past } = sortForDiscover(events.data ?? []);
  const [featured, ...rest] = upcoming;

  const right = session.wallet ? (
    <Pressable onPress={() => router.push('/profile')} accessibilityRole="button" accessibilityLabel="Profile">
      <Avatar address={session.wallet} size={36} />
    </Pressable>
  ) : (
    <Button size="sm" variant="secondary" title="Link phone" icon="smartphone" onPress={() => router.push('/link')} />
  );

  return (
    <Screen title="Discover" subtitle={`Fair booking for Agent ID holders · ${network.label}`} right={right} refreshing={events.refreshing} onRefresh={events.refresh}>
      {!deployment ? (
        <EmptyState icon="cloud-off" {...unavailableCopy()} />
      ) : (
        <>
          {online === false && (
            <View style={{ marginBottom: 16 }}>
              <Note tone="warn" title="Can’t reach the network">{`No answer from ${network.label}. Check your connection and pull to retry.`}</Note>
            </View>
          )}
          <LinkBanner />
          {upcoming.length > 0 && <AskAgentEntry />}
          {events.loading && <Loading label="Reading events from the chain…" />}
          {!!events.error && !events.data && <Note tone="bad" title="Couldn’t load events">{friendlyError(events.error)}</Note>}
          {events.data && upcoming.length === 0 && <EmptyState icon="calendar" title="No upcoming events" body="When organizers publish events they appear here." />}
          {featured && <EventCard e={featured} featured />}
          {rest.length > 0 && (
            <View>
              {rest.map((e) => (
                <EventCard key={String(e.eventId)} e={e} />
              ))}
            </View>
          )}
          {past.length > 0 && (
            <>
              <SectionTitle
                right={
                  <Pressable onPress={() => setShowPast((v) => !v)} accessibilityRole="button">
                    <Txt variant="label" style={{ color: color.text }}>
                      {showPast ? 'Hide' : `Show ${past.length}`}
                    </Txt>
                  </Pressable>
                }
              >
                Past and canceled
              </SectionTitle>
              {showPast && past.map((e) => <EventCard key={String(e.eventId)} e={e} />)}
            </>
          )}
        </>
      )}
    </Screen>
  );
}
