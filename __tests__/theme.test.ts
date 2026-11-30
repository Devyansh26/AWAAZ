import { colors, touchTarget } from '../src/ui/theme';

/** WCAG 2.1 relative luminance and contrast. */
function luminance(hex: string): number {
  const channel = (at: number): number => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (light + 0.05) / (dark + 0.05);
}

const surfaces = ['background', 'surface', 'surfaceRaised'] as const;
const inks = [
  'text',
  'textMuted',
  'textFaint',
  'accentText',
  'secondary',
  'success',
  'warning',
  'danger',
] as const;

describe('text is readable (AA, 4.5:1)', () => {
  for (const surface of surfaces) {
    it.each(inks)(`%s on ${surface}`, ink => {
      expect(contrast(colors[ink], colors[surface])).toBeGreaterThanOrEqual(
        4.5,
      );
    });
  }

  it.each([
    ['onAccent', 'accent'],
    ['onDanger', 'dangerSurface'],
    ['text', 'accentSoft'],
    ['accentText', 'accentSoft'],
  ] as const)('%s on %s', (ink, surface) => {
    expect(contrast(colors[ink], colors[surface])).toBeGreaterThanOrEqual(4.5);
  });
});

it.each(surfaces)('control outlines are visible on %s (3:1)', surface => {
  expect(contrast(colors.outline, colors[surface])).toBeGreaterThanOrEqual(3);
});

/** The overlay is native and cannot import the theme; its pairs are repeated here. */
it.each([
  ['#FFFFFF', '#4B5563'],
  ['#FFFFFF', '#D32F2F'],
  ['#FFFFFF', '#1B7F3B'],
  ['#000000', '#FFB300'],
  ['#000000', '#39FF88'],
  ['#FFFFFF', '#26323A'],
])('overlay: %s on %s', (ink, surface) => {
  expect(contrast(ink, surface)).toBeGreaterThanOrEqual(4.5);
});

it('touch targets are at least 48dp', () => {
  expect(touchTarget).toBeGreaterThanOrEqual(48);
});
