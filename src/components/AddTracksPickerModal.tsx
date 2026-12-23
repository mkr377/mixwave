import React, { useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ListRenderItemInfo,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import type { UnifiedTrack } from '../core/models';
import { useResponsive, useTheme } from '../theme';
import { radii, spacing, typeScale, touchTarget } from '../theme/tokens';
import { CoverImage } from './CoverImage';
import { GlassSurface } from './GlassSurface';

export interface TrackPickerSource {
  id: string;
  label: string;
  tracks: UnifiedTrack[];
}

export interface AddTracksPickerModalProps {
  visible: boolean;
  targetTitle: string;
  existingKeys: Set<string>;
  sources: TrackPickerSource[];
  onConfirm: (tracks: UnifiedTrack[]) => void;
  onClose: () => void;
}

export function AddTracksPickerModal({
  visible,
  targetTitle,
  existingKeys,
  sources,
  onConfirm,
  onClose,
}: AddTracksPickerModalProps): React.ReactElement | null {
  const { colors } = useTheme();
  const { isDesktop } = useResponsive();
  const insets = useSafeAreaInsets();

  const [activeSourceId, setActiveSourceId] = useState<string>('');
  const [query, setQuery] = useState('');
  const [selectedMap, setSelectedMap] = useState<Map<string, UnifiedTrack>>(() => new Map());

  useEffect(() => {
    if (!visible) return;
    setActiveSourceId(sources[0]?.id ?? '');
    setQuery('');
    setSelectedMap(new Map());
  }, [visible, sources]);

  const activeSource = useMemo(
    () => sources.find((s) => s.id === activeSourceId) ?? sources[0],
    [activeSourceId, sources],
  );

  const filteredTracks = useMemo(() => {
    const list = activeSource?.tracks ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter((t) => {
      const title = t.meta.title.toLowerCase();
      const artists = t.meta.artists.join(' ').toLowerCase();
      const album = (t.meta.album ?? '').toLowerCase();
      return title.includes(q) || artists.includes(q) || album.includes(q);
    });
  }, [activeSource, query]);

  const addableInView = useMemo(
    () => filteredTracks.filter((t) => !existingKeys.has(t.canonicalKey)),
    [existingKeys, filteredTracks],
  );

  const allViewSelected =
    addableInView.length > 0 &&
    addableInView.every((t) => selectedMap.has(t.canonicalKey));

  const toggleTrack = (track: UnifiedTrack) => {
    if (existingKeys.has(track.canonicalKey)) return;
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (next.has(track.canonicalKey)) {
        next.delete(track.canonicalKey);
      } else {
        next.set(track.canonicalKey, track);
      }
      return next;
    });
  };

  const toggleSelectAllInView = () => {
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (allViewSelected) {
        for (const t of addableInView) {
          next.delete(t.canonicalKey);
        }
      } else {
        for (const t of addableInView) {
          next.set(t.canonicalKey, t);
        }
      }
      return next;
    });
  };

  const renderItem = ({ item }: ListRenderItemInfo<UnifiedTrack>) => {
    const alreadyIn = existingKeys.has(item.canonicalKey);
    const checked = alreadyIn || selectedMap.has(item.canonicalKey);
    return (
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked, disabled: alreadyIn }}
        disabled={alreadyIn}
        onPress={() => toggleTrack(item)}
        style={[
          styles.trackRow,
          { borderBottomColor: colors.separator, opacity: alreadyIn ? 0.55 : 1 },
        ]}
      >
        <Ionicons
          name={checked ? 'checkmark-circle' : 'ellipse-outline'}
          size={22}
          color={alreadyIn ? colors.label3 : checked ? colors.accentText : colors.label3}
        />
        <CoverImage
          uri={item.meta.coverUrl}
          sizeHint="thumb"
          style={styles.trackCover}
          fallbackIcon="musical-note"
          fallbackIconSize={16}
          fallbackIconColor={colors.label2}
        />
        <View style={styles.trackInfo}>
          <Text
            allowFontScaling
            numberOfLines={1}
            style={[styles.trackTitle, { color: colors.label }]}
          >
            {item.meta.title}
          </Text>
          <Text
            allowFontScaling
            numberOfLines={1}
            style={[styles.trackSub, { color: colors.label2 }]}
          >
            {item.meta.artists.join(' / ') || '未知歌手'}
          </Text>
        </View>
        {alreadyIn ? (
          <Text allowFontScaling style={[styles.addedTag, { color: colors.label3 }]}>
            已添加
          </Text>
        ) : null}
      </Pressable>
    );
  };

  if (!visible) return null;

  const selectedCount = selectedMap.size;

  return (
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={[styles.root, isDesktop && styles.rootDesktop]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭添加歌曲"
          style={[styles.backdrop, { backgroundColor: colors.scrim }]}
          onPress={onClose}
        />
        <GlassSurface
          style={[
            styles.sheet,
            isDesktop && styles.sheetDesktop,
            { paddingBottom: Math.max(spacing.md, insets.bottom + spacing.sm) },
          ]}
          borderRadius={radii.lg}
          intensity={75}
        >
          {!isDesktop ? (
            <View style={[styles.handle, { backgroundColor: colors.separator }]} />
          ) : null}

          <View style={[styles.header, { borderBottomColor: colors.separator }]}>
            <View style={styles.headerText}>
              <Text
                allowFontScaling
                numberOfLines={1}
                style={[styles.title, { color: colors.label }]}
              >
                添加歌曲到「{targetTitle}」
              </Text>
              <Text allowFontScaling style={[styles.subtitle, { color: colors.label2 }]}>
                从其他歌单或我喜欢的音乐中勾选添加
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭"
              onPress={onClose}
              style={styles.closeBtn}
            >
              <Ionicons name="close" size={22} color={colors.label2} />
            </Pressable>
          </View>

          {sources.length === 0 ? (
            <View style={styles.emptyWrap}>
              <Ionicons name="musical-notes-outline" size={32} color={colors.label3} />
              <Text allowFontScaling style={[styles.emptyText, { color: colors.label2 }]}>
                暂无其他可选择的歌单或曲库来源
              </Text>
            </View>
          ) : (
            <>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.sourceTabs}
                style={styles.sourceTabsScroll}
              >
                {sources.map((src) => {
                  const active = src.id === activeSource?.id;
                  return (
                    <Pressable
                      key={src.id}
                      accessibilityRole="tab"
                      accessibilityState={{ selected: active }}
                      onPress={() => setActiveSourceId(src.id)}
                      style={[
                        styles.sourcePill,
                        {
                          backgroundColor: active ? colors.accentFill : colors.fillSecondary,
                        },
                      ]}
                    >
                      <Text
                        allowFontScaling
                        numberOfLines={1}
                        style={[
                          styles.sourcePillText,
                          { color: active ? colors.onAccent : colors.label },
                        ]}
                      >
                        {src.label} ({src.tracks.length})
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>

              <View style={styles.searchRow}>
                <View
                  style={[
                    styles.searchBox,
                    { backgroundColor: colors.fillSecondary, borderColor: colors.separator },
                  ]}
                >
                  <Ionicons name="search-outline" size={16} color={colors.label3} />
                  <TextInput
                    value={query}
                    onChangeText={setQuery}
                    placeholder="搜索歌名或歌手..."
                    placeholderTextColor={colors.label3}
                    style={[styles.searchInput, { color: colors.label }]}
                    returnKeyType="search"
                  />
                  {query ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="清空搜索"
                      onPress={() => setQuery('')}
                      hitSlop={8}
                    >
                      <Ionicons name="close-circle" size={16} color={colors.label3} />
                    </Pressable>
                  ) : null}
                </View>
                {addableInView.length > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={toggleSelectAllInView}
                    style={[styles.selectAllBtn, { backgroundColor: colors.fillSecondary }]}
                  >
                    <Text
                      allowFontScaling
                      numberOfLines={1}
                      style={[styles.selectAllText, { color: colors.accentText }]}
                    >
                      {allViewSelected ? '取消全选' : '全选'}
                    </Text>
                  </Pressable>
                ) : null}
              </View>

              <FlatList
                data={filteredTracks}
                keyExtractor={(item) => `${activeSource?.id ?? 's'}_${item.canonicalKey}`}
                renderItem={renderItem}
                style={styles.list}
                contentContainerStyle={styles.listContent}
                keyboardShouldPersistTaps="handled"
                initialNumToRender={16}
                maxToRenderPerBatch={16}
                windowSize={5}
                removeClippedSubviews={false}
                ListEmptyComponent={
                  <Text allowFontScaling style={[styles.emptyText, { color: colors.label2 }]}>
                    {query.trim() ? '没有匹配的歌曲' : '该列表暂无歌曲'}
                  </Text>
                }
              />

              <View style={[styles.footer, { borderTopColor: colors.separator }]}>
                <Pressable
                  accessibilityRole="button"
                  disabled={selectedCount === 0}
                  onPress={() => {
                    const list = [...selectedMap.values()];
                    if (list.length > 0) {
                      onConfirm(list);
                    }
                    onClose();
                  }}
                  style={[
                    styles.confirmBtn,
                    {
                      backgroundColor:
                        selectedCount > 0 ? colors.accentFill : colors.fillSecondary,
                    },
                    Platform.OS === 'web' && selectedCount > 0
                      ? ({ cursor: 'pointer' } as never)
                      : null,
                  ]}
                >
                  <Text
                    allowFontScaling
                    style={[
                      styles.confirmText,
                      { color: selectedCount > 0 ? colors.onAccent : colors.label3 },
                    ]}
                  >
                    {selectedCount > 0 ? `添加选中的 ${selectedCount} 首` : '请先勾选要添加的歌曲'}
                  </Text>
                </Pressable>
              </View>
            </>
          )}
        </GlassSurface>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  rootDesktop: {
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.xl,
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  sheet: {
    maxHeight: '82%',
    minHeight: 360,
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
    paddingTop: spacing.sm,
    overflow: 'hidden',
  },
  sheetDesktop: {
    width: '100%',
    maxWidth: 520,
    maxHeight: '78%',
    borderBottomLeftRadius: radii.lg,
    borderBottomRightRadius: radii.lg,
    paddingTop: spacing.md,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
    marginBottom: spacing.sm,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerText: {
    flex: 1,
    gap: 2,
  },
  title: {
    ...typeScale.headline,
  },
  subtitle: {
    ...typeScale.caption1,
  },
  closeBtn: {
    width: touchTarget.minWidth,
    height: touchTarget.minHeight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sourceTabsScroll: {
    flexGrow: 0,
  },
  sourceTabs: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs + 2,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  sourcePill: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
    borderRadius: 999,
  },
  sourcePillText: {
    ...typeScale.caption1,
    fontWeight: '600',
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.sm,
  },
  searchBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 38,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.sm,
  },
  searchInput: {
    flex: 1,
    minHeight: 36,
    ...typeScale.subhead,
  },
  selectAllBtn: {
    minHeight: 38,
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selectAllText: {
    ...typeScale.footnote,
    fontWeight: '600',
  },
  list: {
    flexGrow: 1,
    flexShrink: 1,
  },
  listContent: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
  },
  trackRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 54,
    paddingVertical: spacing.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  trackCover: {
    width: 38,
    height: 38,
    borderRadius: radii.sm,
  },
  trackInfo: {
    flex: 1,
    gap: 2,
  },
  trackTitle: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  trackSub: {
    ...typeScale.caption1,
  },
  addedTag: {
    ...typeScale.caption1,
  },
  emptyWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.xxxl,
    gap: spacing.sm,
  },
  emptyText: {
    ...typeScale.footnote,
    textAlign: 'center',
    paddingVertical: spacing.xl,
  },
  footer: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  confirmBtn: {
    minHeight: 44,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmText: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
});
