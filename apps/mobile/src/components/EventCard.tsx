import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import type { EventView } from '../chain/reads';
import { formatDay, formatTime } from '../lib/format';
import { priceOf } from '../lib/money';
import { color, radius, space } from '../theme/tokens';
import { Cover } from './Cover';
import { DateChip } from './DateChip';
import { Chip, Txt } from './ui';

export function saleChip(e: EventView): { label: string; tone: 'ok' | 'warn' | 'bad' | 'info' | 'neutral' } {
  switch (e.saleState) {
    case 'on-sale':
      return { label: 'On sale', tone: 'ok' };
    case 'sold-out':
      return { label: e.waitlistLength > 0 ? `Sold out · ${e.waitlistLength} waiting` : 'Sold out · waitlist', tone: 'warn' };
    case 'upcoming':
      return { label: `Sales open ${formatDay(e.salesStart)}`, tone: 'info' };
    case 'sales-ended':
      return { label: 'Sales closed', tone: 'neutral' };
    case 'canceled':
      return { label: 'Canceled', tone: 'bad' };
    case 'paused':
      return { label: 'Paused', tone: 'warn' };
    case 'organizer-revoked':
      return { label: 'Sales stopped', tone: 'bad' };
  }
}

/** "Free", "0.01 BNB", "$5" (US dollars, any accepted stablecoin), "5 CAKE". */
export function priceText(e: EventView): string {
  return priceOf(e);
}

export function EventCard({ e, featured }: { e: EventView; featured?: boolean }) {
  const s = saleChip(e);
  const open = () => router.push(`/event/${e.eventId}`);
  if (featured) {
    return (
      <Pressable onPress={open} accessibilityRole="button" accessibilityLabel={`${e.name}, ${formatDay(e.startsAt)}`} style={({ pressed }) => [styles.featured, pressed && styles.pressed]}>
        <View>
          <Cover theme={e.theme} radius={radius.lg} />
          <View style={{ position: 'absolute', top: space.md, left: space.md }}>
            <DateChip at={e.startsAt} accent={e.theme.accent} size="lg" />
          </View>
        </View>
        <View style={{ paddingTop: space.md, gap: 6 }}>
          <Txt variant="small">
            {formatDay(e.startsAt)} · {formatTime(e.startsAt)}
          </Txt>
          <Txt variant="title" numberOfLines={2}>
            {e.name}
          </Txt>
          {e.venue && (
            <Txt variant="bodyMuted" numberOfLines={1}>
              {e.venue}
            </Txt>
          )}
          <View style={styles.chips}>
            <Chip label={priceText(e)} fg={color.text} bg={color.surfaceStrong} />
            {!e.isPast && <Chip label={e.available > 0 ? `${e.available} of ${e.capacity} left` : 'Full'} />}
            <Chip label={s.label} tone={s.tone} />
          </View>
        </View>
      </Pressable>
    );
  }
  return (
    <Pressable onPress={open} accessibilityRole="button" accessibilityLabel={`${e.name}, ${formatDay(e.startsAt)}`} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
      <View style={{ flex: 1, gap: 4, minWidth: 0 }}>
        <Txt variant="small" style={{ color: e.theme.accent }}>
          {formatDay(e.startsAt)} · {formatTime(e.startsAt)}
        </Txt>
        <Txt variant="cardTitle" numberOfLines={2}>
          {e.name}
        </Txt>
        {e.venue && (
          <Txt variant="small" numberOfLines={1}>
            {e.venue}
          </Txt>
        )}
        <View style={styles.chips}>
          <Chip label={priceText(e)} fg={color.text} bg={color.surfaceStrong} />
          {!e.isPast && e.saleState === 'on-sale' && <Chip label={`${e.available} left`} />}
          <Chip label={s.label} tone={s.tone} />
        </View>
      </View>
      <Cover theme={e.theme} size={92} radius={radius.md} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  featured: { marginBottom: space.xl },
  row: {
    flexDirection: 'row',
    gap: space.lg,
    alignItems: 'center',
    paddingVertical: space.lg,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.hairline,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  pressed: { opacity: 0.8 },
});
