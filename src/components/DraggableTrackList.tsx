import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  FlatList,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ListRenderItemInfo,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import type { UnifiedTrack } from '../core/models';
import { useTheme } from '../theme';
import { radii, spacing, typeScale } from '../theme/tokens';

const ROW_HEIGHT = 58;
const USE_NATIVE_DRIVER = Platform.OS !== 'web';
const LONG_PRESS_ACTIVATE_MS = Platform.OS === 'web' ? 0 : 120;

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

  const artistText = track.meta.artists.join(' / ') || '未知歌手';

  return (
    <Animated.View
      style={[
        styles.row,
        {
          borderBottomColor: colors.separator,
          backgroundColor: isActive ? colors.bgElevated : colors.bgCell,
          borderColor: isActive ? colors.accentFill : 'transparent',
          transform: [{ translateY }],
        },
        isActive ? styles.rowActive : null,
      ]}
    >
      <View style={styles.indexBadge}>
        <Text allowFontScaling style={[styles.indexText, { color: colors.label3 }]}>
          {index + 1}
        </Text>
      </View>

      <View style={styles.info}>
        <Text
          allowFontScaling
          numberOfLines={1}
          style={[styles.title, { color: isActive ? colors.accentText : colors.label }]}
        >
          {track.meta.title}
        </Text>
        <Text allowFontScaling numberOfLines={1} style={[styles.subtitle, { color: colors.label2 }]}>
          {artistText}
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
 * High-performance virtualized (FlatList) full-screen reorder modal.
 * Only renders ~14 visible rows regardless of playlist size, animates
 * neighboring visible rows smoothly with native driver, and avoids drop flash.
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

  const shiftMapRef = useRef<Map<number, Animated.Value>>(new Map());
  const shiftTargetRef = useRef<Map<number, number>>(new Map());

  const getShiftAnim = useCallback((idx: number): Animated.Value => {
    let anim = shiftMapRef.current.get(idx);
    if (!anim) {
      anim = new Animated.Value(0);
      shiftMapRef.current.set(idx, anim);
      shiftTargetRef.current.set(idx, 0);
    }
    return anim;
  }, []);

  const grabTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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
    shiftMapRef.current.forEach((anim, idx) => {
      if (shiftTargetRef.current.get(idx) !== 0) {
        anim.stopAnimation();
        anim.setValue(0);
        shiftTargetRef.current.set(idx, 0);
      }
    });
  }, []);

  useLayoutEffect(() => {
    if (!awaitingReorderCommitRef.current) return;
    awaitingReorderCommitRef.current = false;
    dragTranslateY.stopAnimation();
    dragTranslateY.setValue(0);
    resetAllShifts();
    setDraggingIndex(null);
  }, [tracks, dragTranslateY, resetAllShifts]);

  const animateNeighbors = useCallback(
    (startIdx: number, nextTarget: number) => {
      // Only touch nearby rows around the active drag window for constant-time O(1) updates.
      const minIdx = Math.max(0, Math.min(startIdx, nextTarget) - 18);
      const maxIdx = Math.min(tracksLenRef.current - 1, Math.max(startIdx, nextTarget) + 18);
      for (let i = minIdx; i <= maxIdx; i += 1) {
        if (i === startIdx) continue;
        let desired = 0;
        if (nextTarget > startIdx && i > startIdx && i <= nextTarget) {
          desired = -ROW_HEIGHT;
        } else if (nextTarget < startIdx && i >= nextTarget && i < startIdx) {
          desired = ROW_HEIGHT;
        }
        const prev = shiftTargetRef.current.get(i) ?? 0;
        if (prev !== desired) {
          shiftTargetRef.current.set(i, desired);
          Animated.timing(getShiftAnim(i), {
            toValue: desired,
            duration: 120,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: USE_NATIVE_DRIVER,
          }).start();
        }
      }
    },
    [getShiftAnim],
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

  const handleDragMove = useCallback(
    (dy: number) => {
      const startIdx = draggingIndexRef.current;
      if (startIdx === null) return;
      dragTranslateY.setValue(dy);
      const deltaRows = Math.round(dy / ROW_HEIGHT);
      const nextIdx = Math.max(0, Math.min(tracksLenRef.current - 1, startIdx + deltaRows));
      if (nextIdx !== targetIndexRef.current) {
        targetIndexRef.current = nextIdx;
        animateNeighbors(startIdx, nextIdx);
      }
    },
    [animateNeighbors, dragTranslateY],
  );

  const handleDragEnd = useCallback(() => {
    clearGrabTimer();
    const from = draggingIndexRef.current;
    const to = targetIndexRef.current;
    draggingIndexRef.current = null;
    targetIndexRef.current = null;

    if (from !== null && to !== null && from !== to) {
      const targetOffset = (to - from) * ROW_HEIGHT;
      dragTranslateY.stopAnimation();
      dragTranslateY.setValue(targetOffset);
      awaitingReorderCommitRef.current = true;
      onReorderRef.current(from, to);
      return;
    }

    Animated.timing(dragTranslateY, {
      toValue: 0,
      duration: 110,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: USE_NATIVE_DRIVER,
    }).start(() => {
      resetAllShifts();
      setDraggingIndex(null);
    });
  }, [clearGrabTimer, dragTranslateY, resetAllShifts]);

  const handlePinToTop = useCallback((idx: number) => {
    if (idx <= 0) return;
    onReorderRef.current(idx, 0);
  }, []);

  const getItemLayout = useCallback(
    (_data: ArrayLike<UnifiedTrack> | null | undefined, index: number) => ({
      length: ROW_HEIGHT,
      offset: ROW_HEIGHT * index,
      index,
    }),
    [],
  );

  const keyExtractor = useCallback((item: UnifiedTrack) => item.canonicalKey, []);

  const renderItem = useCallback(
    ({ item, index }: ListRenderItemInfo<UnifiedTrack>) => {
      const isActive = draggingIndex === index;
      return (
        <DraggableRow
          track={item}
          index={index}
          isActive={isActive}
          translateY={isActive ? dragTranslateY : getShiftAnim(index)}
          onPrepareGrab={handlePrepareGrab}
          onCancelGrab={handleCancelGrab}
          onDragMove={handleDragMove}
          onDragEnd={handleDragEnd}
          onPinToTop={handlePinToTop}
        />
      );
    },
    [
      dragTranslateY,
      draggingIndex,
      getShiftAnim,
      handleCancelGrab,
      handleDragEnd,
      handleDragMove,
      handlePinToTop,
      handlePrepareGrab,
    ],
  );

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
              排序 · {title}（{tracks.length} 首）
            </Text>
            <Text allowFontScaling style={[styles.topSub, { color: colors.label2 }]}>
              {Platform.OS === 'web'
                ? '按住三横杠上下拖动，点箭头一键置顶'
                : '按住三横杠微停片刻变红框后上下拖动，点箭头一键置顶'}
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

        <FlatList
          data={tracks}
          extraData={draggingIndex}
          keyExtractor={keyExtractor}
          renderItem={renderItem}
          getItemLayout={getItemLayout}
          scrollEnabled={draggingIndex === null}
          initialNumToRender={16}
          maxToRenderPerBatch={12}
          windowSize={5}
          removeClippedSubviews={false}
          showsVerticalScrollIndicator
          contentContainerStyle={styles.listContent}
        />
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
  listContent: {
    paddingVertical: spacing.sm,
    paddingBottom: spacing.xxxl,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    height: ROW_HEIGHT,
    paddingLeft: spacing.md,
    paddingRight: spacing.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderWidth: 1,
  },
  rowActive: {
    borderRadius: radii.sm,
    borderWidth: 1.5,
  },
  indexBadge: {
    width: 30,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.xs,
  },
  indexText: {
    ...typeScale.caption1,
    fontVariant: ['tabular-nums'],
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
