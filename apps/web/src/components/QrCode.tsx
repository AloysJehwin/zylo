import QRCode from 'qrcode';
import { useEffect, useState } from 'react';

/** Crisp SVG QR code, always dark-on-light (what phone cameras read best). */
export function QrCode({ text, label, className = '' }: { text: string; label: string; className?: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    QRCode.toString(text, { type: 'svg', errorCorrectionLevel: 'M', margin: 2, color: { dark: '#0b0f26', light: '#ffffff' } })
      .then((s) => !cancelled && (setSvg(s), setError(null)))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, [text]);

  if (error) return <p className="note note-bad">Could not draw the QR code: {error}</p>;
  if (!svg) return <div className={`skeleton aspect-square w-full ${className}`} aria-hidden="true" />;
  return (
    <img
      src={`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`}
      alt={label}
      className={`block aspect-square w-full rounded-[var(--t-radius-sm)] bg-white [image-rendering:pixelated] ${className}`}
    />
  );
}
