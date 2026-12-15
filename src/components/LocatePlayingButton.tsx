import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, Platform, Pressable, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../theme';

const USE_NATIVE_DRIVER = Platform.OS !== 'web';

/**
 * Tracks whether a list is actively being scrolled and auto-hides after a
 * short idle period (NetEase Cloud Music locate-current-track button behavior).
 */
export function useScrollLocateVisibility(hideDelayMs = 2400): {
  visible: boolean;
  notifyScroll: () => void;
  hideNow: () => void;
} {
  const [visible, setVisible] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const visibleRef = useRef(false);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const hideNow = useCallback(() => {
    clearTimer();
    if (visibleRef.current) {
      visibleRef.current = false;
      setVisible(false);
    }
  }, [clearTimer]);

  const notifyScroll = useCallback(() => {
    if (!visibleRef.current) {
      visibleRef.current = true;
      setVisible(true);
    }
    clearTimer();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      visibleRef.current = false;
      setVisible(false);
    }, hideDelayMs);
  }, [clearTimer, hideDelayMs]);

  useEffect(() => clearTimer, [clearTimer]);

  return { visible, notifyScroll, hideNow };
}

export interface LocatePlayingButtonProps {
  visible: boolean;
  onPress: () => void;
  bottomOffset?: number;
  rightOffset?: number;
}

/**
 * Floating circular button (inspired by NetEase Cloud Music) that appears while
 * scrolling a track list and jumps back to the currently playing track on tap.
 */
export function LocatePlayingButton({
  visible,
  onPress,
  bottomOffset = 148,
  rightOffset = 18,
}: LocatePlayingButtonProps): React.ReactElement {
  const { colors } = useTheme();
  const opacity = useRef(new Animated.Value(0)).current;
  const scale = useRef(new Animated.Value(0.84)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(opacity, {
        toValue: visible ? 1 : 0,
        duration: visible ? 160 : 220,
        useNativeDriver: USE_NATIVE_DRIVER,
      }),
      Animated.timing(scale, {
        toValue: visible ? 1 : 0.84,
        duration: visible ? 160 : 220,
        useNativeDriver: USE_NATIVE_DRIVER,
      }),
    ]).start();
  }, [opacity, scale, visible]);

  return (
    <Animated.View
      pointerEvents={visible ? 'auto' : 'none'}
      style={[
        styles.wrap,
        {
          bottom: bottomOffset,
          right: rightOffset,
          opacity,
          transform: [{ scale }],
        },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="定位到正在播放的歌曲"
        onPress={onPress}
        style={({ pressed }) => [
          styles.button,
          {
            backgroundColor: colors.bgElevated,
            borderColor: colors.separator,
            shadowColor: colors.shadow,
            opacity: pressed ? 0.82 : 1,
          },
          Platform.OS === 'web' ? ({ cursor: 'pointer' } as never) : null,
        ]}
      >
        <Ionicons name="locate-outline" size={22} color={colors.accentText} />
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    zIndex: 60,
  },
  button: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.18,
    shadowRadius: 10,
    elevation: 6,
  },
});
