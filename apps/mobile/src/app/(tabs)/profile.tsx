import { router } from 'expo-router';
import { useState } from 'react';
import { Linking, View } from 'react-native';
import { unlinkPhoneAction } from '../../chain/actions';
import { Screen } from '../../components/Screen';
import { Avatar, Button, Card, Chip, EmptyState, ListGroup, ListRow, Note, SectionTitle, Txt } from '../../components/ui';
import { addressUrl, appInfo, deployment, network } from '../../config/network';
import { formatDateTime, relative, shortAddress } from '../../lib/format';
import { secureStorageKind } from '../../lib/storage';
import { useChain, useNow } from '../../state/chain';
import { useHandoff } from '../../state/handoff';
import { useRoomsSupported } from '../../state/queries';
import { useSession, type SessionStatus } from '../../state/session';
import { color, space } from '../../theme/tokens';

const STATUS: Record<SessionStatus, { label: string; tone: 'ok' | 'warn' | 'bad' | 'info' | 'neutral' }> = {
  loading: { label: 'Checking…', tone: 'neutral' },
  'signed-out': { label: 'Not linked', tone: 'neutral' },
  pending: { label: 'Waiting for approval', tone: 'warn' },
  linked: { label: 'Phone linked', tone: 'ok' },
  expired: { label: 'Key expired', tone: 'bad' },
  replaced: { label: 'Another phone linked', tone: 'warn' },
  'wallet-only': { label: 'Wallet only', tone: 'info' },
};

export default function ProfileScreen() {
  const session = useSession();
  const handoff = useHandoff();
  const { block, online } = useChain();
  const now = useNow(30_000);
  const rooms = useRoomsSupported();
  const [confirmForget, setConfirmForget] = useState(false);
  const wallet = session.wallet;
  const st = STATUS[session.status];
  const keyOnChain = session.onchain;
  const thisPhonesKey = keyOnChain && session.phoneKey && keyOnChain.key.toLowerCase() === session.phoneKey.toLowerCase();

  const unlink = (signOut: boolean) => {
    if (!wallet) return;
    handoff.open(unlinkPhoneAction(wallet, keyOnChain?.key ?? null), signOut
      ? {
          // Unlinking signs this phone out: once the chain shows no key, the local key is wiped too.
          onDone: () => void session.forget(),
          doneAction: { label: 'Back to Discover', onPress: () => router.replace('/') },
        }
      : { onDone: () => session.refresh() });
  };

  const bookingUrl = deployment ? addressUrl(deployment.booking) : null;
  return (
    <Screen title="Profile">
      {!wallet ? (
        <EmptyState
          icon="user"
          title="No wallet linked"
          body="Zylo has no accounts. Link this phone to your wallet: it reads your tickets from the chain and checks you in at the door."
          action={<Button title="Link your phone" icon="smartphone" onPress={() => router.push('/link')} />}
        />
      ) : (
        <>
          <Card style={{ alignItems: 'center', gap: space.md, paddingVertical: space.xxl }}>
            <Avatar address={wallet} size={64} />
            <Txt variant="mono" selectable style={{ fontSize: 13, textAlign: 'center' }}>
              {wallet}
            </Txt>
            <View style={{ flexDirection: 'row', gap: 6 }}>
              <Chip label={st.label} tone={st.tone} />
              {session.agentId !== null && <Chip label={session.agentId ? 'Agent ID' : 'No Agent ID'} tone={session.agentId ? 'ok' : 'bad'} />}
            </View>
            <View style={{ flexDirection: 'row', gap: space.sm, marginTop: space.sm }}>
              <Button title="My wallet QR" icon="grid" size="sm" variant="secondary" onPress={() => router.push('/wallet')} />
              {!session.signedIn && <Button title={session.status === 'pending' ? 'Finish linking' : 'Link again'} icon="smartphone" size="sm" onPress={() => router.push('/link')} />}
            </View>
          </Card>

          {session.status === 'replaced' && (
            <View style={{ marginTop: space.lg }}>
              <Note tone="warn" title="Another phone is linked to this wallet">
                Door check-ins now come from that phone. Link this phone again to move check-in back here.
              </Note>
            </View>
          )}
          {session.status === 'expired' && (
            <View style={{ marginTop: space.lg }}>
              <Note tone="bad" title="This phone’s key expired">Approve it again from your wallet to keep checking in.</Note>
            </View>
          )}

          <SectionTitle>Phone key</SectionTitle>
          <ListGroup>
            <ListRow icon="smartphone" label="This phone" value={session.phoneKey ? shortAddress(session.phoneKey, 6) : 'No key yet'} detail={session.phoneKey ? `Private key kept in ${secureStorageKind}. It never leaves this device.` : null} />
            <ListRow
              icon="link"
              label="On chain"
              value={!session.phoneKeysSupported ? 'Not supported' : keyOnChain ? (thisPhonesKey ? 'This phone' : shortAddress(keyOnChain.key, 6)) : 'None'}
              tone={thisPhonesKey ? 'ok' : keyOnChain ? 'warn' : undefined}
            />
            {keyOnChain && (
              <ListRow
                icon="clock"
                label="Expires"
                value={formatDateTime(keyOnChain.expiresAt)}
                detail={keyOnChain.expiresAt > now ? `In ${relative(keyOnChain.expiresAt, now).replace(/^in /, '')}.` : 'Expired.'}
                tone={keyOnChain.expiresAt > now ? undefined : 'bad'}
              />
            )}
            <ListRow icon="shield" label="What it can do" detail="Sign door check-ins for this wallet’s tickets. Nothing else: no booking, paying, returning or transfers." />
          </ListGroup>

          <View style={{ gap: space.sm, marginTop: space.lg }}>
            {keyOnChain && thisPhonesKey && <Button title="Unlink this phone" icon="log-out" variant="danger" full onPress={() => unlink(true)} />}
            {keyOnChain && !thisPhonesKey && <Button title="Revoke the other phone’s key" icon="log-out" variant="secondary" full onPress={() => unlink(false)} />}
            {!confirmForget ? (
              <Button title="Remove wallet from this phone" variant="ghost" full onPress={() => setConfirmForget(true)} />
            ) : (
              <Card style={{ gap: space.md }}>
                <Txt variant="body">
                  {thisPhonesKey
                    ? 'This deletes the phone key here, but the wallet still lists it on chain until you unlink. Unlink first if the phone could be lost.'
                    : 'This deletes the wallet and the phone key from this phone. Your tickets stay in your wallet.'}
                </Txt>
                <View style={{ flexDirection: 'row', gap: space.sm }}>
                  <Button title="Cancel" variant="secondary" onPress={() => setConfirmForget(false)} style={{ flex: 1 }} />
                  <Button
                    title="Remove"
                    variant="danger"
                    onPress={() => {
                      setConfirmForget(false);
                      void session.forget();
                    }}
                    style={{ flex: 1 }}
                  />
                </View>
              </Card>
            )}
          </View>
        </>
      )}

      <SectionTitle>Network</SectionTitle>
      <ListGroup>
        <ListRow icon="globe" label="Network" value={`${network.label} (${network.chainId})`} />
        {deployment ? (
          <ListRow icon="activity" label="Status" value={online === false ? 'Offline' : block ? `Block ${block.toString()}` : 'Connecting…'} tone={online === false ? 'bad' : 'ok'} />
        ) : (
          <ListRow icon="activity" label="Status" value="Not live yet" />
        )}
        {deployment && (
          <ListRow
            icon="file-text"
            label="Booking contract"
            value={shortAddress(deployment.booking, 6)}
            chevron={!!bookingUrl}
            onPress={bookingUrl ? () => void Linking.openURL(bookingUrl) : undefined}
          />
        )}
        {deployment?.rooms && <ListRow icon="users" label="Rooms" value={rooms.data === false ? 'Not wired' : shortAddress(deployment.rooms, 6)} />}
        {deployment?.mockAgentIdRegistry && <ListRow icon="alert-triangle" label="Agent ID" value="Mock registry (dev)" tone="warn" />}
        <ListRow icon="server" label="RPC" value={network.rpcUrl.replace(/^https?:\/\//, '')} />
        <ListRow icon="info" label="App version" value={`${appInfo.version}${appInfo.build === 'development' ? ' (development)' : ''}`} />
      </ListGroup>

      <Txt variant="small" style={{ marginTop: space.xl, color: color.textFaint, textAlign: 'center' }}>
        Zylo never holds your keys or your money. Every write happens in your own wallet, after your yes.
      </Txt>
    </Screen>
  );
}
