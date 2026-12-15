import { describe, expect, it } from 'vitest';
import {
  compositeOver,
  contrastRatio,
  meetsWcagAA,
  meetsWcagAAA,
  parseColor,
  relativeLuminance,
} from '../src/theme/contrast';
import {
  darkColors,
  lightColors,
  MIN_TOUCH_TARGET,
  radiusScale,
  spacingScale,
  tokens,
  touchTarget,
  typeScale,
  type SemanticColors,
} from '../src/theme/tokens';

const TEXT_KEYS: Array<keyof SemanticColors> = [
  'label',
  'label2',
  'label3',
  'accentText',
  'success',
  'warning',
  'danger',
];

describe('WCAG 2.1 contrast utilities', () => {
  it('parses hex and rgb/rgba colors', () => {
    expect(parseColor('#000')).toEqual({ r: 0, g: 0, b: 0, a: 1 });
    expect(parseColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseColor('#D70022')).toEqual({ r: 215, g: 0, b: 34, a: 1 });
    expect(parseColor('rgba(60, 60, 67, 0.73)')).toEqual({
      r: 60,
      g: 60,
      b: 67,
      a: 0.73,
    });
    expect(parseColor('rgb(255 0 0 / 50%)')).toMatchObject({ r: 255, g: 0, b: 0, a: 0.5 });
  });

  it('computes relative luminance and contrast ratios', () => {
    expect(relativeLuminance('#FFFFFF')).toBeCloseTo(1, 5);
    expect(relativeLuminance('#000000')).toBeCloseTo(0, 5);
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 2);
    expect(contrastRatio('#FFFFFF', '#000000')).toBeCloseTo(21, 2);
    expect(contrastRatio('#777777', '#FFFFFF')).toBeLessThan(4.5);
    expect(contrastRatio('#767676', '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
    expect(meetsWcagAA('#767676', '#FFFFFF')).toBe(true);
    expect(meetsWcagAA('#777777', '#FFFFFF')).toBe(false);
    expect(meetsWcagAAA('#000000', '#FFFFFF')).toBe(true);
    expect(meetsWcagAAA('#767676', '#FFFFFF')).toBe(false);
  });

  it('composites translucent colors over their backdrop', () => {
    const composited = compositeOver('rgba(0, 0, 0, 0.5)', '#FFFFFF');
    expect(composited.r).toBeCloseTo(127.5, 1);
    expect(composited.g).toBeCloseTo(127.5, 1);
    expect(composited.b).toBeCloseTo(127.5, 1);
    expect(composited.a).toBeCloseTo(1, 5);

    const translucentContrast = contrastRatio('rgba(0, 0, 0, 0.5)', '#FFFFFF');
    expect(translucentContrast).toBeCloseTo(
      contrastRatio('#808080', '#FFFFFF'),
      1,
    );
    expect(translucentContrast).toBeLessThan(contrastRatio('#000000', '#FFFFFF'));
  });
});

describe('Apple HIG design tokens', () => {
  it('matches the required type scale', () => {
    expect(typeScale.largeTitle).toMatchObject({ fontSize: 34, lineHeight: 41 });
    expect(typeScale.title1).toMatchObject({ fontSize: 28, lineHeight: 34 });
    expect(typeScale.title2).toMatchObject({ fontSize: 22, lineHeight: 28 });
    expect(typeScale.title3).toMatchObject({ fontSize: 20, lineHeight: 25 });
    expect(typeScale.headline).toMatchObject({
      fontSize: 17,
      lineHeight: 22,
      fontWeight: '600',
    });
    expect(typeScale.body).toMatchObject({ fontSize: 17, lineHeight: 22 });
    expect(typeScale.callout).toMatchObject({ fontSize: 16, lineHeight: 21 });
    expect(typeScale.subhead).toMatchObject({ fontSize: 15, lineHeight: 20 });
    expect(typeScale.footnote).toMatchObject({ fontSize: 13, lineHeight: 18 });
    expect(typeScale.caption1).toMatchObject({ fontSize: 12, lineHeight: 16 });
    expect(typeScale.caption2).toMatchObject({ fontSize: 11, lineHeight: 13 });

    for (const style of Object.values(typeScale)) {
      expect(['100', '200', '300']).not.toContain(style.fontWeight);
      expect(style.fontSize).toBeGreaterThanOrEqual(11);
    }
    expect(tokens.allowFontScaling).toBe(true);
  });

  it('uses the 4/8/12/16/20/24/32 spacing scale and 10/14/22 concentric radii', () => {
    expect([...spacingScale]).toEqual([4, 8, 12, 16, 20, 24, 32]);
    expect([...radiusScale]).toEqual([10, 14, 22]);
    expect(Object.values(tokens.spacing)).toEqual([...spacingScale]);
    expect(Object.values(tokens.radii)).toEqual([...radiusScale]);
  });

  it('keeps touch targets at least 48dp', () => {
    expect(MIN_TOUCH_TARGET).toBeGreaterThanOrEqual(48);
    expect(touchTarget.minSize).toBeGreaterThanOrEqual(48);
    expect(touchTarget.minWidth).toBeGreaterThanOrEqual(48);
    expect(touchTarget.minHeight).toBeGreaterThanOrEqual(48);
  });

  it('defines the specified light and dark semantic palettes', () => {
    expect(lightColors).toMatchObject({
      bgGrouped: '#F2F2F7',
      bgCell: '#FFFFFF',
      label: '#000000',
      accentFill: '#D70022',
      accentText: '#C4001E',
    });
    expect(lightColors.label2).toBe('rgba(60, 60, 67, 0.73)');
    expect(lightColors.separator).toBe('rgba(60, 60, 67, 0.22)');

    expect(darkColors).toMatchObject({
      bgGrouped: '#000000',
      bgCell: '#1C1C1E',
      label: '#FFFFFF',
      accentFill: '#E0243C',
      accentText: '#FF5C72',
    });
    expect(darkColors.label2).toBe('rgba(235, 235, 245, 0.68)');
    expect(darkColors.separator).toBe('rgba(84, 84, 88, 0.65)');
  });
});

describe('Apple HIG color contrast (WCAG AA >= 4.5:1)', () => {
  const surfaces = ['bgGrouped', 'bgCell', 'bgElevated'] as const;

  it.each([
    ['light', lightColors],
    ['dark', darkColors],
  ] as const)('%s palette: all semantic text colors meet 4.5:1 on all surfaces', (_name, palette) => {
    for (const surfaceKey of surfaces) {
      for (const textKey of TEXT_KEYS) {
        const ratio = contrastRatio(palette[textKey], palette[surfaceKey]);
        expect(
          ratio,
          `${textKey} on ${surfaceKey} = ${ratio.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it.each([
    ['light', lightColors],
    ['dark', darkColors],
  ] as const)('%s palette: white text on accentFill meets 4.5:1', (_name, palette) => {
    const ratio = contrastRatio(palette.onAccent, palette.accentFill);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#FFFFFF', palette.accentFill)).toBeGreaterThanOrEqual(4.5);
  });
});
