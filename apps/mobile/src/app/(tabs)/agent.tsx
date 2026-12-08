/**
 * The booking agent. Ask for an event in plain words; the agent reads the chain, checks every
 * rule the contract enforces, and prepares the booking. The guest approves once, in their own
 * wallet. It runs on this phone: no server, no model.
 */
import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, useRef } from 'react';
import { Animated, Platform, StyleSheet, View, type ScrollViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Composer, SuggestionRow, suggestionsFrom } from '../../components/agent/Composer';
import { ReadyOrders, WatchingList } from '../../components/agent/Orders';
import { AgentMark, TurnView } from '../../components/agent/TurnView';
import { LinkBanner } from '../../components/LinkBanner';
import { Glow } from '../../components/Screen';
import { Button, Card, EmptyState, Icon, Txt, type IconName } from '../../components/ui';
import { deployment, network, unavailableCopy } from '../../config/network';
import { useAgent } from '../../state/agent';
import { useEvents } from '../../state/queries';
import { useSession } from '../../state/session';
import { color, font, space } from '../../theme/tokens';

const HOW: { icon: IconName; title: string; body: string }[] = [
  { icon: 'database', title: 'Reads the chain', body: 'Events, seats, your Agent ID, your limit and your balance, straight from BNB Chain.' },
  { icon: 'check-square', title: 'Checks every rule', body: 'Sale window, per-wallet limit, price, refund terms. Then it simulates the booking.' },
  { icon: 'shield', title: 'You approve once', body: 'Your wallet shows the exact transaction and asks you. Zylo never signs.' },
];

function Intro() {
  return (
    <View style={{ marginTop: space.xxl, gap: space.md }}>
      <AgentMark label="How it works" />
      <Card padded={false}>
        {HOW.map((h, i) => (
          <View key={h.title} style={[styles.how, i > 0 && styles.howBorder]}>
            <View style={styles.howIcon}>
              <Icon name={h.icon} size={16} color={color.text} />
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Txt style={{ fontFamily: font.semibold }}>{h.title}</Txt>
              <Txt variant="small">{h.body}</Txt>
            </View>
          </View>
        ))}
      </Card>
      <Txt variant="small">The agent runs on this phone. No server and no AI model see your request.</Txt>
    </View>
  );
}

export default function AgentScreen() {
  const agent = useAgent();
  const session = useSession();
  const events = useEvents();
  const insets = useSafeAreaInsets();
  const scroll = useRef<ScrollViewInstance>(null);
  const scrollY = useRef(new Animated.Value(0)).current;

  const ask = (text: string) => agent.ask(text);
  // A new turn (typed, or an event picked further down) starts at the top: bring it into view.
  const latestId = agent.turns[0]?.id;
  useEffect(() => {
    if (latestId) scroll.current?.scrollTo({ y: 0, animated: true });
  }, [latestId]);

  const chips = suggestionsFrom(events.data, !!session.wallet);
  const busy = agent.turns.some((t) => t.running);
  const scrimHeight = insets.top + space.md;

  return (
    <View style={{ flex: 1, backgroundColor: color.bg }}>
      <Glow />
      <Animated.ScrollView
        ref={scroll}
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: Platform.OS !== 'web' })}
        scrollEventThrottle={16}
        contentContainerStyle={{ paddingTop: insets.top + space.lg, paddingHorizontal: space.xl, paddingBottom: 48 }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}
      >
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', marginBottom: space.xl, gap: space.md }}>
          <View style={{ flex: 1 }}>
            <Txt variant="hero" accessibilityRole="header">
              Agent
            </Txt>
            <Txt variant="bodyMuted" style={{ marginTop: 4 }}>
              {`Tell it what you want. It reads ${network.label}, checks every rule and prepares the booking. You approve once.`}
            </Txt>
          </View>
          {agent.turns.length > 0 && !busy && <Button size="sm" variant="ghost" title="Clear" accessibilityLabel="Clear the conversation" onPress={agent.clear} />}
        </View>

        {!deployment ? (
          <EmptyState icon="cloud-off" {...unavailableCopy()} />
        ) : (
          <>
            <ReadyOrders />
            <LinkBanner reason="let the agent check your Agent ID, limit and balance, and book" />
            <View style={{ gap: space.md }}>
              <Composer onSubmit={ask} busy={busy} />
              <SuggestionRow items={chips} onPick={ask} />
            </View>
            <WatchingList />
            {agent.turns.length === 0 ? <Intro /> : agent.turns.map((t, i) => <TurnView key={t.id} turn={t} latest={i === 0} />)}
          </>
        )}
      </Animated.ScrollView>
      {insets.top > 0 && (
        <Animated.View pointerEvents="none" style={[styles.scrim, { height: scrimHeight, opacity: scrollY.interpolate({ inputRange: [0, 24], outputRange: [0, 1], extrapolate: 'clamp' }) }]}>
          <LinearGradient colors={[color.bg, color.bg, 'transparent']} locations={[0, insets.top / scrimHeight, 1]} style={StyleSheet.absoluteFill} />
        </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  scrim: { position: 'absolute', top: 0, left: 0, right: 0 },
  how: { flexDirection: 'row', gap: space.md, padding: space.lg, alignItems: 'flex-start' },
  howBorder: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.hairline },
  howIcon: { width: 32, height: 32, borderRadius: 16, backgroundColor: color.surfaceStrong, alignItems: 'center', justifyContent: 'center' },
});
