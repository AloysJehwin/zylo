import { useMemo } from 'react';
import { View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import { create } from 'qrcode';

/** QR code drawn as one SVG path (dark modules on white, 4-module quiet zone). */
export function QrCode({ value, size = 240, ecl = 'M' }: { value: string; size?: number; ecl?: 'L' | 'M' | 'Q' | 'H' }) {
  const { d, n } = useMemo(() => {
    const qr = create(value, { errorCorrectionLevel: ecl });
    const count = qr.modules.size;
    const data = qr.modules.data;
    let path = '';
    for (let y = 0; y < count; y++) {
      for (let x = 0; x < count; x++) {
        if (data[y * count + x]) path += `M${x + 4} ${y + 4}h1v1h-1z`;
      }
    }
    return { d: path, n: count + 8 };
  }, [value, ecl]);
  return (
    <View style={{ width: size, height: size, borderRadius: 16, overflow: 'hidden', backgroundColor: '#fff' }} accessibilityRole="image" accessibilityLabel="QR code">
      <Svg width={size} height={size} viewBox={`0 0 ${n} ${n}`}>
        <Rect x={0} y={0} width={n} height={n} fill="#FFFFFF" />
        <Path d={d} fill="#0E0F11" />
      </Svg>
    </View>
  );
}
