/**
 * A deterministic visual theme for an event, generated from its on-chain details (name, venue,
 * id). Organizer text is untrusted: only a hash and an optional hex `accent`/`color` field are
 * used, never URLs or images.
 */
import { keccak256, stringToHex } from 'viem';

export interface CoverTheme {
  hue: number;
  /** strong accent (chips, highlights) */
  accent: string;
  /** soft page tint used in the top glow */
  tint: string;
  /** three gradient stops for the cover art */
  stops: [string, string, string];
  /** pattern overlay variant 0..3 */
  pattern: number;
  /** pseudo-random numbers 0..1 for blob positions */
  r: number[];
}

const hsl = (h: number, s: number, l: number, a = 1) => `hsla(${((h % 360) + 360) % 360}, ${s}%, ${l}%, ${a})`;

function hueFromHex(hex: string): number | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = Number.parseInt(m[1]!, 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) return 0;
  const d = max - min;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return Math.round(h * 60 + 360) % 360;
}

export function coverTheme(seed: { id: bigint | number; name: string; venue?: string | null; accent?: string | null }): CoverTheme {
  const digest = keccak256(stringToHex(`${seed.id}|${seed.name}|${seed.venue ?? ''}`));
  const bytes: number[] = [];
  for (let i = 2; i < 66; i += 2) bytes.push(Number.parseInt(digest.slice(i, i + 2), 16));
  const fixed = seed.accent ? hueFromHex(seed.accent) : null;
  const hue = fixed ?? Math.round((bytes[0]! / 255) * 360);
  const spread = 28 + (bytes[1]! % 50);
  return {
    hue,
    accent: hsl(hue, 85, 72),
    tint: hsl(hue, 70, 45, 0.28),
    stops: [hsl(hue, 78, 58), hsl(hue + spread, 80, 64), hsl(hue - spread * 1.4, 60, 30)],
    pattern: bytes[2]! % 4,
    r: bytes.slice(3, 15).map((b) => b / 255),
  };
}

/** Display-safe venue / description / accent from the parsed details JSON (untrusted). */
export function detailsText(json: Record<string, unknown> | null): { venue: string | null; description: string | null; accent: string | null } {
  const str = (k: string, max: number) => {
    const v = json?.[k];
    if (typeof v !== 'string') return null;
    // eslint-disable-next-line no-control-regex
    const clean = v.replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, ' ').trim();
    return clean ? clean.slice(0, max) : null;
  };
  return {
    venue: str('venue', 120) ?? str('location', 120),
    description: str('description', 600),
    accent: str('accent', 9) ?? str('color', 9),
  };
}
