import { router } from 'expo-router';
import { Screen } from '../components/Screen';
import { Button, EmptyState } from '../components/ui';

export default function NotFound() {
  return (
    <Screen back>
      <EmptyState icon="compass" title="Nothing here" body="This link doesn’t match a screen in Zylo." action={<Button title="Discover events" onPress={() => router.replace('/')} />} />
    </Screen>
  );
}
