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
  /** Pause real-time Android blur (intensity -> 0) without unmounting the native BlurView. */
  blurActive?: boolean;
  /** Optional native view identifier for Android native morph anchoring. */
  nativeID?: string;
  collapsable?: boolean;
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
  blurActive = true,
  nativeID,
  collapsable,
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
      ? blurActive
        ? isDark
          ? 'rgba(28, 28, 30, 0.18)'
          : 'rgba(255, 255, 255, 0.14)'
        : isDark
          ? 'rgba(32, 32, 36, 0.88)'
          : 'rgba(246, 246, 248, 0.86)'
      : isAndroid
        ? isDark
          ? 'rgba(28, 28, 30, 0.96)'
          : 'rgba(255, 255, 255, 0.96)'
        : colors.glassTint;
  const resolvedIntensity = isIOS
    ? Math.min(intensity, 42)
    : useAndroidBlur
      ? blurActive
        ? Math.min(intensity, 45)
        : 0
      : intensity;
  return (
    <View
      nativeID={nativeID}
      collapsable={collapsable}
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
          blurReductionFactor={useAndroidBlur ? 2.5 : undefined}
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
