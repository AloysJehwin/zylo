import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { useRef, type ReactNode } from 'react';
import { Animated, Platform, RefreshControl, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { color, space } from '../theme/tokens';
import { IconButton, Txt } from './ui';

/** Near-black canvas with a soft glow at the top, tinted by the event theme when given. */
export function Glow({ tint = 'rgba(160,170,255,0.10)', height = 420 }: { tint?: string; height?: number }) {
  return (
    <LinearGradient
      pointerEvents="none"
      colors={[tint, 'rgba(14,15,17,0)']}
      start={{ x: 0.5, y: 0 }}
      end={{ x: 0.5, y: 1 }}
      style={[StyleSheet.absoluteFill, { height }]}
    />
  );
}

export function Screen({
  children,
  tint,
  title,
  subtitle,
  right,
  back,
  refreshing,
  onRefresh,
  contentStyle,
  footer,
  bleedTop,
}: {
  children: ReactNode;
  tint?: string;
  title?: string;
  subtitle?: string;
  right?: ReactNode;
  /** show a back button (stack screens) */
  back?: boolean;
  refreshing?: boolean;
  onRefresh?: () => void;
  contentStyle?: StyleProp<ViewStyle>;
  footer?: ReactNode;
  /** content starts under the status bar (full-bleed covers); the back button floats */
  bleedTop?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const scrollY = useRef(new Animated.Value(0)).current;
  // Android draws edge to edge: without a scrim, scrolled text runs under the status bar and the
  // floating back button. The scrim fades in once the page moves, so covers stay untouched at rest.
  const scrimHeight = insets.top + (back ? 56 : space.md);
  return (
    <View style={{ flex: 1, backgroundColor: color.bg }}>
      <Glow tint={tint} />
      <Animated.ScrollView
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: Platform.OS !== 'web' })}
        scrollEventThrottle={16}
        contentContainerStyle={[
          { paddingTop: bleedTop ? 0 : insets.top + (back ? 56 : space.lg), paddingHorizontal: space.xl, paddingBottom: (footer ? 120 : 40) + insets.bottom },
          contentStyle,
        ]}
        refreshControl={onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={color.textMuted} /> : undefined}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {title && (
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', marginBottom: space.xl, gap: space.md }}>
            <View style={{ flex: 1 }}>
              <Txt variant="hero" accessibilityRole="header">
                {title}
              </Txt>
              {subtitle && (
                <Txt variant="bodyMuted" style={{ marginTop: 4 }}>
                  {subtitle}
                </Txt>
              )}
            </View>
            {right}
          </View>
        )}
        {children}
      </Animated.ScrollView>
      {insets.top > 0 && (
        <Animated.View
          pointerEvents="none"
          style={[styles.scrim, { height: scrimHeight, opacity: scrollY.interpolate({ inputRange: [0, 24], outputRange: [0, 1], extrapolate: 'clamp' }) }]}
        >
          <LinearGradient
            colors={['rgba(14,15,17,0.96)', 'rgba(14,15,17,0.96)', 'rgba(14,15,17,0)']}
            locations={[0, insets.top / scrimHeight, 1]}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
      )}
      {back && (
        <View style={{ position: 'absolute', top: insets.top + 8, left: space.lg }}>
          <IconButton name="chevron-left" label="Back" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />
        </View>
      )}
      {footer && (
        <View style={[styles.footer, { paddingBottom: insets.bottom + space.md }]}>
          {/* Solid behind the action, with a short fade above it so rows scroll away under it cleanly. */}
          <LinearGradient pointerEvents="none" colors={['rgba(14,15,17,0)', color.bg]} style={styles.footerFade} />
          {footer}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  footer: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: space.xl, paddingTop: space.md, backgroundColor: color.bg },
  footerFade: { position: 'absolute', left: 0, right: 0, top: -space.xxl, height: space.xxl },
  scrim: { position: 'absolute', top: 0, left: 0, right: 0 },
});
