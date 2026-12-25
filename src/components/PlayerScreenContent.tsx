import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  AppState,
  BackHandler,
  DeviceEventEmitter,
  Easing,
  FlatList,
  NativeModules,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type ListRenderItemInfo,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BlurView } from 'expo-blur';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import type { LrcLine, UnifiedTrack } from '../core/models';
import {
  findCurrentLineIndex,
  parseLrcDocument,
} from '../core/lyrics/lrcParser';
import { CoverImage } from './CoverImage';
import { GlassSurface } from './GlassSurface';
import { useResponsive, useTheme } from '../theme';
import { radii, spacing, typeScale, touchTarget } from '../theme/tokens';
import { usePlayerStore } from '../store/playerStore';
import { useLibraryStore } from '../store/libraryStore';
import { useDownloadStore } from '../store/downloadStore';
import { useSyncStore } from '../store/syncStore';
import {
  getPlayerEngine,
  playNext,
  playPrevious,
  seekTo,
  setRepeatMode,
  togglePlayPause,
  toggleShuffle,
} from '../services/playbackService';
import {
  getCachedLyricsForTrack,
  getLyricsForTrack,
  primeLyricsCacheForTrack,
} from '../services/musicService';
import { registerSimilarSeed } from '../services/similarTracksService';
import { getDownloadManager } from '../services/downloadService';
import { enrichMissingTrackCovers } from '../services/coverEnrichService';
import {
  addClassicPlayerDismissListener,
  configureClassicPlayerPull,
} from '../services/auraPlayerController';
import { formatDuration } from '../utils/format';
import { prefetchCoverRgb } from '../utils/coverColorExtractor';

const QUEUE_ROW_HEIGHT = 60;

interface QueueRowItemProps {
  item: UnifiedTrack;
  index: number;
  active: boolean;
  accentColor: string;
  labelColor: string;
  label2Color: string;
  separatorColor: string;
  fillSecondaryColor: string;
  onSelect: (index: number) => void;
  onRemove: (index: number) => void;
}

const QueueRowItem = React.memo(function QueueRowItem({
  item,
  index,
  active,
  accentColor,
  labelColor,
  label2Color,
  separatorColor,
  fillSecondaryColor,
  onSelect,
  onRemove,
}: QueueRowItemProps): React.ReactElement {
  return (
    <View style={[styles.queueRow, { borderBottomColor: separatorColor }]}>
      <Pressable
        accessibilityRole="button"
        onPress={() => onSelect(index)}
        style={({ pressed }) => [
          styles.queueRowMain,
          pressed && { opacity: 0.72 },
        ]}
      >
        <Ionicons
          name={active ? 'volume-high' : 'musical-note-outline'}
          size={18}
          color={active ? accentColor : label2Color}
        />
        <View style={styles.queueRowText}>
          <Text
            allowFontScaling
            numberOfLines={1}
            style={[
              styles.queueRowTitle,
              { color: active ? accentColor : labelColor },
            ]}
          >
            {item.meta.title}
          </Text>
          <Text
            allowFontScaling
            numberOfLines={1}
            style={[styles.queueRowMeta, { color: label2Color }]}
          >
            {item.meta.artists.join(' / ')}
          </Text>
        </View>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="从队列移除"
        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        onPress={() => onRemove(index)}
        style={({ pressed }) => [
          styles.headerButton,
          pressed && [
            styles.headerButtonPressed,
            { backgroundColor: fillSecondaryColor },
          ],
        ]}
      >
        <Ionicons name="trash-outline" size={18} color={label2Color} />
      </Pressable>
    </View>
  );
});

interface PlayerQueueOverlayProps {
  isDesktop: boolean;
  bottomInset: number;
}

const PlayerQueueOverlay = React.memo(function PlayerQueueOverlay({
  isDesktop,
  bottomInset,
}: PlayerQueueOverlayProps): React.ReactElement | null {
  const { colors, isDark } = useTheme();
  const { height: windowHeight } = useWindowDimensions();
  const showQueue = usePlayerStore((s) => s.showQueue);
  const setShowQueue = usePlayerStore((s) => s.setShowQueue);
  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);

  const sheetPaddingBottom = isDesktop
    ? spacing.xxl
    : Math.max(spacing.xxl, bottomInset + spacing.md);
  const maxSheetHeight = Math.round(windowHeight * (isDesktop ? 0.76 : 0.72));
  const desiredHeight = Math.min(
    maxSheetHeight,
    Math.max(220, queue.length * QUEUE_ROW_HEIGHT + 104 + sheetPaddingBottom),
  );
  const slideDistance = Math.max(320, desiredHeight + 24);

  const [rendered, setRendered] = useState(showQueue);
  const renderedRef = useRef(showQueue);
  const backdropOpacity = useRef(new Animated.Value(showQueue ? 1 : 0)).current;
  const sheetTranslateY = useRef(new Animated.Value(showQueue ? 0 : slideDistance)).current;
  const activeAnimRef = useRef<Animated.CompositeAnimation | null>(null);
  const slideDistanceRef = useRef(slideDistance);
  slideDistanceRef.current = slideDistance;

  useEffect(() => {
    activeAnimRef.current?.stop();
    activeAnimRef.current = null;

    if (showQueue) {
      if (!renderedRef.current) {
        renderedRef.current = true;
        backdropOpacity.setValue(0);
        sheetTranslateY.setValue(slideDistanceRef.current);
        setRendered(true);
      }
      const anim = Animated.parallel([
        Animated.timing(backdropOpacity, {
          toValue: 1,
          duration: 220,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(sheetTranslateY, {
          toValue: 0,
          duration: 260,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
      ]);
      activeAnimRef.current = anim;
      anim.start(() => {
        if (activeAnimRef.current === anim) activeAnimRef.current = null;
      });
      return;
    }

    if (!renderedRef.current) {
      backdropOpacity.setValue(0);
      sheetTranslateY.setValue(slideDistanceRef.current);
      return;
    }

    const anim = Animated.parallel([
      Animated.timing(backdropOpacity, {
        toValue: 0,
        duration: 180,
        easing: Easing.in(Easing.quad),
        useNativeDriver: true,
      }),
      Animated.timing(sheetTranslateY, {
        toValue: slideDistanceRef.current,
        duration: 220,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true,
      }),
    ]);
    activeAnimRef.current = anim;
    anim.start(({ finished }) => {
      if (activeAnimRef.current === anim) activeAnimRef.current = null;
      if (finished) {
        renderedRef.current = false;
        setRendered(false);
      }
    });
  }, [backdropOpacity, sheetTranslateY, showQueue]);

  const handleClose = useCallback(() => {
    setShowQueue(false);
  }, [setShowQueue]);

  const handleSelect = useCallback(
    (index: number) => {
      void getPlayerEngine().playIndex(index);
      setShowQueue(false);
    },
    [setShowQueue],
  );

  const handleRemove = useCallback((index: number) => {
    getPlayerEngine().removeFromQueue(index);
  }, []);

  const renderItem = useCallback(
    ({ item, index }: ListRenderItemInfo<UnifiedTrack>) => (
      <QueueRowItem
        item={item}
        index={index}
        active={index === currentIndex}
        accentColor={colors.accentText}
        labelColor={colors.label}
        label2Color={colors.label2}
        separatorColor={colors.separator}
        fillSecondaryColor={colors.fillSecondary}
        onSelect={handleSelect}
        onRemove={handleRemove}
      />
    ),
    [
      colors.accentText,
      colors.fillSecondary,
      colors.label,
      colors.label2,
      colors.separator,
      currentIndex,
      handleRemove,
      handleSelect,
    ],
  );

  const keyExtractor = useCallback(
    (item: UnifiedTrack, index: number) => `${item.canonicalKey}_${index}`,
    [],
  );

  const getItemLayout = useCallback(
    (_data: ArrayLike<UnifiedTrack> | null | undefined, index: number) => ({
      length: QUEUE_ROW_HEIGHT,
      offset: QUEUE_ROW_HEIGHT * index,
      index,
    }),
    [],
  );

  if (!rendered) return null;

  const initialScrollIndex =
    queue.length > 0 && currentIndex >= 0 && currentIndex < queue.length
      ? Math.max(0, currentIndex - 2)
      : undefined;

  const sheetInner = (
    <>
        <View style={[styles.queueHandle, { backgroundColor: colors.separator }]} />
        <View style={styles.queueHeader}>
          <Text allowFontScaling style={[styles.queueTitle, { color: colors.label }]}>
            播放队列 · {queue.length}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭"
            hitSlop={{ top: 14, bottom: 14, left: 16, right: 16 }}
            pressRetentionOffset={{ top: 20, bottom: 20, left: 20, right: 20 }}
            onPress={handleClose}
            style={({ pressed }) => [
              styles.headerButton,
              pressed && [
                styles.headerButtonPressed,
                { backgroundColor: colors.fillSecondary },
              ],
            ]}
          >
            <Ionicons name="close" size={22} color={colors.label2} />
          </Pressable>
        </View>
        <FlatList
          data={queue}
          renderItem={renderItem}
          keyExtractor={keyExtractor}
          getItemLayout={getItemLayout}
          initialScrollIndex={initialScrollIndex}
          initialNumToRender={16}
          maxToRenderPerBatch={16}
          windowSize={7}
          removeClippedSubviews={false}
          keyboardShouldPersistTaps="handled"
          style={styles.queueList}
          contentContainerStyle={styles.queueListContent}
          showsVerticalScrollIndicator={false}
        />
    </>
  );

  return (
    <View
      pointerEvents={showQueue ? 'auto' : 'none'}
      style={[styles.overlayRoot, isDesktop && styles.queueRootDesktop]}
    >
      <Animated.View style={[styles.queueBackdrop, { opacity: backdropOpacity }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭播放队列"
          style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]}
          onPress={handleClose}
        />
      </Animated.View>
      <Animated.View
        style={{
          transform: [{ translateY: sheetTranslateY }],
          ...(isDesktop ? { alignSelf: 'flex-end' as const } : null),
        }}
      >
        {Platform.OS === 'ios' ? (
          <View
            style={[
              styles.queueSheet,
              {
                height: desiredHeight,
                paddingBottom: sheetPaddingBottom,
                borderTopLeftRadius: radii.lg,
                borderTopRightRadius: radii.lg,
                borderBottomLeftRadius: 0,
                borderBottomRightRadius: 0,
                borderWidth: StyleSheet.hairlineWidth,
                borderColor: colors.glassBorder,
                backgroundColor: isDark
                  ? 'rgba(28, 28, 30, 0.96)'
                  : 'rgba(255, 255, 255, 0.96)',
                overflow: 'hidden',
              },
            ]}
          >
            {sheetInner}
          </View>
        ) : (
          <GlassSurface
            style={[
              styles.queueSheet,
              isDesktop && styles.queueSheetDesktop,
              { height: desiredHeight, paddingBottom: sheetPaddingBottom },
            ]}
            borderRadius={radii.lg}
            intensity={70}
          >
            {sheetInner}
          </GlassSurface>
        )}
      </Animated.View>
    </View>
  );
});

const PULL_DISMISS_TOP_RADIUS =
  Platform.OS === 'ios' ? 46 : Platform.OS === 'android' ? 30 : 0;

// Track currently focused mobile classic PlayerScreen instances so stacked routes
// (e.g. player -> similar collection -> player) keep native pull state synchronized.
const activeMobileClassicPulls = new Map<symbol, boolean>();

function syncMobileClassicPullState(): void {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') return;
  const enabled = activeMobileClassicPulls.size > 0;
  let modalBlocked = false;
  for (const blocked of activeMobileClassicPulls.values()) {
    modalBlocked = blocked;
  }
  configureClassicPlayerPull(enabled, modalBlocked);
}

export interface PlayerScreenContentProps {
  /** Mounted inside Android AuraPlayerHost with native boundary & shared-element morphing. */
  embeddedAura?: boolean;
  /** Whether the embedded Aura player is currently expanded. */
  auraOpen?: boolean;
  /** Called to collapse the embedded Aura player back into the floating MiniPlayer. */
  onAuraClose?: () => void;
  /** Reports whether queue / add-to-playlist overlays are blocking pull-down gestures. */
  onAuraModalBlockedChange?: (blocked: boolean) => void;
  /** Route focus flag passed by app/player.tsx for classic Android pull-down listening. */
  androidRouteFocused?: boolean;
  /** Allows classic swipe-dismiss to toggle /player native route exit animation. */
  onSetClassicRouteAnimation?: (animation: 'none' | 'slide_from_bottom') => void;
}

export function PlayerScreenContent({
  embeddedAura = false,
  auraOpen = true,
  onAuraClose,
  onAuraModalBlockedChange,
  androidRouteFocused = true,
  onSetClassicRouteAnimation,
}: PlayerScreenContentProps = {}): React.ReactElement {
  const router = useRouter();
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const { isDesktop } = useResponsive();
  const topInset = isDesktop
    ? spacing.sm
    : Math.max(insets.top + (Platform.OS === 'ios' ? 4 : 0), Platform.OS === 'ios' ? 62 : 16);
  const bottomInset = isDesktop ? 0 : insets.bottom;
  const onAuraCloseRef = useRef(onAuraClose);
  onAuraCloseRef.current = onAuraClose;

  const performImmediateClose = useCallback(() => {
    if (embeddedAura) {
      onAuraCloseRef.current?.();
      return;
    }
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(tabs)/library');
    }
  }, [embeddedAura, router]);
  const coverSize = isDesktop
    ? Math.max(240, Math.min(360, Math.min(width * 0.3, height - 340)))
    : Math.min(width - 88, 300);

  const track = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isLoading = usePlayerStore((s) => s.isLoading);
  const positionMs = usePlayerStore((s) => s.positionMs);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const repeatMode = usePlayerStore((s) => s.repeatMode);
  const shuffle = usePlayerStore((s) => s.shuffle);
  const localUri = usePlayerStore((s) => s.currentLocalUri);
  const error = usePlayerStore((s) => s.error);
  const showQueue = usePlayerStore((s) => s.showQueue);
  const setShowQueue = usePlayerStore((s) => s.setShowQueue);

  const favorites = useLibraryStore((s) => s.favorites);
  const playlists = useLibraryStore((s) => s.playlists);
  const recentTracks = useLibraryStore((s) => s.recentTracks);
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite);
  const createPlaylist = useLibraryStore((s) => s.createPlaylist);
  const addTrackToPlaylist = useLibraryStore((s) => s.addTrackToPlaylist);
  const downloadRecords = useDownloadStore((s) => s.records);

  const [lyrics, setLyrics] = useState<LrcLine[]>(() => {
    const cached = getCachedLyricsForTrack(track);
    return cached ? parseLrcDocument(cached).lines : [];
  });
  const [lyricsLoading, setLyricsLoading] = useState(false);
  const [barWidth, setBarWidth] = useState(1);
  const [draggingMs, setDraggingMs] = useState<number | null>(null);
  const [showPlaylistPicker, setShowPlaylistPicker] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [playlistFeedback, setPlaylistFeedback] = useState<string | null>(null);
  const barWidthRef = useRef(1);
  const durationRef = useRef(0);
  const dragStartMsRef = useRef(0);
  const dragCurrentMsRef = useRef(0);
  const lyricsRef = useRef<ScrollView>(null);
  const outerScrollYRef = useRef(0);
  const lyricsScrollYRef = useRef(0);
  const lyricsScrollStartYRef = useRef(0);
  const startedAtTopRef = useRef(true);
  const startedInHeaderRef = useRef(false);
  const touchStartInScrolledLyricsRef = useRef(false);
  const lyricsSectionTopRef = useRef(Number.POSITIVE_INFINITY);
  const lyricsDraggingRef = useRef(false);
  const topInsetRef = useRef(topInset);
  topInsetRef.current = topInset;
  const isSeekingRef = useRef(false);
  const closingBySwipeRef = useRef(false);
  const pullStartXRef = useRef(0);
  const pullStartYRef = useRef(0);
  const pullStartTimeRef = useRef(0);
  const pullLastYRef = useRef(0);
  const pullLastTimeRef = useRef(0);
  const pullVelocityYRef = useRef(0);
  const pullTrackingRef = useRef(false);
  const pullEngagedRef = useRef(false);
  const [classicPullEngaged, setClassicPullEngaged] = useState(false);
  const [showPullTopRadius, setShowPullTopRadius] = useState(false);
  const [dismissedHidden, setDismissedHidden] = useState(false);
  const windowHeightRef = useRef(height);
  windowHeightRef.current = height;
  const showQueueRef = useRef(showQueue);
  showQueueRef.current = showQueue;
  const showPlaylistPickerRef = useRef(showPlaylistPicker);
  showPlaylistPickerRef.current = showPlaylistPicker;
  const isDesktopRef = useRef(isDesktop);
  isDesktopRef.current = isDesktop;
  const closePlayerRef = useRef<() => void>(() => undefined);
  const pullListenerTokenRef = useRef<symbol | null>(null);
  if (pullListenerTokenRef.current === null) {
    pullListenerTokenRef.current = Symbol('player-pull-listener');
  }
  const dismissTranslateY = useRef(new Animated.Value(0)).current;
  const dismissTopRadius = useRef(new Animated.Value(0)).current;
  const resetDismissAnimRef = useRef<Animated.CompositeAnimation | null>(null);
  const bgCoverOpacity = useRef(new Animated.Value(0)).current;
  const loadedBgUriRef = useRef<string | undefined>(undefined);

  durationRef.current = durationMs;

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (evt) => {
          isSeekingRef.current = true;
          const dur = durationRef.current;
          const widthPx = Math.max(1, barWidthRef.current);
          if (dur <= 0) return;
          const ratio = Math.max(0, Math.min(1, evt.nativeEvent.locationX / widthPx));
          const ms = Math.round(ratio * dur);
          dragStartMsRef.current = ms;
          dragCurrentMsRef.current = ms;
          setDraggingMs(ms);
        },
        onPanResponderMove: (_evt, gestureState) => {
          const dur = durationRef.current;
          const widthPx = Math.max(1, barWidthRef.current);
          if (dur <= 0) return;
          const deltaMs = (gestureState.dx / widthPx) * dur;
          const ms = Math.max(0, Math.min(dur, Math.round(dragStartMsRef.current + deltaMs)));
          dragCurrentMsRef.current = ms;
          setDraggingMs(ms);
        },
        onPanResponderRelease: () => {
          isSeekingRef.current = false;
          const dur = durationRef.current;
          if (dur > 0) {
            seekTo(dragCurrentMsRef.current);
          }
          setDraggingMs(null);
        },
        onPanResponderTerminate: () => {
          isSeekingRef.current = false;
          setDraggingMs(null);
        },
      }),
    [],
  );

  // Pull-down-at-top dismiss:
  // - On Android, ReactScrollView cancels JS touches as soon as drag exceeds ~8dp,
  //   so MainActivity.dispatchTouchEvent passively forwards raw dp coordinates via
  //   onAndroidPlayerPullTouch while PlayerScreen is mounted (zero interception).
  // - On iOS, touches are handled directly on the header and outer ScrollView.
  // Visual displacement is strictly capped to avoid exposing a large top gap on iOS.
  const stopDismissReset = useCallback(() => {
    if (resetDismissAnimRef.current) {
      resetDismissAnimRef.current.stop();
      resetDismissAnimRef.current = null;
    }
    dismissTranslateY.stopAnimation();
    dismissTopRadius.stopAnimation();
  }, [dismissTopRadius, dismissTranslateY]);

  const resetDismissPosition = useCallback(
    (releaseVelocity = 0) => {
      stopDismissReset();
      const animations: Animated.CompositeAnimation[] = [
        Animated.spring(dismissTranslateY, {
          toValue: 0,
          velocity: releaseVelocity,
          damping: 26,
          stiffness: 300,
          mass: 0.85,
          useNativeDriver: true,
        }),
      ];
      if (Platform.OS === 'ios' && PULL_DISMISS_TOP_RADIUS > 0) {
        animations.push(
          Animated.spring(dismissTopRadius, {
            toValue: 0,
            damping: 26,
            stiffness: 300,
            mass: 0.85,
            useNativeDriver: false,
          }),
        );
      }
      const anim = Animated.parallel(animations);
      resetDismissAnimRef.current = anim;
      anim.start(({ finished }) => {
        if (resetDismissAnimRef.current === anim) {
          resetDismissAnimRef.current = null;
        }
        if (finished && !pullEngagedRef.current && !closingBySwipeRef.current) {
          setShowPullTopRadius(false);
        }
      });
    },
    [dismissTopRadius, dismissTranslateY, stopDismissReset],
  );

  const finishSwipeDismiss = useCallback(
    (currentOffset: number, releaseVy: number) => {
      closingBySwipeRef.current = true;
      stopDismissReset();
      if ((Platform.OS === 'android' || Platform.OS === 'ios') && pullListenerTokenRef.current) {
        activeMobileClassicPulls.delete(pullListenerTokenRef.current);
        syncMobileClassicPullState();
      }
      const screenH = Math.max(480, windowHeightRef.current);
      const targetY = screenH + 64;
      const remaining = Math.max(0, targetY - currentOffset);
      const speedPxPerMs = Math.max(2.1, releaseVy * 1.45);
      const duration = Math.round(Math.min(260, Math.max(105, remaining / speedPxPerMs)));
      const anim = Animated.timing(dismissTranslateY, {
        toValue: targetY,
        duration,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      });
      resetDismissAnimRef.current = anim;
      anim.start(() => {
        if (resetDismissAnimRef.current === anim) {
          resetDismissAnimRef.current = null;
        }
        // Hide content immediately and disable native slide_from_bottom exit transition
        // so router.back() pops silently without snapping the sheet back to y = 0 first.
        setDismissedHidden(true);
        if (Platform.OS === 'android') {
          onSetClassicRouteAnimation?.('none');
        }
        requestAnimationFrame(() => {
          closePlayerRef.current();
        });
      });
    },
    [dismissTranslateY, onSetClassicRouteAnimation, stopDismissReset],
  );

  const handleClosePlayer = useCallback(() => {
    performImmediateClose();
  }, [performImmediateClose]);
  closePlayerRef.current = handleClosePlayer;

  const processPullStart = useCallback((pageX: number, pageY: number, timeMs: number) => {
    if (
      embeddedAura ||
      isDesktopRef.current ||
      closingBySwipeRef.current ||
      showQueueRef.current ||
      showPlaylistPickerRef.current ||
      isSeekingRef.current
    ) {
      pullTrackingRef.current = false;
      pullEngagedRef.current = false;
      return;
    }
    stopDismissReset();
    startedAtTopRef.current = outerScrollYRef.current <= 4;
    startedInHeaderRef.current = pageY <= topInsetRef.current + 72;
    lyricsScrollStartYRef.current = lyricsScrollYRef.current;
    touchStartInScrolledLyricsRef.current =
      !startedInHeaderRef.current &&
      lyricsScrollYRef.current > 4 &&
      pageY >= lyricsSectionTopRef.current;
    pullStartXRef.current = pageX;
    pullStartYRef.current = pageY;
    pullStartTimeRef.current = timeMs;
    pullLastYRef.current = pageY;
    pullLastTimeRef.current = timeMs;
    pullVelocityYRef.current = 0;
    pullTrackingRef.current =
      startedInHeaderRef.current ||
      (startedAtTopRef.current && !touchStartInScrolledLyricsRef.current);
    pullEngagedRef.current = false;
  }, [embeddedAura, stopDismissReset]);

  const processPullMove = useCallback(
    (pageX: number, pageY: number, timeMs: number) => {
      if (!pullTrackingRef.current || closingBySwipeRef.current) return;
      const lyricsActuallyScrolled =
        !startedInHeaderRef.current &&
        lyricsDraggingRef.current &&
        (lyricsScrollYRef.current > 4 ||
          Math.abs(lyricsScrollYRef.current - lyricsScrollStartYRef.current) > 4);
      if (
        isSeekingRef.current ||
        lyricsActuallyScrolled ||
        showQueueRef.current ||
        showPlaylistPickerRef.current
      ) {
        pullTrackingRef.current = false;
        if (pullEngagedRef.current) {
          pullEngagedRef.current = false;
          setClassicPullEngaged(false);
          resetDismissPosition();
        }
        return;
      }
      if (!pullEngagedRef.current && !startedInHeaderRef.current && outerScrollYRef.current > 4) {
        pullTrackingRef.current = false;
        return;
      }
      const dx = pageX - pullStartXRef.current;
      const dy = pageY - pullStartYRef.current;
      const engageSlop = 10;
      const verticalRatio = 1.3;

      const dt = timeMs - pullLastTimeRef.current;
      if (dt >= 4) {
        const instantVy = (pageY - pullLastYRef.current) / dt;
        pullVelocityYRef.current = pullVelocityYRef.current * 0.4 + instantVy * 0.6;
        pullLastYRef.current = pageY;
        pullLastTimeRef.current = timeMs;
      }

      if (!pullEngagedRef.current) {
        if (dy < -10 || Math.abs(dx) > 28) {
          pullTrackingRef.current = false;
          return;
        }
        if (dy > engageSlop && dy > Math.abs(dx) * verticalRatio) {
          pullEngagedRef.current = true;
          setClassicPullEngaged(true);
          if (Platform.OS === 'android' && PULL_DISMISS_TOP_RADIUS > 0) {
            setShowPullTopRadius(true);
          }
          stopDismissReset();
        } else {
          return;
        }
      }
      // 1:1 finger-tracking displacement with no artificial cap so the sheet follows the finger continuously.
      const visualOffset = Math.max(0, dy - engageSlop);
      dismissTranslateY.setValue(visualOffset);
      if (Platform.OS === 'ios' && PULL_DISMISS_TOP_RADIUS > 0) {
        const radiusProgress = Math.min(1, visualOffset / 48);
        dismissTopRadius.setValue(PULL_DISMISS_TOP_RADIUS * radiusProgress);
      }
    },
    [dismissTopRadius, dismissTranslateY, resetDismissPosition, stopDismissReset],
  );

  const processPullEnd = useCallback(
    (pageX: number, pageY: number, timeMs: number) => {
      const wasEngaged = pullEngagedRef.current;
      const wasTracking = pullTrackingRef.current;
      pullTrackingRef.current = false;
      pullEngagedRef.current = false;
      if (!wasTracking || !wasEngaged || closingBySwipeRef.current) {
        if (wasEngaged && !closingBySwipeRef.current) {
          setClassicPullEngaged(false);
        }
        return;
      }
      const lyricsActuallyScrolled =
        !startedInHeaderRef.current &&
        lyricsDraggingRef.current &&
        (lyricsScrollYRef.current > 4 ||
          Math.abs(lyricsScrollYRef.current - lyricsScrollStartYRef.current) > 4);
      if (isSeekingRef.current || lyricsActuallyScrolled) {
        setClassicPullEngaged(false);
        resetDismissPosition();
        return;
      }
      const engageSlop = 10;
      const dy = pageY - pullStartYRef.current;
      const currentOffset = Math.max(0, dy - engageSlop);
      const dt = timeMs - pullLastTimeRef.current;
      const avgVy = dy / Math.max(16, timeMs - pullStartTimeRef.current);
      const releaseVy =
        dt > 0 && dt < 90
          ? Math.max(pullVelocityYRef.current, (pageY - pullLastYRef.current) / dt)
          : Math.max(pullVelocityYRef.current, avgVy);
      const screenH = Math.max(480, windowHeightRef.current);
      const dismissThreshold = Math.min(180, Math.max(110, screenH * 0.22));
      const shouldDismiss =
        currentOffset >= dismissThreshold ||
        (currentOffset >= 40 && releaseVy >= 0.45);

      if (shouldDismiss) {
        finishSwipeDismiss(currentOffset, releaseVy);
      } else {
        setClassicPullEngaged(false);
        resetDismissPosition(Math.min(0, -releaseVy));
      }
    },
    [finishSwipeDismiss, resetDismissPosition],
  );

  const processPullCancel = useCallback(() => {
    const wasEngaged = pullEngagedRef.current;
    pullTrackingRef.current = false;
    pullEngagedRef.current = false;
    if (!wasEngaged || closingBySwipeRef.current) return;
    const engageSlop = 10;
    const currentOffset = Math.max(0, pullLastYRef.current - pullStartYRef.current - engageSlop);
    const screenH = Math.max(480, windowHeightRef.current);
    const dismissThreshold = Math.min(180, Math.max(110, screenH * 0.22));
    if (currentOffset >= dismissThreshold) {
      finishSwipeDismiss(currentOffset, Math.max(0.5, pullVelocityYRef.current));
    } else {
      setClassicPullEngaged(false);
      resetDismissPosition();
    }
  }, [finishSwipeDismiss, resetDismissPosition]);

  const handlePullTouchStart = useCallback(
    (evt: { nativeEvent: { pageX: number; pageY: number } }) => {
      processPullStart(evt.nativeEvent.pageX, evt.nativeEvent.pageY, Date.now());
    },
    [processPullStart],
  );

  const handlePullTouchMove = useCallback(
    (evt: { nativeEvent: { pageX: number; pageY: number } }) => {
      processPullMove(evt.nativeEvent.pageX, evt.nativeEvent.pageY, Date.now());
    },
    [processPullMove],
  );

  const handlePullTouchEnd = useCallback(
    (evt: { nativeEvent: { pageX: number; pageY: number } }) => {
      processPullEnd(evt.nativeEvent.pageX, evt.nativeEvent.pageY, Date.now());
    },
    [processPullEnd],
  );

  const useNativeMobileClassicPull =
    !embeddedAura &&
    (Platform.OS === 'android' || Platform.OS === 'ios') &&
    !isDesktop;

  useLayoutEffect(() => {
    if (!useNativeMobileClassicPull || !androidRouteFocused) {
      return undefined;
    }
    const token = pullListenerTokenRef.current;
    if (!token) return undefined;
    closingBySwipeRef.current = false;
    if (Platform.OS === 'android') {
      onSetClassicRouteAnimation?.('slide_from_bottom');
    }
    activeMobileClassicPulls.set(token, showQueueRef.current || showPlaylistPickerRef.current);
    syncMobileClassicPullState();
    return () => {
      activeMobileClassicPulls.delete(token);
      syncMobileClassicPullState();
    };
  }, [
    androidRouteFocused,
    onSetClassicRouteAnimation,
    useNativeMobileClassicPull,
  ]);

  useEffect(() => {
    if (!useNativeMobileClassicPull || !androidRouteFocused) return;
    const token = pullListenerTokenRef.current;
    if (!token || !activeMobileClassicPulls.has(token)) return;
    activeMobileClassicPulls.set(token, showQueue || showPlaylistPicker);
    syncMobileClassicPullState();
  }, [
    androidRouteFocused,
    showPlaylistPicker,
    showQueue,
    useNativeMobileClassicPull,
  ]);

  useEffect(() => {
    if (!useNativeMobileClassicPull || !androidRouteFocused) {
      return undefined;
    }
    const token = pullListenerTokenRef.current;
    return addClassicPlayerDismissListener(() => {
      if (closingBySwipeRef.current) return;
      closingBySwipeRef.current = true;
      if (token) {
        activeMobileClassicPulls.delete(token);
        syncMobileClassicPullState();
      }
      if (Platform.OS === 'android') {
        onSetClassicRouteAnimation?.('none');
        requestAnimationFrame(() => {
          closePlayerRef.current();
        });
      } else {
        // On iOS `transparentModal`, switching stackAnimation to 'none' right before
        // router.back() can trigger a react-native-screens v4 / Fabric UIKit touch-lock
        // bug. Since MixWaveClassicPullAnimator already hides sheet & scrim, calling
        // router.back() directly runs a clean transparent dismiss with zero visual flash.
        closePlayerRef.current();
      }
    });
  }, [
    androidRouteFocused,
    onSetClassicRouteAnimation,
    useNativeMobileClassicPull,
  ]);

  const trackKey = track?.canonicalKey;
  const trackLrcUrl = track?.meta.lrcUrl;

  useEffect(() => {
    if (!track) {
      setLyrics([]);
      setLyricsLoading(false);
      return;
    }
    const cached = getCachedLyricsForTrack(track);
    if (cached) {
      setLyrics(parseLrcDocument(cached).lines);
      setLyricsLoading(false);
      return;
    }
    let cancelled = false;
    setLyrics([]);
    setLyricsLoading(true);
    getDownloadManager()
      .getLocalLyrics(track.canonicalKey)
      .then((localText) => {
        if (localText && localText.trim()) {
          primeLyricsCacheForTrack(track, localText);
          return localText;
        }
        return getLyricsForTrack(track);
      })
      .then((text) => {
        if (cancelled) return;
        setLyrics(text ? parseLrcDocument(text).lines : []);
      })
      .catch(() => {
        if (!cancelled) setLyrics([]);
      })
      .finally(() => {
        if (!cancelled) setLyricsLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackKey, trackLrcUrl]);

  const [isAppActive, setIsAppActive] = useState(
    () => Platform.OS === 'web' || (AppState.currentState ?? 'active') === 'active',
  );
  const wasBackgroundedRef = useRef(false);

  useEffect(() => {
    if (Platform.OS === 'web' || typeof AppState?.addEventListener !== 'function') {
      return;
    }
    const sub = AppState.addEventListener('change', (nextState) => {
      const active = nextState === 'active';
      if (!active) {
        wasBackgroundedRef.current = true;
      }
      setIsAppActive(active);
    });
    return () => {
      sub.remove();
    };
  }, []);

  const currentLineIndex = findCurrentLineIndex(lyrics, positionMs);

  useEffect(() => {
    if (currentLineIndex < 0 || !isAppActive) return;
    if (embeddedAura && !auraOpen) return;
    const resuming = wasBackgroundedRef.current;
    wasBackgroundedRef.current = false;
    lyricsRef.current?.scrollTo({
      y: Math.max(0, currentLineIndex * (isDesktop ? 56 : 44)),
      animated: !resuming,
    });
  }, [auraOpen, currentLineIndex, embeddedAura, isAppActive, isDesktop]);

  const downloadRecord = useMemo(
    () => (track ? downloadRecords.find((r) => r.canonicalKey === track.canonicalKey) : undefined),
    [downloadRecords, track],
  );

  const libraryCoverUrl = useMemo(() => {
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
  }, [favorites, playlists, recentTracks, track]);

  const effectiveCoverUrl =
    track?.meta.coverUrl ??
    libraryCoverUrl ??
    downloadRecord?.coverUri ??
    downloadRecord?.coverUrl;

  const fallbackCoverUris = useMemo(
    () => [libraryCoverUrl, downloadRecord?.coverUri, downloadRecord?.coverUrl],
    [downloadRecord?.coverUri, downloadRecord?.coverUrl, libraryCoverUrl],
  );

  useEffect(() => {
    if (track && !effectiveCoverUrl) {
      void enrichMissingTrackCovers([track], 1);
    }
  }, [effectiveCoverUrl, track]);

  useEffect(() => {
    if (!isDesktop && effectiveCoverUrl) {
      prefetchCoverRgb(effectiveCoverUrl, fallbackCoverUris);
    }
  }, [effectiveCoverUrl, fallbackCoverUris, isDesktop]);

  useEffect(() => {
    if (!effectiveCoverUrl) {
      loadedBgUriRef.current = undefined;
      bgCoverOpacity.setValue(0);
      return;
    }
    if (loadedBgUriRef.current !== effectiveCoverUrl) {
      bgCoverOpacity.setValue(0);
    }
  }, [bgCoverOpacity, effectiveCoverUrl]);

  const handleBgCoverLoad = useCallback(() => {
    loadedBgUriRef.current = effectiveCoverUrl;
    const targetOpacity = isDark ? 0.85 : 0.56;
    Animated.timing(bgCoverOpacity, {
      toValue: targetOpacity,
      duration: 280,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [bgCoverOpacity, effectiveCoverUrl, isDark]);

  useEffect(() => {
    if (!embeddedAura) return;
    onAuraModalBlockedChange?.(showQueue || showPlaylistPicker);
  }, [embeddedAura, onAuraModalBlockedChange, showPlaylistPicker, showQueue]);

  useEffect(() => {
    if (Platform.OS !== 'android') return undefined;
    if (embeddedAura && !auraOpen) return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (usePlayerStore.getState().showQueue) {
        setShowQueue(false);
        return true;
      }
      if (showPlaylistPicker) {
        setShowPlaylistPicker(false);
        return true;
      }
      if (embeddedAura) {
        handleClosePlayer();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [auraOpen, embeddedAura, handleClosePlayer, setShowQueue, showPlaylistPicker]);

  const classicScrimOpacity = useMemo(
    () =>
      dismissTranslateY.interpolate({
        inputRange: [0, 1, Math.max(480, height)],
        outputRange: [0, 0.42, 0],
        extrapolate: 'clamp',
      }),
    [dismissTranslateY, height],
  );
  const classicScrimStyle = useMemo(
    () => [
      StyleSheet.absoluteFillObject,
      styles.auraScrim,
      { opacity: classicScrimOpacity },
    ],
    [classicScrimOpacity],
  );
  const classicSheetStyle = useMemo(
    () => [
      styles.root,
      !isDesktop ? { transform: [{ translateY: dismissTranslateY }] } : null,
    ],
    [dismissTranslateY, isDesktop],
  );

  if (!track) {
    return (
      <View
        style={[
          styles.safe,
          {
            backgroundColor: colors.bgGrouped,
            paddingTop: topInset,
            paddingBottom: bottomInset,
          },
        ]}
      >
        <View style={styles.emptyWrap}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="返回"
            hitSlop={12}
            onPress={handleClosePlayer}
            style={[styles.circleButton, { backgroundColor: colors.fillSecondary }]}
          >
            <Ionicons name="chevron-down" size={24} color={colors.label} />
          </Pressable>
          <Ionicons name="musical-notes-outline" size={44} color={colors.label2} />
          <Text allowFontScaling style={[styles.emptyText, { color: colors.label2 }]}>
            暂无正在播放的歌曲
          </Text>
        </View>
      </View>
    );
  }

  const isFavorite = favorites.some((t) => t.canonicalKey === track.canonicalKey);
  const displayedPositionMs = draggingMs ?? positionMs;
  const progress = durationMs > 0 ? Math.max(0, Math.min(1, displayedPositionMs / durationMs)) : 0;
  const isDragging = draggingMs !== null;
  const thumbSize = isDragging ? 18 : 14;
  const thumbLeft = Math.max(
    0,
    Math.min(barWidth - thumbSize, progress * barWidth - thumbSize / 2),
  );
  const downloadStatus = downloadRecord?.status;

  const handleAddToPlaylist = (playlistId: string, playlistName: string) => {
    if (!track) return;
    addTrackToPlaylist(playlistId, track);
    useSyncStore.getState().markDirty(`playlist:${playlistId}:${Date.now()}`);
    setPlaylistFeedback(`已添加到「${playlistName}」`);
  };

  const handleCreateAndAddPlaylist = () => {
    if (!track) return;
    const trimmed = newPlaylistName.trim();
    if (!trimmed) return;
    const created = createPlaylist(trimmed);
    addTrackToPlaylist(created.id, track);
    useSyncStore.getState().markDirty(`playlist:${created.id}:${Date.now()}`);
    setNewPlaylistName('');
    setPlaylistFeedback(`已新建并添加到「${created.name}」`);
  };

  const downloadIcon =
    downloadStatus === 'completed'
      ? 'checkmark-circle'
      : downloadStatus === 'failed'
        ? 'alert-circle-outline'
        : downloadStatus === 'downloading' || downloadStatus === 'queued'
          ? 'cloud-download-outline'
          : 'download-outline';

  const cycleRepeat = () => {
    const next = repeatMode === 'off' ? 'all' : repeatMode === 'all' ? 'one' : 'off';
    setRepeatMode(next);
  };

  const playerControlsSection = (
    <>
      <View
        nativeID={embeddedAura ? 'mixwave-aura-full-cover' : undefined}
        collapsable={false}
        style={[
          styles.coverWrap,
          {
            width: coverSize,
            height: coverSize,
            shadowColor: colors.shadow,
          },
          Platform.OS === 'ios'
            ? {
                // Match MixWaveAuraPlayerAnimator.swift sharedCover shadow 1:1
                // and provide an opaque backing so RN Fabric generates the same rounded shadowPath.
                backgroundColor: colors.bgElevated,
                shadowColor: '#000000',
                shadowOffset: { width: 0, height: 12 },
                shadowRadius: 18,
                shadowOpacity: isDark ? 0.36 : 0.20,
              }
            : null,
        ]}
      >
        <CoverImage
          uri={effectiveCoverUrl}
          fallbackUris={fallbackCoverUris}
          sizeHint="full"
          style={[styles.cover, { width: coverSize, height: coverSize }]}
          fallbackStyle={styles.coverFallback}
          fallbackIcon="musical-notes"
          fallbackIconSize={72}
          fallbackIconColor={colors.label2}
        />
      </View>

      <View style={styles.metaBlock}>
        <View
          nativeID={embeddedAura ? 'mixwave-aura-full-meta' : undefined}
          collapsable={false}
          style={styles.metaAnchor}
        >
          <View
            nativeID={embeddedAura ? 'mixwave-aura-full-title' : undefined}
            collapsable={false}
            style={styles.metaLineAnchor}
          >
            <Text
              allowFontScaling
              numberOfLines={1}
              style={[styles.title, isDesktop && styles.titleDesktop, { color: colors.label }]}
            >
              {track.meta.title}
            </Text>
          </View>
          <View
            nativeID={embeddedAura ? 'mixwave-aura-full-artist' : undefined}
            collapsable={false}
            style={styles.metaLineAnchor}
          >
            <Text
              allowFontScaling
              numberOfLines={1}
              style={[styles.artist, { color: colors.label2 }]}
            >
              {track.meta.artists.join(' / ')}
              {track.meta.album ? ` · ${track.meta.album}` : ''}
            </Text>
          </View>
        </View>
      </View>

      {error ? (
        <Text allowFontScaling style={[styles.errorText, { color: colors.danger }]}>
          {error}
        </Text>
      ) : null}

      <View style={styles.progressBlock}>
        <View
          nativeID={
            embeddedAura
              ? 'mixwave-aura-progress-bar'
              : useNativeMobileClassicPull
                ? 'mixwave-classic-progress-bar'
                : undefined
          }
          collapsable={false}
          accessibilityRole="adjustable"
          accessibilityLabel="拖动调整播放进度"
          onLayout={(event) => {
            const w = Math.max(1, event.nativeEvent.layout.width);
            barWidthRef.current = w;
            setBarWidth(w);
          }}
          style={styles.progressHitArea}
          {...panResponder.panHandlers}
        >
          <View style={[styles.progressTrack, { backgroundColor: colors.separator }]}>
            <View
              style={[
                styles.progressFill,
                {
                  backgroundColor: colors.accentFill,
                  width: `${Math.round(progress * 1000) / 10}%` as `${number}%`,
                },
              ]}
            />
          </View>
          <View
            pointerEvents="none"
            style={[
              styles.progressThumb,
              {
                width: thumbSize,
                height: thumbSize,
                borderRadius: thumbSize / 2,
                left: thumbLeft,
                backgroundColor: colors.accentFill,
                borderColor: colors.onAccent,
                shadowColor: colors.shadow,
              },
            ]}
          />
        </View>
        <View style={styles.timeRow}>
          <Text allowFontScaling style={[styles.timeText, { color: colors.label2 }]}>
            {formatDuration(displayedPositionMs)}
          </Text>
          <Text allowFontScaling style={[styles.timeText, { color: colors.label2 }]}>
            {formatDuration(durationMs)}
          </Text>
        </View>
      </View>

      <View style={styles.controls}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="随机播放"
          onPress={toggleShuffle}
          style={({ pressed }) => [
            styles.controlButton,
            pressed ? { opacity: 0.65, transform: [{ scale: 0.92 }] } : null,
          ]}
        >
          <Ionicons
            name="shuffle"
            size={22}
            color={shuffle ? colors.accentText : colors.label2}
          />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="上一首"
          onPress={playPrevious}
          style={styles.controlButton}
        >
          <Ionicons name="play-skip-back" size={28} color={colors.label} />
        </Pressable>
        <Pressable
          nativeID={embeddedAura ? 'mixwave-aura-full-play' : undefined}
          collapsable={false}
          accessibilityRole="button"
          accessibilityLabel={isPlaying ? '暂停' : '播放'}
          onPress={togglePlayPause}
          style={[styles.playButton, { backgroundColor: colors.accentFill }]}
        >
          {isLoading ? (
            <ActivityIndicator color={colors.onAccent} />
          ) : (
            <Ionicons
              name={isPlaying ? 'pause' : 'play'}
              size={34}
              color={colors.onAccent}
            />
          )}
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="下一首"
          onPress={playNext}
          style={styles.controlButton}
        >
          <Ionicons name="play-skip-forward" size={28} color={colors.label} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="循环模式"
          onPress={cycleRepeat}
          style={styles.controlButton}
        >
          <Ionicons
            name={repeatMode === 'one' ? 'repeat' : 'repeat-outline'}
            size={22}
            color={repeatMode === 'off' ? colors.label2 : colors.accentText}
          />
          {repeatMode === 'one' ? (
            <View style={[styles.repeatBadge, { backgroundColor: colors.accentFill }]}>
              <Text allowFontScaling style={[styles.repeatBadgeText, { color: colors.onAccent }]}>
                1
              </Text>
            </View>
          ) : null}
        </Pressable>
      </View>

      <View style={styles.actionRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={isFavorite ? '取消喜欢' : '喜欢'}
          onPress={() => toggleFavorite(track)}
          style={styles.actionButton}
        >
          <Ionicons
            name={isFavorite ? 'heart' : 'heart-outline'}
            size={24}
            color={isFavorite ? colors.accentText : colors.label}
          />
          <Text allowFontScaling style={[styles.actionLabel, { color: colors.label2 }]}>
            {isFavorite ? '已喜欢' : '喜欢'}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="下载"
          onPress={() => {
            if (downloadStatus === 'failed') {
              void getDownloadManager().retry(track.canonicalKey);
            } else if (downloadStatus !== 'completed') {
              getDownloadManager().enqueue(track);
            }
          }}
          style={styles.actionButton}
        >
          <Ionicons
            name={downloadIcon}
            size={24}
            color={
              downloadStatus === 'completed'
                ? colors.accentText
                : downloadStatus === 'failed'
                  ? colors.danger
                  : colors.label
            }
          />
          <Text allowFontScaling style={[styles.actionLabel, { color: colors.label2 }]}>
            {downloadStatus === 'completed'
              ? '已下载'
              : downloadStatus === 'downloading'
                ? `${Math.round((downloadRecord?.progress ?? 0) * 100)}%`
                : downloadStatus === 'failed'
                  ? '重试下载'
                  : '下载'}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="添加到歌单"
          onPress={() => {
            setPlaylistFeedback(null);
            setShowPlaylistPicker(true);
          }}
          style={styles.actionButton}
        >
          <Ionicons name="add-circle-outline" size={24} color={colors.label} />
          <Text allowFontScaling style={[styles.actionLabel, { color: colors.label2 }]}>
            添加
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="找相似歌曲"
          onPress={() => {
            registerSimilarSeed(track);
            const target = {
              pathname: '/collection' as const,
              params: {
                id: `similar:${track.canonicalKey}`,
                source: 'similar',
                sourceId: track.canonicalKey,
                title: `相似于「${track.meta.title}」`,
                subtitle: '正在匹配相似歌曲…',
                coverUrl: effectiveCoverUrl ?? track.meta.coverUrl ?? '',
              },
            };
            if (isDesktop || Platform.OS === 'web') {
              router.push(target);
              return;
            }
            if (embeddedAura) {
              onAuraCloseRef.current?.();
              setTimeout(() => {
                router.push(target);
              }, 80);
              return;
            }
            // player is presented as fullScreenModal, so pushing /collection directly
            // presents it as a modal sheet on iOS and hides the root MiniPlayer on both
            // platforms. Dismiss player first, then push /collection onto the root stack.
            if (router.canGoBack()) {
              closingBySwipeRef.current = true;
              if ((Platform.OS === 'android' || Platform.OS === 'ios') && pullListenerTokenRef.current) {
                activeMobileClassicPulls.delete(pullListenerTokenRef.current);
                syncMobileClassicPullState();
              }
              router.back();
              setTimeout(
                () => {
                  router.push(target);
                },
                Platform.OS === 'ios' ? 280 : 120,
              );
            } else {
              router.replace(target);
            }
          }}
          style={styles.actionButton}
        >
          <Ionicons name="sparkles-outline" size={23} color={colors.label} />
          <Text allowFontScaling style={[styles.actionLabel, { color: colors.label2 }]}>
            相似
          </Text>
        </Pressable>
      </View>
    </>
  );

  const lyricsCardRef = useRef<View>(null);

  const lyricsSection = (
    <View
      ref={lyricsCardRef}
      style={isDesktop ? { flex: 1 } : styles.lyricsSectionWrap}
      onLayout={() => {
        lyricsCardRef.current?.measureInWindow((_x, y) => {
          if (Number.isFinite(y)) {
            lyricsSectionTopRef.current = y;
          }
        });
      }}
    >
    <GlassSurface
      style={[styles.lyricsCard, isDesktop && styles.lyricsCardDesktop]}
      borderRadius={radii.lg}
      intensity={45}
    >
      <Text allowFontScaling style={[styles.lyricsTitle, { color: colors.label2 }]}>
        歌词
      </Text>
      {lyricsLoading ? (
        <View style={[styles.lyricsPlaceholder, isDesktop && styles.lyricsPlaceholderDesktop]}>
          <ActivityIndicator color={colors.accentText} />
        </View>
      ) : lyrics.length === 0 ? (
        <View style={[styles.lyricsPlaceholder, isDesktop && styles.lyricsPlaceholderDesktop]}>
          <Text allowFontScaling style={[styles.lyricsEmpty, { color: colors.label2 }]}>
            暂无歌词
          </Text>
        </View>
      ) : (
        <ScrollView
          ref={lyricsRef}
          nativeID={
            embeddedAura
              ? 'mixwave-aura-lyrics-scroll'
              : useNativeMobileClassicPull
                ? 'mixwave-classic-lyrics-scroll'
                : undefined
          }
          collapsable={false}
          style={[styles.lyricsScroll, isDesktop && styles.lyricsScrollDesktop]}
          contentContainerStyle={[
            styles.lyricsContent,
            isDesktop && styles.lyricsContentDesktop,
          ]}
          showsVerticalScrollIndicator={false}
          nestedScrollEnabled
          scrollEventThrottle={16}
          onScroll={(e) => {
            lyricsScrollYRef.current = e.nativeEvent.contentOffset.y;
          }}
          onScrollBeginDrag={() => {
            lyricsDraggingRef.current = true;
          }}
          onScrollEndDrag={() => {
            lyricsDraggingRef.current = false;
          }}
          onMomentumScrollEnd={() => {
            lyricsDraggingRef.current = false;
          }}
        >
          {lyrics.map((line, index) => {
            const active = index === currentLineIndex;
            return (
              <Pressable
                key={`${line.timeMs}_${index}`}
                accessibilityRole="button"
                onPress={() => seekTo(line.timeMs)}
                style={[styles.lyricLine, isDesktop && styles.lyricLineDesktop]}
              >
                <Text
                  allowFontScaling
                  numberOfLines={2}
                  style={[
                    active
                      ? isDesktop
                        ? styles.lyricActiveDesktop
                        : styles.lyricActive
                      : isDesktop
                        ? styles.lyricInactiveDesktop
                        : styles.lyricInactive,
                    { color: active ? colors.accentText : colors.label2 },
                  ]}
                >
                  {line.text || '♪'}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      )}
    </GlassSurface>
    </View>
  );

  const safeBody = (
    <View
      style={[
        styles.safe,
        { paddingTop: topInset, paddingBottom: bottomInset },
      ]}
    >
      <View
        nativeID={
          embeddedAura
            ? 'mixwave-aura-header'
            : useNativeMobileClassicPull
              ? 'mixwave-classic-header'
              : undefined
        }
        collapsable={false}
        style={[styles.header, isDesktop && styles.headerDesktop]}
        onTouchStart={
          !embeddedAura && !isDesktop && !useNativeMobileClassicPull
            ? handlePullTouchStart
            : undefined
        }
        onTouchMove={
          !embeddedAura && !isDesktop && !useNativeMobileClassicPull
            ? handlePullTouchMove
            : undefined
        }
        onTouchEnd={
          !embeddedAura && !isDesktop && !useNativeMobileClassicPull
            ? handlePullTouchEnd
            : undefined
        }
        onTouchCancel={
          !embeddedAura && !isDesktop && !useNativeMobileClassicPull
            ? processPullCancel
            : undefined
        }
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="收起播放页"
          hitSlop={{ top: 18, bottom: 18, left: 20, right: 22 }}
          pressRetentionOffset={{ top: 24, bottom: 24, left: 24, right: 24 }}
          onPress={handleClosePlayer}
          style={({ pressed }) => [
            styles.headerButton,
            pressed && [
              styles.headerButtonPressed,
              { backgroundColor: colors.fillSecondary },
            ],
          ]}
        >
          <Ionicons name="chevron-down" size={26} color={colors.label} />
        </Pressable>
        <View pointerEvents="none" style={styles.headerCenter}>
          <Text allowFontScaling style={[styles.headerTitle, { color: colors.label }]}>
            正在播放
          </Text>
          {localUri ? (
            <Text allowFontScaling style={[styles.headerSub, { color: colors.label2 }]}>
              离线播放
            </Text>
          ) : null}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="播放队列"
          hitSlop={{ top: 18, bottom: 18, left: 22, right: 20 }}
          pressRetentionOffset={{ top: 24, bottom: 24, left: 24, right: 24 }}
          onPress={() => setShowQueue(true)}
          style={({ pressed }) => [
            styles.headerButton,
            pressed && [
              styles.headerButtonPressed,
              { backgroundColor: colors.fillSecondary },
            ],
          ]}
        >
          <Ionicons name="list-outline" size={25} color={colors.label} />
        </Pressable>
      </View>

      {isDesktop ? (
        <View style={styles.desktopStage}>
          <View style={styles.desktopSplit}>
            <View style={styles.desktopLeftCol}>{playerControlsSection}</View>
            <View style={styles.desktopRightCol}>{lyricsSection}</View>
          </View>
        </View>
      ) : (
        <ScrollView
          nativeID={
            embeddedAura
              ? 'mixwave-aura-outer-scroll'
              : useNativeMobileClassicPull
                ? 'mixwave-classic-outer-scroll'
                : undefined
          }
          collapsable={false}
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
          bounces={false}
          overScrollMode="never"
          scrollEnabled={embeddedAura || useNativeMobileClassicPull || !classicPullEngaged}
          scrollEventThrottle={16}
          onTouchStart={
            !embeddedAura && !useNativeMobileClassicPull
              ? handlePullTouchStart
              : undefined
          }
          onTouchMove={
            !embeddedAura && !useNativeMobileClassicPull
              ? handlePullTouchMove
              : undefined
          }
          onTouchEnd={
            !embeddedAura && !useNativeMobileClassicPull
              ? handlePullTouchEnd
              : undefined
          }
          onTouchCancel={
            !embeddedAura && !useNativeMobileClassicPull
              ? processPullCancel
              : undefined
          }
          onScroll={(e) => {
            outerScrollYRef.current = e.nativeEvent.contentOffset.y;
          }}
        >
          {playerControlsSection}
          {lyricsSection}
        </ScrollView>
      )}
    </View>
  );

  const overlays = (
    <>
      <PlayerQueueOverlay isDesktop={isDesktop} bottomInset={bottomInset} />

      {showPlaylistPicker ? (
        <View style={[styles.overlayRoot, isDesktop && styles.queueRootDesktop]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭添加到歌单"
            style={[styles.queueBackdrop, { backgroundColor: colors.scrim }]}
            onPress={() => setShowPlaylistPicker(false)}
          />
          <GlassSurface
            style={[
              styles.queueSheet,
              isDesktop && styles.queueSheetDesktop,
              !isDesktop && { paddingBottom: Math.max(spacing.xxl, bottomInset + spacing.md) },
            ]}
            borderRadius={radii.lg}
            intensity={70}
          >
            <View style={[styles.queueHandle, { backgroundColor: colors.separator }]} />
            <View style={styles.queueHeader}>
              <Text allowFontScaling style={[styles.queueTitle, { color: colors.label }]}>
                添加到歌单
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="关闭"
                hitSlop={{ top: 14, bottom: 14, left: 16, right: 16 }}
                pressRetentionOffset={{ top: 20, bottom: 20, left: 20, right: 20 }}
                onPress={() => setShowPlaylistPicker(false)}
                style={({ pressed }) => [
                  styles.headerButton,
                  pressed && [
                    styles.headerButtonPressed,
                    { backgroundColor: colors.fillSecondary },
                  ],
                ]}
              >
                <Ionicons name="close" size={22} color={colors.label2} />
              </Pressable>
            </View>

            <View style={styles.playlistCreateRow}>
              <TextInput
                value={newPlaylistName}
                onChangeText={setNewPlaylistName}
                placeholder="输入新歌单名称..."
                placeholderTextColor={colors.label3}
                returnKeyType="done"
                onSubmitEditing={handleCreateAndAddPlaylist}
                style={[
                  styles.playlistInput,
                  {
                    color: colors.label,
                    backgroundColor: colors.fillSecondary,
                    borderColor: colors.separator,
                  },
                ]}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="新建歌单并添加"
                onPress={handleCreateAndAddPlaylist}
                disabled={!newPlaylistName.trim()}
                style={[
                  styles.playlistCreateBtn,
                  {
                    backgroundColor: newPlaylistName.trim()
                      ? colors.accentFill
                      : colors.fillSecondary,
                  },
                ]}
              >
                <Text
                  allowFontScaling
                  style={[
                    styles.playlistCreateBtnText,
                    {
                      color: newPlaylistName.trim() ? colors.onAccent : colors.label3,
                    },
                  ]}
                >
                  新建并添加
                </Text>
              </Pressable>
            </View>

            {playlistFeedback ? (
              <Text
                allowFontScaling
                style={[styles.playlistFeedbackText, { color: colors.accentText }]}
              >
                {playlistFeedback}
              </Text>
            ) : null}

            <ScrollView
              style={styles.playlistScroll}
              contentContainerStyle={styles.queueListContent}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
            >
              {playlists.length === 0 ? (
                <Text
                  allowFontScaling
                  style={[styles.playlistEmptyText, { color: colors.label2 }]}
                >
                  暂无歌单，可在上方直接新建并添加
                </Text>
              ) : (
                playlists.map((pl) => {
                  const alreadyIn = pl.tracks.some((t) => t.canonicalKey === track.canonicalKey);
                  return (
                    <Pressable
                      key={pl.id}
                      accessibilityRole="button"
                      onPress={() => handleAddToPlaylist(pl.id, pl.name)}
                      style={[
                        styles.queueRow,
                        { borderBottomColor: colors.separator },
                      ]}
                    >
                      <View style={styles.queueRowMain}>
                        <Ionicons
                          name={alreadyIn ? 'checkmark-circle' : 'albums-outline'}
                          size={20}
                          color={alreadyIn ? colors.accentText : colors.label2}
                        />
                        <View style={styles.queueRowText}>
                          <Text
                            allowFontScaling
                            numberOfLines={1}
                            style={[
                              styles.queueRowTitle,
                              { color: alreadyIn ? colors.accentText : colors.label },
                            ]}
                          >
                            {pl.name}
                          </Text>
                          <Text
                            allowFontScaling
                            numberOfLines={1}
                            style={[styles.queueRowMeta, { color: colors.label2 }]}
                          >
                            {pl.tracks.length} 首{alreadyIn ? ' · 已添加' : ''}
                          </Text>
                        </View>
                      </View>
                    </Pressable>
                  );
                })
              )}
            </ScrollView>
          </GlassSurface>
        </View>
      ) : null}
    </>
  );

  if (embeddedAura) {
    return (
      <View style={styles.root}>
        {safeBody}
        {overlays}
      </View>
    );
  }

  if (useNativeMobileClassicPull) {
    return (
      <View nativeID="mixwave-classic-root" collapsable={false} style={styles.root}>
        <View
          nativeID="mixwave-classic-scrim"
          collapsable={false}
          pointerEvents="none"
          style={
            Platform.OS === 'ios'
              ? StyleSheet.absoluteFillObject
              : [StyleSheet.absoluteFillObject, styles.auraScrim]
          }
        />
        <View
          nativeID="mixwave-classic-sheet"
          collapsable={false}
          style={styles.root}
        >
          <View
            nativeID="mixwave-classic-clip"
            collapsable={false}
            style={[styles.dismissClip, { backgroundColor: colors.bgGrouped }]}
          >
            {effectiveCoverUrl ? (
              <Animated.Image
                source={{ uri: effectiveCoverUrl }}
                onLoad={handleBgCoverLoad}
                style={[StyleSheet.absoluteFillObject, { opacity: bgCoverOpacity }]}
                blurRadius={45}
              />
            ) : null}
            <BlurView
              intensity={80}
              tint={isDark ? 'dark' : 'light'}
              style={StyleSheet.absoluteFill}
            />
            <View
              style={[
                StyleSheet.absoluteFillObject,
                {
                  backgroundColor: colors.bgGrouped,
                  opacity: Platform.OS === 'android' ? 0.74 : isDark ? 0.58 : 0.72,
                },
              ]}
            />
            {safeBody}
            {overlays}
          </View>
        </View>
      </View>
    );
  }

  if (dismissedHidden) {
    return <View pointerEvents="none" style={styles.root} />;
  }

  return (
    <View style={styles.root}>
      {!isDesktop && Platform.OS === 'android' ? (
        <Animated.View pointerEvents="none" style={classicScrimStyle} />
      ) : null}
      <Animated.View style={classicSheetStyle}>
        <Animated.View
          style={[
            styles.dismissClip,
            { backgroundColor: colors.bgGrouped },
            !isDesktop && PULL_DISMISS_TOP_RADIUS > 0
              ? Platform.OS === 'ios'
                ? {
                    borderTopLeftRadius: dismissTopRadius,
                    borderTopRightRadius: dismissTopRadius,
                    borderCurve: 'continuous' as const,
                  }
                : showPullTopRadius
                  ? {
                      borderTopLeftRadius: PULL_DISMISS_TOP_RADIUS,
                      borderTopRightRadius: PULL_DISMISS_TOP_RADIUS,
                    }
                  : null
              : null,
          ]}
        >
          {effectiveCoverUrl ? (
            <Animated.Image
              source={{ uri: effectiveCoverUrl }}
              onLoad={handleBgCoverLoad}
              style={[StyleSheet.absoluteFillObject, { opacity: bgCoverOpacity }]}
              blurRadius={45}
            />
          ) : null}
          <BlurView
            intensity={80}
            tint={isDark ? 'dark' : 'light'}
            style={StyleSheet.absoluteFill}
          />
          <View
            style={[
              StyleSheet.absoluteFillObject,
              {
                backgroundColor: colors.bgGrouped,
                opacity: Platform.OS === 'android' ? 0.74 : isDark ? 0.58 : 0.72,
              },
            ]}
          />
          {safeBody}
          {overlays}
        </Animated.View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  auraScrim: {
    backgroundColor: '#000000',
  },
  dismissClip: {
    flex: 1,
    overflow: 'hidden',
  },
  safe: {
    flex: 1,
  },
  emptyWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
  },
  emptyText: {
    ...typeScale.body,
  },
  circleButton: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.sm,
    height: 56,
    zIndex: 10,
  },
  headerDesktop: {
    paddingHorizontal: spacing.xl,
  },
  desktopStage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xxxl,
    paddingBottom: spacing.xxl,
    minHeight: 0,
  },
  desktopSplit: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    width: '100%',
    maxWidth: 1180,
    gap: 48,
    minHeight: 0,
  },
  desktopLeftCol: {
    flex: 0.95,
    maxWidth: 440,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
  },
  desktopRightCol: {
    flex: 1.15,
    height: '100%',
    maxHeight: 680,
    minWidth: 0,
  },
  titleDesktop: {
    fontSize: 26,
    lineHeight: 32,
  },
  lyricsCardDesktop: {
    flex: 1,
    padding: spacing.xxl,
  },
  lyricsPlaceholderDesktop: {
    flex: 1,
    height: undefined,
  },
  lyricsScrollDesktop: {
    flex: 1,
    height: undefined,
  },
  lyricsContentDesktop: {
    paddingVertical: 140,
  },
  lyricLineDesktop: {
    minHeight: 56,
    paddingVertical: 6,
  },
  lyricActiveDesktop: {
    fontSize: 24,
    lineHeight: 32,
    fontWeight: '700',
  },
  lyricInactiveDesktop: {
    fontSize: 18,
    lineHeight: 26,
    fontWeight: '500',
  },
  queueRootDesktop: {
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.xxl,
  },
  queueSheetDesktop: {
    width: '100%',
    maxWidth: 480,
    maxHeight: '76%',
    borderBottomLeftRadius: radii.lg,
    borderBottomRightRadius: radii.lg,
  },
  headerButton: {
    width: touchTarget.minWidth,
    height: touchTarget.minHeight,
    borderRadius: touchTarget.minWidth / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerButtonPressed: {
    opacity: 0.72,
    transform: [{ scale: 0.94 }],
  },
  headerCenter: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  headerTitle: {
    ...typeScale.subhead,
    fontWeight: '600',
    letterSpacing: 0.3,
    textAlign: 'center',
  },
  headerSub: {
    ...typeScale.caption2,
    textAlign: 'center',
  },
  content: {
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.xxxl,
    alignItems: 'center',
    gap: spacing.md,
  },
  coverWrap: {
    marginTop: spacing.sm,
    borderRadius: radii.lg,
    shadowOpacity: 0.28,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 12 },
    elevation: 10,
  },
  cover: {
    borderRadius: radii.lg,
  },
  coverFallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  metaBlock: {
    alignItems: 'center',
    width: '100%',
    marginTop: spacing.sm,
  },
  metaAnchor: {
    alignSelf: 'center',
    alignItems: 'center',
    maxWidth: '100%',
    gap: 4,
  },
  metaLineAnchor: {
    alignSelf: 'center',
    maxWidth: '100%',
  },
  title: {
    ...typeScale.title2,
    textAlign: 'center',
  },
  artist: {
    ...typeScale.subhead,
    textAlign: 'center',
  },
  sourceCapsule: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    minHeight: 40,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  sourceHint: {
    ...typeScale.caption1,
  },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radii.sm,
  },
  noticeText: {
    ...typeScale.caption1,
    fontWeight: '600',
  },
  errorText: {
    ...typeScale.caption1,
    textAlign: 'center',
  },
  progressBlock: {
    width: '100%',
    gap: 4,
  },
  progressHitArea: {
    height: 36,
    justifyContent: 'center',
  },
  progressTrack: {
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
  },
  progressFill: {
    height: 4,
    borderRadius: 2,
  },
  progressThumb: {
    position: 'absolute',
    borderWidth: 2,
    shadowOpacity: 0.28,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  timeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  timeText: {
    ...typeScale.caption1,
    fontVariant: ['tabular-nums'],
  },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    width: '100%',
  },
  controlButton: {
    width: 52,
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playButton: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  repeatBadge: {
    position: 'absolute',
    right: 8,
    bottom: 8,
    width: 14,
    height: 14,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  repeatBadgeText: {
    fontSize: 9,
    lineHeight: 11,
    fontWeight: '700',
  },
  actionRow: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    width: '100%',
    marginTop: spacing.xs,
  },
  actionButton: {
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 64,
    minHeight: 56,
    gap: 3,
  },
  actionLabel: {
    ...typeScale.caption2,
    fontWeight: '500',
  },
  lyricsSectionWrap: {
    width: '100%',
  },
  lyricsCard: {
    width: '100%',
    padding: spacing.lg,
    gap: spacing.sm,
  },
  lyricsTitle: {
    ...typeScale.caption1,
    fontWeight: '600',
  },
  lyricsPlaceholder: {
    width: '100%',
    height: 200,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lyricsEmpty: {
    ...typeScale.footnote,
  },
  lyricsScroll: {
    width: '100%',
    height: 200,
  },
  lyricsContent: {
    paddingVertical: 88,
  },
  lyricLine: {
    minHeight: 44,
    justifyContent: 'center',
  },
  lyricActive: {
    ...typeScale.title3,
    fontWeight: '600',
  },
  lyricInactive: {
    ...typeScale.subhead,
  },
  overlayRoot: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 100,
    elevation: 20,
    justifyContent: 'flex-end',
  },
  queueBackdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  queueSheet: {
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
    paddingBottom: spacing.xxl,
  },
  queueHandle: {
    alignSelf: 'center',
    width: 36,
    height: 5,
    borderRadius: 3,
    marginTop: spacing.sm,
  },
  queueHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: spacing.lg,
    paddingRight: spacing.sm,
  },
  queueTitle: {
    ...typeScale.title3,
  },
  queueList: {
    flex: 1,
    paddingHorizontal: spacing.lg,
  },
  playlistScroll: {
    paddingHorizontal: spacing.lg,
  },
  queueListContent: {
    paddingBottom: spacing.lg,
  },
  queueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    height: QUEUE_ROW_HEIGHT,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  queueRowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 56,
  },
  queueRowText: {
    flex: 1,
    gap: 2,
  },
  queueRowTitle: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  queueRowMeta: {
    ...typeScale.caption1,
  },
  playlistCreateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.sm,
  },
  playlistInput: {
    flex: 1,
    minHeight: 40,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.md,
    ...typeScale.subhead,
  },
  playlistCreateBtn: {
    minHeight: 40,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playlistCreateBtnText: {
    ...typeScale.footnote,
    fontWeight: '600',
  },
  playlistFeedbackText: {
    ...typeScale.footnote,
    fontWeight: '600',
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.xs,
  },
  playlistEmptyText: {
    ...typeScale.footnote,
    textAlign: 'center',
    paddingVertical: spacing.xl,
  },
});
