import React, { type ReactNode } from 'react';
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { BlurView } from 'expo-blur';
import { useTheme } from '../theme';
import { radii } from '../theme/tokens';

export interface GlassSurfaceProps {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  intensity?: number;
  borderRadius?: number;
  /** Force a tint instead of following the active color scheme. */
  tint?: 'light' | 'dark' | 'default';
  /** Enable native real-time blur on Android (safe only for top-level floating overlays, not scrollable cards). */
  blurOnAndroid?: boolean;
}

/**
 * Liquid Glass material wrapper: expo-blur blur layer + translucent fallback
 * tint + hairline highlight border, clipped to a concentric radius.
 */
export function GlassSurface({
  children,
  style,
  intensity = 55,
  borderRadius = radii.lg,
  tint,
  blurOnAndroid = false,
}: GlassSurfaceProps): React.ReactElement {
  const { colors, isDark } = useTheme();
  const resolvedTint = tint ?? (isDark ? 'dark' : 'light');
  const isIOS = Platform.OS === 'ios';
  const isAndroid = Platform.OS === 'android';
  const useAndroidBlur = isAndroid && blurOnAndroid;
  const resolvedBg = isIOS
    ? isDark
      ? 'rgba(28, 28, 30, 0.28)'
      : 'rgba(255, 255, 255, 0.30)'
    : useAndroidBlur
      ? isDark
        ? 'rgba(28, 28, 30, 0.42)'
        : 'rgba(255, 255, 255, 0.45)'
      : isAndroid
        ? isDark
          ? 'rgba(28, 28, 30, 0.88)'
          : 'rgba(255, 255, 255, 0.88)'
        : colors.glassTint;
  const resolvedIntensity = isIOS ? Math.min(intensity, 42) : useAndroidBlur ? 26 : intensity;
  return (
    <View
      style={[
        styles.container,
        {
          borderRadius,
          borderColor: colors.glassBorder,
          backgroundColor: resolvedBg,
        },
        style,
      ]}
    >
      {!isAndroid || useAndroidBlur ? (
        <BlurView
          intensity={resolvedIntensity}
          tint={resolvedTint}
          experimentalBlurMethod={useAndroidBlur ? 'dimezisBlurView' : undefined}
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
        />
      ) : null}
      <View
        pointerEvents="none"
        style={[
          styles.highlight,
          {
            borderRadius,
            borderColor: colors.glassHighlight,
          },
        ]}
      />
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
  },
  highlight: {
    ...StyleSheet.absoluteFillObject,
    borderWidth: StyleSheet.hairlineWidth,
    opacity: 0.5,
  },
});
