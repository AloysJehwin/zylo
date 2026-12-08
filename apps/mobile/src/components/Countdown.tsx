import { formatDuration } from '../lib/format';
import { useNow } from '../state/chain';
import { Txt } from './ui';
import type { TextStyle } from 'react-native';

export function Countdown({ until, style, expired = 'ended' }: { until: number; style?: TextStyle; expired?: string }) {
  const now = useNow();
  const left = until - now;
  return (
    <Txt style={[{ fontVariant: ['tabular-nums'] }, style]} accessibilityLiveRegion="polite">
      {left > 0 ? formatDuration(left) : expired}
    </Txt>
  );
}
