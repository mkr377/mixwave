import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  Animated,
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
const HINT_BAR_HEIGHT = 32;

export interface DraggableTrackListProps {
  tracks: UnifiedTrack[];
  onReorder: (fromIndex: number, toIndex: number) => void;
  onDragStateChange?: (dragging: boolean) => void;
}

interface DraggableRowProps {
  track: UnifiedTrack;
  index: number;
  isActive: boolean;
  dragTranslateY: Animated.Value;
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
  dragTranslateY,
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
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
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
        },
        isActive
          ? [
              styles.rowActive,
              {
                shadowColor: colors.shadow,
                borderColor: colors.accentFill,
                transform: [{ translateY: dragTranslateY }],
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
 * Zero-rerender-during-drag track list for iOS, Android, and Desktop Web.
 * Move events update only Animated.Values (dragged row + floating drop line),
 * eliminating list re-renders while dragging, plus a one-tap pin-to-top button.
 */
export function DraggableTrackList({
  tracks,
  onReorder,
  onDragStateChange,
}: DraggableTrackListProps): React.ReactElement {
  const { colors } = useTheme();
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const dragTranslateY = useRef(new Animated.Value(0)).current;
  const dropLineY = useRef(new Animated.Value(0)).current;
  const dropLineOpacity = useRef(new Animated.Value(0)).current;

  const rowHeightsRef = useRef<number[]>([]);
  const draggingIndexRef = useRef<number | null>(null);
  const targetIndexRef = useRef<number | null>(null);
  const tracksLenRef = useRef(tracks.length);
  tracksLenRef.current = tracks.length;
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;
  const onDragStateChangeRef = useRef(onDragStateChange);
  onDragStateChangeRef.current = onDragStateChange;

  const getAvgRowHeight = useCallback((): number => {
    const valid = rowHeightsRef.current.filter((h) => Number.isFinite(h) && h > 20);
    if (valid.length === 0) return DEFAULT_ROW_HEIGHT;
    return valid.reduce((a, b) => a + b, 0) / valid.length;
  }, []);

  const handleRowLayout = useCallback((idx: number, height: number) => {
    rowHeightsRef.current[idx] = height;
  }, []);

  const handleDragStart = useCallback(
    (idx: number) => {
      draggingIndexRef.current = idx;
      targetIndexRef.current = idx;
      dragTranslateY.setValue(0);
      dropLineOpacity.setValue(0);
      setDraggingIndex(idx);
      onDragStateChangeRef.current?.(true);
    },
    [dragTranslateY, dropLineOpacity],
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
        if (nextIdx === startIdx) {
          dropLineOpacity.setValue(0);
        } else {
          const lineIndex = nextIdx < startIdx ? nextIdx : nextIdx + 1;
          dropLineY.setValue(HINT_BAR_HEIGHT + lineIndex * rowH);
          dropLineOpacity.setValue(1);
        }
      }
    },
    [dragTranslateY, dropLineOpacity, dropLineY, getAvgRowHeight],
  );

  const handleDragEnd = useCallback(() => {
    const from = draggingIndexRef.current;
    const to = targetIndexRef.current;
    draggingIndexRef.current = null;
    targetIndexRef.current = null;
    dragTranslateY.setValue(0);
    dropLineOpacity.setValue(0);
    setDraggingIndex(null);
    onDragStateChangeRef.current?.(false);
    if (from !== null && to !== null && from !== to) {
      onReorderRef.current(from, to);
    }
  }, [dragTranslateY, dropLineOpacity]);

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

      {tracks.map((track, idx) => (
        <DraggableRow
          key={track.canonicalKey}
          track={track}
          index={idx}
          isActive={draggingIndex === idx}
          dragTranslateY={dragTranslateY}
          onRowLayout={handleRowLayout}
          onDragStart={handleDragStart}
          onDragMove={handleDragMove}
          onDragEnd={handleDragEnd}
          onPinToTop={handlePinToTop}
        />
      ))}

      <Animated.View
        pointerEvents="none"
        style={[
          styles.dropIndicator,
          {
            backgroundColor: colors.accentFill,
            opacity: dropLineOpacity,
            transform: [{ translateY: dropLineY }],
          },
        ]}
      />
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
    height: HINT_BAR_HEIGHT,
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
  dropIndicator: {
    position: 'absolute',
    top: 0,
    left: spacing.md,
    right: spacing.md,
    height: 2.5,
    borderRadius: 2,
    zIndex: 120,
  },
});
