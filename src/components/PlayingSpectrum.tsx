import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';

export interface PlayingSpectrumProps {
  /** Whether audio is actively playing (animates bars) or paused (static low bars). */
  playing: boolean;
  /** Border radius matching the underlying cover art. */
  borderRadius?: number;
  /** Bar color (defaults to crisp white over the dark scrim, NetEase style). */
  barColor?: string;
}

const BAR_SPECS = [
  { min: 4, max: 15, upMs: 280, downMs: 240, paused: 6 },
  { min: 6, max: 18, upMs: 220, downMs: 260, paused: 11 },
  { min: 4, max: 16, upMs: 310, downMs: 230, paused: 8 },
  { min: 5, max: 14, upMs: 250, downMs: 290, paused: 5 },
];

/**
 * NetEase-style animated equalizer bars overlaid on the currently playing
 * track's cover art.
 */
export const PlayingSpectrum = React.memo(function PlayingSpectrum({
  playing,
  borderRadius = 8,
  barColor = '#FFFFFF',
}: PlayingSpectrumProps): React.ReactElement {
  const heights = useRef(BAR_SPECS.map((spec) => new Animated.Value(spec.paused))).current;

  useEffect(() => {
    const animations: Animated.CompositeAnimation[] = [];

    if (playing) {
      BAR_SPECS.forEach((spec, idx) => {
        const anim = Animated.loop(
          Animated.sequence([
            Animated.timing(heights[idx], {
              toValue: spec.max,
              duration: spec.upMs,
              easing: Easing.inOut(Easing.ease),
              useNativeDriver: false,
            }),
            Animated.timing(heights[idx], {
              toValue: spec.min,
              duration: spec.downMs,
              easing: Easing.inOut(Easing.ease),
              useNativeDriver: false,
            }),
          ]),
        );
        animations.push(anim);
        anim.start();
      });
    } else {
      BAR_SPECS.forEach((spec, idx) => {
        const anim = Animated.timing(heights[idx], {
          toValue: spec.paused,
          duration: 180,
          easing: Easing.out(Easing.ease),
          useNativeDriver: false,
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
  }, [playing, heights]);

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
        {heights.map((height, idx) => (
          <Animated.View
            key={idx}
            style={[
              styles.bar,
              {
                height,
                backgroundColor: barColor,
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
    height: 18,
    gap: 2.5,
  },
  bar: {
    width: 3,
    borderRadius: 1.5,
  },
});
