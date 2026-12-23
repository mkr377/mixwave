import React, { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Platform,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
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

  // On iOS Fabric, expo-blur's BlurEffectView sets its UIVisualEffect inside `draw(_:)`.
  // When `setIntensity` arrives before the view gets a non-zero frame (or after returning
  // from a hidden state), `setNeedsDisplay()` can be dropped leaving `effect == nil`.
  // Nudging intensity by 1 after first non-zero layout and when `blurActive` re-enables
  // forces a real redraw so frosted glass never degrades to plain translucent tint.
  const [iosBlurPhase, setIosBlurPhase] = useState(0);
  const iosPrimedRef = useRef(false);
  const prevBlurActiveRef = useRef(blurActive);
  const handleIOSLayout = useCallback((e: LayoutChangeEvent) => {
    if (iosPrimedRef.current) return;
    const { width, height } = e.nativeEvent.layout;
    if (width > 1 && height > 1) {
      iosPrimedRef.current = true;
      setIosBlurPhase((p) => p + 1);
    }
  }, []);

  useEffect(() => {
    const wasActive = prevBlurActiveRef.current;
    prevBlurActiveRef.current = blurActive;
    if (isIOS && !wasActive && blurActive && iosPrimedRef.current) {
      const raf = requestAnimationFrame(() => {
        setIosBlurPhase((p) => p + 1);
      });
      return () => cancelAnimationFrame(raf);
    }
    return undefined;
  }, [blurActive, isIOS]);

  const resolvedBg = isIOS
    ? iosBlurPhase === 0
      ? isDark
        ? 'rgba(30, 30, 34, 0.72)'
        : 'rgba(248, 248, 250, 0.72)'
      : isDark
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
  const iosTargetIntensity = Math.min(intensity, 42);
  const resolvedIntensity = isIOS
    ? iosBlurPhase % 2 === 1
      ? iosTargetIntensity
      : Math.max(1, iosTargetIntensity - 1)
    : useAndroidBlur
      ? blurActive
        ? Math.min(intensity, 45)
        : 0
      : intensity;
  return (
    <View
      nativeID={nativeID}
      collapsable={collapsable}
      onLayout={isIOS ? handleIOSLayout : undefined}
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
          style={useAndroidBlur ? styles.androidBlurBleed : StyleSheet.absoluteFill}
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
  // Match Aura's full-width BlurView (`left/right: -12` = `-spacing.md`) so BlurView 2.x's
  // width-based SizeScaler computes the exact same downscale factor in Classic and Aura,
  // while vertical -24dp bleed prevents RenderEffectBlur MIRROR edge artifacts.
  androidBlurBleed: {
    position: 'absolute',
    top: -24,
    bottom: -24,
    left: -12,
    right: -12,
  },
});
