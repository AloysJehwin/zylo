/**
 * The agent's visible work: one row per real read or check, in order. Spinner while it runs, then
 * a check (passed), a warning, a cross (failed) or a dash (unknown: no wallet to read yet).
 */
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import type { RowStatus, TraceRow } from '../../state/agent';
import { color, font, space } from '../../theme/tokens';
import { Icon, ListGroup, Txt, type IconName } from '../ui';

const LOOK: Record<Exclude<RowStatus, 'running'>, { icon: IconName; tint: string; word: string }> = {
  ok: { icon: 'check', tint: color.ok, word: 'passed' },
  warn: { icon: 'alert-triangle', tint: color.warn, word: 'warning' },
  fail: { icon: 'x', tint: color.bad, word: 'failed' },
  unknown: { icon: 'minus', tint: color.textFaint, word: 'unknown' },
};

export function StatusGlyph({ status, size = 16 }: { status: RowStatus; size?: number }) {
  if (status === 'running') return <ActivityIndicator size="small" color={color.textMuted} />;
  const l = LOOK[status];
  return <Icon name={l.icon} size={size} color={l.tint} />;
}

export function statusWord(status: RowStatus): string {
  return status === 'running' ? 'in progress' : LOOK[status].word;
}

export function TraceLine({ row }: { row: Pick<TraceRow, 'label' | 'detail' | 'status'> }) {
  return (
    <View style={styles.row} accessible accessibilityLabel={`${row.label}: ${statusWord(row.status)}.${row.detail ? ` ${row.detail}` : ''}`}>
      <View style={styles.glyph}>
        <StatusGlyph status={row.status} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Txt variant="body" style={{ fontFamily: font.medium, fontSize: 14, lineHeight: 19, color: row.status === 'running' ? color.textMuted : color.text }}>
          {row.label}
        </Txt>
        {!!row.detail && <Txt variant="small">{row.detail}</Txt>}
      </View>
    </View>
  );
}

export function Trace({ rows }: { rows: TraceRow[] }) {
  if (rows.length === 0) return null;
  return (
    <View accessibilityLiveRegion="polite">
      <ListGroup>
        {rows.map((r) => (
          <TraceLine key={r.key} row={r} />
        ))}
      </ListGroup>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingHorizontal: space.lg, paddingVertical: 11 },
  glyph: { width: 22, height: 19, alignItems: 'center', justifyContent: 'center' },
});
