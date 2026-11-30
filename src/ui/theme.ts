/**
 * Awaaz's visual language, and the only place colours are defined.
 *
 * Near-black with one neon green for anything that acts and one teal for anything that merely
 * informs. Every text and control pairing is checked for WCAG AA in `__tests__/theme.test.ts`;
 * add new pairings there.
 */

export const colors = {
  background: '#05080A',
  surface: '#0C1214',
  surfaceRaised: '#141D20',
  border: '#2A3A40',
  /** Outlines of controls, which must themselves be visible. */
  outline: '#5F7A72',

  text: '#F1FBF5',
  textMuted: '#BCCBC4',
  textFaint: '#98AAA1',

  accent: '#39FF88',
  /** Text and icons on the accent. */
  onAccent: '#03130A',
  accentSoft: '#0E2B1B',
  accentText: '#39FF88',
  secondary: '#2CE5DC',
  glow: '#39FF88',

  success: '#39FF88',
  warning: '#FFC845',
  danger: '#FF7B7B',
  /** Behind white text, where `danger` itself is too light to read. */
  dangerSurface: '#C62828',
  onDanger: '#FFFFFF',
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 18,
  xl: 24,
  xxl: 40,
} as const;

export const radius = {
  sm: 12,
  md: 16,
  lg: 24,
  pill: 999,
} as const;

/** Smallest side of anything that can be touched. */
export const touchTarget = 56;

/** Font sizes are in sp, so they follow the system's font scale. */
export const typography = {
  display: { fontSize: 38, fontWeight: '800' as const, letterSpacing: -0.5 },
  title: { fontSize: 24, fontWeight: '700' as const },
  subtitle: { fontSize: 20, fontWeight: '700' as const },
  body: { fontSize: 18, fontWeight: '400' as const },
  small: { fontSize: 16, fontWeight: '400' as const },
  mono: {
    fontFamily: 'monospace',
    fontSize: 14,
  },
} as const;

/** A soft halo. Decorative only: nothing is readable because of it. */
export const glow = {
  shadowColor: colors.glow,
  elevation: 16,
} as const;
