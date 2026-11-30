/**
 * Awaaz's visual language.
 *
 * Voice-first means the screen is usually *not* where the action is: the UI's job is
 * setup, reassurance and inspection. So it stays dark (it is often glanced at mid-task),
 * high-contrast, and keeps one warm accent for anything that speaks or listens.
 */

export const colors = {
  background: '#0B0D14',
  surface: '#151A28',
  surfaceRaised: '#1D2436',
  border: '#28314A',

  text: '#E9ECF5',
  textMuted: '#8C95AE',
  textFaint: '#5D6682',

  accent: '#7C5CFF',
  accentSoft: '#2A2550',
  listening: '#FF7A45',

  success: '#34D399',
  warning: '#FBBF24',
  danger: '#F87171',
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

export const radius = {
  sm: 8,
  md: 12,
  lg: 18,
  pill: 999,
} as const;

export const typography = {
  display: { fontSize: 32, fontWeight: '700' as const, letterSpacing: -0.5 },
  title: { fontSize: 20, fontWeight: '700' as const },
  subtitle: { fontSize: 15, fontWeight: '600' as const },
  body: { fontSize: 14, fontWeight: '400' as const },
  small: { fontSize: 12, fontWeight: '400' as const },
  mono: {
    fontFamily: 'monospace',
    fontSize: 11,
  },
} as const;
