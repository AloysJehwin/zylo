import Feather from '@expo/vector-icons/Feather';
import { Tabs } from 'expo-router/js-tabs';
import { Platform, StyleSheet } from 'react-native';
import { AgentTabIcon } from '../../components/agent/AgentTabIcon';
import { decorative } from '../../components/ui';
import { haptic } from '../../lib/haptics';
import { AgentProvider } from '../../state/agent';
import { color, font } from '../../theme/tokens';

type IconName = React.ComponentProps<typeof Feather>['name'];

const icon =
  (name: IconName) =>
  ({ color: c, size }: { color: unknown; size: number }) => <Feather {...decorative} name={name} size={size - 2} color={typeof c === 'string' ? c : undefined} />;

export default function TabsLayout() {
  return (
    <AgentProvider>
      <TabBar />
    </AgentProvider>
  );
}

function TabBar() {
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: color.text,
        tabBarInactiveTintColor: color.textFaint,
        tabBarStyle: {
          backgroundColor: Platform.OS === 'web' ? 'rgba(14,15,17,0.96)' : 'rgba(14,15,17,0.98)',
          borderTopColor: color.hairline,
          borderTopWidth: StyleSheet.hairlineWidth,
        },
        tabBarLabelStyle: { fontFamily: font.medium, fontSize: 11 },
        sceneStyle: { backgroundColor: color.bg },
      }}
      screenListeners={{ tabPress: () => haptic.select() }}
    >
      <Tabs.Screen name="index" options={{ title: 'Discover', tabBarIcon: icon('compass') }} />
      <Tabs.Screen name="agent" options={{ title: 'Agent', tabBarIcon: ({ color: c, size }) => <AgentTabIcon tint={c} size={size} /> }} />
      <Tabs.Screen name="tickets" options={{ title: 'Tickets', tabBarIcon: icon('tag') }} />
      <Tabs.Screen name="rooms" options={{ title: 'Rooms', tabBarIcon: icon('users') }} />
      <Tabs.Screen name="profile" options={{ title: 'Profile', tabBarIcon: icon('user') }} />
    </Tabs>
  );
}
