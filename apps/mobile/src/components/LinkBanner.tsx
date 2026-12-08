import { router } from 'expo-router';
import { View } from 'react-native';
import { useSession } from '../state/session';
import { color, space } from '../theme/tokens';
import { Button, Card, Icon, Txt } from './ui';

/** Shown while the app is browse-only: explains why and leads to linking. */
export function LinkBanner({ reason = 'book, join rooms and check in at the door' }: { reason?: string }) {
  const s = useSession();
  if (s.signedIn || s.status === 'loading') return null;
  const pending = (s.status === 'pending' && s.phoneKey) || (s.status === 'signed-out' && s.pendingLink);
  const title =
    s.status === 'expired' ? 'Your phone key expired' : s.status === 'replaced' ? 'Another device is linked' : pending ? 'Waiting for your wallet' : 'You’re browsing';
  const body =
    s.status === 'expired'
      ? 'Approve this phone again to keep booking and checking in.'
      : s.status === 'replaced'
        ? 'Your wallet approved a different phone key. Link this phone again to use it.'
        : pending
          ? 'Approve this phone from your wallet to finish signing in.'
          : `Link your phone to your Agentic Wallet to ${reason}.`;
  return (
    <Card style={{ flexDirection: 'row', gap: space.md, alignItems: 'center', marginBottom: space.xl }}>
      <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: color.surfaceStrong, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name={pending ? 'clock' : 'smartphone'} color={color.text} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Txt style={{ fontFamily: 'Inter_600SemiBold' }}>{title}</Txt>
        <Txt variant="small">{body}</Txt>
      </View>
      <Button size="sm" title={pending ? 'Continue' : 'Link'} onPress={() => router.push('/link')} />
    </Card>
  );
}
