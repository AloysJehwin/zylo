import { useId } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Circle, Defs, G, Line, LinearGradient, RadialGradient, Rect, Stop } from 'react-native-svg';
import type { CoverTheme } from '../theme/cover';
import { color, radius as r } from '../theme/tokens';

/**
 * Generated square cover art for an event: soft colour fields from the event's theme plus one
 * of four quiet line patterns. No organizer-supplied images are ever loaded.
 */
export function Cover({ theme, size, radius = r.lg, style }: { theme: CoverTheme; size?: number; radius?: number; style?: StyleProp<ViewStyle> }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const [s0, s1, s2] = theme.stops;
  const q = theme.r;
  const at = (i: number, lo = 10, hi = 90) => lo + (q[i] ?? 0.5) * (hi - lo);
  return (
    <View
      style={[
        { width: size ?? '100%', aspectRatio: 1, borderRadius: radius, overflow: 'hidden', backgroundColor: color.bgRaised },
        style,
      ]}
    >
      <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice">
        <Defs>
          <LinearGradient id={`bg${uid}`} x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor={s2} stopOpacity="1" />
            <Stop offset="1" stopColor="#09090B" stopOpacity="1" />
          </LinearGradient>
          <RadialGradient id={`a${uid}`} cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor={s0} stopOpacity="0.95" />
            <Stop offset="1" stopColor={s0} stopOpacity="0" />
          </RadialGradient>
          <RadialGradient id={`b${uid}`} cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor={s1} stopOpacity="0.85" />
            <Stop offset="1" stopColor={s1} stopOpacity="0" />
          </RadialGradient>
          <RadialGradient id={`c${uid}`} cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor="#FFFFFF" stopOpacity="0.35" />
            <Stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
          </RadialGradient>
        </Defs>
        <Rect x="0" y="0" width="100" height="100" fill={`url(#bg${uid})`} />
        <Circle cx={at(0)} cy={at(1)} r={38 + (q[2] ?? 0.5) * 22} fill={`url(#a${uid})`} />
        <Circle cx={at(3)} cy={at(4)} r={30 + (q[5] ?? 0.5) * 20} fill={`url(#b${uid})`} />
        <Circle cx={at(6, 20, 80)} cy={at(7, 15, 60)} r={14 + (q[8] ?? 0.5) * 10} fill={`url(#c${uid})`} />
        <Pattern variant={theme.pattern} q={q} />
      </Svg>
    </View>
  );
}

function Pattern({ variant, q }: { variant: number; q: number[] }) {
  const stroke = 'rgba(255,255,255,0.16)';
  if (variant === 0) {
    const cx = 20 + (q[9] ?? 0.5) * 60;
    const cy = 20 + (q[10] ?? 0.5) * 60;
    return (
      <G>
        {[10, 18, 26, 34, 42, 50, 58].map((rad) => (
          <Circle key={rad} cx={cx} cy={cy} r={rad} stroke={stroke} strokeWidth={0.35} fill="none" />
        ))}
      </G>
    );
  }
  if (variant === 1) {
    const dots = [];
    for (let x = 6; x < 100; x += 8) for (let y = 6; y < 100; y += 8) dots.push(<Circle key={`${x}-${y}`} cx={x} cy={y} r={0.55} fill="rgba(255,255,255,0.22)" />);
    return <G>{dots}</G>;
  }
  if (variant === 2) {
    const lines = [];
    for (let i = -100; i < 100; i += 7) lines.push(<Line key={i} x1={i} y1={0} x2={i + 100} y2={100} stroke={stroke} strokeWidth={0.3} />);
    return <G>{lines}</G>;
  }
  const arcs = [];
  for (let i = 0; i < 7; i++) arcs.push(<Circle key={i} cx={100} cy={100} r={22 + i * 11} stroke={stroke} strokeWidth={0.35} fill="none" />);
  return <G>{arcs}</G>;
}
