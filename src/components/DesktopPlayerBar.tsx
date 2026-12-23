import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ListRenderItemInfo,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import type { UnifiedTrack } from '../core/models';
import { useTheme } from '../theme';
import { DESKTOP_PLAYER_BAR_HEIGHT } from '../theme/useResponsive';
import { radii, spacing, typeScale } from '../theme/tokens';
import { usePlayerStore } from '../store/playerStore';
import { useLibraryStore } from '../store/libraryStore';
import { useSettingsStore } from '../store/settingsStore';
import { useSyncStore } from '../store/syncStore';
import {
  adjustVolume,
  getPlayerEngine,
  playNext,
  playPrevious,
  seekTo,
  setRepeatMode,
  setVolume,
  toggleMute,
  togglePlayPause,
  toggleShuffle,
} from '../services/playbackService';
import { formatDuration } from '../utils/format';
import { CoverImage } from './CoverImage';

const DRAWER_ROW_HEIGHT = 60;

interface DesktopQueueRowProps {
  item: UnifiedTrack;
  index: number;
  active: boolean;
  accentColor: string;
  labelColor: string;
  label2Color: string;
  separatorColor: string;
  onSelect: (index: number) => void;
  onRemove: (index: number) => void;
}

const DesktopQueueRow = React.memo(function DesktopQueueRow({
  item,
  index,
  active,
  accentColor,
  labelColor,
  label2Color,
  separatorColor,
  onSelect,
  onRemove,
}: DesktopQueueRowProps): React.ReactElement {
  return (
    <View style={[styles.queueRow, { borderBottomColor: separatorColor }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`播放 ${item.meta.title}`}
        onPress={() => onSelect(index)}
        style={[
          styles.queueRowMain,
          Platform.OS === 'web' ? ({ cursor: 'pointer' } as never) : null,
        ]}
      >
        <Ionicons
          name={active ? 'volume-high' : 'musical-note-outline'}
          size={17}
          color={active ? accentColor : label2Color}
        />
        <View style={styles.queueRowText}>
          <Text
            numberOfLines={1}
            style={[
              styles.queueRowTitle,
              { color: active ? accentColor : labelColor },
            ]}
          >
            {item.meta.title}
          </Text>
          <Text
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
        onPress={() => onRemove(index)}
        style={[
          styles.queueRemoveBtn,
          Platform.OS === 'web' ? ({ cursor: 'pointer' } as never) : null,
        ]}
      >
        <Ionicons name="trash-outline" size={16} color={label2Color} />
      </Pressable>
    </View>
  );
});

const DesktopQueueDrawer = React.memo(function DesktopQueueDrawer(): React.ReactElement | null {
  const { colors, isDark } = useTheme();
  const showQueue = usePlayerStore((s) => s.showQueue);
  const setShowQueue = usePlayerStore((s) => s.setShowQueue);
  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);

  const handleClose = useCallback(() => {
    setShowQueue(false);
  }, [setShowQueue]);

  useEffect(() => {
    if (!showQueue || Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleClose, showQueue]);

  const handleSelect = useCallback((index: number) => {
    void getPlayerEngine().playIndex(index);
  }, []);

  const handleRemove = useCallback((index: number) => {
    getPlayerEngine().removeFromQueue(index);
  }, []);

  const renderItem = useCallback(
    ({ item, index }: ListRenderItemInfo<UnifiedTrack>) => (
      <DesktopQueueRow
        item={item}
        index={index}
        active={index === currentIndex}
        accentColor={colors.accentText}
        labelColor={colors.label}
        label2Color={colors.label2}
        separatorColor={colors.separator}
        onSelect={handleSelect}
        onRemove={handleRemove}
      />
    ),
    [
      colors.accentText,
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
      length: DRAWER_ROW_HEIGHT,
      offset: DRAWER_ROW_HEIGHT * index,
      index,
    }),
    [],
  );

  if (!showQueue) return null;

  const initialScrollIndex =
    queue.length > 0 && currentIndex >= 0 && currentIndex < queue.length
      ? Math.max(0, currentIndex - 2)
      : undefined;

  const panelBg = isDark ? 'rgba(28, 28, 30, 0.96)' : 'rgba(255, 255, 255, 0.97)';

  return (
    <View style={styles.drawerOverlay}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="关闭播放队列"
        style={[styles.drawerBackdrop, { backgroundColor: colors.scrim }]}
        onPress={handleClose}
      />
      <View
        style={[
          styles.drawerPanel,
          {
            backgroundColor: panelBg,
            borderLeftColor: colors.separator,
            shadowColor: colors.shadow,
          },
        ]}
      >
        <View style={[styles.drawerHeader, { borderBottomColor: colors.separator }]}>
          <Text style={[styles.drawerTitle, { color: colors.label }]}>
            播放队列 · {queue.length}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭播放队列"
            hitSlop={10}
            onPress={handleClose}
            style={[
              styles.drawerCloseBtn,
              Platform.OS === 'web' ? ({ cursor: 'pointer' } as never) : null,
            ]}
          >
            <Ionicons name="close" size={20} color={colors.label2} />
          </Pressable>
        </View>
        {queue.length === 0 ? (
          <View style={styles.drawerEmpty}>
            <Ionicons name="musical-notes-outline" size={32} color={colors.label3} />
            <Text style={[styles.drawerEmptyText, { color: colors.label2 }]}>
              当前队列为空
            </Text>
          </View>
        ) : (
          <FlatList
            data={queue}
            renderItem={renderItem}
            keyExtractor={keyExtractor}
            getItemLayout={getItemLayout}
            initialScrollIndex={initialScrollIndex}
            initialNumToRender={18}
            maxToRenderPerBatch={18}
            windowSize={7}
            style={styles.drawerList}
            contentContainerStyle={styles.drawerListContent}
            showsVerticalScrollIndicator
          />
        )}
      </View>
    </View>
  );
});

/**
 * Full-width macOS / Apple Music style persistent bottom playback bar for
 * desktop layouts.
 */
export function DesktopPlayerBar(): React.ReactElement {
  const router = useRouter();
  const { colors, isDark } = useTheme();

  const track = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isLoading = usePlayerStore((s) => s.isLoading);
  const positionMs = usePlayerStore((s) => s.positionMs);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const repeatMode = usePlayerStore((s) => s.repeatMode);
  const shuffle = usePlayerStore((s) => s.shuffle);
  const volume = usePlayerStore((s) => s.volume);
  const muted = usePlayerStore((s) => s.muted);
  const showQueue = usePlayerStore((s) => s.showQueue);
  const setShowQueue = usePlayerStore((s) => s.setShowQueue);
  const savedVolume = useSettingsStore((s) => s.volume);

  const favorites = useLibraryStore((s) => s.favorites);
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite);

  const [barWidth, setBarWidth] = useState(1);
  const [draggingMs, setDraggingMs] = useState<number | null>(null);
  const barWidthRef = useRef(1);
  const durationRef = useRef(0);
  const dragStartMsRef = useRef(0);
  const dragCurrentMsRef = useRef(0);

  const [volWidth, setVolWidth] = useState(84);
  const [draggingVol, setDraggingVol] = useState<number | null>(null);
  const volWidthRef = useRef(84);
  const volStartRef = useRef(1);
  const volumeZoneRef = useRef<View | null>(null);
  const syncedInitialVolRef = useRef(false);

  durationRef.current = durationMs;

  useEffect(() => {
    if (syncedInitialVolRef.current) return;
    syncedInitialVolRef.current = true;
    if (typeof savedVolume === 'number' && Number.isFinite(savedVolume) && savedVolume !== volume) {
      setVolume(savedVolume);
    }
  }, [savedVolume, volume]);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const node = volumeZoneRef.current as unknown as HTMLElement | null;
    if (!node || typeof node.addEventListener !== 'function') return;
    const handleWheel = (event: WheelEvent) => {
      if (!event.deltaY) return;
      event.preventDefault();
      event.stopPropagation();
      const step = event.deltaY < 0 ? 0.05 : -0.05;
      adjustVolume(step);
    };
    node.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      node.removeEventListener('wheel', handleWheel);
    };
  }, []);

  const volumePanResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (evt) => {
          const widthPx = Math.max(1, volWidthRef.current);
          const ratio = Math.max(0, Math.min(1, evt.nativeEvent.locationX / widthPx));
          const rounded = Math.round(ratio * 100) / 100;
          volStartRef.current = rounded;
          setDraggingVol(rounded);
          setVolume(rounded);
        },
        onPanResponderMove: (_evt, gestureState) => {
          const widthPx = Math.max(1, volWidthRef.current);
          const ratio = Math.max(0, Math.min(1, volStartRef.current + gestureState.dx / widthPx));
          const rounded = Math.round(ratio * 100) / 100;
          setDraggingVol(rounded);
          setVolume(rounded);
        },
        onPanResponderRelease: () => setDraggingVol(null),
        onPanResponderTerminate: () => setDraggingVol(null),
      }),
    [],
  );

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => durationRef.current > 0,
        onMoveShouldSetPanResponder: () => durationRef.current > 0,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (evt) => {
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
          if (durationRef.current > 0) {
            seekTo(dragCurrentMsRef.current);
          }
          setDraggingMs(null);
        },
        onPanResponderTerminate: () => setDraggingMs(null),
      }),
    [],
  );

  const displayedPos = draggingMs ?? positionMs;
  const progress =
    durationMs > 0 ? Math.max(0, Math.min(1, displayedPos / durationMs)) : 0;
  const thumbSize = draggingMs !== null ? 14 : 11;
  const thumbLeft = Math.max(
    0,
    Math.min(barWidth - thumbSize, progress * barWidth - thumbSize / 2),
  );

  const isFavorite = track
    ? favorites.some((item) => item.canonicalKey === track.canonicalKey)
    : false;

  const cycleRepeat = () => {
    const next = repeatMode === 'off' ? 'all' : repeatMode === 'all' ? 'one' : 'off';
    setRepeatMode(next);
  };

  const openFullPlayer = () => {
    if (!track) return;
    setShowQueue(false);
    router.push('/player');
  };

  const toggleQueueDrawer = () => {
    if (!track) return;
    setShowQueue(!showQueue);
  };

  const displayedVolume = draggingVol ?? (muted ? 0 : volume);
  const volumePercent = Math.round(displayedVolume * 100);
  const volThumbSize = draggingVol !== null ? 13 : 10;
  const volThumbLeft = Math.max(
    0,
    Math.min(volWidth - volThumbSize, displayedVolume * volWidth - volThumbSize / 2),
  );
  const volumeIconName: keyof typeof Ionicons.glyphMap =
    displayedVolume <= 0
      ? 'volume-mute-outline'
      : displayedVolume <= 0.35
        ? 'volume-low-outline'
        : displayedVolume <= 0.7
          ? 'volume-medium-outline'
          : 'volume-high-outline';

  const barBg = isDark ? 'rgba(28, 28, 30, 0.96)' : 'rgba(255, 255, 255, 0.96)';

  return (
    <>
      <DesktopQueueDrawer />
      <View
        style={[
          styles.bar,
          {
            height: DESKTOP_PLAYER_BAR_HEIGHT,
            backgroundColor: barBg,
            borderTopColor: colors.separator,
          },
        ]}
      >
      {/* Left: Track Info */}
      <View style={styles.leftZone}>
        {track ? (
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="打开全屏播放页"
              onPress={openFullPlayer}
              style={[
                styles.trackPressable,
                Platform.OS === 'web' ? ({ cursor: 'pointer' } as never) : null,
              ]}
            >
              <CoverImage
                uri={track.meta.coverUrl}
                style={styles.cover}
                fallbackIcon="musical-notes"
                fallbackIconSize={22}
                fallbackIconColor={colors.label2}
              />
              <View style={styles.metaText}>
                <Text numberOfLines={1} style={[styles.title, { color: colors.label }]}>
                  {track.meta.title}
                </Text>
                <Text numberOfLines={1} style={[styles.artist, { color: colors.label2 }]}>
                  {track.meta.artists.join(' / ')}
                </Text>
              </View>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={isFavorite ? '取消喜欢' : '喜欢'}
              onPress={() => {
                toggleFavorite(track);
                useSyncStore.getState().markDirty(track.canonicalKey);
              }}
              style={[
                styles.iconBtn,
                Platform.OS === 'web' ? ({ cursor: 'pointer' } as never) : null,
              ]}
            >
              <Ionicons
                name={isFavorite ? 'heart' : 'heart-outline'}
                size={20}
                color={isFavorite ? colors.accentFill : colors.label2}
              />
            </Pressable>
          </>
        ) : (
          <View style={styles.idleWrap}>
            <View
              style={[
                styles.cover,
                styles.coverFallback,
                { backgroundColor: colors.fillSecondary },
              ]}
            >
              <Ionicons name="musical-notes-outline" size={20} color={colors.label3} />
            </View>
            <View style={styles.metaText}>
              <Text style={[styles.title, { color: colors.label2 }]}>未在播放</Text>
              <Text style={[styles.artist, { color: colors.label3 }]}>
                选择一首歌曲开始聆听
              </Text>
            </View>
          </View>
        )}
      </View>

      {/* Center: Playback Controls + Seek Slider */}
      <View style={styles.centerZone}>
        <View style={styles.controlsRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="随机播放"
            onPress={toggleShuffle}
            style={[
              styles.iconBtn,
              Platform.OS === 'web' ? ({ cursor: 'pointer' } as never) : null,
            ]}
          >
            <Ionicons
              name="shuffle"
              size={18}
              color={shuffle ? colors.accentText : colors.label2}
            />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="上一首"
            onPress={playPrevious}
            disabled={!track}
            style={[
              styles.iconBtn,
              !track && styles.disabledBtn,
              Platform.OS === 'web' ? ({ cursor: track ? 'pointer' : 'default' } as never) : null,
            ]}
          >
            <Ionicons name="play-skip-back" size={20} color={colors.label} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isPlaying ? '暂停' : '播放'}
            onPress={togglePlayPause}
            disabled={!track}
            style={[
              styles.playCircle,
              { backgroundColor: track ? colors.accentFill : colors.fillSecondary },
              Platform.OS === 'web' ? ({ cursor: track ? 'pointer' : 'default' } as never) : null,
            ]}
          >
            {isLoading ? (
              <ActivityIndicator size="small" color={colors.onAccent} />
            ) : (
              <Ionicons
                name={isPlaying ? 'pause' : 'play'}
                size={20}
                color={track ? colors.onAccent : colors.label3}
              />
            )}
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="下一首"
            onPress={playNext}
            disabled={!track}
            style={[
              styles.iconBtn,
              !track && styles.disabledBtn,
              Platform.OS === 'web' ? ({ cursor: track ? 'pointer' : 'default' } as never) : null,
            ]}
          >
            <Ionicons name="play-skip-forward" size={20} color={colors.label} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="循环模式"
            onPress={cycleRepeat}
            style={[
              styles.iconBtn,
              Platform.OS === 'web' ? ({ cursor: 'pointer' } as never) : null,
            ]}
          >
            <Ionicons
              name={repeatMode === 'one' ? 'repeat' : 'repeat-outline'}
              size={18}
              color={repeatMode === 'off' ? colors.label2 : colors.accentText}
            />
            {repeatMode === 'one' ? (
              <Text style={[styles.repeatOne, { color: colors.accentText }]}>1</Text>
            ) : null}
          </Pressable>
        </View>

        <View style={styles.progressRow}>
          <Text style={[styles.timeText, { color: colors.label3 }]}>
            {formatDuration(displayedPos)}
          </Text>
          <View
            accessibilityRole="adjustable"
            accessibilityLabel="播放进度条"
            onLayout={(e) => {
              const w = Math.max(1, e.nativeEvent.layout.width);
              barWidthRef.current = w;
              setBarWidth(w);
            }}
            style={[
              styles.sliderHit,
              Platform.OS === 'web' ? ({ cursor: track ? 'pointer' : 'default' } as never) : null,
            ]}
            {...panResponder.panHandlers}
          >
            <View style={[styles.sliderTrack, { backgroundColor: colors.separator }]}>
              <View
                style={[
                  styles.sliderFill,
                  {
                    backgroundColor: colors.accentFill,
                    width: `${Math.round(progress * 1000) / 10}%` as `${number}%`,
                  },
                ]}
              />
            </View>
            {track ? (
              <View
                pointerEvents="none"
                style={[
                  styles.sliderThumb,
                  {
                    width: thumbSize,
                    height: thumbSize,
                    borderRadius: thumbSize / 2,
                    left: thumbLeft,
                    backgroundColor: colors.accentFill,
                    borderColor: '#FFFFFF',
                  },
                ]}
              />
            ) : null}
          </View>
          <Text style={[styles.timeText, styles.timeRight, { color: colors.label3 }]}>
            {formatDuration(durationMs)}
          </Text>
        </View>
      </View>

      {/* Right: Volume + Lyrics / Queue / Fullscreen */}
      <View style={styles.rightZone}>
        <View
          ref={volumeZoneRef}
          style={styles.volumeZone}
          accessibilityLabel={`音量 ${volumePercent}%`}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={displayedVolume <= 0 ? '取消静音' : '静音'}
            onPress={toggleMute}
            style={[
              styles.iconBtn,
              Platform.OS === 'web' ? ({ cursor: 'pointer' } as never) : null,
            ]}
          >
            <Ionicons
              name={volumeIconName}
              size={20}
              color={displayedVolume <= 0 ? colors.label3 : colors.label}
            />
          </Pressable>
          <View
            accessibilityRole="adjustable"
            accessibilityLabel="音量滑块"
            onLayout={(e) => {
              const w = Math.max(1, e.nativeEvent.layout.width);
              volWidthRef.current = w;
              setVolWidth(w);
            }}
            style={[
              styles.volumeSliderHit,
              Platform.OS === 'web' ? ({ cursor: 'pointer' } as never) : null,
            ]}
            {...volumePanResponder.panHandlers}
          >
            <View style={[styles.sliderTrack, { backgroundColor: colors.separator }]}>
              <View
                style={[
                  styles.sliderFill,
                  {
                    backgroundColor: colors.accentFill,
                    width: `${volumePercent}%` as `${number}%`,
                  },
                ]}
              />
            </View>
            <View
              pointerEvents="none"
              style={[
                styles.sliderThumb,
                {
                  width: volThumbSize,
                  height: volThumbSize,
                  borderRadius: volThumbSize / 2,
                  left: volThumbLeft,
                  backgroundColor: colors.accentFill,
                  borderColor: '#FFFFFF',
                },
              ]}
            />
          </View>
          <Text style={[styles.volumeText, { color: colors.label3 }]}>
            {volumePercent}%
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="歌词与全屏播放"
          onPress={openFullPlayer}
          disabled={!track}
          style={[
            styles.rightPill,
            { backgroundColor: colors.fillSecondary },
            !track && styles.disabledBtn,
            Platform.OS === 'web' ? ({ cursor: track ? 'pointer' : 'default' } as never) : null,
          ]}
        >
          <Ionicons name="chatbubble-ellipses-outline" size={16} color={colors.label} />
          <Text style={[styles.rightPillText, { color: colors.label }]}>歌词</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="播放队列"
          onPress={toggleQueueDrawer}
          disabled={!track}
          style={[
            styles.iconBtn,
            showQueue && { backgroundColor: colors.fillSecondary },
            !track && styles.disabledBtn,
            Platform.OS === 'web' ? ({ cursor: track ? 'pointer' : 'default' } as never) : null,
          ]}
        >
          <Ionicons
            name="list-outline"
            size={21}
            color={showQueue ? colors.accentText : colors.label}
          />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="展开播放页"
          onPress={openFullPlayer}
          disabled={!track}
          style={[
            styles.iconBtn,
            !track && styles.disabledBtn,
            Platform.OS === 'web' ? ({ cursor: track ? 'pointer' : 'default' } as never) : null,
          ]}
        >
          <Ionicons name="expand-outline" size={19} color={colors.label} />
        </Pressable>
      </View>
    </View>
    </>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.xl,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: spacing.lg,
  },
  leftZone: {
    flex: 1,
    maxWidth: 340,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  trackPressable: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minWidth: 0,
  },
  idleWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  cover: {
    width: 52,
    height: 52,
    borderRadius: radii.sm,
  },
  coverFallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  metaText: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  title: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  artist: {
    ...typeScale.caption1,
  },
  centerZone: {
    flex: 1.4,
    maxWidth: 560,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  controlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
  },
  playCircle: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disabledBtn: {
    opacity: 0.4,
  },
  repeatOne: {
    position: 'absolute',
    bottom: 4,
    right: 6,
    fontSize: 9,
    fontWeight: '700',
  },
  progressRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  timeText: {
    width: 38,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  timeRight: {
    textAlign: 'right',
  },
  sliderHit: {
    flex: 1,
    height: 18,
    justifyContent: 'center',
  },
  sliderTrack: {
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
  },
  sliderFill: {
    height: 4,
    borderRadius: 2,
  },
  sliderThumb: {
    position: 'absolute',
    borderWidth: 2,
  },
  rightZone: {
    flex: 1,
    maxWidth: 400,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: spacing.sm,
  },
  volumeZone: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 6,
    height: DESKTOP_PLAYER_BAR_HEIGHT - 12,
    borderRadius: radii.sm,
  },
  volumeSliderHit: {
    width: 84,
    height: 22,
    justifyContent: 'center',
  },
  volumeText: {
    width: 34,
    fontSize: 11,
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },
  rightPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  rightPillText: {
    fontSize: 12,
    fontWeight: '600',
  },
  drawerOverlay: {
    position: 'fixed' as never,
    top: 0,
    left: 0,
    right: 0,
    bottom: DESKTOP_PLAYER_BAR_HEIGHT,
    zIndex: 90,
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  drawerBackdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  drawerPanel: {
    width: 380,
    maxWidth: '92%',
    height: '100%',
    borderLeftWidth: StyleSheet.hairlineWidth,
    shadowOpacity: 0.22,
    shadowRadius: 24,
    shadowOffset: { width: -6, height: 0 },
    elevation: 16,
  },
  drawerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    height: 56,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  drawerTitle: {
    ...typeScale.headline,
  },
  drawerCloseBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  drawerEmpty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  drawerEmptyText: {
    ...typeScale.subhead,
  },
  drawerList: {
    flex: 1,
  },
  drawerListContent: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.lg,
  },
  queueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    height: DRAWER_ROW_HEIGHT,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  queueRowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    height: '100%',
    minWidth: 0,
  },
  queueRowText: {
    flex: 1,
    gap: 2,
    minWidth: 0,
  },
  queueRowTitle: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  queueRowMeta: {
    ...typeScale.caption1,
  },
  queueRemoveBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
