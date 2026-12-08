import { router } from 'expo-router';
import { Pressable, View } from 'react-native';
import { color, font, space } from '../../theme/tokens';
import { Icon, Txt, styles as ui } from '../ui';

/** A small way into the Agent tab from Discover. */
export function AskAgentEntry() {
  return (
    <Pressable
      onPress={() => router.push('/agent')}
      accessibilityRole="button"
      accessibilityLabel="Ask the booking agent"
      style={({ pressed }) => [ui.card, { flexDirection: 'row', gap: space.md, alignItems: 'center', padding: space.lg, marginBottom: space.xl }, pressed && { backgroundColor: color.surfacePressed }]}
    >
      <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: color.surfaceStrong, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="zap" color={color.text} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Txt style={{ fontFamily: font.semibold }}>Ask the agent</Txt>
        <Txt variant="small">“Book the community call with BNB.” It checks every rule; you approve once in your wallet.</Txt>
      </View>
      <Icon name="chevron-right" color={color.textFaint} />
    </Pressable>
  );
}
