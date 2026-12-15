import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { UnifiedTrack } from '../core/models';
import { useTheme } from '../theme';
import { radii, spacing, typeScale } from '../theme/tokens';
import { CoverImage } from './CoverImage';

const DEFAULT_ROW_HEIGHT = 64;
const USE_NATIVE_DRIVER = Platform.OS !== 'web';

export interface DraggableTrackListProps {
  tracks: UnifiedTrack[];
  onReorder: (fromIndex: number, toIndex: number) => void;
  onDragStateChange?: (dragging: boolean) => void;
}

interface DraggableRowProps {
  track: UnifiedTrack;
  index: number;
  isActive: boolean;
  translateY: Animated.Value;
  onRowLayout: (index: number, height: number) => void;
  onDragStart: (index: number) => void;
  onDragMove: (dy: number) => void;
  onDragEnd: () => void;
  onPinToTop: (index: number) => void;
}

const DraggableRow = React.memo(function DraggableRow({
  track,
  index,
  isActive,
  translateY,
  onRowLayout,
  onDragStart,
  onDragMove,
  onDragEnd,
  onPinToTop,
}: DraggableRowProps): React.ReactElement {
  const { colors } = useTheme();
  const callbacksRef = useRef({ onDragStart, onDragMove, onDragEnd, index });
  callbacksRef.current = { onDragStart, onDragMove, onDragEnd, index };

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onStartShouldSetPanResponderCapture: () => true,
        onMoveShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponderCapture: () => true,
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
        onPanResponderGrant: () => {
          callbacksRef.current.onDragStart(callbacksRef.current.index);
        },
        onPanResponderMove: (_evt, gestureState) => {
          callbacksRef.current.onDragMove(gestureState.dy);
        },
        onPanResponderRelease: () => {
          callbacksRef.current.onDragEnd();
        },
        onPanResponderTerminate: () => {
          callbacksRef.current.onDragEnd();
        },
      }),
    [],
  );

  const secondary = [track.meta.artists.join(' / '), track.meta.album]
    .filter(Boolean)
    .join(' · ');

  return (
    <Animated.View
      onLayout={(e) => onRowLayout(index, e.nativeEvent.layout.height)}
      style={[
        styles.row,
        {
          borderBottomColor: colors.separator,
          backgroundColor: isActive ? colors.bgElevated : colors.bgCell,
          transform: [{ translateY }],
        },
        isActive
          ? [
              styles.rowActive,
              {
                shadowColor: colors.shadow,
                borderColor: colors.accentFill,
              },
            ]
          : null,
      ]}
    >
      <View style={styles.indexBadge}>
        <Text allowFontScaling style={[styles.indexText, { color: colors.label3 }]}>
          {index + 1}
        </Text>
      </View>

      <CoverImage
        uri={track.meta.coverUrl}
        style={styles.cover}
        fallbackIcon="musical-note"
        fallbackIconSize={18}
        fallbackIconColor={colors.label2}
      />

      <View style={styles.info}>
        <Text
          allowFontScaling
          numberOfLines={1}
          style={[styles.title, { color: isActive ? colors.accentText : colors.label }]}
        >
          {track.meta.title}
        </Text>
        <Text allowFontScaling numberOfLines={1} style={[styles.subtitle, { color: colors.label2 }]}>
          {secondary || '未知歌手'}
        </Text>
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`置顶 ${track.meta.title}`}
        disabled={index === 0}
        hitSlop={6}
        onPress={() => onPinToTop(index)}
        style={[
          styles.pinBtn,
          index === 0 && styles.pinBtnDisabled,
          Platform.OS === 'web'
            ? ({ cursor: index === 0 ? 'default' : 'pointer' } as never)
            : null,
        ]}
      >
        <Ionicons
          name="arrow-up-circle-outline"
          size={20}
          color={index === 0 ? colors.label3 : colors.accentText}
        />
      </Pressable>

      <View
        {...panResponder.panHandlers}
        onTouchStart={() => {
          // Synchronously lock parent ScrollView before Android native scroll interception.
          callbacksRef.current.onDragStart(callbacksRef.current.index);
        }}
        accessibilityRole="adjustable"
        accessibilityLabel={`拖动调整 ${track.meta.title} 的顺序`}
        style={[
          styles.dragHandle,
          Platform.OS === 'web'
            ? ({ cursor: isActive ? 'grabbing' : 'grab', userSelect: 'none' } as never)
            : null,
        ]}
      >
        <Ionicons
          name="reorder-three-outline"
          size={24}
          color={isActive ? colors.accentText : colors.label2}
        />
      </View>
    </Animated.View>
  );
});

/**
 * Smooth cross-platform drag-to-reorder track list:
 * - Zero React re-renders while dragging.
 * - Neighboring rows smoothly slide out of the way via per-row Animated.Values
 *   using native driver on iOS/Android.
 * - Includes one-tap pin-to-top action on every row.
 */
export function DraggableTrackList({
  tracks,
  onReorder,
  onDragStateChange,
}: DraggableTrackListProps): React.ReactElement {
  const { colors } = useTheme();
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const dragTranslateY = useRef(new Animated.Value(0)).current;

  // Per-slot shift animations for non-dragged rows.
  const shiftAnimsRef = useRef<Animated.Value[]>([]);
  const shiftTargetsRef = useRef<number[]>([]);
  while (shiftAnimsRef.current.length < tracks.length) {
    shiftAnimsRef.current.push(new Animated.Value(0));
    shiftTargetsRef.current.push(0);
  }

  const rowHeightsRef = useRef<number[]>([]);
  const draggingIndexRef = useRef<number | null>(null);
  const targetIndexRef = useRef<number | null>(null);
  const awaitingReorderCommitRef = useRef(false);
  const tracksLenRef = useRef(tracks.length);
  tracksLenRef.current = tracks.length;
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;
  const onDragStateChangeRef = useRef(onDragStateChange);
  onDragStateChangeRef.current = onDragStateChange;

  // Reset animated offsets synchronously in the exact same commit that renders
  // the newly reordered tracks, preventing any flash back to the original slot.
  useLayoutEffect(() => {
    if (!awaitingReorderCommitRef.current) return;
    awaitingReorderCommitRef.current = false;
    dragTranslateY.stopAnimation();
    dragTranslateY.setValue(0);
    const len = shiftAnimsRef.current.length;
    for (let i = 0; i < len; i += 1) {
      shiftAnimsRef.current[i].stopAnimation();
      shiftAnimsRef.current[i].setValue(0);
      shiftTargetsRef.current[i] = 0;
    }
    setDraggingIndex(null);
  }, [tracks, dragTranslateY]);

  const getAvgRowHeight = useCallback((): number => {
    const valid = rowHeightsRef.current.filter((h) => Number.isFinite(h) && h > 20);
    if (valid.length === 0) return DEFAULT_ROW_HEIGHT;
    return valid.reduce((a, b) => a + b, 0) / valid.length;
  }, []);

  const resetAllShifts = useCallback(() => {
    const len = shiftAnimsRef.current.length;
    for (let i = 0; i < len; i += 1) {
      shiftAnimsRef.current[i].stopAnimation();
      shiftAnimsRef.current[i].setValue(0);
      shiftTargetsRef.current[i] = 0;
    }
  }, []);

  const animateNeighbors = useCallback(
    (startIdx: number, nextTarget: number, rowH: number) => {
      const len = tracksLenRef.current;
      for (let i = 0; i < len; i += 1) {
        if (i === startIdx) continue;
        let desired = 0;
        if (nextTarget > startIdx && i > startIdx && i <= nextTarget) {
          desired = -rowH;
        } else if (nextTarget < startIdx && i >= nextTarget && i < startIdx) {
          desired = rowH;
        }
        if (shiftTargetsRef.current[i] !== desired) {
          shiftTargetsRef.current[i] = desired;
          Animated.timing(shiftAnimsRef.current[i], {
            toValue: desired,
            duration: 140,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: USE_NATIVE_DRIVER,
          }).start();
        }
      }
    },
    [],
  );

  const handleRowLayout = useCallback((idx: number, height: number) => {
    rowHeightsRef.current[idx] = height;
  }, []);

  const handleDragStart = useCallback(
    (idx: number) => {
      if (draggingIndexRef.current === idx) return;
      resetAllShifts();
      draggingIndexRef.current = idx;
      targetIndexRef.current = idx;
      dragTranslateY.setValue(0);
      setDraggingIndex(idx);
      onDragStateChangeRef.current?.(true);
    },
    [dragTranslateY, resetAllShifts],
  );

  const handleDragMove = useCallback(
    (dy: number) => {
      const startIdx = draggingIndexRef.current;
      if (startIdx === null) return;
      dragTranslateY.setValue(dy);
      const rowH = getAvgRowHeight();
      const deltaRows = Math.round(dy / rowH);
      const nextIdx = Math.max(0, Math.min(tracksLenRef.current - 1, startIdx + deltaRows));
      if (nextIdx !== targetIndexRef.current) {
        targetIndexRef.current = nextIdx;
        animateNeighbors(startIdx, nextIdx, rowH);
      }
    },
    [animateNeighbors, dragTranslateY, getAvgRowHeight],
  );

  const handleDragEnd = useCallback(() => {
    const from = draggingIndexRef.current;
    const to = targetIndexRef.current;
    draggingIndexRef.current = null;
    targetIndexRef.current = null;
    onDragStateChangeRef.current?.(false);

    if (from !== null && to !== null && from !== to) {
      const rowH = getAvgRowHeight();
      const targetOffset = (to - from) * rowH;
      dragTranslateY.stopAnimation();
      dragTranslateY.setValue(targetOffset);
      awaitingReorderCommitRef.current = true;
      onReorderRef.current(from, to);
      return;
    }

    // No index change: smoothly settle back to 0.
    Animated.timing(dragTranslateY, {
      toValue: 0,
      duration: 120,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: USE_NATIVE_DRIVER,
    }).start(() => {
      resetAllShifts();
      setDraggingIndex(null);
    });
  }, [dragTranslateY, getAvgRowHeight, resetAllShifts]);

  const handlePinToTop = useCallback((idx: number) => {
    if (idx <= 0) return;
    onReorderRef.current(idx, 0);
  }, []);

  return (
    <View
      style={[
        styles.container,
        { backgroundColor: colors.bgCell, borderColor: colors.separator },
      ]}
    >
      <View style={[styles.hintBar, { borderBottomColor: colors.separator }]}>
        <Ionicons name="hand-left-outline" size={14} color={colors.accentText} />
        <Text allowFontScaling style={[styles.hintText, { color: colors.label2 }]}>
          按住三横杠上下拖动排序，点击箭头可一键置顶
        </Text>
      </View>

      {tracks.map((track, idx) => {
        const isActive = draggingIndex === idx;
        return (
          <DraggableRow
            key={track.canonicalKey}
            track={track}
            index={idx}
            isActive={isActive}
            translateY={isActive ? dragTranslateY : shiftAnimsRef.current[idx]}
            onRowLayout={handleRowLayout}
            onDragStart={handleDragStart}
            onDragMove={handleDragMove}
            onDragEnd={handleDragEnd}
            onPinToTop={handlePinToTop}
          />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'relative',
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'visible',
  },
  hintBar: {
    height: 32,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  hintText: {
    ...typeScale.caption1,
  },
  row: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: spacing.sm,
    paddingRight: spacing.xs,
    paddingVertical: spacing.sm,
    minHeight: DEFAULT_ROW_HEIGHT,
    borderBottomWidth: StyleSheet.hairlineWidth,
    zIndex: 1,
  },
  rowActive: {
    zIndex: 100,
    elevation: 6,
    borderRadius: radii.sm,
    borderWidth: 1,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.16,
    shadowRadius: 8,
  },
  indexBadge: {
    width: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  indexText: {
    ...typeScale.caption1,
    fontVariant: ['tabular-nums'],
  },
  cover: {
    width: 42,
    height: 42,
    borderRadius: radii.sm,
    marginRight: spacing.md,
  },
  info: {
    flex: 1,
    gap: 2,
    paddingRight: spacing.xs,
  },
  title: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  subtitle: {
    ...typeScale.caption1,
  },
  pinBtn: {
    width: 36,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pinBtnDisabled: {
    opacity: 0.3,
  },
  dragHandle: {
    width: 42,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
