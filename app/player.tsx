import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  FlatList,
  Image,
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
import type { LrcLine, UnifiedTrack } from '../src/core/models';
import {
  findCurrentLineIndex,
  parseLrcDocument,
} from '../src/core/lyrics/lrcParser';
import { CoverImage, GlassSurface } from '../src/components';
import { useResponsive, useTheme } from '../src/theme';
import { radii, spacing, typeScale, touchTarget } from '../src/theme/tokens';
import { usePlayerStore } from '../src/store/playerStore';
import { useLibraryStore } from '../src/store/libraryStore';
import { useDownloadStore } from '../src/store/downloadStore';
import { useSyncStore } from '../src/store/syncStore';
import {
  getPlayerEngine,
  playNext,
  playPrevious,
  seekTo,
  setRepeatMode,
  togglePlayPause,
  toggleShuffle,
} from '../src/services/playbackService';
import { getLyricsForTrack } from '../src/services/musicService';
import { getDownloadManager } from '../src/services/downloadService';
import { enrichMissingTrackCovers } from '../src/services/coverEnrichService';
import { formatDuration } from '../src/utils/format';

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
  const { colors } = useTheme();
  const { height: windowHeight } = useWindowDimensions();
  const showQueue = usePlayerStore((s) => s.showQueue);
  const setShowQueue = usePlayerStore((s) => s.setShowQueue);
  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);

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

  if (!showQueue) return null;

  const initialScrollIndex =
    queue.length > 0 && currentIndex >= 0 && currentIndex < queue.length
      ? Math.max(0, currentIndex - 2)
      : undefined;

  const sheetPaddingBottom = isDesktop
    ? spacing.xxl
    : Math.max(spacing.xxl, bottomInset + spacing.md);
  const maxSheetHeight = Math.round(windowHeight * (isDesktop ? 0.76 : 0.72));
  const desiredHeight = Math.min(
    maxSheetHeight,
    Math.max(220, queue.length * QUEUE_ROW_HEIGHT + 104 + sheetPaddingBottom),
  );

  return (
    <View style={[styles.overlayRoot, isDesktop && styles.queueRootDesktop]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="关闭播放队列"
        style={[styles.queueBackdrop, { backgroundColor: colors.scrim }]}
        onPress={handleClose}
      />
      <GlassSurface
        style={[
          styles.queueSheet,
          isDesktop && styles.queueSheetDesktop,
          { height: desiredHeight, paddingBottom: sheetPaddingBottom },
        ]}
        borderRadius={radii.lg}
        intensity={70}
      >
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
          removeClippedSubviews={Platform.OS !== 'web'}
          keyboardShouldPersistTaps="handled"
          style={styles.queueList}
          contentContainerStyle={styles.queueListContent}
          showsVerticalScrollIndicator={false}
        />
      </GlassSurface>
    </View>
  );
});

export default function PlayerScreen(): React.ReactElement {
  const router = useRouter();
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const { isDesktop } = useResponsive();
  const topInset = isDesktop
    ? spacing.sm
    : Math.max(insets.top + (Platform.OS === 'ios' ? 4 : 0), Platform.OS === 'ios' ? 62 : 16);
  const bottomInset = isDesktop ? 0 : insets.bottom;
  const handleClosePlayer = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(tabs)/library');
    }
  };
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
  const setShowQueue = usePlayerStore((s) => s.setShowQueue);

  const favorites = useLibraryStore((s) => s.favorites);
  const playlists = useLibraryStore((s) => s.playlists);
  const recentTracks = useLibraryStore((s) => s.recentTracks);
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite);
  const createPlaylist = useLibraryStore((s) => s.createPlaylist);
  const addTrackToPlaylist = useLibraryStore((s) => s.addTrackToPlaylist);
  const downloadRecords = useDownloadStore((s) => s.records);

  const [lyrics, setLyrics] = useState<LrcLine[]>([]);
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

  durationRef.current = durationMs;

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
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
          const dur = durationRef.current;
          if (dur > 0) {
            seekTo(dragCurrentMsRef.current);
          }
          setDraggingMs(null);
        },
        onPanResponderTerminate: () => {
          setDraggingMs(null);
        },
      }),
    [],
  );

  const trackKey = track?.canonicalKey;
  const trackLrcUrl = track?.meta.lrcUrl;

  useEffect(() => {
    if (!track) {
      setLyrics([]);
      setLyricsLoading(false);
      return;
    }
    let cancelled = false;
    setLyricsLoading(true);
    getLyricsForTrack(track)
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

  const currentLineIndex = findCurrentLineIndex(lyrics, positionMs);

  useEffect(() => {
    if (currentLineIndex < 0) return;
    lyricsRef.current?.scrollTo({
      y: Math.max(0, currentLineIndex * (isDesktop ? 56 : 44)),
      animated: true,
    });
  }, [currentLineIndex, isDesktop]);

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
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (usePlayerStore.getState().showQueue) {
        setShowQueue(false);
        return true;
      }
      if (showPlaylistPicker) {
        setShowPlaylistPicker(false);
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [setShowQueue, showPlaylistPicker]);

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
        style={[
          styles.coverWrap,
          {
            width: coverSize,
            height: coverSize,
            shadowColor: colors.shadow,
          },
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
        <Text
          allowFontScaling
          numberOfLines={1}
          style={[styles.title, isDesktop && styles.titleDesktop, { color: colors.label }]}
        >
          {track.meta.title}
        </Text>
        <Text
          allowFontScaling
          numberOfLines={1}
          style={[styles.artist, { color: colors.label2 }]}
        >
          {track.meta.artists.join(' / ')}
          {track.meta.album ? ` · ${track.meta.album}` : ''}
        </Text>
      </View>

      {error ? (
        <Text allowFontScaling style={[styles.errorText, { color: colors.danger }]}>
          {error}
        </Text>
      ) : null}

      <View style={styles.progressBlock}>
        <View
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
          style={styles.controlButton}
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
      </View>
    </>
  );

  const lyricsSection = (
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
          style={[styles.lyricsScroll, isDesktop && styles.lyricsScrollDesktop]}
          contentContainerStyle={[
            styles.lyricsContent,
            isDesktop && styles.lyricsContentDesktop,
          ]}
          showsVerticalScrollIndicator={false}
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
  );

  return (
    <View style={[styles.root, { backgroundColor: colors.bgGrouped }]}>
      {effectiveCoverUrl ? (
        <Image
          source={{ uri: effectiveCoverUrl }}
          style={StyleSheet.absoluteFillObject}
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
            opacity: Platform.OS === 'android' ? 0.74 : 0.62,
          },
        ]}
      />

      <View style={[styles.safe, { paddingTop: topInset, paddingBottom: bottomInset }]}>
        <View style={[styles.header, isDesktop && styles.headerDesktop]}>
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
            contentContainerStyle={styles.content}
            showsVerticalScrollIndicator={false}
            bounces={false}
          >
            {playerControlsSection}
            {lyricsSection}
          </ScrollView>
        )}
      </View>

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
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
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
    gap: 4,
    width: '100%',
    marginTop: spacing.sm,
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
    height: 160,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lyricsEmpty: {
    ...typeScale.footnote,
  },
  lyricsScroll: {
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
    maxHeight: '72%',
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
