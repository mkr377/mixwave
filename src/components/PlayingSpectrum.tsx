import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, AppState, Easing, Platform, StyleSheet, View } from 'react-native';

export interface PlayingSpectrumProps {
  /** Whether audio is actively playing (animates bars) or paused (static low bars). */
  playing: boolean;
  /** Border radius matching the underlying cover art. */
  borderRadius?: number;
  /** Bar color (defaults to crisp white over the dark scrim, NetEase style). */
  barColor?: string;
}

const MAX_BAR_HEIGHT = 18;

const BAR_SPECS = [
  { min: 4, max: 15, upMs: 280, downMs: 240, paused: 6 },
  { min: 6, max: 18, upMs: 220, downMs: 260, paused: 11 },
  { min: 4, max: 16, upMs: 310, downMs: 230, paused: 8 },
  { min: 5, max: 14, upMs: 250, downMs: 290, paused: 5 },
];

/**
 * NetEase-style animated equalizer bars overlaid on the currently playing
 * track's cover art.
 *
 * Uses native-driven transform (scaleY + bottom-anchoring translateY) instead
 * of layout height animations so React Native Fabric/Yoga never runs layout
 * passes per frame, and stops all animations whenever the app is not active
 * so background audio playback does not consume iOS background CPU budget.
 */
export const PlayingSpectrum = React.memo(function PlayingSpectrum({
  playing,
  borderRadius = 8,
  barColor = '#FFFFFF',
}: PlayingSpectrumProps): React.ReactElement {
  const scales = useRef(
    BAR_SPECS.map((spec) => new Animated.Value(spec.paused / MAX_BAR_HEIGHT)),
  ).current;

  const [isAppActive, setIsAppActive] = useState(
    () => Platform.OS === 'web' || (AppState.currentState ?? 'active') === 'active',
  );

  useEffect(() => {
    if (Platform.OS === 'web' || typeof AppState?.addEventListener !== 'function') {
      return;
    }
    const sub = AppState.addEventListener('change', (nextState) => {
      setIsAppActive(nextState === 'active');
    });
    return () => {
      sub.remove();
    };
  }, []);

  const barTransforms = useMemo(
    () =>
      scales.map((scale) => ({
        translateY: scale.interpolate({
          inputRange: [0, 1],
          outputRange: [MAX_BAR_HEIGHT / 2, 0],
        }),
        scaleY: scale,
      })),
    [scales],
  );

  useEffect(() => {
    const useNativeDriver = Platform.OS !== 'web';
    const animations: Animated.CompositeAnimation[] = [];

    if (playing && isAppActive) {
      BAR_SPECS.forEach((spec, idx) => {
        const anim = Animated.loop(
          Animated.sequence([
            Animated.timing(scales[idx], {
              toValue: spec.max / MAX_BAR_HEIGHT,
              duration: spec.upMs,
              easing: Easing.inOut(Easing.ease),
              useNativeDriver,
            }),
            Animated.timing(scales[idx], {
              toValue: spec.min / MAX_BAR_HEIGHT,
              duration: spec.downMs,
              easing: Easing.inOut(Easing.ease),
              useNativeDriver,
            }),
          ]),
        );
        animations.push(anim);
        anim.start();
      });
    } else if (!isAppActive) {
      // Immediately freeze without launching new animations while backgrounded.
      BAR_SPECS.forEach((spec, idx) => {
        scales[idx].stopAnimation();
        scales[idx].setValue(spec.paused / MAX_BAR_HEIGHT);
      });
    } else {
      BAR_SPECS.forEach((spec, idx) => {
        const anim = Animated.timing(scales[idx], {
          toValue: spec.paused / MAX_BAR_HEIGHT,
          duration: 180,
          easing: Easing.out(Easing.ease),
          useNativeDriver,
        });
        animations.push(anim);
        anim.start();
      });
    }

    return () => {
      for (const anim of animations) {
        anim.stop();
      }
    };
  }, [playing, isAppActive, scales]);

  return (
    <View
      pointerEvents="none"
      style={[
        StyleSheet.absoluteFillObject,
        styles.scrim,
        { borderRadius },
      ]}
    >
      <View style={styles.barsRow}>
        {barTransforms.map((bar, idx) => (
          <Animated.View
            key={idx}
            style={[
              styles.bar,
              {
                backgroundColor: barColor,
                transform: [
                  { translateY: bar.translateY },
                  { scaleY: bar.scaleY },
                ],
              },
            ]}
          />
        ))}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  scrim: {
    backgroundColor: 'rgba(0, 0, 0, 0.46)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  barsRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'center',
    height: MAX_BAR_HEIGHT,
    gap: 2.5,
  },
  bar: {
    width: 3,
    height: MAX_BAR_HEIGHT,
    borderRadius: 1.5,
  },
});
