/**
 * Design tokens. Near-black canvas with a soft top glow, translucent surfaces with hairline
 * borders, white pill primary buttons, muted grey secondary text, serif display titles.
 */
export const color = {
  bg: '#0E0F11',
  bgRaised: '#15161A',
  surface: 'rgba(255,255,255,0.05)',
  surfaceStrong: 'rgba(255,255,255,0.08)',
  surfacePressed: 'rgba(255,255,255,0.11)',
  hairline: 'rgba(255,255,255,0.08)',
  hairlineStrong: 'rgba(255,255,255,0.14)',
  text: '#F4F4F5',
  textMuted: 'rgba(244,244,245,0.58)',
  textFaint: 'rgba(244,244,245,0.38)',
  onPrimary: '#0E0F11',
  primary: '#F4F4F5',
  ok: '#5BD69A',
  okSoft: 'rgba(91,214,154,0.14)',
  warn: '#F2C14E',
  warnSoft: 'rgba(242,193,78,0.13)',
  bad: '#FF7A70',
  badSoft: 'rgba(255,122,112,0.13)',
  info: '#8FB4FF',
  infoSoft: 'rgba(143,180,255,0.13)',
  overlay: 'rgba(0,0,0,0.6)',
} as const;

export const radius = { sm: 8, md: 12, lg: 16, xl: 22, pill: 999 } as const;
export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 28, xxxl: 40 } as const;

export const font = {
  regular: 'Inter_400Regular',
  medium: 'Inter_500Medium',
  semibold: 'Inter_600SemiBold',
  bold: 'Inter_700Bold',
  display: 'InstrumentSerif_400Regular',
  displayItalic: 'InstrumentSerif_400Regular_Italic',
  mono: 'Menlo',
} as const;

export const type = {
  hero: { fontFamily: font.display, fontSize: 40, lineHeight: 44, color: color.text, letterSpacing: -0.4 },
  title: { fontFamily: font.display, fontSize: 30, lineHeight: 34, color: color.text, letterSpacing: -0.2 },
  cardTitle: { fontFamily: font.display, fontSize: 22, lineHeight: 26, color: color.text },
  heading: { fontFamily: font.semibold, fontSize: 17, lineHeight: 22, color: color.text },
  body: { fontFamily: font.regular, fontSize: 15, lineHeight: 21, color: color.text },
  bodyMuted: { fontFamily: font.regular, fontSize: 15, lineHeight: 21, color: color.textMuted },
  label: { fontFamily: font.medium, fontSize: 13, lineHeight: 17, color: color.textMuted },
  small: { fontFamily: font.regular, fontSize: 13, lineHeight: 18, color: color.textMuted },
  caps: { fontFamily: font.semibold, fontSize: 11, lineHeight: 14, letterSpacing: 0.8, color: color.textFaint },
  mono: { fontFamily: font.mono, fontSize: 12, lineHeight: 17, color: color.text },
} as const;
