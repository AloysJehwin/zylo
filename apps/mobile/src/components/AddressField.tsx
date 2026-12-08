import { useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import type { Address } from 'viem';
import { parseAddressInput } from '../lib/format';
import { color, font, radius, space } from '../theme/tokens';
import { ScanModal } from './ScanModal';
import { IconButton, Txt } from './ui';

/** Wallet address entry: type/paste, or scan an address QR (plain address or ethereum: URI). */
export function AddressField({
  value,
  onChange,
  placeholder = '0x… wallet address',
  scanTitle = 'Scan a wallet address',
  label,
  onSubmit,
  autoFocus,
}: {
  value: string;
  onChange(text: string): void;
  placeholder?: string;
  scanTitle?: string;
  label?: string;
  onSubmit?: (a: Address) => void;
  autoFocus?: boolean;
}) {
  const [scanning, setScanning] = useState(false);
  const parsed = parseAddressInput(value);
  const invalid = value.trim().length > 0 && !parsed;
  return (
    <View style={{ gap: 6 }}>
      {label && <Txt variant="label">{label}</Txt>}
      <View style={[styles.wrap, invalid && { borderColor: color.bad }]}>
        <TextInput
          value={value}
          onChangeText={onChange}
          placeholder={placeholder}
          placeholderTextColor={color.textFaint}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          importantForAutofill="no"
          spellCheck={false}
          autoFocus={autoFocus}
          style={styles.input}
          accessibilityLabel={label ?? placeholder}
          onSubmitEditing={() => parsed && onSubmit?.(parsed)}
          returnKeyType="done"
        />
        <IconButton name="maximize" label={scanTitle} onPress={() => setScanning(true)} style={{ backgroundColor: color.surfaceStrong }} />
      </View>
      {invalid && (
        <Txt variant="small" style={{ color: color.bad }}>
          That isn’t a wallet address (0x followed by 40 hex characters).
        </Txt>
      )}
      <ScanModal
        visible={scanning}
        title={scanTitle}
        hint="Point the camera at a wallet address QR code. Only the address is read."
        pastePlaceholder="0x…"
        onClose={() => setScanning(false)}
        onResult={(text) => {
          const a = parseAddressInput(text);
          if (!a) return 'That QR code doesn’t contain a wallet address.';
          onChange(a);
          return null;
        }}
      />
    </View>
  );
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
    paddingRight: 4,
    paddingVertical: 4,
  },
  input: { flex: 1, height: 40, color: color.text, fontFamily: font.mono, fontSize: 13 },
});
