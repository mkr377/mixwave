import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import type { UnifiedTrack } from '../core/models';
import { useTheme } from '../theme';
import { radii, spacing, typeScale } from '../theme/tokens';
import { CoverImage } from './CoverImage';

const DEFAULT_ROW_HEIGHT = 64;
const USE_NATIVE_DRIVER = Platform.OS !== 'web';
const LONG_PRESS_ACTIVATE_MS = Platform.OS === 'web' ? 0 : 150;

export interface ReorderTracksModalProps {
  visible: boolean;
  title: string;
  tracks: UnifiedTrack[];
  onReorder: (fromIndex: number, toIndex: number) => void;
  onClose: () => void;
}

interface DraggableRowProps {
  track: UnifiedTrack;
  index: number;
  isActive: boolean;
  translateY: Animated.Value;
  onRowLayout: (index: number, height: number) => void;
  onPrepareGrab: (index: number) => void;
  onCancelGrab: () => void;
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
  onPrepareGrab,
  onCancelGrab,
  onDragMove,
  onDragEnd,
  onPinToTop,
}: DraggableRowProps): React.ReactElement {
  const { colors } = useTheme();
  const stateRef = useRef({
    index,
    isActive,
    onPrepareGrab,
    onCancelGrab,
    onDragMove,
    onDragEnd,
  });
  stateRef.current = {
    index,
    isActive,
    onPrepareGrab,
    onCancelGrab,
    onDragMove,
    onDragEnd,
  };

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_evt, g) =>
          stateRef.current.isActive || Math.abs(g.dy) > 2,
        onPanResponderTerminationRequest: () => !stateRef.current.isActive,
        onPanResponderGrant: () => {
          stateRef.current.onPrepareGrab(stateRef.current.index);
        },
        onPanResponderMove: (_evt, gestureState) => {
          if (!stateRef.current.isActive) {
            // If finger moves significantly before long-press activates, cancel grab so scrolling stays smooth.
            if (Math.abs(gestureState.dy) > 8 || Math.abs(gestureState.dx) > 8) {
              stateRef.current.onCancelGrab();
            }
            return;
          }
          stateRef.current.onDragMove(gestureState.dy);
        },
        onPanResponderRelease: () => {
          if (stateRef.current.isActive) {
            stateRef.current.onDragEnd();
          } else {
            stateRef.current.onCancelGrab();
          }
        },
        onPanResponderTerminate: () => {
          if (stateRef.current.isActive) {
            stateRef.current.onDragEnd();
          } else {
            stateRef.current.onCancelGrab();
          }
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
        accessibilityRole="adjustable"
        accessibilityLabel={`长按并拖动调整 ${track.meta.title} 的顺序`}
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
 * Dedicated full-screen modal for smooth drag-to-reorder on Android Fabric,
 * iOS, and Desktop Web. Isolates scrolling from the heavy LibraryScreen and
 * locks ScrollView cleanly via React prop once a row is grabbed.
 */
export function ReorderTracksModal({
  visible,
  title,
  tracks,
  onReorder,
  onClose,
}: ReorderTracksModalProps): React.ReactElement {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const dragTranslateY = useRef(new Animated.Value(0)).current;

  const shiftAnimsRef = useRef<Animated.Value[]>([]);
  const shiftTargetsRef = useRef<number[]>([]);
  while (shiftAnimsRef.current.length < tracks.length) {
    shiftAnimsRef.current.push(new Animated.Value(0));
    shiftTargetsRef.current.push(0);
  }

  const grabTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rowHeightsRef = useRef<number[]>([]);
  const draggingIndexRef = useRef<number | null>(null);
  const targetIndexRef = useRef<number | null>(null);
  const awaitingReorderCommitRef = useRef(false);
  const tracksLenRef = useRef(tracks.length);
  tracksLenRef.current = tracks.length;
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;

  const clearGrabTimer = useCallback(() => {
    if (grabTimerRef.current) {
      clearTimeout(grabTimerRef.current);
      grabTimerRef.current = null;
    }
  }, []);

  const resetAllShifts = useCallback(() => {
    const len = shiftAnimsRef.current.length;
    for (let i = 0; i < len; i += 1) {
      shiftAnimsRef.current[i].stopAnimation();
      shiftAnimsRef.current[i].setValue(0);
      shiftTargetsRef.current[i] = 0;
    }
  }, []);

  useLayoutEffect(() => {
    if (!awaitingReorderCommitRef.current) return;
    awaitingReorderCommitRef.current = false;
    dragTranslateY.stopAnimation();
    dragTranslateY.setValue(0);
    resetAllShifts();
    setDraggingIndex(null);
  }, [tracks, dragTranslateY, resetAllShifts]);

  const getAvgRowHeight = useCallback((): number => {
    const valid = rowHeightsRef.current.filter((h) => Number.isFinite(h) && h > 20);
    if (valid.length === 0) return DEFAULT_ROW_HEIGHT;
    return valid.reduce((a, b) => a + b, 0) / valid.length;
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

  const activateGrab = useCallback(
    (idx: number) => {
      resetAllShifts();
      draggingIndexRef.current = idx;
      targetIndexRef.current = idx;
      dragTranslateY.setValue(0);
      setDraggingIndex(idx);
    },
    [dragTranslateY, resetAllShifts],
  );

  const handlePrepareGrab = useCallback(
    (idx: number) => {
      clearGrabTimer();
      if (LONG_PRESS_ACTIVATE_MS <= 0) {
        activateGrab(idx);
        return;
      }
      grabTimerRef.current = setTimeout(() => {
        grabTimerRef.current = null;
        activateGrab(idx);
      }, LONG_PRESS_ACTIVATE_MS);
    },
    [activateGrab, clearGrabTimer],
  );

  const handleCancelGrab = useCallback(() => {
    clearGrabTimer();
  }, [clearGrabTimer]);

  const handleRowLayout = useCallback((idx: number, height: number) => {
    rowHeightsRef.current[idx] = height;
  }, []);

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
    clearGrabTimer();
    const from = draggingIndexRef.current;
    const to = targetIndexRef.current;
    draggingIndexRef.current = null;
    targetIndexRef.current = null;

    if (from !== null && to !== null && from !== to) {
      const rowH = getAvgRowHeight();
      const targetOffset = (to - from) * rowH;
      dragTranslateY.stopAnimation();
      dragTranslateY.setValue(targetOffset);
      awaitingReorderCommitRef.current = true;
      onReorderRef.current(from, to);
      return;
    }

    Animated.timing(dragTranslateY, {
      toValue: 0,
      duration: 120,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: USE_NATIVE_DRIVER,
    }).start(() => {
      resetAllShifts();
      setDraggingIndex(null);
    });
  }, [clearGrabTimer, dragTranslateY, getAvgRowHeight, resetAllShifts]);

  const handlePinToTop = useCallback((idx: number) => {
    if (idx <= 0) return;
    onReorderRef.current(idx, 0);
  }, []);

  const topPad = Math.max(insets.top, Platform.OS === 'ios' ? 54 : 16);

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={onClose}
    >
      <View
        style={[
          styles.modalRoot,
          {
            backgroundColor: colors.bgGrouped,
            paddingTop: topPad,
            paddingBottom: insets.bottom,
          },
        ]}
      >
        <View style={[styles.topBar, { borderBottomColor: colors.separator }]}>
          <View style={styles.topBarLeft}>
            <Text allowFontScaling numberOfLines={1} style={[styles.topTitle, { color: colors.label }]}>
              排序 · {title}
            </Text>
            <Text allowFontScaling style={[styles.topSub, { color: colors.label2 }]}>
              {Platform.OS === 'web'
                ? '按住三横杠上下拖动，点箭头一键置顶'
                : '按住三横杠微停片刻浮起后上下拖动，点箭头一键置顶'}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="完成排序"
            onPress={() => {
              clearGrabTimer();
              resetAllShifts();
              setDraggingIndex(null);
              onClose();
            }}
            style={[styles.doneBtn, { backgroundColor: colors.accentFill }]}
          >
            <Text allowFontScaling style={[styles.doneBtnText, { color: colors.onAccent }]}>
              完成
            </Text>
          </Pressable>
        </View>

        <ScrollView
          scrollEnabled={draggingIndex === null}
          showsVerticalScrollIndicator
          contentContainerStyle={styles.scrollContent}
        >
          <View
            style={[
              styles.listCard,
              { backgroundColor: colors.bgCell, borderColor: colors.separator },
            ]}
          >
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
                  onPrepareGrab={handlePrepareGrab}
                  onCancelGrab={handleCancelGrab}
                  onDragMove={handleDragMove}
                  onDragEnd={handleDragEnd}
                  onPinToTop={handlePinToTop}
                />
              );
            })}
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalRoot: {
    flex: 1,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  topBarLeft: {
    flex: 1,
    gap: 2,
  },
  topTitle: {
    ...typeScale.headline,
  },
  topSub: {
    ...typeScale.caption1,
  },
  doneBtn: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs + 2,
    borderRadius: 999,
  },
  doneBtnText: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  scrollContent: {
    padding: spacing.lg,
    paddingBottom: spacing.xxxl,
  },
  listCard: {
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'visible',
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
    borderWidth: 1.5,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.18,
    shadowRadius: 8,
  },
  indexBadge: {
    width: 26,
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
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
