import type { CSSProperties } from 'react';

/**
 * Generated event covers. There is no image storage: an event stores only its theme id in the
 * details JSON ("theme": "lagoon"), and every console draws the cover from CSS gradients.
 * The tint colours the page around the event (top glow, focus, meters).
 */
export const THEMES = [
  { id: 'aurora', name: 'Aurora', tint: '#8b7cf6' },
  { id: 'lagoon', name: 'Lagoon', tint: '#2ec4b6' },
  { id: 'ember', name: 'Ember', tint: '#ff7a45' },
  { id: 'citrus', name: 'Citrus', tint: '#f2c230' },
  { id: 'bloom', name: 'Bloom', tint: '#ff5fa2' },
  { id: 'blueprint', name: 'Blueprint', tint: '#4f8dff' },
  { id: 'moss', name: 'Moss', tint: '#6fcf86' },
  { id: 'graphite', name: 'Graphite', tint: '#a3a3ad' },
] as const;

export type ThemeId = (typeof THEMES)[number]['id'];

export const DEFAULT_THEME: ThemeId = 'aurora';

export function isThemeId(v: string): v is ThemeId {
  return THEMES.some((t) => t.id === v);
}

export function themeForSeed(seed: number): ThemeId {
  return THEMES[Math.abs(Math.trunc(seed)) % THEMES.length]!.id;
}

export function tintOf(id: ThemeId): string {
  return THEMES.find((t) => t.id === id)?.tint ?? THEMES[0].tint;
}

/** Deterministic 0..99 offsets so two events with the same theme still look different. */
function offsets(seed: number): [number, number, number] {
  const s = Math.abs(Math.trunc(seed)) + 1;
  return [(s * 37) % 100, (s * 61 + 23) % 100, (s * 17 + 71) % 100];
}

export function coverStyle(id: ThemeId, seed = 0): CSSProperties {
  const [a, b, c] = offsets(seed);
  switch (id) {
    case 'aurora':
      return {
        backgroundColor: '#140f2e',
        backgroundImage: [
          `radial-gradient(60% 55% at ${20 + a * 0.5}% ${25 + b * 0.3}%, #8b7cf6cc, transparent 70%)`,
          `radial-gradient(50% 50% at ${70 - c * 0.3}% ${70 - a * 0.2}%, #33d6c8aa, transparent 70%)`,
          `radial-gradient(45% 40% at ${85 - b * 0.4}% ${15 + c * 0.2}%, #ff7ac6aa, transparent 70%)`,
          'linear-gradient(160deg, #1d1645, #0d0a20)',
        ].join(','),
      };
    case 'lagoon':
      return {
        backgroundColor: '#05302e',
        backgroundImage: [
          `repeating-radial-gradient(circle at ${a < 50 ? 0 : 100}% ${b < 50 ? 0 : 100}%, #2ec4b633 0 2px, transparent 2px 22px)`,
          `radial-gradient(70% 70% at ${30 + c * 0.4}% ${40 + a * 0.2}%, #41e2cf77, transparent 70%)`,
          'linear-gradient(200deg, #0a4d48, #031c1b)',
        ].join(','),
      };
    case 'ember':
      return {
        backgroundColor: '#2a0d06',
        backgroundImage: [
          `radial-gradient(65% 60% at ${60 + a * 0.3}% ${30 + b * 0.3}%, #ffb15cdd, transparent 65%)`,
          'repeating-linear-gradient(135deg, #ff7a4526 0 14px, transparent 14px 34px)',
          'linear-gradient(170deg, #b8341a, #3a0f07 75%)',
        ].join(','),
      };
    case 'citrus':
      return {
        backgroundColor: '#f08a1c',
        backgroundImage: [
          'radial-gradient(circle, #fff3b0 0 3px, transparent 3.5px)',
          `radial-gradient(80% 80% at ${20 + a * 0.6}% ${20 + b * 0.5}%, #ffe14d, transparent 70%)`,
          'linear-gradient(150deg, #ffcb2f, #ef6a1e)',
        ].join(','),
        backgroundSize: '18px 18px, 100% 100%, 100% 100%',
      };
    case 'bloom':
      return {
        backgroundColor: '#3a0a2a',
        backgroundImage: [
          `conic-gradient(from ${a * 3.6}deg at ${40 + b * 0.2}% ${55 + c * 0.1}%, #ff5fa2, #8a3cf0, #ff9f6e, #ff5fa2)`,
          'radial-gradient(circle at 50% 50%, transparent 40%, #1a0414cc 100%)',
        ]
          .reverse()
          .join(','),
      };
    case 'blueprint':
      return {
        backgroundColor: '#0b2a6b',
        backgroundImage: [
          'linear-gradient(#ffffff1f 1px, transparent 1px)',
          'linear-gradient(90deg, #ffffff1f 1px, transparent 1px)',
          'linear-gradient(#ffffff0f 1px, transparent 1px)',
          'linear-gradient(90deg, #ffffff0f 1px, transparent 1px)',
          `radial-gradient(70% 60% at ${30 + a * 0.4}% ${30 + b * 0.4}%, #4f8dffbb, transparent 70%)`,
          'linear-gradient(180deg, #123b91, #08204f)',
        ].join(','),
        backgroundSize: '48px 48px, 48px 48px, 12px 12px, 12px 12px, 100% 100%, 100% 100%',
      };
    case 'moss':
      return {
        backgroundColor: '#0e2a17',
        backgroundImage: [
          `radial-gradient(120% 60% at ${50 + a * 0.2}% 115%, #6fcf86dd 0 30%, transparent 31%)`,
          `radial-gradient(120% 60% at ${30 + b * 0.3}% 135%, #2f8f52 0 45%, transparent 46%)`,
          `radial-gradient(40% 35% at ${70 - c * 0.3}% 25%, #e9f7a888, transparent 70%)`,
          'linear-gradient(180deg, #1d4a2b, #0b2213)',
        ].join(','),
      };
    case 'graphite':
    default:
      return {
        backgroundColor: '#1b1b1f',
        backgroundImage: [
          'repeating-linear-gradient(45deg, #ffffff0d 0 1px, transparent 1px 9px)',
          `radial-gradient(70% 70% at ${30 + a * 0.4}% ${25 + b * 0.3}%, #6b6b78aa, transparent 70%)`,
          'linear-gradient(160deg, #2b2b31, #121215)',
        ].join(','),
      };
  }
}
