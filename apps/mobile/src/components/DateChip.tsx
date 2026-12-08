import { StyleSheet, Text, View } from 'react-native';
import { dayOfMonth, monthShort } from '../lib/format';
import { color, font, radius } from '../theme/tokens';

/** Month over day, the way a paper ticket stub reads. */
export function DateChip({ at, accent = color.textMuted, size = 'md' }: { at: number; accent?: string; size?: 'md' | 'lg' }) {
  const lg = size === 'lg';
  return (
    <View style={[styles.box, lg && { width: 56, paddingVertical: 7 }]}>
      <Text style={[styles.month, { color: accent }, lg && { fontSize: 11 }]}>{monthShort(at)}</Text>
      <Text style={[styles.day, lg && { fontSize: 22, lineHeight: 26 }]}>{dayOfMonth(at)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    width: 46,
    paddingVertical: 5,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairlineStrong,
    backgroundColor: 'rgba(14,15,17,0.72)',
    alignItems: 'center',
  },
  month: { fontFamily: font.semibold, fontSize: 10, letterSpacing: 0.8 },
  day: { fontFamily: font.semibold, fontSize: 18, lineHeight: 22, color: color.text },
});
