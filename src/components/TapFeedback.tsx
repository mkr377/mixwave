import React, { useCallback, useEffect, useRef } from 'react';
import {
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  type GestureResponderEvent,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useTheme } from '../theme';

const HOLD_BEFORE_FADE_MS = 140;
const FADE_OUT_MS = 280;

export function useTapFeedback() {
  const { isDark } = useTheme();
  const opacity = useRef(new Animated.Value(0)).current;
  const fadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const animRef = useRef<Animated.CompositeAnimation | null>(null);

  const clearPending = useCallback(() => {
    if (fadeTimerRef.current !== null) {
      clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }
    if (animRef.current) {
      animRef.current.stop();
      animRef.current = null;
    }
  }, []);

  useEffect(() => clearPending, [clearPending]);

  /**
   * Fires a crisp dark tap highlight only on confirmed press (never during scroll).
   */
  const triggerTap = useCallback(() => {
    clearPending();
    opacity.setValue(1);
    fadeTimerRef.current = setTimeout(() => {
      fadeTimerRef.current = null;
      const anim = Animated.timing(opacity, {
        toValue: 0,
        duration: FADE_OUT_MS,
        useNativeDriver: Platform.OS !== 'web',
      });
      animRef.current = anim;
      anim.start(({ finished }) => {
        if (finished) animRef.current = null;
      });
    }, HOLD_BEFORE_FADE_MS);
  }, [clearPending, opacity]);

  const overlayColor = isDark ? 'rgba(0, 0, 0, 0.36)' : 'rgba(0, 0, 0, 0.13)';

  return {
    opacity,
    overlayColor,
    triggerTap,
  };
}

export interface TapFeedbackOverlayProps {
  opacity: Animated.Value;
  color: string;
  borderRadius?: number;
}

export function TapFeedbackOverlay({
  opacity,
  color,
  borderRadius = 0,
}: TapFeedbackOverlayProps): React.ReactElement {
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        StyleSheet.absoluteFillObject,
        {
          backgroundColor: color,
          opacity,
          borderRadius,
        },
      ]}
    />
  );
}

export interface FeedbackPressableProps extends PressableProps {
  borderRadius?: number;
  children: React.ReactNode;
  style?: StyleProp<ViewStyle> | PressableProps['style'];
}

/**
 * Pressable wrapper that renders a brief dark tap-feedback flash on confirmed
 * clicks/taps (never triggered while scrolling), fading out smoothly.
 */
export function FeedbackPressable({
  borderRadius = 0,
  onPress,
  style,
  children,
  ...rest
}: FeedbackPressableProps): React.ReactElement {
  const { opacity, overlayColor, triggerTap } = useTapFeedback();

  const handlePress = useCallback(
    (e: GestureResponderEvent) => {
      triggerTap();
      onPress?.(e);
    },
    [onPress, triggerTap],
  );

  return (
    <Pressable
      {...rest}
      onPress={handlePress}
      style={(state) => [
        styles.container,
        { borderRadius },
        typeof style === 'function' ? style(state) : style,
      ]}
    >
      {children}
      <TapFeedbackOverlay opacity={opacity} color={overlayColor} borderRadius={borderRadius} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'relative',
    overflow: 'hidden',
  },
});
