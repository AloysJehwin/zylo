import { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ActionSpec } from '../chain/actions';
import { bawPreviewCommand, castSendCommand, YOUR_WALLET } from '../chain/actions';
import { network } from '../config/network';
import { formatBnb } from '../lib/format';
import type { DoneAction, HandoffPhase } from '../state/handoff';
import { color, font, radius, space } from '../theme/tokens';
import { Glow } from './Screen';
import { Button, Card, CopyBlock, Icon, IconButton, ListGroup, ListRow, LiveDot, Note, Segmented, Txt } from './ui';

type Way = 'assistant' | 'cli' | 'wallet' | 'dev';

/** Dev chain only: anvil account #1, which holds a mock Agent ID (scripts/dev-chain.sh). */
const DEV_WALLET = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

export function HandoffSheet({
  steps,
  index,
  completed,
  phase,
  onClose,
  doneAction,
}: {
  /** the action, or its steps in order (approve, then pay) */
  steps: ActionSpec[];
  /** the step on screen */
  index: number;
  /** steps confirmed on chain */
  completed: number;
  phase: HandoffPhase;
  onClose(): void;
  doneAction?: DoneAction;
}) {
  const insets = useSafeAreaInsets();
  const [way, setWay] = useState<Way>(network.isLocal ? 'dev' : 'assistant');
  const [details, setDetails] = useState(false);
  const spec = steps[index] ?? null;
  const multi = steps.length > 1;

  // A new handoff starts on the default tab; moving on to step 2 keeps the guest's tab.
  useEffect(() => {
    if (steps.length > 0) {
      setWay(network.isLocal ? 'dev' : 'assistant');
      setDetails(false);
    }
  }, [steps]);
  useEffect(() => setDetails(false), [index]);

  const ways: { id: Way; label: string }[] = [
    { id: 'assistant', label: 'Assistant' },
    { id: 'cli', label: 'Zylo CLI' },
    { id: 'wallet', label: 'baw' },
  ];
  if (network.isLocal) ways.push({ id: 'dev', label: 'Dev chain' });

  const pageSheet = Platform.OS === 'ios';

  return (
    <Modal visible={!!spec} animationType="slide" presentationStyle={pageSheet ? 'pageSheet' : 'fullScreen'} onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: color.bg }}>
        <Glow tint={phase.kind === 'done' ? 'rgba(91,214,154,0.16)' : 'rgba(160,170,255,0.10)'} height={300} />
        <View style={[styles.top, { paddingTop: pageSheet ? space.lg : insets.top + space.md }]}>
          <Txt variant="caps" style={{ flex: 1 }}>
            {phase.kind === 'checking' ? 'Checking with the contract' : phase.kind === 'rejected' ? 'Can’t do this yet' : phase.kind === 'done' ? 'Done' : 'Ready for your wallet'}
          </Txt>
          <IconButton name="x" label="Close" onPress={onClose} />
        </View>
        {spec && (
          <ScrollView contentContainerStyle={{ padding: space.xl, paddingBottom: insets.bottom + 48, gap: space.lg }} showsVerticalScrollIndicator={false}>
            {phase.kind === 'done' ? (
              <View style={{ alignItems: 'center', gap: space.md, paddingTop: space.xxl }} accessibilityLiveRegion="polite">
                <View style={styles.doneBadge}>
                  <Icon name="check" size={34} color={color.bg} />
                </View>
                <Txt variant="title" style={{ textAlign: 'center', alignSelf: 'stretch' }}>
                  {phase.result.title}
                </Txt>
                {phase.result.detail && (
                  <Txt variant="bodyMuted" style={{ textAlign: 'center' }}>
                    {phase.result.detail}
                  </Txt>
                )}
                <View style={{ gap: space.sm, alignSelf: 'stretch', marginTop: space.xl }}>
                  {doneAction && (
                    <Button
                      title={doneAction.label}
                      size="lg"
                      full
                      onPress={() => {
                        const r = phase.result;
                        onClose();
                        doneAction.onPress(r);
                      }}
                    />
                  )}
                  <Button title="Done" size="lg" full variant={doneAction ? 'secondary' : 'primary'} onPress={onClose} />
                </View>
              </View>
            ) : (
              <>
                <View style={{ gap: 6 }}>
                  <Txt variant="title">{spec.title}</Txt>
                  <Txt variant="bodyMuted">
                    {multi
                      ? 'Two steps from your own wallet. Nothing has been sent; Zylo never signs for you.'
                      : 'Nothing has been sent. You finish this from your own wallet; Zylo never signs for you.'}
                  </Txt>
                </View>

                {multi && <StepList steps={steps} index={index} completed={completed} />}

                <ListGroup>
                  {spec.facts.map((f) => (
                    <ListRow key={f.label} label={f.label} value={f.value} />
                  ))}
                </ListGroup>

                {phase.kind === 'checking' && (
                  <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'center' }}>
                    <ActivityIndicator color={color.textMuted} />
                    <Txt variant="bodyMuted">Simulating against the latest block…</Txt>
                  </View>
                )}

                {phase.kind === 'rejected' && (
                  <>
                    <Note tone="bad" title="The contract would reject this">
                      {phase.message}
                    </Note>
                    <Button title="Close" variant="secondary" full onPress={onClose} />
                  </>
                )}

                {phase.kind === 'ready' && (
                  <>
                    <Card style={{ gap: space.md }}>
                      <Txt variant="caps">What you agree to</Txt>
                      {spec.terms.map((t) => (
                        <View key={t} style={{ flexDirection: 'row', gap: 10 }}>
                          <Icon name="check" size={15} color={color.textMuted} style={{ marginTop: 3 }} />
                          <Txt variant="small" style={{ flex: 1, color: color.text }}>
                            {t}
                          </Txt>
                        </View>
                      ))}
                      <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center', marginTop: 2 }}>
                        <Icon name="shield" size={15} color={color.ok} />
                        <Txt variant="small" style={{ color: color.ok, flex: 1 }}>
                          {spec.from ? 'Pre-flight passed: a simulation from your wallet succeeds right now.' : 'Pre-flight passed: the contract accepts this key and expiry right now.'}
                        </Txt>
                      </View>
                    </Card>

                    <Segmented<Way> options={ways} value={way} onChange={setWay} />

                    {way === 'assistant' && (
                      <View style={{ gap: space.md }}>
                        <Txt variant="small">
                          Send this to your own assistant (Claude or another) with the Zylo and Binance Agentic Wallet skills. It shows you the wallet preview and only executes after your yes. If the Binance App asks, approve there.
                        </Txt>
                        <CopyBlock text={spec.prompt} share mono={false} maxLines={9} />
                        {!network.isMainnet && (
                          <Note tone="warn">{`The Agentic Wallet works on BNB Smart Chain mainnet only. This build reads ${network.label}${network.isLocal ? ', so use the Dev chain tab to test.' : '.'}`}</Note>
                        )}
                      </View>
                    )}

                    {way === 'cli' && (
                      <View style={{ gap: space.md }}>
                        {spec.cli ? (
                          <CopyBlock label={spec.cliLabel ?? 'On your computer (prepares, previews, asks you to confirm)'} text={spec.cli} />
                        ) : (
                          <Txt variant="small">No CLI shortcut for this one: use the baw preview.</Txt>
                        )}
                      </View>
                    )}

                    {way === 'wallet' && (
                      <View style={{ gap: space.md }}>
                        {!spec.from && <Txt variant="small">{`Replace ${YOUR_WALLET} with your Agentic Wallet’s BSC address (baw wallet address shows it). The Zylo CLI and your assistant fill it in for you.`}</Txt>}
                        <CopyBlock label="Preview with the Agentic Wallet CLI" text={bawPreviewCommand(spec.call, spec.from)} />
                        <View style={{ gap: 6 }}>
                          {[
                            `Check the preview: contract ${spec.call.to.slice(0, 10)}…, value ${formatBnb(spec.call.value)}, the simulation and every risk line.`,
                            'Only if it matches, run baw contract-call execute --requestId <id> --json.',
                            'If it says PENDING_CONFIRMATION, approve it in the Binance App.',
                          ].map((s, i) => (
                            <View key={s} style={{ flexDirection: 'row', gap: 10 }}>
                              <Txt variant="small" style={{ width: 16, color: color.textFaint }}>
                                {i + 1}.
                              </Txt>
                              <Txt variant="small" style={{ flex: 1 }}>
                                {s}
                              </Txt>
                            </View>
                          ))}
                        </View>
                        {!network.isMainnet && <Note tone="warn">{`The Agentic Wallet supports BNB Smart Chain mainnet only; shown for reference on ${network.label}.`}</Note>}
                      </View>
                    )}

                    {way === 'dev' && (
                      <View style={{ gap: space.md }}>
                        <Txt variant="small">
                          {spec.from
                            ? `Local anvil accounts are unlocked, so Foundry’s cast can send as this wallet without a key. Run ${multi && index < steps.length - 1 ? 'them in order' : 'it'} on the computer running the dev chain.`
                            : 'Local anvil accounts are unlocked, so Foundry’s cast can send without a key. This sends from dev account #1 (it holds a mock Agent ID); change --from to use another.'}
                        </Txt>
                        {multi ? (
                          steps.slice(index).map((s, j) => (
                            <CopyBlock key={`${index + j}`} label={`${index + j + 1} of ${steps.length} · ${s.title}`} text={castSendCommand(s.call, s.from ?? DEV_WALLET, network.rpcUrl)} />
                          ))
                        ) : (
                          <CopyBlock text={castSendCommand(spec.call, spec.from ?? DEV_WALLET, network.rpcUrl)} />
                        )}
                      </View>
                    )}

                    <View style={styles.waiting} accessibilityLiveRegion="polite">
                      <LiveDot />
                      <Txt variant="small" style={{ flex: 1, color: color.text }}>
                        {spec.waitingText}
                      </Txt>
                    </View>

                    <Pressable onPress={() => setDetails((d) => !d)} accessibilityRole="button" style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Icon name={details ? 'chevron-down' : 'chevron-right'} size={16} />
                      <Txt variant="label">Call details</Txt>
                    </Pressable>
                    {details && (
                      <Card style={{ gap: 8 }}>
                        <Detail k="Summary" v={spec.call.summary} />
                        <Detail k="Chain" v={`${network.label} (${spec.call.chainId})`} />
                        <Detail k="From" v={spec.from ?? 'Your wallet (any wallet may send this; you confirm which one after)'} mono={!!spec.from} />
                        <Detail k="To" v={spec.call.to} mono />
                        <Detail k="Value" v={`${spec.call.value.toString()} wei`} mono />
                        <Detail k="Data" v={spec.call.data} mono />
                      </Card>
                    )}
                  </>
                )}
              </>
            )}
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

/** "1 of 2 · Allow Zylo to take $5 USDT", "2 of 2 · Book 2 tickets": done, current, next. */
function StepList({ steps, index, completed }: { steps: ActionSpec[]; index: number; completed: number }) {
  return (
    <View style={styles.steps} accessibilityRole="list">
      {steps.map((s, i) => {
        const done = i < completed;
        const on = !done && i === index;
        return (
          <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }} accessibilityLabel={`Step ${i + 1} of ${steps.length}: ${s.title}${done ? ', done' : on ? ', now' : ''}`}>
            <View style={[styles.stepDot, done && { backgroundColor: color.ok, borderColor: color.ok }, on && { borderColor: color.text }]}>
              {done ? (
                <Icon name="check" size={12} color={color.bg} />
              ) : (
                <Txt style={{ fontFamily: font.semibold, fontSize: 11, lineHeight: 14, color: on ? color.text : color.textFaint }}>{i + 1}</Txt>
              )}
            </View>
            <Txt variant="small" numberOfLines={1} style={{ flex: 1, color: on ? color.text : done ? color.textMuted : color.textFaint, fontFamily: on ? font.semibold : font.regular }}>
              {`${i + 1} of ${steps.length} · ${s.title}`}
            </Txt>
            {done && (
              <Txt variant="small" style={{ color: color.ok }}>
                Done
              </Txt>
            )}
          </View>
        );
      })}
    </View>
  );
}

function Detail({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return (
    <View style={{ gap: 2 }}>
      <Txt variant="caps">{k}</Txt>
      <Txt selectable variant={mono ? 'mono' : 'small'} style={{ color: color.text }}>
        {v}
      </Txt>
    </View>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.xl, paddingBottom: space.sm },
  waiting: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: space.md,
    borderRadius: radius.md,
    backgroundColor: color.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairline,
  },
  steps: {
    gap: 12,
    padding: space.md,
    borderRadius: radius.md,
    backgroundColor: color.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairline,
  },
  stepDot: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    borderColor: color.hairlineStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  doneBadge: { width: 72, height: 72, borderRadius: 36, backgroundColor: color.ok, alignItems: 'center', justifyContent: 'center' },
});

