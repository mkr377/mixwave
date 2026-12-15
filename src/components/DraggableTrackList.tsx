import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import type { UnifiedTrack } from '../core/models';
import { DESKTOP_PLAYER_BAR_HEIGHT, useResponsive, useTheme } from '../theme';
import { radii, spacing, typeScale } from '../theme/tokens';
import { TapFeedbackOverlay, useTapFeedback } from './TapFeedback';

const ROW_HEIGHT = 58;
const LIST_PADDING_TOP = 8;
const USE_NATIVE_DRIVER = Platform.OS !== 'web';
const LONG_PRESS_ACTIVATE_MS = Platform.OS === 'web' ? 0 : 120;

export interface ReorderTracksModalProps {
  visible: boolean;
  title: string;
  tracks: UnifiedTrack[];
  currentTrackKey?: string;
  onReorder: (fromIndex: number, toIndex: number) => void;
  onPlayTrack?: (track: UnifiedTrack, index: number) => void;
  onClose: () => void;
}

interface DraggableRowProps {
  track: UnifiedTrack;
  index: number;
  isCurrent: boolean;
  isDraggingAny: boolean;
  isHiddenSlot: boolean;
  shiftTo: number;
  onPrepareGrab: (index: number, pageY: number) => void;
  onCancelGrab: () => void;
  onDragMove: (pageY: number) => void;
  onDragEnd: () => void;
  onPinToTop: (index: number) => void;
  onPlayTrack?: (track: UnifiedTrack, index: number) => void;
}

const DraggableRow = React.memo(function DraggableRow({
  track,
  index,
  isCurrent,
  isDraggingAny,
  isHiddenSlot,
  shiftTo,
  onPrepareGrab,
  onCancelGrab,
  onDragMove,
  onDragEnd,
  onPinToTop,
  onPlayTrack,
}: DraggableRowProps): React.ReactElement {
  const { colors } = useTheme();
  const { opacity: tapOpacity, overlayColor: tapOverlayColor, triggerTap } = useTapFeedback();
  const shiftAnim = useRef(new Animated.Value(0)).current;
  const prevShiftToRef = useRef(0);

  useEffect(() => {
    if (!isDraggingAny) {
      shiftAnim.stopAnimation();
      shiftAnim.setValue(0);
      prevShiftToRef.current = 0;
      return;
    }
    if (prevShiftToRef.current === shiftTo) return;
    prevShiftToRef.current = shiftTo;
    Animated.timing(shiftAnim, {
      toValue: shiftTo,
      duration: 130,
      easing: Easing.out(Easing.cubic),
      // Keep row shift JS-driven so iOS/Android Fabric never retains stale
      // native CALayer/View translateY after list reorder & cell recycling.
      useNativeDriver: false,
    }).start();
  }, [isDraggingAny, shiftAnim, shiftTo]);

  useLayoutEffect(() => {
    if (!isDraggingAny) {
      shiftAnim.stopAnimation();
      shiftAnim.setValue(0);
      prevShiftToRef.current = 0;
    }
  }, [index, isDraggingAny, shiftAnim]);

  const stateRef = useRef({
    index,
    isHiddenSlot,
    onPrepareGrab,
    onCancelGrab,
    onDragMove,
    onDragEnd,
  });
  stateRef.current = {
    index,
    isHiddenSlot,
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
          stateRef.current.isHiddenSlot || Math.abs(g.dy) > 2,
        onPanResponderTerminationRequest: () => !stateRef.current.isHiddenSlot,
        onPanResponderGrant: (evt) => {
          stateRef.current.onPrepareGrab(stateRef.current.index, evt.nativeEvent.pageY);
        },
        onPanResponderMove: (evt, gestureState) => {
          if (!stateRef.current.isHiddenSlot) {
            if (Math.abs(gestureState.dy) > 8 || Math.abs(gestureState.dx) > 8) {
              stateRef.current.onCancelGrab();
            }
            return;
          }
          stateRef.current.onDragMove(evt.nativeEvent.pageY);
        },
        onPanResponderRelease: () => {
          if (stateRef.current.isHiddenSlot) {
            stateRef.current.onDragEnd();
          } else {
            stateRef.current.onCancelGrab();
          }
        },
        onPanResponderTerminate: () => {
          if (stateRef.current.isHiddenSlot) {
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
          backgroundColor: colors.bgCell,
          opacity: isHiddenSlot ? 0 : 1,
          transform: isDraggingAny ? [{ translateY: shiftAnim }] : undefined,
        },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`播放 ${track.meta.title}`}
        disabled={!onPlayTrack || isDraggingAny}
        onPress={() => {
          if (!onPlayTrack || isDraggingAny) return;
          triggerTap();
          onPlayTrack(track, index);
        }}
        style={(state) => {
          const hovered = (state as { hovered?: boolean }).hovered;
          return [
            styles.mainPress,
            hovered && !isDraggingAny ? { backgroundColor: colors.fillSecondary } : null,
            Platform.OS === 'web' && onPlayTrack ? ({ cursor: 'pointer' } as never) : null,
          ];
        }}
      >
        <View style={styles.indexBadge}>
          {isCurrent ? (
            <Ionicons name="musical-notes" size={15} color={colors.accentText} />
          ) : (
            <Text allowFontScaling style={[styles.indexText, { color: colors.label3 }]}>
              {index + 1}
            </Text>
          )}
        </View>

        <View style={styles.info}>
          <Text
            allowFontScaling
            numberOfLines={1}
            style={[styles.title, { color: isCurrent ? colors.accentText : colors.label }]}
          >
            {track.meta.title}
          </Text>
          <Text allowFontScaling numberOfLines={1} style={[styles.subtitle, { color: colors.label2 }]}>
            {artistText}
          </Text>
        </View>
      </Pressable>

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
          Platform.OS === 'web' ? ({ cursor: 'grab', userSelect: 'none' } as never) : null,
        ]}
      >
        <Ionicons name="reorder-three-outline" size={24} color={colors.label2} />
      </View>
      <TapFeedbackOverlay opacity={tapOpacity} color={tapOverlayColor} />
    </Animated.View>
  );
});

/**
 * Full-screen virtualized reorder modal using a dedicated floating overlay card
 * above the FlatList so the dragged row is always on top, neighbors animate
 * cleanly without blank recycled cells, and drop position is exact.
 */
export function ReorderTracksModal({
  visible,
  title,
  tracks,
  currentTrackKey,
  onReorder,
  onPlayTrack,
  onClose,
}: ReorderTracksModalProps): React.ReactElement {
  const { colors } = useTheme();
  const { isDesktop } = useResponsive();
  const insets = useSafeAreaInsets();
  const flatListRef = useRef<FlatList<UnifiedTrack>>(null);
  const [dragState, setDragState] = useState<{
    fromIndex: number;
    toIndex: number;
    track: UnifiedTrack;
  } | null>(null);

  const currentPlayingIndex = useMemo(
    () =>
      currentTrackKey
        ? tracks.findIndex((t) => t.canonicalKey === currentTrackKey)
        : -1,
    [currentTrackKey, tracks],
  );

  const handleLocatePlaying = useCallback(() => {
    if (currentPlayingIndex < 0) return;
    flatListRef.current?.scrollToIndex({
      index: currentPlayingIndex,
      animated: true,
      viewPosition: 0.35,
    });
  }, [currentPlayingIndex]);

  const floatingY = useRef(new Animated.Value(0)).current;
  const scrollOffsetRef = useRef(0);
  const grabStartPageYRef = useRef(0);
  const grabBaseTopRef = useRef(0);
  const dragFromRef = useRef<number | null>(null);
  const dragToRef = useRef<number | null>(null);
  const grabTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const awaitingCommitRef = useRef(false);
  const preserveScrollOffsetRef = useRef<number | null>(null);

  const tracksRef = useRef(tracks);
  tracksRef.current = tracks;
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;
  const onPlayTrackRef = useRef(onPlayTrack);
  onPlayTrackRef.current = onPlayTrack;

  const clearGrabTimer = useCallback(() => {
    if (grabTimerRef.current) {
      clearTimeout(grabTimerRef.current);
      grabTimerRef.current = null;
    }
  }, []);

  // Dismiss the floating card on the exact commit that receives the reordered list,
  // and keep the scroll position anchored when pinning an item to top.
  useLayoutEffect(() => {
    if (awaitingCommitRef.current) {
      awaitingCommitRef.current = false;
      setDragState(null);
    }
    if (preserveScrollOffsetRef.current !== null) {
      const targetOffset = preserveScrollOffsetRef.current;
      preserveScrollOffsetRef.current = null;
      scrollOffsetRef.current = targetOffset;
      flatListRef.current?.scrollToOffset({ offset: targetOffset, animated: false });
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          flatListRef.current?.scrollToOffset({ offset: targetOffset, animated: false });
        });
      }
    }
  }, [tracks]);

  const handleScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollOffsetRef.current = e.nativeEvent.contentOffset.y;
  }, []);

  const activateGrab = useCallback(
    (idx: number, pageY: number) => {
      const targetTrack = tracksRef.current[idx];
      if (!targetTrack) return;
      const baseTop = LIST_PADDING_TOP + idx * ROW_HEIGHT - scrollOffsetRef.current;
      grabStartPageYRef.current = pageY;
      grabBaseTopRef.current = baseTop;
      dragFromRef.current = idx;
      dragToRef.current = idx;
      floatingY.stopAnimation();
      floatingY.setValue(baseTop);
      setDragState({ fromIndex: idx, toIndex: idx, track: targetTrack });
    },
    [floatingY],
  );

  const handlePrepareGrab = useCallback(
    (idx: number, pageY: number) => {
      clearGrabTimer();
      grabStartPageYRef.current = pageY;
      if (LONG_PRESS_ACTIVATE_MS <= 0) {
        activateGrab(idx, pageY);
        return;
      }
      grabTimerRef.current = setTimeout(() => {
        grabTimerRef.current = null;
        activateGrab(idx, grabStartPageYRef.current);
      }, LONG_PRESS_ACTIVATE_MS);
    },
    [activateGrab, clearGrabTimer],
  );

  const handleCancelGrab = useCallback(() => {
    clearGrabTimer();
  }, [clearGrabTimer]);

  const handleDragMove = useCallback(
    (pageY: number) => {
      const from = dragFromRef.current;
      if (from === null) return;
      const deltaY = pageY - grabStartPageYRef.current;
      floatingY.setValue(grabBaseTopRef.current + deltaY);

      const nextTo = Math.max(
        0,
        Math.min(tracksRef.current.length - 1, from + Math.round(deltaY / ROW_HEIGHT)),
      );
      if (nextTo !== dragToRef.current) {
        dragToRef.current = nextTo;
        setDragState((prev) => (prev ? { ...prev, toIndex: nextTo } : null));
      }
    },
    [floatingY],
  );

  const handleDragEnd = useCallback(() => {
    clearGrabTimer();
    const from = dragFromRef.current;
    const to = dragToRef.current;
    dragFromRef.current = null;
    dragToRef.current = null;

    if (from !== null && to !== null && from !== to) {
      const snapTop = LIST_PADDING_TOP + to * ROW_HEIGHT - scrollOffsetRef.current;
      floatingY.setValue(snapTop);
      awaitingCommitRef.current = true;
      onReorderRef.current(from, to);
      return;
    }

    Animated.timing(floatingY, {
      toValue: grabBaseTopRef.current,
      duration: 110,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: USE_NATIVE_DRIVER,
    }).start(() => {
      setDragState(null);
    });
  }, [clearGrabTimer, floatingY]);

  const handlePinToTop = useCallback((idx: number) => {
    if (idx <= 0) return;
    preserveScrollOffsetRef.current = scrollOffsetRef.current;
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const active = document.activeElement as HTMLElement | null;
      if (active && typeof active.blur === 'function') {
        active.blur();
      }
    }
    onReorderRef.current(idx, 0);
  }, []);

  const handlePlayTrack = useCallback((track: UnifiedTrack, idx: number) => {
    onPlayTrackRef.current?.(track, idx);
  }, []);

  // Guard Web drags if mouse/pointer is released outside the window or Escape is pressed,
  // so dragState never gets stuck and disables row click-to-play.
  useEffect(() => {
    if (Platform.OS !== 'web' || !dragState || typeof window === 'undefined') return;
    const finish = () => {
      handleDragEnd();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleDragEnd();
    };
    window.addEventListener('pointerup', finish);
    window.addEventListener('mouseup', finish);
    window.addEventListener('blur', finish);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('mouseup', finish);
      window.removeEventListener('blur', finish);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [dragState, handleDragEnd]);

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
      let shiftTo = 0;
      let isHiddenSlot = false;
      if (dragState) {
        if (index === dragState.fromIndex) {
          isHiddenSlot = true;
        } else if (
          dragState.toIndex > dragState.fromIndex &&
          index > dragState.fromIndex &&
          index <= dragState.toIndex
        ) {
          shiftTo = -ROW_HEIGHT;
        } else if (
          dragState.toIndex < dragState.fromIndex &&
          index >= dragState.toIndex &&
          index < dragState.fromIndex
        ) {
          shiftTo = ROW_HEIGHT;
        }
      }
      return (
        <DraggableRow
          track={item}
          index={index}
          isCurrent={Boolean(currentTrackKey) && item.canonicalKey === currentTrackKey}
          isDraggingAny={dragState !== null}
          isHiddenSlot={isHiddenSlot}
          shiftTo={shiftTo}
          onPrepareGrab={handlePrepareGrab}
          onCancelGrab={handleCancelGrab}
          onDragMove={handleDragMove}
          onDragEnd={handleDragEnd}
          onPinToTop={handlePinToTop}
          onPlayTrack={onPlayTrack ? handlePlayTrack : undefined}
        />
      );
    },
    [
      currentTrackKey,
      dragState,
      handleCancelGrab,
      handleDragEnd,
      handleDragMove,
      handlePinToTop,
      handlePlayTrack,
      handlePrepareGrab,
      onPlayTrack,
    ],
  );

  const topPad = isDesktop ? spacing.sm : Math.max(insets.top, Platform.OS === 'ios' ? 54 : 16);

  const modalContent = (
      <View
        style={[
          styles.modalRoot,
          isDesktop && styles.modalRootDesktop,
          {
            backgroundColor: colors.bgGrouped,
            paddingTop: topPad,
            paddingBottom: isDesktop ? 0 : insets.bottom,
          },
        ]}
      >
        <View
          style={[
            styles.topBar,
            isDesktop && styles.desktopInner,
            { borderBottomColor: colors.separator },
          ]}
        >
          <View style={styles.topBarLeft}>
            <Text allowFontScaling numberOfLines={1} style={[styles.topTitle, { color: colors.label }]}>
              排序 · {title}
            </Text>
            <Text allowFontScaling style={[styles.topSub, { color: colors.label2 }]}>
              {tracks.length} 首 ·{' '}
              {Platform.OS === 'web'
                ? '点歌名播放，按住三横杠拖动'
                : '点歌名播放，按住三横杠微停后拖动'}
            </Text>
          </View>
          <View style={styles.topBarActions}>
            {currentPlayingIndex >= 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="定位到正在播放的歌曲"
                onPress={handleLocatePlaying}
                style={[
                  styles.locateBtn,
                  { backgroundColor: colors.fillSecondary },
                ]}
              >
                <Ionicons name="locate-outline" size={18} color={colors.accentText} />
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="完成排序"
              onPress={() => {
                clearGrabTimer();
                setDragState(null);
                onClose();
              }}
              style={[styles.doneBtn, { backgroundColor: colors.accentFill }]}
            >
              <Text allowFontScaling style={[styles.doneBtnText, { color: colors.onAccent }]}>
                完成
              </Text>
            </Pressable>
          </View>
        </View>

        <View style={[styles.listStage, isDesktop && styles.desktopInner]}>
          <FlatList
            ref={flatListRef}
            data={tracks}
            extraData={{ dragState, currentTrackKey }}
            keyExtractor={keyExtractor}
            renderItem={renderItem}
            getItemLayout={getItemLayout}
            scrollEnabled={dragState === null}
            onScroll={handleScroll}
            scrollEventThrottle={16}
            initialNumToRender={16}
            maxToRenderPerBatch={12}
            windowSize={5}
            removeClippedSubviews={false}
            showsVerticalScrollIndicator
            style={Platform.OS === 'web' ? ({ overflowAnchor: 'none' } as never) : undefined}
            contentContainerStyle={styles.listContent}
          />

          {dragState ? (
            <Animated.View
              pointerEvents="none"
              style={[
                styles.floatingCard,
                {
                  backgroundColor: colors.bgElevated,
                  borderColor: colors.accentFill,
                  shadowColor: colors.shadow,
                  transform: [{ translateY: floatingY }],
                },
              ]}
            >
              <View style={styles.indexBadge}>
                <Text allowFontScaling style={[styles.indexText, { color: colors.accentText }]}>
                  {dragState.toIndex + 1}
                </Text>
              </View>
              <View style={styles.info}>
                <Text
                  allowFontScaling
                  numberOfLines={1}
                  style={[styles.title, { color: colors.accentText }]}
                >
                  {dragState.track.meta.title}
                </Text>
                <Text
                  allowFontScaling
                  numberOfLines={1}
                  style={[styles.subtitle, { color: colors.label2 }]}
                >
                  {dragState.track.meta.artists.join(' / ') || '未知歌手'}
                </Text>
              </View>
              <View style={styles.dragHandle}>
                <Ionicons name="reorder-three-outline" size={24} color={colors.accentText} />
              </View>
            </Animated.View>
          ) : null}
        </View>
      </View>
  );

  if (isDesktop && Platform.OS === 'web') {
    if (!visible) return <></>;
    return (
      <View style={[styles.desktopOverlay, { backgroundColor: colors.bgGrouped }]}>
        {modalContent}
      </View>
    );
  }

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={onClose}
    >
      {modalContent}
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalRoot: {
    flex: 1,
  },
  modalRootDesktop: {
    alignItems: 'center',
  },
  desktopOverlay: {
    position: 'fixed' as never,
    top: 0,
    left: 0,
    right: 0,
    bottom: DESKTOP_PLAYER_BAR_HEIGHT,
    zIndex: 80,
  },
  desktopInner: {
    width: '100%',
    maxWidth: 920,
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
  topBarActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  locateBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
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
  listStage: {
    flex: 1,
    position: 'relative',
    overflow: 'hidden',
  },
  listContent: {
    paddingTop: LIST_PADDING_TOP,
    paddingBottom: spacing.xxxl,
  },
  row: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
    height: ROW_HEIGHT,
    paddingLeft: spacing.md,
    paddingRight: spacing.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  mainPress: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: ROW_HEIGHT,
    height: '100%',
    borderRadius: radii.sm,
  },
  floatingCard: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: spacing.md,
    paddingRight: spacing.xs,
    borderRadius: radii.sm,
    borderWidth: 1.5,
    zIndex: 999,
    elevation: 10,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.22,
    shadowRadius: 12,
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
