import React, { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useTheme } from '../theme';
import { DESKTOP_PLAYER_BAR_HEIGHT } from '../theme/useResponsive';
import { radii, spacing, typeScale } from '../theme/tokens';
import { usePlayerStore } from '../store/playerStore';
import { useLibraryStore } from '../store/libraryStore';
import { useSyncStore } from '../store/syncStore';
import {
  playNext,
  playPrevious,
  seekTo,
  setRepeatMode,
  togglePlayPause,
  toggleShuffle,
} from '../services/playbackService';
import { formatDuration } from '../utils/format';
import { CoverImage } from './CoverImage';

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
  const setShowQueue = usePlayerStore((s) => s.setShowQueue);

  const favorites = useLibraryStore((s) => s.favorites);
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite);

  const [barWidth, setBarWidth] = useState(1);
  const [draggingMs, setDraggingMs] = useState<number | null>(null);
  const barWidthRef = useRef(1);
  const durationRef = useRef(0);
  const dragStartMsRef = useRef(0);
  const dragCurrentMsRef = useRef(0);

  durationRef.current = durationMs;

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

  const openQueue = () => {
    if (!track) return;
    setShowQueue(true);
    router.push('/player');
  };

  const barBg = isDark ? 'rgba(28, 28, 30, 0.96)' : 'rgba(255, 255, 255, 0.96)';

  return (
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

      {/* Right: Lyrics / Fullscreen / Queue */}
      <View style={styles.rightZone}>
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
          onPress={openQueue}
          disabled={!track}
          style={[
            styles.iconBtn,
            !track && styles.disabledBtn,
            Platform.OS === 'web' ? ({ cursor: track ? 'pointer' : 'default' } as never) : null,
          ]}
        >
          <Ionicons name="list-outline" size={21} color={colors.label} />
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
    maxWidth: 260,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: spacing.sm,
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
});
