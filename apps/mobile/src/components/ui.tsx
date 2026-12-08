import Feather from '@expo/vector-icons/Feather';
import { LinearGradient } from 'expo-linear-gradient';
import { Children, Fragment, isValidElement, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextProps,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { keccak256, stringToHex } from 'viem';
import { copyText, shareText } from '../lib/share';
import { haptic } from '../lib/haptics';
import { color, font, radius, space, type } from '../theme/tokens';

export type IconName = ComponentProps<typeof Feather>['name'];

// ------------------------------------------------------------------ text

type Variant = keyof typeof type;

export function Txt({ variant = 'body', style, ...rest }: TextProps & { variant?: Variant }) {
  return <Text {...rest} style={[type[variant] as TextStyle, style]} />;
}

/** Icons are decorative: screen readers skip the glyph and read the label beside it. */
export const decorative = { accessible: false, importantForAccessibility: 'no', accessibilityElementsHidden: true } as const;

export function Icon({ name, size = 18, color: c = color.textMuted, style }: { name: IconName; size?: number; color?: string; style?: StyleProp<TextStyle> }) {
  return <Feather {...decorative} name={name} size={size} color={c} style={style} />;
}

// ------------------------------------------------------------------ buttons

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

export function Button({
  title,
  onPress,
  variant = 'primary',
  icon,
  loading,
  disabled,
  size = 'md',
  full,
  style,
  accessibilityLabel,
}: {
  title: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  icon?: IconName;
  loading?: boolean;
  disabled?: boolean;
  size?: 'sm' | 'md' | 'lg';
  full?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}) {
  const h = size === 'lg' ? 52 : size === 'sm' ? 34 : 44;
  const fg = variant === 'primary' ? color.onPrimary : variant === 'danger' ? color.bad : variant === 'ghost' ? color.textMuted : color.text;
  const bg = variant === 'primary' ? color.primary : variant === 'danger' ? color.badSoft : variant === 'secondary' ? color.surfaceStrong : 'transparent';
  const off = disabled || loading;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={{ disabled: !!off, busy: !!loading }}
      disabled={off}
      onPress={() => {
        if (variant === 'primary') haptic.tap();
        onPress?.();
      }}
      style={({ pressed }) => [
        {
          height: h,
          paddingHorizontal: size === 'sm' ? 14 : 20,
          borderRadius: radius.pill,
          backgroundColor: bg,
          borderWidth: variant === 'secondary' ? StyleSheet.hairlineWidth : 0,
          borderColor: color.hairlineStrong,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          opacity: off ? 0.45 : pressed ? 0.82 : 1,
          transform: [{ scale: pressed ? 0.985 : 1 }],
          alignSelf: full ? 'stretch' : 'flex-start',
        },
        style,
      ]}
    >
      {loading ? <ActivityIndicator size="small" color={fg} /> : icon ? <Feather {...decorative} name={icon} size={size === 'sm' ? 14 : 17} color={fg} /> : null}
      <Text style={{ fontFamily: font.semibold, fontSize: size === 'sm' ? 13 : 15, color: fg }}>{title}</Text>
    </Pressable>
  );
}

export function IconButton({ name, onPress, label, style }: { name: IconName; onPress: () => void; label: string; style?: StyleProp<ViewStyle> }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={8}
      onPress={onPress}
      style={({ pressed }) => [
        {
          width: 38,
          height: 38,
          borderRadius: 19,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: pressed ? color.surfacePressed : 'rgba(20,21,24,0.72)',
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: color.hairlineStrong,
        },
        style,
      ]}
    >
      <Feather {...decorative} name={name} size={18} color={color.text} />
    </Pressable>
  );
}

// ------------------------------------------------------------------ surfaces

export function Card({ children, style, padded = true }: { children: ReactNode; style?: StyleProp<ViewStyle>; padded?: boolean }) {
  return <View style={[styles.card, padded && { padding: space.lg }, style]}>{children}</View>;
}

/** Card whose children are rows separated by hairlines. */
export function ListGroup({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const items = Children.toArray(children).filter(isValidElement);
  return (
    <View style={[styles.card, style]}>
      {items.map((child, i) => (
        <Fragment key={i}>
          {i > 0 && <View style={styles.separator} />}
          {child}
        </Fragment>
      ))}
    </View>
  );
}

export function ListRow({
  icon,
  label,
  value,
  detail,
  onPress,
  chevron,
  tone,
  right,
  longLabel,
}: {
  icon?: IconName;
  /** Set when the label is free text (an event name) that may need to wrap. */
  longLabel?: boolean;
  label: string;
  value?: string | null;
  detail?: string | null;
  onPress?: () => void;
  chevron?: boolean;
  tone?: 'ok' | 'warn' | 'bad' | 'accent';
  right?: ReactNode;
}) {
  const valueColor = tone === 'ok' ? color.ok : tone === 'warn' ? color.warn : tone === 'bad' ? color.bad : color.text;
  const body = (
    <View style={styles.row}>
      {icon && (
        <View style={styles.rowIcon}>
          <Feather {...decorative} name={icon} size={17} color={color.textMuted} />
        </View>
      )}
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 12 }}>
          <Txt variant="body" style={[longLabel ? { flexGrow: 1, flexShrink: 1, flexBasis: 0 } : { flexGrow: 0, flexShrink: 0 }, { color: color.textMuted }]} numberOfLines={longLabel ? 2 : undefined}>
            {label}
          </Txt>
          {value ? (
            <Txt variant="body" style={[longLabel ? { flexGrow: 0, flexShrink: 0 } : { flexGrow: 1, flexShrink: 1, flexBasis: 0 }, { textAlign: 'right', color: valueColor, fontFamily: font.medium }]} numberOfLines={2}>
              {value}
            </Txt>
          ) : longLabel ? null : (
            <View style={{ flex: 1 }} />
          )}
        </View>
        {detail ? (
          <Txt variant="small" style={{ marginTop: 3 }}>
            {detail}
          </Txt>
        ) : null}
      </View>
      {right}
      {chevron && <Feather {...decorative} name="chevron-right" size={18} color={color.textFaint} />}
    </View>
  );
  if (!onPress) return body;
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [pressed && { backgroundColor: color.surfacePressed }]}>
      {body}
    </Pressable>
  );
}

export function SectionTitle({ children, right }: { children: string; right?: ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: space.xxl, marginBottom: space.md }}>
      <Txt variant="caps">{children.toUpperCase()}</Txt>
      {right}
    </View>
  );
}

// ------------------------------------------------------------------ status

type Tone = 'neutral' | 'ok' | 'warn' | 'bad' | 'info';

const toneColors: Record<Tone, { fg: string; bg: string }> = {
  neutral: { fg: color.textMuted, bg: color.surfaceStrong },
  ok: { fg: color.ok, bg: color.okSoft },
  warn: { fg: color.warn, bg: color.warnSoft },
  bad: { fg: color.bad, bg: color.badSoft },
  info: { fg: color.info, bg: color.infoSoft },
};

export function Chip({ label, tone = 'neutral', icon, fg, bg }: { label: string; tone?: Tone; icon?: IconName; fg?: string; bg?: string }) {
  const c = toneColors[tone];
  return (
    <View style={[styles.chip, { backgroundColor: bg ?? c.bg }]}>
      {icon && <Feather {...decorative} name={icon} size={11} color={fg ?? c.fg} />}
      <Text style={{ fontFamily: font.medium, fontSize: 12, color: fg ?? c.fg }} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

export function Note({ tone = 'info', icon, title, children, action }: { tone?: Tone; icon?: IconName; title?: string; children?: ReactNode; action?: ReactNode }) {
  const c = toneColors[tone];
  const ic: IconName = icon ?? (tone === 'ok' ? 'check-circle' : tone === 'warn' ? 'alert-triangle' : tone === 'bad' ? 'x-octagon' : 'info');
  return (
    <View style={[styles.note, { backgroundColor: c.bg }]} accessibilityRole={tone === 'bad' ? 'alert' : undefined}>
      <Feather {...decorative} name={ic} size={17} color={c.fg} style={{ marginTop: 2 }} />
      <View style={{ flex: 1, gap: 4 }}>
        {title && <Txt style={{ fontFamily: font.semibold, color: color.text }}>{title}</Txt>}
        {typeof children === 'string' ? <Txt variant="small" style={{ color: color.textMuted }}>{children}</Txt> : children}
        {action}
      </View>
    </View>
  );
}

export function LiveDot({ tint = color.ok }: { tint?: string }) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(v, { toValue: 1, duration: 900, useNativeDriver: Platform.OS !== 'web' }),
        Animated.timing(v, { toValue: 0, duration: 900, useNativeDriver: Platform.OS !== 'web' }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [v]);
  return (
    <View style={{ width: 14, height: 14, alignItems: 'center', justifyContent: 'center' }}>
      <Animated.View
        style={{
          position: 'absolute',
          width: 14,
          height: 14,
          borderRadius: 7,
          backgroundColor: tint,
          opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.15, 0.45] }),
          transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1.15] }) }],
        }}
      />
      <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: tint }} />
    </View>
  );
}

// ------------------------------------------------------------------ inputs

export function Segmented<T extends string>({ options, value, onChange }: { options: { id: T; label: string }[]; value: T; onChange(id: T): void }) {
  return (
    <View style={styles.segmented} accessibilityRole="tablist">
      {options.map((o) => {
        const on = o.id === value;
        return (
          <Pressable
            key={o.id}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => {
              haptic.select();
              onChange(o.id);
            }}
            style={[styles.segment, on && styles.segmentOn]}
          >
            <Text style={{ fontFamily: on ? font.semibold : font.medium, fontSize: 13, color: on ? color.text : color.textMuted }} numberOfLines={1}>
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Stepper({ value, min, max, onChange, label }: { value: number; min: number; max: number; onChange(v: number): void; label: string }) {
  const btn = (name: IconName, next: number, disabled: boolean, a11y: string) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={a11y}
      disabled={disabled}
      onPress={() => {
        haptic.select();
        onChange(next);
      }}
      style={({ pressed }) => [styles.stepBtn, { opacity: disabled ? 0.3 : pressed ? 0.7 : 1 }]}
    >
      <Feather {...decorative} name={name} size={18} color={color.text} />
    </Pressable>
  );
  return (
    <View style={styles.stepper} accessibilityLabel={label}>
      {btn('minus', value - 1, value <= min, 'One less')}
      <Text style={{ fontFamily: font.semibold, fontSize: 18, color: color.text, minWidth: 28, textAlign: 'center' }} accessibilityLiveRegion="polite">
        {value}
      </Text>
      {btn('plus', value + 1, value >= max, 'One more')}
    </View>
  );
}

export function CopyBlock({ label, text, share, mono = true, maxLines }: { label?: string; text: string; share?: boolean; mono?: boolean; maxLines?: number }) {
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(null), 1800);
    return () => clearTimeout(id);
  }, [copied]);
  return (
    <View style={{ gap: 8 }}>
      {label && <Txt variant="label">{label}</Txt>}
      <View style={styles.codeBox}>
        <Text selectable style={[mono ? type.mono : type.small, { color: color.text }]} numberOfLines={maxLines}>
          {text}
        </Text>
      </View>
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
        {share && (
          <Button
            size="sm"
            variant="primary"
            icon="share"
            title="Share"
            onPress={async () => {
              const r = await shareText(text);
              if (r === 'copied') setCopied('Copied (no share sheet here)');
            }}
          />
        )}
        <Button
          size="sm"
          variant="secondary"
          icon="copy"
          title="Copy"
          onPress={async () => setCopied((await copyText(text)) ? 'Copied' : 'Copy failed')}
        />
        {copied && (
          <Txt variant="small" style={{ color: color.ok }} accessibilityLiveRegion="polite">
            {copied}
          </Txt>
        )}
      </View>
    </View>
  );
}

// ------------------------------------------------------------------ misc

export function Divider({ style }: { style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.separator, { marginLeft: 0 }, style]} />;
}

export function EmptyState({ icon, title, body, action }: { icon: IconName; title: string; body?: string; action?: ReactNode }) {
  return (
    <View style={{ alignItems: 'center', paddingVertical: space.xxxl, paddingHorizontal: space.xl, gap: space.md }}>
      <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: color.surface, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth, borderColor: color.hairline }}>
        <Feather {...decorative} name={icon} size={22} color={color.textMuted} />
      </View>
      <Txt variant="cardTitle" style={{ textAlign: 'center', alignSelf: 'stretch' }}>
        {title}
      </Txt>
      {body && (
        <Txt variant="bodyMuted" style={{ textAlign: 'center', maxWidth: 320 }}>
          {body}
        </Txt>
      )}
      {/* Buttons align to the start by default; a row centers them here. */}
      {action && <View style={{ flexDirection: 'row', justifyContent: 'center', alignSelf: 'stretch' }}>{action}</View>}
    </View>
  );
}

/** Deterministic two-tone gradient disc for a wallet address (no identity lookup). */
export function Avatar({ address, size = 32 }: { address: string; size?: number }) {
  const h = keccak256(stringToHex(address.toLowerCase()));
  const a = Number.parseInt(h.slice(2, 6), 16) % 360;
  const b = (a + 40 + (Number.parseInt(h.slice(6, 8), 16) % 100)) % 360;
  return (
    <LinearGradient
      colors={[`hsl(${a}, 70%, 62%)`, `hsl(${b}, 65%, 42%)`]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={{ width: size, height: size, borderRadius: size / 2, borderWidth: StyleSheet.hairlineWidth, borderColor: color.hairlineStrong }}
    />
  );
}

export function Loading({ label }: { label?: string }) {
  return (
    <View style={{ paddingVertical: space.xxxl, alignItems: 'center', gap: space.md }}>
      <ActivityIndicator color={color.textMuted} />
      {label && <Txt variant="small">{label}</Txt>}
    </View>
  );
}

export const styles = StyleSheet.create({
  card: {
    backgroundColor: color.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairline,
    overflow: 'hidden',
  },
  separator: { height: StyleSheet.hairlineWidth, backgroundColor: color.hairline, marginLeft: 50 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: space.lg, paddingVertical: 14, minHeight: 52 },
  rowIcon: { width: 22, alignItems: 'center' },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 9, paddingVertical: 4, borderRadius: radius.pill, alignSelf: 'flex-start' },
  note: { flexDirection: 'row', gap: 12, padding: space.lg, borderRadius: radius.md },
  segmented: { flexDirection: 'row', backgroundColor: color.surface, borderRadius: radius.pill, padding: 3, borderWidth: StyleSheet.hairlineWidth, borderColor: color.hairline },
  segment: { flex: 1, paddingVertical: 8, paddingHorizontal: 6, borderRadius: radius.pill, alignItems: 'center' },
  segmentOn: { backgroundColor: color.surfaceStrong },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: color.surface, borderRadius: radius.pill, padding: 4, borderWidth: StyleSheet.hairlineWidth, borderColor: color.hairline, alignSelf: 'flex-start' },
  stepBtn: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: color.surfaceStrong },
  codeBox: { backgroundColor: 'rgba(0,0,0,0.35)', borderRadius: radius.md, padding: space.md, borderWidth: StyleSheet.hairlineWidth, borderColor: color.hairline },
});
