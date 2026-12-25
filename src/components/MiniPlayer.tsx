import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  AppState,
  Easing,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import type { UnifiedTrack } from '../core/models';
import { useDownloadStore } from '../store/downloadStore';
import { useLibraryStore } from '../store/libraryStore';
import { usePlayerStore } from '../store/playerStore';
import { useSettingsStore } from '../store/settingsStore';
import { enrichMissingTrackCovers } from '../services/coverEnrichService';
import {
  adjustVolume,
  playNext,
  playPrevious,
  toggleMute,
  togglePlayPause,
} from '../services/playbackService';
import { useTheme } from '../theme';
import { radii, spacing, typeScale } from '../theme/tokens';
import { GlassSurface } from './GlassSurface';
import { CoverImage } from './CoverImage';

const CAPSULE_HEIGHT = 54;
const CAPSULE_RADIUS = CAPSULE_HEIGHT / 2;
const CARD_COVER_SIZE = 44;
const VINYL_DISC_SIZE = 48;
const CARD_TEXT_CLIP_OVERLAP = spacing.md + Math.round(CARD_COVER_SIZE / 3);
const CAPSULE_TEXT_CLIP_OVERLAP = spacing.md + Math.round(VINYL_DISC_SIZE / 3);
const VINYL_SPIN_DURATION_MS = 14000;
const SWIPE_ACTIVATE_DX = 10;
const SWIPE_DIRECTION_RATIO = 1.35;
const SWIPE_VELOCITY_THRESHOLD = 0.55;
const SWIPE_VELOCITY_MIN_DX = 24;
const SWIPE_OPEN_GUARD_MS = 280;
const DEFAULT_SWIPE_WIDTH = 240;

// Module-level shared vinyl spin clock so unmounting/remounting MiniPlayer across
// Aura <-> Classic mode switches (including iOS 4-frame staging overlap) preserves the
// exact disc angle with zero reset or async stopAnimation lag.
const sharedVinylClock = {
  baseFraction: 0,
  runningSinceMs: null as number | null,
  activeSpinners: 0,
};

function normalizeSpinFraction(value: number): number {
  return ((value % 1) + 1) % 1;
}

function getSharedVinylFraction(nowMs = Date.now()): number {
  if (sharedVinylClock.runningSinceMs === null) {
    return sharedVinylClock.baseFraction;
  }
  const elapsed = Math.max(0, nowMs - sharedVinylClock.runningSinceMs);
  return normalizeSpinFraction(
    sharedVinylClock.baseFraction + elapsed / VINYL_SPIN_DURATION_MS,
  );
}

function acquireSharedVinylSpin(nowMs = Date.now()): number {
  const current = getSharedVinylFraction(nowMs);
  if (sharedVinylClock.activeSpinners === 0) {
    sharedVinylClock.baseFraction = current;
    sharedVinylClock.runningSinceMs = nowMs;
  }
  sharedVinylClock.activeSpinners += 1;
  return current;
}

function releaseSharedVinylSpin(nowMs = Date.now()): number {
  const current = getSharedVinylFraction(nowMs);
  sharedVinylClock.activeSpinners = Math.max(0, sharedVinylClock.activeSpinners - 1);
  if (sharedVinylClock.activeSpinners === 0) {
    sharedVinylClock.baseFraction = current;
    sharedVinylClock.runningSinceMs = null;
  }
  return current;
}

function resetSharedVinylClock(): void {
  sharedVinylClock.baseFraction = 0;
  sharedVinylClock.runningSinceMs = null;
  sharedVinylClock.activeSpinners = 0;
}

function findLibraryCover(
  track: UnifiedTrack | null | undefined,
  favorites: UnifiedTrack[],
  recentTracks: UnifiedTrack[],
  playlists: Array<{ tracks: UnifiedTrack[] }>,
): string | undefined {
  if (!track) return undefined;
  const key = track.canonicalKey;
  const fav = favorites.find((t) => t.canonicalKey === key && t.meta.coverUrl);
  if (fav?.meta.coverUrl) return fav.meta.coverUrl;
  const rec = recentTracks.find((t) => t.canonicalKey === key && t.meta.coverUrl);
  if (rec?.meta.coverUrl) return rec.meta.coverUrl;
  for (const pl of playlists) {
    const hit = pl.tracks.find((t) => t.canonicalKey === key && t.meta.coverUrl);
    if (hit?.meta.coverUrl) return hit.meta.coverUrl;
  }
  return undefined;
}

export function getAndroidMiniPlayerFloatingShadow(isDark: boolean) {
  return isDark
    ? [
        {
          offsetX: 0,
          offsetY: 1,
          blurRadius: 6,
          spreadDistance: 0,
          color: 'rgba(0, 0, 0, 0.50)',
        },
        {
          offsetX: 0,
          offsetY: 10,
          blurRadius: 24,
          spreadDistance: 1,
          color: 'rgba(0, 0, 0, 0.72)',
        },
      ]
    : [
        {
          offsetX: 0,
          offsetY: 1,
          blurRadius: 4,
          spreadDistance: 0,
          color: 'rgba(15, 23, 42, 0.12)',
        },
        {
          offsetX: 0,
          offsetY: 10,
          blurRadius: 24,
          spreadDistance: 1,
          color: 'rgba(15, 23, 42, 0.20)',
        },
      ];
}

export function getIOSMiniPlayerFloatingShadow(isDark: boolean) {
  return isDark
    ? [
        {
          offsetX: 0,
          offsetY: 2,
          blurRadius: 8,
          spreadDistance: 0,
          color: 'rgba(0, 0, 0, 0.42)',
        },
        {
          offsetX: 0,
          offsetY: 12,
          blurRadius: 28,
          spreadDistance: 0,
          color: 'rgba(0, 0, 0, 0.65)',
        },
      ]
    : [
        {
          offsetX: 0,
          offsetY: 2,
          blurRadius: 6,
          spreadDistance: 0,
          color: 'rgba(15, 23, 42, 0.11)',
        },
        {
          offsetX: 0,
          offsetY: 10,
          blurRadius: 26,
          spreadDistance: 0,
          color: 'rgba(15, 23, 42, 0.18)',
        },
      ];
}

export function getMobileMiniPlayerFloatingShadow(isDark: boolean) {
  return Platform.OS === 'ios'
    ? getIOSMiniPlayerFloatingShadow(isDark)
    : getAndroidMiniPlayerFloatingShadow(isDark);
}

export interface MiniPlayerProps {
  style?: StyleProp<ViewStyle>;
  blurActive?: boolean;
  hidden?: boolean;
  /** True when hosted inside mobile AuraPlayerHost for shared-element & boundary morphing. */
  auraHosted?: boolean;
  /**
   * When true (Aura player expanded or morphing), pause vinyl spin and park the disc
   * at 0deg so the upright (0deg) flying cover lands into the capsule with zero flash.
   */
  parkVinylAtZero?: boolean;
  /** Optional override invoked instead of router.push('/player') when tapped. */
  onOpenPlayer?: () => void;
  /** Reports measured floating card height so external shadow matches exactly. */
  onSurfaceHeightChange?: (height: number) => void;
  /** Reports measured metadata text container width so flying mini text matches ellipsis & alignment 1:1. */
  onMetaWidthChange?: (width: number) => void;
}

/**
 * Floating Liquid Glass mini player pinned above the tab bar. Supports two
 * mobile styles configured in Settings:
 * - 'card': classic rounded glass card with square cover and two-line metadata
 * - 'capsule': full-pill glass capsule with spinning vinyl disc, single-line
 *   title/artist, theme-red play control, and bottom-edge progress bar
 */
const MiniPlayerProgressBar = React.memo(function MiniPlayerProgressBar({
  variant,
}: {
  variant: 'card' | 'capsule';
}): React.ReactElement {
  const { colors, isDark } = useTheme();
  const positionMs = usePlayerStore((s) => s.positionMs);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const progress =
    durationMs > 0 ? Math.max(0, Math.min(1, positionMs / durationMs)) : 0;
  const progressPercent = `${Math.round(progress * 1000) / 10}%` as `${number}%`;

  if (variant === 'capsule') {
    return (
      <View
        pointerEvents="none"
        style={[
          styles.capsuleProgressTrack,
          {
            backgroundColor: isDark
              ? 'rgba(255, 255, 255, 0.12)'
              : 'rgba(15, 23, 42, 0.08)',
          },
        ]}
      >
        <View
          style={[
            styles.capsuleProgressFill,
            { backgroundColor: colors.accentFill, width: progressPercent },
          ]}
        />
      </View>
    );
  }

  return (
    <View style={[styles.progressTrack, { backgroundColor: colors.separator }]}>
      <View
        style={[
          styles.progressFill,
          { backgroundColor: colors.accentFill, width: progressPercent },
        ]}
      />
    </View>
  );
});

/**
 * Isolated memoized spinning vinyl disc so parent MiniPlayer re-renders
 * (e.g. Aura expand/collapse state updates or blurActive flips) never recreate
 * the AnimatedProps node and overwrite the live native rotation with stale JS 0deg.
 */
const CapsuleVinylDisc = React.memo(function CapsuleVinylDisc({
  auraHosted,
  vinylRotatorStyle,
  coverUri,
  fallbackCoverUris,
}: {
  auraHosted: boolean;
  vinylRotatorStyle: StyleProp<ViewStyle>;
  coverUri?: string;
  fallbackCoverUris: Array<string | undefined>;
}): React.ReactElement {
  return (
    <View
      nativeID={auraHosted ? 'mixwave-aura-mini-cover' : undefined}
      collapsable={false}
      pointerEvents="none"
      style={styles.vinylAnchor}
    >
      <Animated.View
        nativeID={auraHosted ? 'mixwave-aura-mini-vinyl-rotator' : undefined}
        collapsable={false}
        pointerEvents="none"
        style={vinylRotatorStyle}
      >
        <View pointerEvents="none" style={styles.vinylDisc}>
          <View pointerEvents="none" style={styles.vinylGroove}>
            <View
              nativeID={auraHosted ? 'mixwave-aura-mini-cover-visual' : undefined}
              collapsable={false}
              pointerEvents="none"
              style={styles.vinylCover}
            >
              <CoverImage
                uri={coverUri}
                fallbackUris={fallbackCoverUris}
                sizeHint="thumb"
                style={styles.vinylCover}
                fallbackIcon="musical-notes"
                fallbackIconSize={16}
                fallbackIconColor="rgba(255, 255, 255, 0.75)"
              />
            </View>
          </View>
          <View pointerEvents="none" style={styles.vinylSpindle} />
        </View>
      </Animated.View>
    </View>
  );
});

export function MiniPlayer({
  style,
  blurActive = true,
  hidden = false,
  auraHosted = false,
  parkVinylAtZero = false,
  onOpenPlayer,
  onSurfaceHeightChange,
  onMetaWidthChange,
}: MiniPlayerProps): React.ReactElement | null {
  const router = useRouter();
  const { colors, isDark } = useTheme();
  const track = usePlayerStore((s) => s.currentTrack);
  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const nextIndex = usePlayerStore((s) => s.nextIndex);
  const shuffle = usePlayerStore((s) => s.shuffle);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isLoading = usePlayerStore((s) => s.isLoading);
  const volume = usePlayerStore((s) => s.volume);
  const muted = usePlayerStore((s) => s.muted);
  const miniPlayerStyle = useSettingsStore((s) => s.miniPlayerStyle);
  const downloadRecords = useDownloadStore((s) => s.records);
  const favorites = useLibraryStore((s) => s.favorites);
  const recentTracks = useLibraryStore((s) => s.recentTracks);
  const playlists = useLibraryStore((s) => s.playlists);
  const webVolRef = useRef<View | null>(null);

  const spinValueRef = useRef<Animated.Value | null>(null);
  if (spinValueRef.current === null) {
    spinValueRef.current = new Animated.Value(getSharedVinylFraction());
  }
  const spinValue = spinValueRef.current;
  const mountedRef = useRef(true);
  const parkReapplyRafRef = useRef<number | null>(null);
  const [vinylParkFlushSeq, setVinylParkFlushSeq] = useState(0);
  const lastOpenPlayerAtRef = useRef(0);
  const swipeX = useRef(new Animated.Value(0)).current;
  const [optimisticTrack, setOptimisticTrack] = useState<UnifiedTrack | null>(null);
  const vinylRotatorStyle = useMemo(
    () => [
      styles.vinylRotator,
      {
        transform: [
          {
            rotate: spinValue.interpolate({
              inputRange: [0, 1],
              outputRange: ['0deg', '360deg'],
            }),
          },
        ],
      },
    ],
    [spinValue],
  );
  const optimisticTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevTrackRef = useRef<UnifiedTrack | null>(null);
  const nextTrackRef = useRef<UnifiedTrack | null>(null);
  const currentTrackKeyRef = useRef<string | undefined>(undefined);
  currentTrackKeyRef.current = track?.canonicalKey;
  const swipeWidthRef = useRef(DEFAULT_SWIPE_WIDTH);
  const swipeDraggingRef = useRef(false);
  const transitioningRef = useRef(false);
  const lastSwipeEndAtRef = useRef(0);
  const canSwipeRef = useRef(false);

  const hasAdjacentTracks = queue.length > 1 && currentIndex >= 0;
  canSwipeRef.current = hasAdjacentTracks;

  const prevTrack = hasAdjacentTracks
    ? queue[(currentIndex - 1 + queue.length) % queue.length]
    : null;
  const resolvedNextIndex =
    typeof nextIndex === 'number' && nextIndex >= 0 && nextIndex < queue.length
      ? nextIndex
      : shuffle
        ? -1
        : (currentIndex + 1) % queue.length;
  const nextTrack =
    hasAdjacentTracks && resolvedNextIndex >= 0 ? queue[resolvedNextIndex] : null;
  prevTrackRef.current = prevTrack;
  nextTrackRef.current = nextTrack;

  const displayTrack = optimisticTrack ?? track;

  const handleViewportLayout = (event: LayoutChangeEvent) => {
    const width = event.nativeEvent.layout.width;
    if (width > 20 && Math.abs(width - swipeWidthRef.current) > 1) {
      swipeWidthRef.current = width;
    }
  };

  useEffect(() => {
    if (!optimisticTrack) return;
    if (track?.canonicalKey === optimisticTrack.canonicalKey) {
      if (optimisticTimerRef.current) {
        clearTimeout(optimisticTimerRef.current);
        optimisticTimerRef.current = null;
      }
      setOptimisticTrack(null);
    }
  }, [optimisticTrack, track?.canonicalKey]);

  useEffect(() => {
    return () => {
      if (optimisticTimerRef.current) {
        clearTimeout(optimisticTimerRef.current);
        optimisticTimerRef.current = null;
      }
    };
  }, []);

  useLayoutEffect(() => {
    swipeX.stopAnimation();
    swipeX.setValue(0);
    transitioningRef.current = false;
    swipeDraggingRef.current = false;
  }, [displayTrack?.canonicalKey, swipeX]);

  const swipePanResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onStartShouldSetPanResponderCapture: () => false,
        onMoveShouldSetPanResponder: (_evt, gs) =>
          Platform.OS !== 'web' &&
          !transitioningRef.current &&
          Math.abs(gs.dx) > SWIPE_ACTIVATE_DX &&
          Math.abs(gs.dx) > Math.abs(gs.dy) * SWIPE_DIRECTION_RATIO,
        onMoveShouldSetPanResponderCapture: (_evt, gs) =>
          Platform.OS !== 'web' &&
          !transitioningRef.current &&
          Math.abs(gs.dx) > SWIPE_ACTIVATE_DX &&
          Math.abs(gs.dx) > Math.abs(gs.dy) * SWIPE_DIRECTION_RATIO,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          swipeDraggingRef.current = true;
          swipeX.stopAnimation();
        },
        onPanResponderMove: (_evt, gs) => {
          if (transitioningRef.current) return;
          const width = Math.max(120, swipeWidthRef.current);
          if (!canSwipeRef.current) {
            swipeX.setValue(gs.dx * 0.25);
            return;
          }
          const clamped = Math.max(-width, Math.min(width, gs.dx));
          swipeX.setValue(clamped);
        },
        onPanResponderRelease: (_evt, gs) => {
          lastSwipeEndAtRef.current = Date.now();
          swipeDraggingRef.current = false;
          const width = Math.max(120, swipeWidthRef.current);
          const threshold = Math.min(72, width * 0.28);
          const goNext =
            canSwipeRef.current &&
            (gs.dx <= -threshold ||
              (gs.vx <= -SWIPE_VELOCITY_THRESHOLD && gs.dx <= -SWIPE_VELOCITY_MIN_DX));
          const goPrev =
            canSwipeRef.current &&
            (gs.dx >= threshold ||
              (gs.vx >= SWIPE_VELOCITY_THRESHOLD && gs.dx >= SWIPE_VELOCITY_MIN_DX));

          if (goNext || goPrev) {
            const targetTrack = goNext ? nextTrackRef.current : prevTrackRef.current;
            transitioningRef.current = true;
            Animated.timing(swipeX, {
              toValue: goNext ? -width : width,
              duration: 185,
              easing: Easing.out(Easing.cubic),
              useNativeDriver: true,
            }).start(({ finished }) => {
              if (!finished) {
                transitioningRef.current = false;
                swipeX.setValue(0);
                return;
              }
              if (optimisticTimerRef.current) {
                clearTimeout(optimisticTimerRef.current);
                optimisticTimerRef.current = null;
              }
              if (targetTrack && targetTrack.canonicalKey !== currentTrackKeyRef.current) {
                setOptimisticTrack(targetTrack);
                optimisticTimerRef.current = setTimeout(() => {
                  optimisticTimerRef.current = null;
                  setOptimisticTrack(null);
                  transitioningRef.current = false;
                  swipeX.setValue(0);
                }, 4000);
              } else {
                transitioningRef.current = false;
                swipeX.setValue(0);
              }
              if (goNext) playNext();
              else playPrevious(true);
            });
            return;
          }

          Animated.spring(swipeX, {
            toValue: 0,
            useNativeDriver: true,
            damping: 22,
            stiffness: 280,
            mass: 0.75,
          }).start();
        },
        onPanResponderTerminate: () => {
          lastSwipeEndAtRef.current = Date.now();
          swipeDraggingRef.current = false;
          Animated.spring(swipeX, {
            toValue: 0,
            useNativeDriver: true,
            damping: 22,
            stiffness: 280,
            mass: 0.75,
          }).start();
        },
      }),
    [swipeX],
  );

  const handleOpenPlayer = () => {
    if (swipeDraggingRef.current || transitioningRef.current) return;
    const now = Date.now();
    if (now - lastSwipeEndAtRef.current < SWIPE_OPEN_GUARD_MS) return;
    if (now - lastOpenPlayerAtRef.current < 420) return;
    lastOpenPlayerAtRef.current = now;
    if (onOpenPlayer) {
      onOpenPlayer();
      return;
    }
    router.push('/player');
  };

  const downloadRecord = useMemo(
    () =>
      displayTrack
        ? downloadRecords.find((r) => r.canonicalKey === displayTrack.canonicalKey)
        : undefined,
    [displayTrack, downloadRecords],
  );
  const libraryCoverUrl = useMemo(
    () => findLibraryCover(displayTrack, favorites, recentTracks, playlists),
    [displayTrack, favorites, playlists, recentTracks],
  );

  const fallbackCoverUris = useMemo(
    () => [libraryCoverUrl, downloadRecord?.coverUri, downloadRecord?.coverUrl],
    [downloadRecord?.coverUri, downloadRecord?.coverUrl, libraryCoverUrl],
  );

  useEffect(() => {
    if (
      displayTrack &&
      !displayTrack.meta.coverUrl &&
      !libraryCoverUrl &&
      !downloadRecord?.coverUri &&
      !downloadRecord?.coverUrl
    ) {
      void enrichMissingTrackCovers([displayTrack], 1);
    }
  }, [displayTrack, downloadRecord?.coverUri, downloadRecord?.coverUrl, libraryCoverUrl]);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const node = webVolRef.current as unknown as HTMLElement | null;
    if (!node || typeof node.addEventListener !== 'function') return;
    const handleWheel = (event: WheelEvent) => {
      if (!event.deltaY) return;
      event.preventDefault();
      event.stopPropagation();
      adjustVolume(event.deltaY < 0 ? 0.05 : -0.05);
    };
    node.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      node.removeEventListener('wheel', handleWheel);
    };
  }, [track, miniPlayerStyle]);

  const isCapsule = miniPlayerStyle === 'capsule' && Platform.OS !== 'web';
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

  const hasTrack = Boolean(track);
  const parkVinylAtZeroRef = useRef(parkVinylAtZero);
  parkVinylAtZeroRef.current = parkVinylAtZero;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (parkReapplyRafRef.current !== null) {
        cancelAnimationFrame(parkReapplyRafRef.current);
        parkReapplyRafRef.current = null;
      }
    };
  }, []);

  useLayoutEffect(() => {
    const flushAndroidAnimatedQueue = () => {
      if (Platform.OS === 'android' && mountedRef.current) {
        setVinylParkFlushSeq((n) => (n + 1) % 100000);
      }
    };

    const enforceParkedZero = () => {
      if (!parkVinylAtZeroRef.current) return;
      resetSharedVinylClock();
      spinValue.setValue(0);
      if (Platform.OS !== 'web') {
        // A 0ms native timing runs unbatched on Android Fabric and fires Animation.js's
        // completion callback with { finished: true, value: 0 }, flushing rotate: 0deg
        // into the Fabric C++ ShadowNode (clearing any stale paused angle like 120deg).
        Animated.timing(spinValue, {
          toValue: 0,
          duration: 0,
          easing: Easing.linear,
          useNativeDriver: true,
        }).start();
      }
      flushAndroidAnimatedQueue();
    };

    if (parkVinylAtZero) {
      resetSharedVinylClock();
      // Passing a callback to stopAnimation acts as a native round-trip barrier
      // (NativeAnimatedAPI.getValue queued after stopAnimation), guaranteeing 0deg
      // is re-applied after any in-flight native animation teardown callback.
      spinValue.stopAnimation(() => {
        enforceParkedZero();
      });
      enforceParkedZero();
      const rafId = requestAnimationFrame(() => {
        enforceParkedZero();
      });
      return () => {
        cancelAnimationFrame(rafId);
      };
    }

    const shouldSpin = isCapsule && hasTrack && isPlaying && !hidden && isAppActive;
    if (!shouldSpin) {
      spinValue.stopAnimation();
      spinValue.setValue(getSharedVinylFraction());
      flushAndroidAnimatedQueue();
      return undefined;
    }

    let cancelled = false;
    const useNativeDriver = Platform.OS !== 'web';
    const initialFraction = acquireSharedVinylSpin();

    const startCycle = (fromFraction: number) => {
      if (cancelled) return;
      const normalized = normalizeSpinFraction(fromFraction);
      const start = 1 - normalized < 0.002 ? 0 : normalized;
      spinValue.setValue(start);
      const remaining = Math.max(16, Math.round((1 - start) * VINYL_SPIN_DURATION_MS));
      Animated.timing(spinValue, {
        toValue: 1,
        duration: remaining,
        easing: Easing.linear,
        useNativeDriver,
      }).start(({ finished }) => {
        if (!finished) {
          // RN 0.76 Animation.__startNativeAnimation synchronously overwrites
          // spinValue._value with the pre-stop angle and calls AnimatedProps.update()
          // immediately AFTER this callback returns. Re-assert 0deg on a microtask
          // and next animation frame so the late callback never resurrects the old angle.
          if (parkVinylAtZeroRef.current) {
            const reapplyZero = () => {
              enforceParkedZero();
            };
            if (typeof queueMicrotask === 'function') {
              queueMicrotask(reapplyZero);
            } else {
              Promise.resolve().then(reapplyZero);
            }
            if (parkReapplyRafRef.current !== null) {
              cancelAnimationFrame(parkReapplyRafRef.current);
            }
            parkReapplyRafRef.current = requestAnimationFrame(() => {
              parkReapplyRafRef.current = null;
              reapplyZero();
            });
          }
          return;
        }
        if (cancelled) return;
        startCycle(0);
      });
    };

    startCycle(initialFraction);

    return () => {
      cancelled = true;
      const stoppedFraction = releaseSharedVinylSpin();
      spinValue.stopAnimation();
      if (!parkVinylAtZeroRef.current) {
        spinValue.setValue(stoppedFraction);
      }
    };
  }, [hasTrack, hidden, isAppActive, isCapsule, isPlaying, parkVinylAtZero, spinValue]);

  if (!displayTrack) return null;

  const isAndroid = Platform.OS === 'android';
  const isIOS = Platform.OS === 'ios';
  const isWeb = Platform.OS === 'web';
  const surfaceRadius = isCapsule ? CAPSULE_RADIUS : radii.lg;

  const coverUri =
    displayTrack.meta.coverUrl ?? libraryCoverUrl ?? downloadRecord?.coverUri ?? downloadRecord?.coverUrl;

  const displayedVolume = muted ? 0 : volume;
  const volumePercent = Math.round(displayedVolume * 100);
  const volumeIconName: keyof typeof Ionicons.glyphMap =
    displayedVolume <= 0
      ? 'volume-mute-outline'
      : displayedVolume <= 0.35
        ? 'volume-low-outline'
        : displayedVolume <= 0.7
          ? 'volume-medium-outline'
          : 'volume-high-outline';

  const renderCapsuleTextSlide = (
    item: UnifiedTrack,
    extraStyle?: StyleProp<ViewStyle>,
    isActiveSlide = false,
  ) => {
    const itemArtist = item.meta.artists.join(' / ');
    return (
      <View pointerEvents="none" style={[styles.capsuleTextSlide, extraStyle]}>
        <View
          nativeID={auraHosted && isActiveSlide ? 'mixwave-aura-mini-meta' : undefined}
          collapsable={false}
          pointerEvents="none"
          onLayout={
            auraHosted && isActiveSlide && onMetaWidthChange
              ? (e) => {
                  const w = e.nativeEvent.layout.width;
                  if (w > 24) onMetaWidthChange(w);
                }
              : undefined
          }
        >
          <Text
            allowFontScaling
            numberOfLines={1}
            style={[styles.capsuleTitle, { color: colors.label }]}
          >
            {item.meta.title}
            {itemArtist ? (
              <Text style={[styles.capsuleArtist, { color: colors.label2 }]}>
                {` - ${itemArtist}`}
              </Text>
            ) : null}
          </Text>
        </View>
      </View>
    );
  };

  const renderCardTextSlide = (
    item: UnifiedTrack,
    extraStyle?: StyleProp<ViewStyle>,
    isActiveSlide = false,
  ) => {
    const itemArtist = item.meta.artists.join(' / ');
    return (
      <View pointerEvents="none" style={[styles.cardTextSlide, extraStyle]}>
        <View
          nativeID={auraHosted && isActiveSlide ? 'mixwave-aura-mini-meta' : undefined}
          collapsable={false}
          pointerEvents="none"
          onLayout={
            auraHosted && isActiveSlide && onMetaWidthChange
              ? (e) => {
                  const w = e.nativeEvent.layout.width;
                  if (w > 24) onMetaWidthChange(w);
                }
              : undefined
          }
          style={styles.cardMetaAnchor}
        >
          <View
            nativeID={auraHosted && isActiveSlide ? 'mixwave-aura-mini-title' : undefined}
            collapsable={false}
            pointerEvents="none"
          >
            <Text
              allowFontScaling
              numberOfLines={1}
              style={[styles.title, { color: colors.label }]}
            >
              {item.meta.title}
            </Text>
          </View>
          <View
            nativeID={auraHosted && isActiveSlide ? 'mixwave-aura-mini-artist' : undefined}
            collapsable={false}
            pointerEvents="none"
            style={styles.subRow}
          >
            <Text
              allowFontScaling
              numberOfLines={1}
              style={[styles.subtitle, { color: colors.label2 }]}
            >
              {itemArtist}
            </Text>
          </View>
        </View>
      </View>
    );
  };

  const cardContent = isCapsule ? (
        <View
          style={styles.capsuleWrap}
          testID={
            auraHosted && isAndroid
              ? `mixwave-aura-capsule-flush-${vinylParkFlushSeq}`
              : undefined
          }
        >
          <View style={styles.capsuleRow}>
            <View
              style={styles.swipeGestureArea}
              {...swipePanResponder.panHandlers}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="打开播放器"
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 2 }}
                pressRetentionOffset={{ top: 28, bottom: 28, left: 28, right: 20 }}
                onPress={handleOpenPlayer}
                style={({ pressed }) => [
                  styles.capsuleMetaButton,
                  pressed ? styles.pressedFeedback : null,
                ]}
              >
                <CapsuleVinylDisc
                  auraHosted={auraHosted}
                  vinylRotatorStyle={vinylRotatorStyle}
                  coverUri={coverUri}
                  fallbackCoverUris={fallbackCoverUris}
                />

                <View
                  pointerEvents="none"
                  style={[styles.swipeViewport, styles.capsuleSwipeViewport]}
                  onLayout={handleViewportLayout}
                >
                  <Animated.View
                    pointerEvents="none"
                    style={[
                      styles.swipeTrack,
                      { transform: [{ translateX: swipeX }] },
                    ]}
                  >
                    {prevTrack ? renderCapsuleTextSlide(prevTrack, styles.prevSlide) : null}
                    {renderCapsuleTextSlide(displayTrack, undefined, true)}
                    {nextTrack ? renderCapsuleTextSlide(nextTrack, styles.nextSlide) : null}
                  </Animated.View>
                </View>
              </Pressable>
            </View>

            <Pressable
              nativeID={auraHosted ? 'mixwave-aura-mini-play-hit' : undefined}
              collapsable={false}
              accessibilityRole="button"
              accessibilityLabel={isPlaying ? '暂停' : '播放'}
              hitSlop={{ top: 8, bottom: 8, left: 4, right: 8 }}
              pressRetentionOffset={{ top: 24, bottom: 24, left: 16, right: 24 }}
              onPress={togglePlayPause}
              style={({ pressed }) => [
                styles.capsulePlayButton,
                pressed ? styles.pressedFeedback : null,
              ]}
            >
              <View
                nativeID={auraHosted ? 'mixwave-aura-mini-play' : undefined}
                collapsable={false}
                pointerEvents="none"
              >
                <Ionicons
                  name={isLoading ? 'hourglass-outline' : isPlaying ? 'pause' : 'play'}
                  size={24}
                  color={colors.accentText}
                />
              </View>
            </Pressable>
          </View>

          <MiniPlayerProgressBar variant="capsule" />
        </View>
      ) : (
        <View style={styles.cardWrap}>
          <View style={styles.row}>
            <View
              style={styles.swipeGestureArea}
              {...(Platform.OS !== 'web' ? swipePanResponder.panHandlers : {})}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="打开播放器"
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 2 }}
                pressRetentionOffset={{ top: 28, bottom: 28, left: 28, right: 20 }}
                onPress={handleOpenPlayer}
                style={({ pressed }) => [
                  styles.metaButton,
                  pressed ? styles.pressedFeedback : null,
                ]}
              >
                <View
                  nativeID={auraHosted ? 'mixwave-aura-mini-cover' : undefined}
                  collapsable={false}
                  pointerEvents="none"
                  style={styles.fixedCoverLayer}
                >
                  <CoverImage
                    uri={coverUri}
                    fallbackUris={fallbackCoverUris}
                    sizeHint="thumb"
                    style={styles.cover}
                    fallbackIcon="musical-notes"
                    fallbackIconSize={20}
                    fallbackIconColor={colors.label2}
                  />
                </View>

                <View
                  pointerEvents="none"
                  style={[styles.swipeViewport, styles.cardSwipeViewport]}
                  onLayout={handleViewportLayout}
                >
                  <Animated.View
                    pointerEvents="none"
                    style={[
                      styles.swipeTrack,
                      { transform: [{ translateX: swipeX }] },
                    ]}
                  >
                    {prevTrack && Platform.OS !== 'web'
                      ? renderCardTextSlide(prevTrack, styles.prevSlide)
                      : null}
                    {renderCardTextSlide(displayTrack, undefined, true)}
                    {nextTrack && Platform.OS !== 'web'
                      ? renderCardTextSlide(nextTrack, styles.nextSlide)
                      : null}
                  </Animated.View>
                </View>
              </Pressable>
            </View>
            {isWeb ? (
              <View ref={webVolRef} style={styles.webVolumeWrap}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`音量 ${volumePercent}%（滚轮可调）`}
                  onPress={toggleMute}
                  style={[styles.webVolumeButton, { cursor: 'pointer' } as never]}
                >
                  <Ionicons
                    name={volumeIconName}
                    size={20}
                    color={displayedVolume <= 0 ? colors.label3 : colors.label}
                  />
                  <Text style={[styles.webVolumeText, { color: colors.label2 }]}>
                    {volumePercent}%
                  </Text>
                </Pressable>
              </View>
            ) : null}
            <Pressable
              nativeID={auraHosted ? 'mixwave-aura-mini-play-hit' : undefined}
              collapsable={false}
              accessibilityRole="button"
              accessibilityLabel={isPlaying ? '暂停' : '播放'}
              hitSlop={{ top: 8, bottom: 8, left: 4, right: 8 }}
              pressRetentionOffset={{ top: 24, bottom: 24, left: 16, right: 24 }}
              onPress={togglePlayPause}
              style={({ pressed }) => [
                styles.playButton,
                pressed ? styles.pressedFeedback : null,
              ]}
            >
              <View
                nativeID={auraHosted ? 'mixwave-aura-mini-play' : undefined}
                collapsable={false}
                pointerEvents="none"
              >
                <Ionicons
                  name={isLoading ? 'hourglass-outline' : isPlaying ? 'pause' : 'play'}
                  size={26}
                  color={colors.accentText}
                />
              </View>
            </Pressable>
          </View>
          <View pointerEvents="none" style={styles.cardProgressOverlay}>
            <MiniPlayerProgressBar variant="card" />
          </View>
        </View>
      );

  const card = auraHosted ? (
    <View
      nativeID="mixwave-aura-mini-surface"
      collapsable={false}
      style={
        isIOS
          ? styles.auraHostedSurfaceIOS
          : [styles.auraHostedSurface, { borderRadius: surfaceRadius }]
      }
    >
      {cardContent}
    </View>
  ) : (
    <GlassSurface
      style={[
        isAndroid || isIOS ? styles.floatingInner : styles.container,
        isAndroid
          ? {
              borderColor: isDark ? 'rgba(255, 255, 255, 0.18)' : 'rgba(15, 23, 42, 0.10)',
              borderWidth: StyleSheet.hairlineWidth,
            }
          : null,
        !isAndroid && !isIOS ? style : null,
      ]}
      borderRadius={surfaceRadius}
      blurOnAndroid
      blurActive={blurActive && !hidden}
    >
      {cardContent}
    </GlassSurface>
  );

  if (isAndroid || isIOS) {
    const floatingShadow = isIOS
      ? getIOSMiniPlayerFloatingShadow(isDark)
      : getAndroidMiniPlayerFloatingShadow(isDark);

    return (
      <View
        collapsable={false}
        onLayout={
          onSurfaceHeightChange
            ? (e) => {
                const h = e.nativeEvent.layout.height;
                if (h > 20) onSurfaceHeightChange(h);
              }
            : undefined
        }
        style={[
          styles.floatingShadowWrap,
          {
            borderRadius: surfaceRadius,
            // On iOS, applying RN `boxShadow` on a parent of UIVisualEffectView can break
            // backdrop blur; place the shadow on an independent sibling layer behind the card.
            boxShadow: isAndroid && !hidden && !auraHosted ? floatingShadow : undefined,
            opacity: hidden ? 0 : 1,
          },
          style,
        ]}
      >
        {isIOS && !hidden && !auraHosted ? (
          <View
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFill,
              {
                borderRadius: surfaceRadius,
                boxShadow: floatingShadow,
              },
            ]}
          />
        ) : null}
        {card}
      </View>
    );
  }

  return card;
}

const styles = StyleSheet.create({
  container: {
    marginHorizontal: spacing.md,
  },
  floatingShadowWrap: {
    marginHorizontal: spacing.md,
    borderRadius: radii.lg,
  },
  floatingInner: {
    marginHorizontal: 0,
  },
  auraHostedSurface: {
    marginHorizontal: 0,
    overflow: 'hidden',
    // Reserve the exact same 1px inset as classic GlassSurface's `borderWidth: hairlineWidth`
    // so cover, text, play button, and card height sit at identical coordinates across modes.
    padding: StyleSheet.hairlineWidth,
  },
  auraHostedSurfaceIOS: {
    marginHorizontal: 0,
    padding: StyleSheet.hairlineWidth,
  },
  cardWrap: {
    position: 'relative',
  },
  pressedFeedback: {
    opacity: 0.78,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  swipeGestureArea: {
    flex: 1,
    minWidth: 0,
  },
  swipeViewport: {
    flex: 1,
    overflow: 'hidden',
    minWidth: 0,
    alignSelf: 'stretch',
    justifyContent: 'center',
    zIndex: 1,
  },
  cardSwipeViewport: {
    marginLeft: -CARD_TEXT_CLIP_OVERLAP,
  },
  capsuleSwipeViewport: {
    marginLeft: -CAPSULE_TEXT_CLIP_OVERLAP,
  },
  swipeTrack: {
    flex: 1,
    position: 'relative',
    justifyContent: 'center',
  },
  prevSlide: {
    position: 'absolute',
    left: '-100%',
    width: '100%',
    top: 0,
    bottom: 0,
  },
  nextSlide: {
    position: 'absolute',
    left: '100%',
    width: '100%',
    top: 0,
    bottom: 0,
  },
  cardTextSlide: {
    flex: 1,
    justifyContent: 'center',
    paddingLeft: CARD_TEXT_CLIP_OVERLAP,
    paddingRight: spacing.sm,
  },
  cardMetaAnchor: {
    gap: 3,
    minWidth: 0,
  },
  vinylAnchor: {
    width: VINYL_DISC_SIZE,
    height: VINYL_DISC_SIZE,
    zIndex: 2,
    elevation: 2,
  },
  capsuleTextSlide: {
    flex: 1,
    justifyContent: 'center',
    paddingLeft: CAPSULE_TEXT_CLIP_OVERLAP,
    paddingRight: spacing.sm,
    minWidth: 0,
  },
  fixedCoverLayer: {
    zIndex: 2,
    elevation: 2,
  },
  metaButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingLeft: spacing.md,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm + 6,
    minHeight: 62,
  },
  cover: {
    width: CARD_COVER_SIZE,
    height: CARD_COVER_SIZE,
    borderRadius: radii.sm,
  },
  coverFallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  textBlock: {
    flex: 1,
    gap: 3,
  },
  title: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  subRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  subtitle: {
    ...typeScale.caption1,
    flex: 1,
  },
  playButton: {
    width: 56,
    paddingRight: spacing.sm,
    paddingBottom: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  webVolumeWrap: {
    height: 48,
    justifyContent: 'center',
  },
  webVolumeButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    height: 36,
    borderRadius: 18,
  },
  webVolumeText: {
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  cardProgressOverlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
  },
  progressTrack: {
    height: 2,
    marginHorizontal: spacing.md,
    marginBottom: spacing.sm,
    borderRadius: 1,
    overflow: 'hidden',
  },
  progressFill: {
    height: 2,
    borderRadius: 1,
  },
  capsuleWrap: {
    height: CAPSULE_HEIGHT,
    justifyContent: 'center',
    position: 'relative',
  },
  capsuleRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    height: CAPSULE_HEIGHT,
  },
  capsuleMetaButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingLeft: 3,
    height: CAPSULE_HEIGHT,
    minWidth: 0,
  },
  vinylRotator: {
    width: VINYL_DISC_SIZE,
    height: VINYL_DISC_SIZE,
    zIndex: 2,
    elevation: 2,
  },
  vinylDisc: {
    width: VINYL_DISC_SIZE,
    height: VINYL_DISC_SIZE,
    borderRadius: VINYL_DISC_SIZE / 2,
    overflow: 'hidden',
    ...(Platform.OS === 'ios' ? { borderCurve: 'circular' as const } : null),
    backgroundColor: '#141417',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  vinylGroove: {
    width: 40,
    height: 40,
    borderRadius: 20,
    overflow: 'hidden',
    ...(Platform.OS === 'ios' ? { borderCurve: 'circular' as const } : null),
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.10)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  vinylCover: {
    width: 32,
    height: 32,
    borderRadius: 16,
    overflow: 'hidden',
    ...(Platform.OS === 'ios' ? { borderCurve: 'circular' as const } : null),
  },
  vinylSpindle: {
    position: 'absolute',
    width: 6,
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
    ...(Platform.OS === 'ios' ? { borderCurve: 'circular' as const } : null),
    backgroundColor: '#141417',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.35)',
  },
  capsuleTextWrap: {
    flex: 1,
    minWidth: 0,
    justifyContent: 'center',
  },
  capsuleTitle: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  capsuleArtist: {
    ...typeScale.footnote,
    fontWeight: '400',
  },
  capsulePlayButton: {
    width: 54,
    paddingRight: 8,
    height: CAPSULE_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
  },
  capsuleProgressTrack: {
    position: 'absolute',
    left: CAPSULE_RADIUS,
    right: CAPSULE_RADIUS,
    bottom: 0,
    height: 2.5,
    borderRadius: 1.5,
    overflow: 'hidden',
  },
  capsuleProgressFill: {
    height: 2.5,
    borderRadius: 1.5,
  },
});
