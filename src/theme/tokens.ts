/**
 * Apple Human Interface Guidelines design tokens for MixWave.
 * Type scale, spacing, concentric radii, touch targets and light/dark
 * semantic color palettes.
 */

export const typeScale = {
  largeTitle: { fontSize: 34, lineHeight: 41, fontWeight: '700' as const },
  title1: { fontSize: 28, lineHeight: 34, fontWeight: '700' as const },
  title2: { fontSize: 22, lineHeight: 28, fontWeight: '700' as const },
  title3: { fontSize: 20, lineHeight: 25, fontWeight: '600' as const },
  headline: { fontSize: 17, lineHeight: 22, fontWeight: '600' as const },
  body: { fontSize: 17, lineHeight: 22, fontWeight: '400' as const },
  callout: { fontSize: 16, lineHeight: 21, fontWeight: '400' as const },
  subhead: { fontSize: 15, lineHeight: 20, fontWeight: '400' as const },
  footnote: { fontSize: 13, lineHeight: 18, fontWeight: '400' as const },
  caption1: { fontSize: 12, lineHeight: 16, fontWeight: '400' as const },
  caption2: { fontSize: 11, lineHeight: 13, fontWeight: '400' as const },
} as const;

export type TypeScaleKey = keyof typeof typeScale;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
} as const;

export const spacingScale = [4, 8, 12, 16, 20, 24, 32] as const;

export const radii = {
  sm: 10,
  md: 14,
  lg: 22,
} as const;

export const radiusScale = [10, 14, 22] as const;

/** Minimum touch target required by Apple HIG / Material accessibility. */
export const touchTarget = {
  minSize: 48,
  minWidth: 48,
  minHeight: 48,
} as const;

export const MIN_TOUCH_TARGET = 48;

export const layout = {
  screenPadding: spacing.lg,
  sectionGap: spacing.xxl,
  rowMinHeight: 56,
  tabBarHeight: 64,
  miniPlayerHeight: 64,
} as const;

export interface TabBarMetrics {
  tabBarHeight: number;
  tabBarPaddingBottom: number;
  miniPlayerBottom: number;
}

/**
 * Compute dynamic bottom TabBar height and floating MiniPlayer offset
 * based on the device's bottom SafeArea inset (Android gesture bar / 3-button
 * nav bar / iOS Home Indicator).
 */
export function computeTabBarMetrics(bottomInset: number): TabBarMetrics {
  const safeBottom = Number.isFinite(bottomInset) ? Math.max(0, bottomInset) : 0;
  const tabBarPaddingBottom = Math.max(spacing.sm, safeBottom);
  const tabBarHeight = layout.tabBarHeight + safeBottom;
  const miniPlayerBottom = tabBarHeight + spacing.sm;
  return {
    tabBarHeight,
    tabBarPaddingBottom,
    miniPlayerBottom,
  };
}

export const motion = {
  fast: 150,
  normal: 250,
  slow: 400,
} as const;

export interface SemanticColors {
  /** Grouped page background. */
  bgGrouped: string;
  /** Cell / card surface. */
  bgCell: string;
  /** Elevated surface (sheets, popovers). */
  bgElevated: string;
  /** Primary text. */
  label: string;
  /** Secondary text. */
  label2: string;
  /** Tertiary text (still AA compliant). */
  label3: string;
  /** Hairline separator. */
  separator: string;
  /** Brand accent used as a fill (white text on top). */
  accentFill: string;
  /** Brand accent used for text/icons on light surfaces. */
  accentText: string;
  /** Text color placed on accentFill. */
  onAccent: string;
  /** Subtle grouped fill for chips / inputs. */
  fillSecondary: string;
  /** Elevated fill for controls. */
  fillTertiary: string;
  /** Semantic status colors. */
  success: string;
  warning: string;
  danger: string;
  /** Liquid Glass materials. */
  glassTint: string;
  glassBorder: string;
  glassHighlight: string;
  /** Scrim behind modals. */
  scrim: string;
  /** Shadow color. */
  shadow: string;
}

export const lightColors: SemanticColors = {
  bgGrouped: '#F2F2F7',
  bgCell: '#FFFFFF',
  bgElevated: '#FFFFFF',
  label: '#000000',
  label2: 'rgba(60, 60, 67, 0.73)',
  label3: '#636366',
  separator: 'rgba(60, 60, 67, 0.22)',
  accentFill: '#D70022',
  accentText: '#C4001E',
  onAccent: '#FFFFFF',
  fillSecondary: 'rgba(120, 120, 128, 0.12)',
  fillTertiary: 'rgba(120, 120, 128, 0.2)',
  success: '#1A7F37',
  warning: '#8A5300',
  danger: '#C4001E',
  glassTint: 'rgba(255, 255, 255, 0.72)',
  glassBorder: 'rgba(255, 255, 255, 0.65)',
  glassHighlight: 'rgba(255, 255, 255, 0.9)',
  scrim: 'rgba(0, 0, 0, 0.35)',
  shadow: '#000000',
};

export const darkColors: SemanticColors = {
  bgGrouped: '#000000',
  bgCell: '#1C1C1E',
  bgElevated: '#2C2C2E',
  label: '#FFFFFF',
  label2: 'rgba(235, 235, 245, 0.68)',
  label3: '#AEAEB2',
  separator: 'rgba(84, 84, 88, 0.65)',
  accentFill: '#E0243C',
  accentText: '#FF5C72',
  onAccent: '#FFFFFF',
  fillSecondary: 'rgba(120, 120, 128, 0.24)',
  fillTertiary: 'rgba(120, 120, 128, 0.32)',
  success: '#30D158',
  warning: '#FF9F0A',
  danger: '#FF5C72',
  glassTint: 'rgba(28, 28, 30, 0.66)',
  glassBorder: 'rgba(255, 255, 255, 0.14)',
  glassHighlight: 'rgba(255, 255, 255, 0.22)',
  scrim: 'rgba(0, 0, 0, 0.55)',
  shadow: '#000000',
};

export interface ThemePalette {
  light: SemanticColors;
  dark: SemanticColors;
}

export const palettes: ThemePalette = {
  light: lightColors,
  dark: darkColors,
};

export const tokens = {
  typeScale,
  spacing,
  spacingScale,
  radii,
  radiusScale,
  touchTarget,
  layout,
  motion,
  palettes,
  /** Always allow system font scaling for accessibility. */
  allowFontScaling: true,
  /** Never use Thin/Light weights for small text. */
  minFontWeight: '400',
} as const;
