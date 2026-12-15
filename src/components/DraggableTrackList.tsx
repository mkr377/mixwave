import React, { useMemo, useRef, useState } from 'react';
import {
  Animated,
  PanResponder,
  Platform,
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

export interface DraggableTrackListProps {
  tracks: UnifiedTrack[];
  onReorder: (fromIndex: number, toIndex: number) => void;
  onDragStateChange?: (dragging: boolean) => void;
}

interface DraggableRowProps {
  track: UnifiedTrack;
  index: number;
  total: number;
  isActive: boolean;
  showDropBefore: boolean;
  showDropAfter: boolean;
  dragTranslateY: Animated.Value;
  onRowLayout: (index: number, height: number) => void;
  onDragStart: (index: number) => void;
  onDragMove: (dy: number) => void;
  onDragEnd: () => void;
}

const DraggableRow = React.memo(function DraggableRow({
  track,
  index,
  isActive,
  showDropBefore,
  showDropAfter,
  dragTranslateY,
  onRowLayout,
  onDragStart,
  onDragMove,
  onDragEnd,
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
                transform: [{ translateY: dragTranslateY }, { scale: 1.015 }],
              },
            ]
          : null,
      ]}
    >
      {showDropBefore ? (
        <View
          pointerEvents="none"
          style={[styles.dropIndicator, styles.dropIndicatorTop, { backgroundColor: colors.accentFill }]}
        />
      ) : null}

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

      {showDropAfter ? (
        <View
          pointerEvents="none"
          style={[
            styles.dropIndicator,
            styles.dropIndicatorBottom,
            { backgroundColor: colors.accentFill },
          ]}
        />
      ) : null}
    </Animated.View>
  );
});

/**
 * Cross-platform (iOS, Android, Desktop Web) drag-to-reorder track list built
 * purely with React Native PanResponder + Animated (no extra native deps).
 */
export function DraggableTrackList({
  tracks,
  onReorder,
  onDragStateChange,
}: DraggableTrackListProps): React.ReactElement {
  const { colors } = useTheme();
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const dragTranslateY = useRef(new Animated.Value(0)).current;
  const rowHeightsRef = useRef<number[]>([]);
  const draggingIndexRef = useRef<number | null>(null);
  const hoverIndexRef = useRef<number | null>(null);
  const tracksLenRef = useRef(tracks.length);
  tracksLenRef.current = tracks.length;

  const getAvgRowHeight = (): number => {
    const valid = rowHeightsRef.current.filter((h) => Number.isFinite(h) && h > 20);
    if (valid.length === 0) return DEFAULT_ROW_HEIGHT;
    return valid.reduce((a, b) => a + b, 0) / valid.length;
  };

  const handleRowLayout = (idx: number, height: number) => {
    rowHeightsRef.current[idx] = height;
  };

  const handleDragStart = (idx: number) => {
    draggingIndexRef.current = idx;
    hoverIndexRef.current = idx;
    dragTranslateY.setValue(0);
    setDraggingIndex(idx);
    setHoverIndex(idx);
    onDragStateChange?.(true);
  };

  const handleDragMove = (dy: number) => {
    const startIdx = draggingIndexRef.current;
    if (startIdx === null) return;
    dragTranslateY.setValue(dy);
    const rowH = getAvgRowHeight();
    const deltaRows = Math.round(dy / rowH);
    const nextIdx = Math.max(0, Math.min(tracksLenRef.current - 1, startIdx + deltaRows));
    if (nextIdx !== hoverIndexRef.current) {
      hoverIndexRef.current = nextIdx;
      setHoverIndex(nextIdx);
    }
  };

  const handleDragEnd = () => {
    const from = draggingIndexRef.current;
    const to = hoverIndexRef.current;
    draggingIndexRef.current = null;
    hoverIndexRef.current = null;
    dragTranslateY.setValue(0);
    setDraggingIndex(null);
    setHoverIndex(null);
    onDragStateChange?.(false);
    if (from !== null && to !== null && from !== to) {
      onReorder(from, to);
    }
  };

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
          按住右侧三横杠图标上下拖动即可调节顺序
        </Text>
      </View>
      {tracks.map((track, idx) => {
        const isActive = draggingIndex === idx;
        const showDropBefore =
          draggingIndex !== null &&
          hoverIndex !== null &&
          hoverIndex < draggingIndex &&
          hoverIndex === idx;
        const showDropAfter =
          draggingIndex !== null &&
          hoverIndex !== null &&
          hoverIndex > draggingIndex &&
          hoverIndex === idx;
        return (
          <DraggableRow
            key={`${track.canonicalKey}_${track.primaryBinding.sourceTrackId}_${idx}`}
            track={track}
            index={idx}
            total={tracks.length}
            isActive={isActive}
            showDropBefore={showDropBefore}
            showDropAfter={showDropAfter}
            dragTranslateY={dragTranslateY}
            onRowLayout={handleRowLayout}
            onDragStart={handleDragStart}
            onDragMove={handleDragMove}
            onDragEnd={handleDragEnd}
          />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'visible',
  },
  hintBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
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
    elevation: 8,
    borderRadius: radii.sm,
    borderWidth: 1,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.2,
    shadowRadius: 12,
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
  dragHandle: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dropIndicator: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
    height: 2.5,
    borderRadius: 2,
    zIndex: 120,
  },
  dropIndicatorTop: {
    top: -1,
  },
  dropIndicatorBottom: {
    bottom: -1,
  },
});
