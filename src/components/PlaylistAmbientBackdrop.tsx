import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Image,
  Platform,
  StyleSheet,
  View,
  type ViewStyle,
} from 'react-native';
import { useTheme } from '../theme';
import {
  buildCoverCandidates,
  isMajorDirectCoverHost,
  markCoverHostFailed,
  markCoverHostSuccess,
} from '../utils/coverUrl';
import {
  derivePlaylistSurfaceRgb,
  extractCoverRgb,
  formatRgb,
  formatRgba,
  getCachedCoverRgb,
  hydrateCoverColorCache,
  subscribeCoverColorHydration,
  type RgbColor,
} from '../utils/coverColorExtractor';
import { resolveWebDownloadUri } from '../platform/webDownloadStore';

interface GradientStop {
  color: string;
  position: string;
}

function buildVerticalGradientStyle(stops: GradientStop[]): ViewStyle {
  if (Platform.OS === 'web') {
    const cssStops = stops.map((s) => `${s.color} ${s.position}`).join(', ');
    return {
      backgroundImage: `linear-gradient(to bottom, ${cssStops})`,
    } as unknown as ViewStyle;
  }
  return {
    experimental_backgroundImage: [
      {
        type: 'linear-gradient',
        direction: 'to bottom',
        colorStops: stops.map((s) => ({
          color: s.color,
          positions: [s.position],
        })),
      },
    ],
  } as unknown as ViewStyle;
}

function buildTopAuraFadeStyle(surfaceRgb: RgbColor, isDark: boolean): ViewStyle {
  const alphas = isDark
    ? [0.30, 0.24, 0.42, 0.66, 0.85, 0.95, 0.99, 1]
    : [0.22, 0.17, 0.34, 0.58, 0.80, 0.93, 0.985, 1];
  const positions = ['0%', '18%', '36%', '52%', '68%', '82%', '92%', '100%'];
  return buildVerticalGradientStyle(
    alphas.map((a, idx) => ({
      color: formatRgba(surfaceRgb, a),
      position: positions[idx],
    })),
  );
}

// Plan A: Progressive fade veil for scrolling top bar / status bar.
// Uses the exact same `surfaceRgb` as the scrollable list background across every stop
// (ending at alpha 0 with identical RGB) so status bar color matches the list 100% seamlessly.
function buildTopVeilStyle(surfaceRgb: RgbColor): ViewStyle {
  const stops: Array<[number, string]> = [
    [0.98, '0%'],
    [0.95, '44%'],
    [0.86, '64%'],
    [0.56, '78%'],
    [0.22, '89%'],
    [0.05, '96%'],
    [0, '100%'],
  ];
  return buildVerticalGradientStyle(
    stops.map(([alpha, position]) => ({
      color: formatRgba(surfaceRgb, alpha),
      position,
    })),
  );
}

export const TOP_VEIL_FEATHER_TAIL = 40;

export interface PlaylistAmbientPalette {
  surfaceRgb: RgbColor;
  surfaceColor: string;
  topAuraFadeStyle: ViewStyle;
  topVeilStyle: ViewStyle;
}

/**
 * Resolve a unified dynamic palette derived from the playlist's active artwork
 * (custom cover or first track cover). Shares the exact same `surfaceRgb` between
 * the list background, the hero aura bottom dissolve, and Plan A's status-bar veil.
 */
export function usePlaylistAmbientPalette(
  uri: string | null | undefined,
  fallbackUris: Array<string | null | undefined> | undefined,
  isDark: boolean,
): PlaylistAmbientPalette {
  const fallbackKey = fallbackUris ? fallbackUris.filter(Boolean).join('|') : '';
  const sampleKey = `${uri?.trim() || ''}||${fallbackKey}`;
  const [, setHydrationTick] = useState(0);

  // Trigger cold-start AsyncStorage hydration if not yet started and refresh once done.
  useEffect(() => {
    const unsubscribe = subscribeCoverColorHydration(() => {
      setHydrationTick((n) => n + 1);
    });
    void hydrateCoverColorCache();
    return unsubscribe;
  }, []);

  // Synchronous render-time cache read guarantees frame-0 match both on initial mount
  // and whenever `uri` changes to a previously warmed cover.
  const syncCachedRgb = getCachedCoverRgb(uri, fallbackUris);
  const [asyncResolved, setAsyncResolved] = useState<{
    key: string;
    rgb: RgbColor | null;
  }>(() => ({ key: sampleKey, rgb: syncCachedRgb }));

  const lastNonNullRgbRef = useRef<RgbColor | null>(syncCachedRgb);
  if (syncCachedRgb) {
    lastNonNullRgbRef.current = syncCachedRgb;
  } else if (asyncResolved.key === sampleKey && asyncResolved.rgb) {
    lastNonNullRgbRef.current = asyncResolved.rgb;
  } else if (!uri && !fallbackKey) {
    lastNonNullRgbRef.current = null;
  }

  useEffect(() => {
    let cancelled = false;
    const cached = getCachedCoverRgb(uri, fallbackUris);
    if (cached) {
      setAsyncResolved({ key: sampleKey, rgb: cached });
      return;
    }
    if (!uri && !fallbackKey) {
      setAsyncResolved({ key: sampleKey, rgb: null });
      return;
    }
    void extractCoverRgb(uri, fallbackUris).then((rgb) => {
      if (!cancelled) {
        setAsyncResolved({ key: sampleKey, rgb });
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sampleKey]);

  const effectiveCoverRgb = !uri && !fallbackKey
    ? null
    : syncCachedRgb ??
      (asyncResolved.key === sampleKey ? asyncResolved.rgb : lastNonNullRgbRef.current);

  return useMemo(() => {
    const surfaceRgb = derivePlaylistSurfaceRgb(effectiveCoverRgb, isDark);
    return {
      surfaceRgb,
      surfaceColor: formatRgb(surfaceRgb),
      topAuraFadeStyle: buildTopAuraFadeStyle(surfaceRgb, isDark),
      topVeilStyle: buildTopVeilStyle(surfaceRgb),
    };
  }, [effectiveCoverRgb, isDark]);
}

export function formatCollectionTotalDuration(
  items: ReadonlyArray<{ durationMs?: number | null }>,
): string | null {
  let totalMs = 0;
  for (const item of items) {
    const ms = item.durationMs;
    if (typeof ms === 'number' && Number.isFinite(ms) && ms > 0) {
      totalMs += ms;
    }
  }
  if (totalMs <= 0) return null;
  const totalMinutes = Math.max(1, Math.round(totalMs / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0 && minutes > 0) {
    return `${hours}小时${minutes}分钟`;
  }
  if (hours > 0) {
    return `${hours}小时`;
  }
  return `${minutes}分钟`;
}

export interface PlaylistAmbientBackdropProps {
  /** Primary cover URI (usually custom cover or first track's album artwork). */
  uri?: string | null;
  /** Ordered fallback cover URIs if primary fails. */
  fallbackUris?: Array<string | null | undefined>;
  /** Unified surface palette from `usePlaylistAmbientPalette`. */
  palette?: PlaylistAmbientPalette;
  /** Vertical scroll offset driving hero halo collapse (useNativeDriver-compatible). */
  scrollY?: Animated.Value;
  /** Height of the upper blurred artwork aura before dissolving seamlessly into the canvas. */
  topAuraHeight?: number;
}

/**
 * Full-bleed dynamic cover-reactive backdrop for playlist / collection pages.
 *
 * Uses the cover's extracted `surfaceColor` for the page canvas and dissolves the upper
 * blurred artwork cleanly to 100% `surfaceColor`. Only the inner `<Animated.Image>` fades
 * on scroll while the outer container and bottom gradient mask stay at `opacity: 1`,
 * preventing any colored horizontal seam on Android.
 */
export const PlaylistAmbientBackdrop = React.memo(function PlaylistAmbientBackdrop({
  uri,
  fallbackUris,
  palette,
  scrollY,
  topAuraHeight = 440,
}: PlaylistAmbientBackdropProps): React.ReactElement {
  const { isDark } = useTheme();
  const fallbackPalette = useMemo(() => {
    const surfaceRgb = derivePlaylistSurfaceRgb(null, isDark);
    return {
      surfaceRgb,
      surfaceColor: formatRgb(surfaceRgb),
      topAuraFadeStyle: buildTopAuraFadeStyle(surfaceRgb, isDark),
      topVeilStyle: buildTopVeilStyle(surfaceRgb),
    };
  }, [isDark]);
  const resolvedPalette = palette ?? fallbackPalette;

  // Smooth native-driver cross-fade fallback when palette resolves asynchronously
  // (e.g. brand-new collection without an initial cover URL). When cache hits on frame 0,
  // `incomingPalette` stays null so zero extra layers or animations run.
  const [basePalette, setBasePalette] = useState<PlaylistAmbientPalette>(resolvedPalette);
  const [incomingPalette, setIncomingPalette] = useState<PlaylistAmbientPalette | null>(null);
  const transitionOpacity = useRef(new Animated.Value(0)).current;
  const activeTransitionRef = useRef<Animated.CompositeAnimation | null>(null);
  const prevIsDarkRef = useRef(isDark);
  const baseSurfaceColorRef = useRef(basePalette.surfaceColor);
  baseSurfaceColorRef.current = basePalette.surfaceColor;

  useEffect(() => {
    if (prevIsDarkRef.current !== isDark) {
      prevIsDarkRef.current = isDark;
      activeTransitionRef.current?.stop();
      activeTransitionRef.current = null;
      transitionOpacity.setValue(0);
      setBasePalette(resolvedPalette);
      setIncomingPalette(null);
      return;
    }
    if (resolvedPalette.surfaceColor === baseSurfaceColorRef.current) {
      return;
    }
    activeTransitionRef.current?.stop();
    transitionOpacity.setValue(0);
    setIncomingPalette(resolvedPalette);
    const anim = Animated.timing(transitionOpacity, {
      toValue: 1,
      duration: 260,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    activeTransitionRef.current = anim;
    anim.start(({ finished }) => {
      if (activeTransitionRef.current === anim) {
        activeTransitionRef.current = null;
      }
      if (finished) {
        setBasePalette(resolvedPalette);
        setIncomingPalette(null);
        transitionOpacity.setValue(0);
      }
    });
  }, [isDark, resolvedPalette, transitionOpacity]);

  useEffect(() => {
    return () => {
      activeTransitionRef.current?.stop();
      activeTransitionRef.current = null;
    };
  }, []);

  const fallbackKey = fallbackUris ? fallbackUris.filter(Boolean).join('|') : '';
  const candidates = useMemo(
    () =>
      buildCoverCandidates(uri, fallbackUris, 'thumb').map((candidate) =>
        Platform.OS === 'web' ? resolveWebDownloadUri(candidate) : candidate,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [uri, fallbackKey],
  );
  const candidatesKey = candidates.join('|');
  const [index, setIndex] = useState(0);
  const loadedUriRef = useRef<string | null>(null);

  useEffect(() => {
    loadedUriRef.current = null;
    setIndex(0);
  }, [candidatesKey]);

  const activeUri = candidates[index];

  useEffect(() => {
    if (!activeUri) return;
    if (
      activeUri.startsWith('data:') ||
      activeUri.startsWith('file:') ||
      activeUri.includes('/__downloads/')
    ) {
      return;
    }
    if (index + 1 >= candidates.length) return;
    const isDirectCdn = isMajorDirectCoverHost(activeUri);
    const timeoutMs = isDirectCdn ? 10000 : 3500;
    const timer = setTimeout(() => {
      if (loadedUriRef.current === activeUri) return;
      if (!isDirectCdn) markCoverHostFailed(activeUri);
      setIndex((prev) => (prev === index ? prev + 1 : prev));
    }, timeoutMs);
    return () => clearTimeout(timer);
  }, [activeUri, candidates.length, index]);

  const topBlurRadius = Platform.OS === 'android' ? 18 : 34;

  const auraContainerAnimatedStyle = useMemo(() => {
    if (!scrollY) return undefined;
    return {
      transform: [
        {
          translateY: scrollY.interpolate({
            inputRange: [-220, 0, topAuraHeight],
            outputRange: [0, 0, -topAuraHeight * 0.55],
            extrapolateRight: 'clamp',
          }),
        },
        {
          scale: scrollY.interpolate({
            inputRange: [-220, 0],
            outputRange: [1.12, 1],
            extrapolate: 'clamp',
          }),
        },
      ],
    };
  }, [scrollY, topAuraHeight]);

  const auraImageOpacityStyle = useMemo(() => {
    if (!scrollY) return undefined;
    return {
      opacity: scrollY.interpolate({
        inputRange: [0, topAuraHeight * 0.72],
        outputRange: [1, 0],
        extrapolate: 'clamp',
      }),
    };
  }, [scrollY, topAuraHeight]);

  return (
    <View
      pointerEvents="none"
      style={[
        StyleSheet.absoluteFill,
        styles.root,
        { backgroundColor: basePalette.surfaceColor },
      ]}
    >
      {incomingPalette ? (
        <Animated.View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            {
              backgroundColor: incomingPalette.surfaceColor,
              opacity: transitionOpacity,
            },
          ]}
        />
      ) : null}
      {activeUri ? (
        <Animated.View
          style={[
            styles.topAuraClip,
            { height: topAuraHeight },
            auraContainerAnimatedStyle,
          ]}
        >
          <Animated.Image
            key={`aura:${activeUri}`}
            source={{ uri: activeUri }}
            resizeMode="cover"
            resizeMethod="resize"
            blurRadius={topBlurRadius}
            fadeDuration={Platform.OS === 'android' ? 180 : 0}
            onLoad={() => {
              loadedUriRef.current = activeUri;
              markCoverHostSuccess(activeUri);
            }}
            onError={() => {
              if (!isMajorDirectCoverHost(activeUri)) {
                markCoverHostFailed(activeUri);
              }
              setIndex((prev) => (prev === index ? prev + 1 : prev));
            }}
            style={[styles.topAuraImage, auraImageOpacityStyle]}
          />
          <View style={[StyleSheet.absoluteFill, basePalette.topAuraFadeStyle]} />
          {incomingPalette ? (
            <Animated.View
              pointerEvents="none"
              style={[
                StyleSheet.absoluteFill,
                incomingPalette.topAuraFadeStyle,
                { opacity: transitionOpacity },
              ]}
            />
          ) : null}
        </Animated.View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  root: {
    overflow: 'hidden',
  },
  topAuraClip: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    overflow: 'hidden',
  },
  topAuraImage: {
    ...StyleSheet.absoluteFillObject,
    transform: [{ scale: 1.24 }],
  },
});
