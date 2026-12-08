/**
 * "Pay with": the coins an event takes, with the wallet's balance of each. Shown only when there
 * is more than one coin to pick (US-dollar events); BNB events show nothing.
 */
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { coinList } from '@zylo/sdk/browser';
import { balanceText, money } from '../lib/money';
import { haptic } from '../lib/haptics';
import type { PayWith } from '../state/payWith';
import { color, font, space } from '../theme/tokens';
import { Card, Chip, Note, Txt } from './ui';

export function PayWithPicker({ pay, amount, hint }: { pay: PayWith; amount: bigint; hint?: string }) {
  if (!pay.multi) return null;
  const sel = pay.selected;
  return (
    <View style={{ gap: space.md }}>
      <Card padded={false}>
        <View style={{ paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.sm, gap: 4 }}>
          <Txt variant="heading">Pay with</Txt>
          {hint && <Txt variant="small">{hint}</Txt>}
        </View>
        <View accessibilityRole="radiogroup">
          {pay.choices.map((c) => {
            const on = !!sel && c.token.address === sel.token.address;
            const short = c.enough === false;
            const held = c.balance === null ? null : `${balanceText(c.balance, c.token)} in your wallet`;
            return (
              <Pressable
                key={c.token.address}
                accessibilityRole="radio"
                accessibilityState={{ checked: on }}
                accessibilityLabel={[c.token.symbol, held, short ? 'not enough' : null].filter(Boolean).join(', ')}
                onPress={() => {
                  haptic.select();
                  pay.pick(c.token.address);
                }}
                style={({ pressed }) => [styles.row, pressed && { backgroundColor: color.surfacePressed }]}
              >
                <View style={[styles.radio, on && { borderColor: color.text }]}>{on && <View style={styles.radioDot} />}</View>
                <Text style={{ flex: 1, fontSize: 15, lineHeight: 21, fontFamily: font.regular, color: color.textMuted }} numberOfLines={1}>
                  <Text style={{ fontFamily: font.semibold, color: color.text }}>{c.token.symbol}</Text>
                  {held ? ` · ${held}` : ''}
                </Text>
                {short && <Chip label="Not enough" tone="warn" />}
              </Pressable>
            );
          })}
        </View>
      </Card>
      {sel && sel.enough === false && sel.balance !== null && (
        <Note tone="warn" title={`Not enough ${sel.token.symbol}`}>
          {`This needs ${money(amount, sel.token)}; your wallet holds ${balanceText(sel.balance, sel.token)}. Pick another coin, or top up or swap in your own wallet first.`}
        </Note>
      )}
    </View>
  );
}

/** "Pay with USDT, USDC, USD1 or FDUSD" (when there's no wallet to check balances against). */
export function acceptedCoinsLine(pay: PayWith): string | null {
  return pay.multi ? `Pay with ${coinList(pay.choices.map((c) => c.token))}` : null;
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: space.lg,
    paddingVertical: 14,
    minHeight: 52,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.hairline,
  },
  radio: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    borderColor: color.hairlineStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: color.text },
});
