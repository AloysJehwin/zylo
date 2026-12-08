/**
 * The request box (styled like the app's other inputs) and suggestion chips made from the events
 * on chain right now. Return sends.
 */
import { useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { EventView } from '../../chain/reads';
import { haptic } from '../../lib/haptics';
import { color, font, radius, space } from '../../theme/tokens';
import { Icon, type IconName } from '../ui';

/** Browsers draw a focus ring and an autofill box on inputs: the app's own border is the focus style. */
const webInput = Platform.OS === 'web' ? ({ outlineStyle: 'none', outlineWidth: 0 } as object) : null;

export function Composer({ onSubmit, busy }: { onSubmit(text: string): void; busy?: boolean }) {
  const [text, setText] = useState('');
  const [focused, setFocused] = useState(false);
  const can = text.trim().length > 0;
  const send = () => {
    if (!can) return;
    haptic.tap();
    onSubmit(text.trim());
    setText('');
  };
  return (
    <View style={[styles.wrap, focused && { borderColor: color.textFaint }]}>
      <Icon name="zap" size={17} color={focused ? color.text : color.textMuted} />
      <TextInput
        value={text}
        onChangeText={setText}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        placeholder="Book 2 seats for the community call…"
        placeholderTextColor={color.textFaint}
        keyboardAppearance="dark"
        selectionColor={color.text}
        returnKeyType="send"
        enablesReturnKeyAutomatically
        onSubmitEditing={send}
        autoCapitalize="sentences"
        autoComplete="off"
        importantForAutofill="no"
        maxLength={200}
        style={[styles.input, webInput]}
        accessibilityLabel="Ask the booking agent"
        accessibilityHint="Type what you want to book or find, then send"
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Send request"
        accessibilityState={{ disabled: !can, busy: !!busy }}
        disabled={!can}
        hitSlop={6}
        onPress={send}
        style={({ pressed }) => [styles.send, { backgroundColor: can ? color.primary : color.surfaceStrong, opacity: pressed ? 0.8 : 1 }]}
      >
        <Icon name="arrow-up" size={18} color={can ? color.onPrimary : color.textFaint} />
      </Pressable>
    </View>
  );
}

/** A tappable suggestion, drawn like the app's chips but sized for a thumb. */
export function SuggestionChip({ label, icon, onPress }: { label: string; icon?: IconName; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Ask: ${label}`}
      onPress={() => {
        haptic.select();
        onPress();
      }}
      style={({ pressed }) => [styles.chip, pressed && { backgroundColor: color.surfacePressed }]}
    >
      {icon && <Icon name={icon} size={13} color={color.textMuted} />}
      <Text style={styles.chipText} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

export function SuggestionRow({ items, onPick }: { items: { label: string; icon?: IconName }[]; onPick(text: string): void }) {
  if (items.length === 0) return null;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ marginHorizontal: -space.xl }} contentContainerStyle={{ gap: space.sm, paddingHorizontal: space.xl }}>
      {items.map((s) => (
        <SuggestionChip key={s.label} label={s.label} icon={s.icon} onPress={() => onPick(s.label)} />
      ))}
    </ScrollView>
  );
}

/** Up to ~28 characters, cut at a word: enough of a name for the agent to match it. */
function shortName(name: string): string {
  const n = name.replace(/\s+/g, ' ').trim();
  if (n.length <= 28) return n;
  const cut = n.slice(0, 28);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), 12)).trim();
}

/** Suggestions from the live events: a bookable one, a free one, a watchable one, then the basics. */
export function suggestionsFrom(events: EventView[] | undefined, hasWallet: boolean): { label: string; icon?: IconName }[] {
  const up = (events ?? []).filter((e) => !e.isPast && !e.canceled).sort((a, b) => a.startsAt - b.startsAt);
  const out: { label: string; icon?: IconName }[] = [];
  const onSale = up.find((e) => e.saleState === 'on-sale' && e.available > 0);
  if (onSale) out.push({ label: `Book ${shortName(onSale.name)}${onSale.token.native && onSale.price > 0n ? ' with BNB' : ''}`, icon: 'tag' });
  if (up.some((e) => e.price === 0n)) out.push({ label: 'Free events', icon: 'gift' });
  out.push({ label: 'Events this weekend', icon: 'calendar' });
  const later = up.find((e) => e.saleState === 'upcoming' || e.saleState === 'sold-out');
  if (later) out.push({ label: `Watch ${shortName(later.name)} and book when seats open`, icon: 'eye' });
  if (hasWallet) out.push({ label: 'My tickets', icon: 'credit-card' });
  out.push({ label: 'What can you do?', icon: 'help-circle' });
  return out;
}

const styles = StyleSheet.create({
  wrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    backgroundColor: color.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairlineStrong,
    paddingLeft: space.md,
    paddingRight: 5,
    paddingVertical: 5,
  },
  input: { flex: 1, height: 40, color: color.text, fontFamily: font.regular, fontSize: 15, backgroundColor: 'transparent' },
  send: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    height: 34,
    borderRadius: radius.pill,
    backgroundColor: color.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairlineStrong,
  },
  chipText: { fontFamily: font.medium, fontSize: 13, color: color.text },
});
