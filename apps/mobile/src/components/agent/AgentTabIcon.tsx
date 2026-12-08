import { View } from 'react-native';
import { useAgent } from '../../state/agent';
import { color } from '../../theme/tokens';
import { Icon } from '../ui';

/** The Agent tab's icon, with a dot while a watched event can be booked. */
export function AgentTabIcon({ tint, size }: { tint: unknown; size: number }) {
  const { ready } = useAgent();
  return (
    <View>
      <Icon name="zap" size={size - 2} color={typeof tint === 'string' ? tint : undefined} />
      {ready.length > 0 && (
        <View
          accessible={false}
          importantForAccessibility="no"
          style={{ position: 'absolute', top: -2, right: -4, width: 9, height: 9, borderRadius: 5, backgroundColor: color.ok, borderWidth: 1.5, borderColor: color.bg }}
        />
      )}
    </View>
  );
}
