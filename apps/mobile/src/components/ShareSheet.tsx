import Feather from '@expo/vector-icons/Feather';
import * as Linking from 'expo-linking';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { haptic } from '../lib/haptics';
import { copyText, systemShare } from '../lib/share';
import { color, font, radius, space, type } from '../theme/tokens';
import type { IconName } from './ui';

const decorative = { accessible: false, importantForAccessibility: 'no', accessibilityElementsHidden: true } as const;

interface Request {
  message: string;
  title?: string;
}

/**
 * The app's own share sheet, in place of the browser's or the phone's share popup. Render
 * `sheet` where the share button lives (inside another sheet works too) and call `open`.
 */
export function useShareSheet(): { open(message: string, title?: string): void; sheet: React.ReactNode } {
  const [request, setRequest] = useState<Request | null>(null);
  const open = useCallback((message: string, title?: string) => setRequest({ message, ...(title ? { title } : {}) }), []);
  const close = useCallback(() => setRequest(null), []);
  return { open, sheet: <ShareSheet request={request} onClose={close} /> };
}

interface Target {
  id: string;
  label: string;
  icon: IconName;
  /** a link the phone or browser opens, or null for Copy / More */
  url: (message: string, title: string) => string | null;
}

const enc = encodeURIComponent;
const TARGETS: Target[] = [
  { id: 'copy', label: 'Copy', icon: 'copy', url: () => null },
  { id: 'whatsapp', label: 'WhatsApp', icon: 'message-circle', url: (m) => `https://wa.me/?text=${enc(m)}` },
  { id: 'telegram', label: 'Telegram', icon: 'send', url: (m) => `https://t.me/share/url?url=${enc(m)}` },
  { id: 'x', label: 'X', icon: 'twitter', url: (m) => `https://x.com/intent/tweet?text=${enc(m)}` },
  { id: 'email', label: 'Email', icon: 'mail', url: (m, t) => `mailto:?subject=${enc(t)}&body=${enc(m)}` },
  ...(Platform.OS === 'web'
    ? []
    : ([
        { id: 'sms', label: 'Message', icon: 'message-square', url: (m) => `sms:?body=${enc(m)}` },
        { id: 'more', label: 'More apps', icon: 'more-horizontal', url: () => null },
      ] satisfies Target[])),
];

function ShareSheet({ request, onClose }: { request: Request | null; onClose(): void }) {
  const insets = useSafeAreaInsets();
  const rise = useRef(new Animated.Value(0)).current;
  const [copied, setCopied] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const visible = request !== null;

  useEffect(() => {
    if (!visible) return;
    setCopied(false);
    setProblem(null);
    rise.setValue(0);
    Animated.spring(rise, { toValue: 1, useNativeDriver: Platform.OS !== 'web', damping: 22, stiffness: 260, mass: 0.9 }).start();
  }, [visible, rise]);

  const title = request?.title ?? 'Share';
  const pick = async (t: Target) => {
    if (!request) return;
    setProblem(null);
    if (t.id === 'copy') {
      const ok = await copyText(request.message);
      setCopied(ok);
      if (!ok) setProblem('Couldn’t copy. Select the text above and copy it.');
      return;
    }
    if (t.id === 'more') {
      onClose();
      await systemShare(request.message, request.title);
      return;
    }
    const url = t.url(request.message, title);
    if (!url) return;
    haptic.select();
    try {
      await Linking.openURL(url);
      onClose();
    } catch {
      setProblem(`Couldn’t open ${t.label} here. Copy the text instead.`);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent onRequestClose={onClose}>
      <View style={s.root}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close share sheet">
          <View style={s.backdrop} />
        </Pressable>
        <Animated.View
          accessibilityViewIsModal
          style={[
            s.panel,
            { paddingBottom: Math.max(insets.bottom, space.lg) + space.sm },
            { transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [320, 0] }) }] },
          ]}
        >
          <View style={s.grabber} {...decorative} />
          <View style={s.header}>
            <Text style={[type.heading, { flex: 1 }]} accessibilityRole="header">
              {title}
            </Text>
            <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" hitSlop={10} style={({ pressed }) => [s.close, pressed && { backgroundColor: color.surfacePressed }]}>
              <Feather {...decorative} name="x" size={18} color={color.textMuted} />
            </Pressable>
          </View>
          <View style={s.preview}>
            <Text selectable numberOfLines={5} style={[type.small, { color: color.text }]}>
              {request?.message}
            </Text>
          </View>
          <View style={s.targets}>
            {TARGETS.map((t) => {
              const done = t.id === 'copy' && copied;
              return (
                <Pressable key={t.id} onPress={() => void pick(t)} accessibilityRole="button" accessibilityLabel={done ? 'Copied' : t.label} style={s.target}>
                  {({ pressed }) => (
                    <>
                      <View style={[s.tile, pressed && { backgroundColor: color.surfacePressed }, done && { backgroundColor: color.okSoft, borderColor: color.ok }]}>
                        <Feather {...decorative} name={done ? 'check' : t.icon} size={21} color={done ? color.ok : color.text} />
                      </View>
                      <Text style={[s.targetLabel, done && { color: color.ok }]} numberOfLines={1}>
                        {done ? 'Copied' : t.label}
                      </Text>
                    </>
                  )}
                </Pressable>
              );
            })}
          </View>
          {problem && (
            <Text style={[type.small, { color: color.bad, marginTop: space.sm }]} accessibilityLiveRegion="polite">
              {problem}
            </Text>
          )}
          <Text style={[type.small, { color: color.textFaint, marginTop: space.md }]}>Nothing is sent until you send it from the app you pick.</Text>
        </Animated.View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end', alignItems: 'center' },
  backdrop: { flex: 1, backgroundColor: color.overlay },
  panel: {
    width: '100%',
    maxWidth: 520,
    backgroundColor: color.bgRaised,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairlineStrong,
    paddingHorizontal: space.xl,
    paddingTop: space.sm,
  },
  grabber: { alignSelf: 'center', width: 38, height: 4, borderRadius: 2, backgroundColor: color.hairlineStrong, marginBottom: space.md },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.md, marginBottom: space.md },
  close: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: color.surface },
  preview: { backgroundColor: 'rgba(0,0,0,0.3)', borderRadius: radius.md, padding: space.md, borderWidth: StyleSheet.hairlineWidth, borderColor: color.hairline },
  targets: { flexDirection: 'row', flexWrap: 'wrap', rowGap: space.lg, marginTop: space.lg, marginHorizontal: -space.xs },
  target: { width: '25%', alignItems: 'center', gap: 6, paddingHorizontal: space.xs },
  tile: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.surfaceStrong,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairlineStrong,
  },
  targetLabel: { fontFamily: font.medium, fontSize: 12, color: color.textMuted },
});
