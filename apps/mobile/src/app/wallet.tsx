/** "My wallet": an address-only QR so friends can invite this wallet to a room. */
import { useState } from 'react';
import { useWindowDimensions, View } from 'react-native';
import { QrCode } from '../components/QrCode';
import { Screen } from '../components/Screen';
import { useShareSheet } from '../components/ShareSheet';
import { Button, EmptyState, Note, Txt } from '../components/ui';
import { copyText } from '../lib/share';
import { useSession } from '../state/session';
import { color, radius, space } from '../theme/tokens';
import { router } from 'expo-router';

export default function WalletScreen() {
  const { wallet } = useSession();
  const { width } = useWindowDimensions();
  const [copied, setCopied] = useState(false);
  const shareSheet = useShareSheet();
  if (!wallet) {
    return (
      <Screen back title="My wallet">
        <EmptyState icon="credit-card" title="No wallet linked" action={<Button title="Link your phone" onPress={() => router.replace('/link')} />} />
      </Screen>
    );
  }
  const size = Math.min(width - space.xl * 2 - 32, 300);
  return (
    <Screen back title="My wallet" subtitle="Friends scan this to invite you to a room.">
      <View style={{ alignItems: 'center', gap: space.lg }}>
        <View style={{ padding: 16, borderRadius: radius.xl, backgroundColor: '#fff' }}>
          <QrCode value={wallet} size={size} />
        </View>
        <Txt variant="mono" selectable style={{ textAlign: 'center', fontSize: 14, lineHeight: 20, paddingHorizontal: space.lg }}>
          {wallet}
        </Txt>
        <View style={{ flexDirection: 'row', gap: space.sm }}>
          <Button
            title={copied ? 'Copied' : 'Copy address'}
            icon={copied ? 'check' : 'copy'}
            variant="secondary"
            onPress={() =>
              void copyText(wallet).then((ok) => {
                setCopied(ok);
                setTimeout(() => setCopied(false), 1500);
              })
            }
          />
          <Button title="Share" icon="share" variant="secondary" onPress={() => shareSheet.open(wallet, 'My wallet address')} />
        </View>
        <Note tone="info" icon="eye">
          The QR holds only your public address. Never share a private key or recovery phrase; Zylo will never ask for one.
        </Note>
        <Txt variant="small" style={{ color: color.textFaint, textAlign: 'center' }}>
          Anyone can see what an address holds on a public chain.
        </Txt>
      </View>
      {shareSheet.sheet}
    </Screen>
  );
}
