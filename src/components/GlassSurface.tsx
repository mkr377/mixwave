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
}: GlassSurfaceProps): React.ReactElement {
  const { colors, isDark } = useTheme();
  const resolvedTint = tint ?? (isDark ? 'dark' : 'light');
  const isIOS = Platform.OS === 'ios';
  const isAndroid = Platform.OS === 'android';
  const resolvedBg = isIOS
    ? isDark
      ? 'rgba(28, 28, 30, 0.28)'
      : 'rgba(255, 255, 255, 0.30)'
    : isAndroid
      ? isDark
        ? 'rgba(28, 28, 30, 0.86)'
        : 'rgba(255, 255, 255, 0.84)'
      : colors.glassTint;
  const resolvedIntensity = isIOS ? Math.min(intensity, 42) : intensity;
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
      {!isAndroid ? (
        <BlurView
          intensity={resolvedIntensity}
          tint={resolvedTint}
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
