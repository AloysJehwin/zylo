import { CameraView, useCameraPermissions } from 'expo-camera';
import { useEffect, useRef, useState } from 'react';
import { Modal, Platform, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { haptic } from '../lib/haptics';
import { color, font, radius, space } from '../theme/tokens';
import { Button, IconButton, Note, Txt } from './ui';

/**
 * Full-screen QR scanner with a paste field. `onResult` returns an error message to keep
 * scanning (e.g. "not a Zylo code"), or null to accept and close.
 */
export function ScanModal({
  visible,
  title,
  hint,
  pastePlaceholder = 'Or paste the text here',
  onResult,
  onClose,
}: {
  visible: boolean;
  title: string;
  hint: string;
  pastePlaceholder?: string;
  onResult(text: string): string | null | Promise<string | null>;
  onClose(): void;
}) {
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();
  const [error, setError] = useState<string | null>(null);
  const [camError, setCamError] = useState<string | null>(null);
  const [pasted, setPasted] = useState('');
  const busy = useRef(false);
  const lastData = useRef<string | null>(null);

  useEffect(() => {
    if (!visible) {
      setError(null);
      setPasted('');
      lastData.current = null;
      busy.current = false;
    }
  }, [visible]);

  const submit = async (text: string, fromCamera: boolean) => {
    if (busy.current) return;
    if (fromCamera && text === lastData.current) return; // same frame again
    busy.current = true;
    lastData.current = text;
    try {
      const err = await onResult(text.trim());
      if (err) {
        setError(err);
        if (fromCamera) haptic.warning();
      } else {
        haptic.success();
        onClose();
      }
    } finally {
      busy.current = false;
    }
  };

  const canUseCamera = permission?.granted && !camError;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose} transparent={false}>
      <View style={{ flex: 1, backgroundColor: '#000' }}>
        {canUseCamera ? (
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={({ data }) => void submit(data, true)}
            onMountError={(e) => setCamError(e.message || 'Camera unavailable')}
          />
        ) : null}
        <View style={[StyleSheet.absoluteFill, { backgroundColor: canUseCamera ? 'rgba(0,0,0,0.25)' : color.bg }]} pointerEvents="none" />
        <View style={{ paddingTop: insets.top + space.md, paddingHorizontal: space.xl, flexDirection: 'row', alignItems: 'center', gap: space.md }}>
          <IconButton name="x" label="Close scanner" onPress={onClose} />
          <Txt variant="heading" style={{ flex: 1 }}>
            {title}
          </Txt>
        </View>
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl }}>
          {canUseCamera ? (
            <View style={styles.frame} />
          ) : (
            <View style={{ gap: space.md, alignSelf: 'stretch' }}>
              {permission && !permission.granted && !camError && (
                <>
                  <Txt variant="bodyMuted">Allow the camera to scan the code, or paste it below.</Txt>
                  {permission.canAskAgain !== false && <Button title="Allow camera" icon="camera" onPress={() => void requestPermission()} />}
                </>
              )}
              {(camError || (Platform.OS === 'web' && !permission)) && <Note tone="info">{`Camera not available here${camError ? ` (${camError})` : ''}. Paste the text instead.`}</Note>}
            </View>
          )}
        </View>
        <View style={{ padding: space.xl, paddingBottom: insets.bottom + space.xl, gap: space.md, backgroundColor: 'rgba(14,15,17,0.92)' }}>
          <Txt variant="small">{hint}</Txt>
          {error && <Note tone="bad">{error}</Note>}
          <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center' }}>
            <TextInput
              value={pasted}
              onChangeText={setPasted}
              placeholder={pastePlaceholder}
              placeholderTextColor={color.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              importantForAutofill="no"
              style={styles.input}
              accessibilityLabel={pastePlaceholder}
              onSubmitEditing={() => pasted && void submit(pasted, false)}
            />
            <Button title="Use" size="md" disabled={!pasted.trim()} onPress={() => void submit(pasted, false)} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  // Shrinks with the space left when the keyboard is open, instead of riding over the header.
  frame: { height: '100%', maxHeight: 250, aspectRatio: 1, borderRadius: 28, borderWidth: 2, borderColor: 'rgba(255,255,255,0.85)' },
  input: {
    flex: 1,
    height: 44,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    backgroundColor: color.surfaceStrong,
    color: color.text,
    fontFamily: font.regular,
    fontSize: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairlineStrong,
  },
});
