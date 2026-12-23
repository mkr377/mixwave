import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ListRenderItemInfo,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { UnifiedTrack } from '../src/core/models';
import {
  fetchDiscoverCollectionDetail,
  type DiscoverCollection,
  type DiscoverCollectionSource,
} from '../src/core/playlist/DiscoverCatalog';
import { getSimilarSeed, loadSimilarTracks } from '../src/services/similarTracksService';
import {
  CoverImage,
  DesktopPageShell,
  LocatePlayingButton,
  TrackRow,
  useScrollLocateVisibility,
} from '../src/components';
import { useResponsive, useTheme } from '../src/theme';
import { useSettingsStore } from '../src/store/settingsStore';
import { openAuraPlayer } from '../src/services/auraPlayerController';
import { radii, spacing, typeScale, touchTarget } from '../src/theme/tokens';
import { useLibraryStore } from '../src/store/libraryStore';
import { useDownloadStore } from '../src/store/downloadStore';
import { usePlayerStore } from '../src/store/playerStore';
import { useSyncStore } from '../src/store/syncStore';
import { playTrack } from '../src/services/playbackService';
import { getDownloadManager } from '../src/services/downloadService';
import {
  enrichMissingTrackCovers,
  needsCoverEnrichment,
  repairBrokenTrackCover,
  resolveTrackCoversBatch,
} from '../src/services/coverEnrichService';
import { isUnreliableCoverUrl } from '../src/utils/coverUrl';

const TRACK_ROW_HEIGHT = 64;

export default function CollectionScreen(): React.ReactElement {
  const router = useRouter();
  const params = useLocalSearchParams<{
    id?: string;
    source?: string;
    sourceId?: string;
    title?: string;
    subtitle?: string;
    coverUrl?: string;
  }>();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { isDesktop, contentWidth, contentPadding } = useResponsive();
  const innerDesktopWidth = Math.min(1160, Math.max(480, contentWidth - contentPadding * 2));
  const favorites = useLibraryStore((s) => s.favorites);
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite);
  const addFavorites = useLibraryStore((s) => s.addFavorites);
  const importPlaylist = useLibraryStore((s) => s.importPlaylist);
  const downloadRecords = useDownloadStore((s) => s.records);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const scrollRef = useRef<ScrollView>(null);
  const flatListRef = useRef<FlatList<UnifiedTrack>>(null);
  const listYRef = useRef(0);
  const { visible: locateVisible, notifyScroll } = useScrollLocateVisibility(2400);

  const isSimilar = params.source === 'similar';
  const source = (params.source as DiscoverCollectionSource) || 'netease-chart';
  const sourceId = typeof params.sourceId === 'string' ? params.sourceId : '';
  const initialCollection: DiscoverCollection = {
    id: typeof params.id === 'string' ? params.id : `${source}:${sourceId}`,
    source,
    sourceId,
    title: typeof params.title === 'string' ? params.title : '精选合集',
    subtitle: typeof params.subtitle === 'string' ? params.subtitle : '',
    coverUrl: typeof params.coverUrl === 'string' && params.coverUrl ? params.coverUrl : undefined,
  };

  const [collection, setCollection] = useState<DiscoverCollection>(initialCollection);
  const [tracks, setTracks] = useState<UnifiedTrack[]>([]);
  const [visibleCount, setVisibleCount] = useState(30);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const enrichedKeysRef = useRef<Set<string>>(new Set());
  const tracksRef = useRef<UnifiedTrack[]>([]);
  tracksRef.current = tracks;

  const favoriteKeySet = React.useMemo(
    () => new Set(favorites.map((t) => t.canonicalKey)),
    [favorites],
  );
  const downloadStatusMap = React.useMemo(
    () => new Map(downloadRecords.map((r) => [r.canonicalKey, r.status])),
    [downloadRecords],
  );

  const load = useCallback(
    async (forceRefresh = false) => {
      if (!sourceId) {
        setError('合集参数缺失');
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        if (isSimilar) {
          const seed = getSimilarSeed(sourceId);
          if (!seed) {
            setError('未找到对应的参考歌曲，请从播放器详情页重新进入');
            return;
          }
          const result = await loadSimilarTracks(seed, { forceRefresh });
          const subtitle =
            result.source === 'simi-song'
              ? `基于「${seed.meta.artists.join(' / ')}」相似曲风推荐`
              : result.source === 'simi-playlist'
                ? `根据同好歌单共现精选 · ${seed.meta.artists.join(' / ')}`
                : result.source === 'artist-fallback'
                  ? `来自「${seed.meta.artists.join(' / ')}」相关推荐`
                  : result.tracks.length > 0
                    ? `综合相似歌曲与歌单共现推荐`
                    : '暂未找到相似歌曲，可稍后重试';
          enrichedKeysRef.current = new Set();
          setCollection({
            id: `similar:${seed.canonicalKey}`,
            source,
            sourceId: seed.canonicalKey,
            title: `相似于「${seed.meta.title}」`,
            subtitle,
            coverUrl: seed.meta.coverUrl || result.tracks[0]?.meta.coverUrl,
            trackCount: result.tracks.length,
          });
          setTracks(result.tracks);
          setVisibleCount(30);
          return;
        }
        const detail = await fetchDiscoverCollectionDetail(initialCollection, { forceRefresh });
        enrichedKeysRef.current = new Set();
        setCollection(detail.collection);
        setTracks(detail.tracks);
        setVisibleCount(30);
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载合集失败，请稍后重试');
      } finally {
        setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isSimilar, source, sourceId],
  );

  useEffect(() => {
    void load(false);
  }, [load]);

  // Automatically enrich ALL visible tracks whenever the list loads or expands
  // (via "加载更多" or "定位当前播放"), covering Kuwo, Netease, QQ, and fallback sources.
  useEffect(() => {
    if (tracksRef.current.length === 0) return;
    const pending = tracksRef.current
      .slice(0, visibleCount)
      .filter(
        (t) =>
          needsCoverEnrichment(t) &&
          !enrichedKeysRef.current.has(t.canonicalKey),
      );
    if (pending.length === 0) return;

    for (const t of pending) enrichedKeysRef.current.add(t.canonicalKey);
    const controller = new AbortController();

    void resolveTrackCoversBatch(pending, {
      signal: controller.signal,
      allowSearchFallback: true,
      maxSearchFallback: 20,
      onBatchResolved: (batch) => {
        if (controller.signal.aborted) return;
        setTracks((prev) => {
          let changed = false;
          const next = prev.map((item) => {
            const found = batch[item.canonicalKey];
            if (!found || (!needsCoverEnrichment(item) && item.meta.coverUrl === found)) {
              return item;
            }
            if (!needsCoverEnrichment(item)) return item;
            changed = true;
            return { ...item, meta: { ...item.meta, coverUrl: found } };
          });
          return changed ? next : prev;
        });
      },
    });

    return () => {
      controller.abort();
    };
  }, [tracks.length, visibleCount, source, sourceId]);

  const handleTrackCoverFailed = useCallback((failedTrack: UnifiedTrack) => {
    void repairBrokenTrackCover(failedTrack).then((nextCover) => {
      if (!nextCover) return;
      setTracks((prev) =>
        prev.map((item) =>
          item.canonicalKey === failedTrack.canonicalKey
            ? { ...item, meta: { ...item.meta, coverUrl: nextCover } }
            : item,
        ),
      );
    });
  }, []);

  const handlePlayAll = () => {
    if (tracks.length === 0) return;
    playTrack(tracks[0], tracks);
  };

  const handleFavoriteAll = () => {
    if (tracks.length === 0) return;
    const added = addFavorites(tracks);
    if (added > 0) {
      useSyncStore.getState().markDirty(`favorites:${Date.now()}`);
      void enrichMissingTrackCovers(tracks, tracks.length);
      Alert.alert('已全部喜欢', `已将 ${added} 首新歌曲加入「我喜欢的音乐」`);
    } else {
      Alert.alert('已全部喜欢', '当前合集里的歌曲都已经在「我喜欢的音乐」中了');
    }
  };

  const handleSaveAsPlaylist = () => {
    if (tracks.length === 0) return;
    const saved = importPlaylist(collection.title, tracks);
    useSyncStore.getState().markDirty(`playlist:${saved.id}`);
    void enrichMissingTrackCovers(tracks, tracks.length);
    Alert.alert('已收藏歌单', `已保存「${saved.name}」（共 ${saved.tracks.length} 首）到音乐库`);
  };

  const coverUri =
    (collection.coverUrl && !isUnreliableCoverUrl(collection.coverUrl)
      ? collection.coverUrl
      : undefined) ??
    tracks.find((t) => Boolean(t.meta.coverUrl) && !isUnreliableCoverUrl(t.meta.coverUrl))?.meta
      .coverUrl ??
    collection.coverUrl ??
    tracks.find((t) => Boolean(t.meta.coverUrl))?.meta.coverUrl;
  const currentTrackIndex = React.useMemo(
    () =>
      currentTrack
        ? tracks.findIndex((t) => t.canonicalKey === currentTrack.canonicalKey)
        : -1,
    [currentTrack, tracks],
  );

  const visibleTracks = useMemo(
    () => (loading || error ? [] : tracks.slice(0, visibleCount)),
    [error, loading, tracks, visibleCount],
  );

  const handleTrackPress = useCallback((track: UnifiedTrack) => {
    playTrack(track, tracksRef.current);
  }, []);

  const handleToggleFavorite = useCallback(
    (track: UnifiedTrack) => {
      toggleFavorite(track);
    },
    [toggleFavorite],
  );

  const handleDownloadTrack = useCallback((track: UnifiedTrack) => {
    getDownloadManager().enqueue(track);
  }, []);

  const renderMobileTrackItem = useCallback(
    ({ item, index }: ListRenderItemInfo<UnifiedTrack>) => {
      const isFirst = index === 0;
      const isLast = index === visibleTracks.length - 1;
      return (
        <View
          style={[
            styles.mobileRowWrap,
            {
              backgroundColor: colors.bgCell,
              borderColor: colors.separator,
              borderTopWidth: isFirst ? StyleSheet.hairlineWidth : 0,
              borderBottomWidth: isLast ? StyleSheet.hairlineWidth : 0,
              borderTopLeftRadius: isFirst ? radii.lg : 0,
              borderTopRightRadius: isFirst ? radii.lg : 0,
              borderBottomLeftRadius: isLast ? radii.lg : 0,
              borderBottomRightRadius: isLast ? radii.lg : 0,
            },
          ]}
        >
          <TrackRow
            track={item}
            showSourceBadge={false}
            onPress={() => handleTrackPress(item)}
            isFavorite={favoriteKeySet.has(item.canonicalKey)}
            onToggleFavorite={() => handleToggleFavorite(item)}
            downloadStatus={downloadStatusMap.get(item.canonicalKey)}
            onDownload={() => handleDownloadTrack(item)}
            onCoverFailed={handleTrackCoverFailed}
          />
        </View>
      );
    },
    [
      colors.bgCell,
      colors.separator,
      downloadStatusMap,
      favoriteKeySet,
      handleDownloadTrack,
      handleToggleFavorite,
      handleTrackCoverFailed,
      handleTrackPress,
      visibleTracks.length,
    ],
  );

  const keyExtractor = useCallback(
    (item: UnifiedTrack, idx: number) =>
      `${item.canonicalKey}_${item.primaryBinding.sourceTrackId}_${idx}`,
    [],
  );

  const getItemLayout = useCallback(
    (_data: ArrayLike<UnifiedTrack> | null | undefined, index: number) => ({
      length: TRACK_ROW_HEIGHT,
      offset: TRACK_ROW_HEIGHT * index,
      index,
    }),
    [],
  );

  const handleLocateCurrentTrack = () => {
    if (currentTrackIndex < 0) return;
    const needsExpand = currentTrackIndex >= visibleCount;
    if (needsExpand) {
      setVisibleCount(currentTrackIndex + 20);
    }
    const doScroll = () => {
      if (!isDesktop) {
        flatListRef.current?.scrollToIndex({
          index: currentTrackIndex,
          animated: true,
          viewPosition: 0.35,
        });
        return;
      }
      const targetY = Math.max(0, listYRef.current + currentTrackIndex * 64 - 120);
      scrollRef.current?.scrollTo({ y: targetY, animated: true });
    };
    if (needsExpand) {
      setTimeout(doScroll, 80);
    } else {
      doScroll();
    }
  };

  const mobileHeaderElement = (
    <View style={styles.mobileHeaderWrap}>
      <View
        style={[
          styles.heroCard,
          { backgroundColor: colors.bgCell, borderColor: colors.separator },
        ]}
      >
        <CoverImage
          uri={coverUri}
          fallbackUris={tracks.slice(0, 8).map((t) => t.meta.coverUrl)}
          style={styles.cover}
          fallbackStyle={styles.coverFallback}
          fallbackIcon="musical-notes"
          fallbackIconSize={44}
          fallbackIconColor={colors.label2}
        />
        <View style={styles.heroMeta}>
          <Text
            allowFontScaling
            numberOfLines={2}
            style={[styles.title, { color: colors.label }]}
          >
            {collection.title}
          </Text>
          {collection.subtitle ? (
            <Text allowFontScaling numberOfLines={2} style={[styles.subtitle, { color: colors.label2 }]}>
              {collection.subtitle}
            </Text>
          ) : null}
          <Text allowFontScaling style={[styles.countText, { color: colors.label2 }]}>
            {loading ? '正在加载曲目…' : `共 ${tracks.length} 首歌曲`}
          </Text>
        </View>
      </View>

      {tracks.length > 0 ? (
        <View style={styles.actionRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="播放全部"
            onPress={handlePlayAll}
            style={[styles.primaryAction, { backgroundColor: colors.accentFill }]}
          >
            <Ionicons name="play" size={18} color={colors.onAccent} />
            <Text allowFontScaling style={[styles.primaryActionText, { color: colors.onAccent }]}>
              播放全部
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="全部喜欢"
            onPress={handleFavoriteAll}
            style={[styles.secondaryAction, { backgroundColor: colors.fillSecondary }]}
          >
            <Ionicons name="heart-outline" size={18} color={colors.accentText} />
            <Text allowFontScaling style={[styles.secondaryActionText, { color: colors.label }]}>
              全部喜欢
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="存为歌单"
            onPress={handleSaveAsPlaylist}
            style={[styles.secondaryAction, { backgroundColor: colors.fillSecondary }]}
          >
            <Ionicons name="bookmark-outline" size={18} color={colors.label} />
            <Text allowFontScaling style={[styles.secondaryActionText, { color: colors.label }]}>
              收藏歌单
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );

  const mobileEmptyElement = loading ? (
    <View style={styles.centerBlock}>
      <ActivityIndicator color={colors.accentText} />
      <Text allowFontScaling style={[styles.hintText, { color: colors.label2 }]}>
        正在加载合集曲目…
      </Text>
    </View>
  ) : error ? (
    <View style={styles.centerBlock}>
      <Ionicons name="cloud-offline-outline" size={30} color={colors.label2} />
      <Text allowFontScaling style={[styles.hintText, { color: colors.label2 }]}>
        {error}
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={() => void load(true)}
        style={[styles.retryButton, { backgroundColor: colors.fillSecondary }]}
      >
        <Text allowFontScaling style={[styles.retryText, { color: colors.accentText }]}>
          重新加载
        </Text>
      </Pressable>
    </View>
  ) : (
    <View style={styles.centerBlock}>
      <Text allowFontScaling style={[styles.hintText, { color: colors.label2 }]}>
        该合集暂无曲目
      </Text>
    </View>
  );

  const mobileFooterElement =
    !loading && !error && visibleCount < tracks.length ? (
      <View style={styles.mobileFooterWrap}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="加载更多歌曲"
          onPress={() => {
            setVisibleCount((prev) => prev + 200);
          }}
          style={[styles.loadMoreButton, { backgroundColor: colors.fillSecondary }]}
        >
          <Text allowFontScaling style={[styles.loadMoreText, { color: colors.accentText }]}>
            加载更多（剩余 {tracks.length - visibleCount} 首）
          </Text>
        </Pressable>
      </View>
    ) : null;

  const usePlainScrollForMobile = isSimilar || visibleTracks.length <= 40;

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else if (isSimilar) {
      const useAura =
        (Platform.OS === 'android' || Platform.OS === 'ios') &&
        !isDesktop &&
        useSettingsStore.getState().playerDismissAnimation === 'aura';
      if (useAura) {
        router.replace('/(tabs)/discover');
        setTimeout(() => openAuraPlayer(true), 80);
      } else {
        router.replace('/player');
      }
    } else {
      router.replace('/(tabs)/discover');
    }
  }, [isDesktop, isSimilar, router]);

  return (
    <DesktopPageShell activeKey="discover">
    <View
      style={[
        styles.safe,
        {
          backgroundColor: colors.bgGrouped,
          paddingTop: insets.top,
          paddingBottom: isDesktop ? insets.bottom : 0,
        },
      ]}
    >
      <View style={[styles.topBar, isDesktop && { paddingHorizontal: contentPadding }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="返回"
          onPress={handleBack}
          style={styles.backButton}
        >
          <Ionicons name="chevron-back" size={26} color={colors.label} />
        </Pressable>
        <Text allowFontScaling numberOfLines={1} style={[styles.topTitle, { color: colors.label }]}>
          {collection.title}
        </Text>
        <View style={styles.backButton} />
      </View>

      {!isDesktop && usePlainScrollForMobile ? (
        <ScrollView
          ref={scrollRef}
          style={[styles.mobileList, { backgroundColor: colors.bgGrouped }]}
          contentContainerStyle={{
            paddingBottom: 118 + insets.bottom,
          }}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          onScroll={notifyScroll}
          onScrollBeginDrag={notifyScroll}
          scrollEventThrottle={100}
        >
          {mobileHeaderElement}
          {visibleTracks.length === 0
            ? mobileEmptyElement
            : visibleTracks.map((item, index) => (
                <React.Fragment key={keyExtractor(item, index)}>
                  {renderMobileTrackItem({
                    item,
                    index,
                    separators: {
                      highlight: () => undefined,
                      unhighlight: () => undefined,
                      updateProps: () => undefined,
                    },
                  })}
                </React.Fragment>
              ))}
          {mobileFooterElement}
        </ScrollView>
      ) : !isDesktop ? (
        <FlatList
          ref={flatListRef}
          style={[styles.mobileList, { backgroundColor: colors.bgGrouped }]}
          data={visibleTracks}
          renderItem={renderMobileTrackItem}
          keyExtractor={keyExtractor}
          getItemLayout={getItemLayout}
          ListHeaderComponent={mobileHeaderElement}
          ListEmptyComponent={mobileEmptyElement}
          ListFooterComponent={mobileFooterElement}
          contentContainerStyle={{
            paddingBottom: 118 + insets.bottom,
          }}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          initialNumToRender={10}
          maxToRenderPerBatch={8}
          updateCellsBatchingPeriod={40}
          windowSize={5}
          removeClippedSubviews={false}
          onScroll={notifyScroll}
          onScrollBeginDrag={notifyScroll}
          scrollEventThrottle={100}
          onScrollToIndexFailed={(info) => {
            flatListRef.current?.scrollToOffset({
              offset: Math.max(0, info.averageItemLength * info.index),
              animated: true,
            });
          }}
        />
      ) : (
      <ScrollView
        ref={scrollRef}
        onScroll={notifyScroll}
        onScrollBeginDrag={notifyScroll}
        scrollEventThrottle={100}
        contentContainerStyle={[
          styles.content,
          isDesktop && {
            paddingHorizontal: contentPadding,
            paddingBottom: spacing.xxxl,
            alignItems: 'center',
          },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <View style={[styles.pageWrap, isDesktop && { width: innerDesktopWidth }]}>
        <View
          style={[
            styles.heroCard,
            isDesktop && styles.heroCardDesktop,
            { backgroundColor: colors.bgCell, borderColor: colors.separator },
          ]}
        >
          <CoverImage
            uri={coverUri}
            fallbackUris={tracks.slice(0, 8).map((t) => t.meta.coverUrl)}
            style={[styles.cover, isDesktop && styles.coverDesktop]}
            fallbackStyle={styles.coverFallback}
            fallbackIcon="musical-notes"
            fallbackIconSize={isDesktop ? 56 : 44}
            fallbackIconColor={colors.label2}
          />
          <View style={styles.heroMeta}>
            <Text
              allowFontScaling
              numberOfLines={2}
              style={[styles.title, isDesktop && styles.titleDesktop, { color: colors.label }]}
            >
              {collection.title}
            </Text>
            {collection.subtitle ? (
              <Text allowFontScaling numberOfLines={2} style={[styles.subtitle, { color: colors.label2 }]}>
                {collection.subtitle}
              </Text>
            ) : null}
            <Text allowFontScaling style={[styles.countText, { color: colors.label2 }]}>
              {loading ? '正在加载曲目…' : `共 ${tracks.length} 首歌曲`}
            </Text>
            {isDesktop && tracks.length > 0 ? (
              <View style={styles.actionRowDesktop}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="播放全部"
                  onPress={handlePlayAll}
                  style={[styles.primaryActionDesktop, { backgroundColor: colors.accentFill }]}
                >
                  <Ionicons name="play" size={18} color={colors.onAccent} />
                  <Text allowFontScaling style={[styles.primaryActionText, { color: colors.onAccent }]}>
                    播放全部
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="全部喜欢"
                  onPress={handleFavoriteAll}
                  style={[styles.secondaryActionDesktop, { backgroundColor: colors.fillSecondary }]}
                >
                  <Ionicons name="heart-outline" size={18} color={colors.accentText} />
                  <Text allowFontScaling style={[styles.secondaryActionText, { color: colors.label }]}>
                    全部喜欢
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="存为歌单"
                  onPress={handleSaveAsPlaylist}
                  style={[styles.secondaryActionDesktop, { backgroundColor: colors.fillSecondary }]}
                >
                  <Ionicons name="bookmark-outline" size={18} color={colors.label} />
                  <Text allowFontScaling style={[styles.secondaryActionText, { color: colors.label }]}>
                    收藏歌单
                  </Text>
                </Pressable>
              </View>
            ) : null}
          </View>
        </View>

        {!isDesktop && tracks.length > 0 ? (
          <View style={styles.actionRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="播放全部"
              onPress={handlePlayAll}
              style={[styles.primaryAction, { backgroundColor: colors.accentFill }]}
            >
              <Ionicons name="play" size={18} color={colors.onAccent} />
              <Text allowFontScaling style={[styles.primaryActionText, { color: colors.onAccent }]}>
                播放全部
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="全部喜欢"
              onPress={handleFavoriteAll}
              style={[styles.secondaryAction, { backgroundColor: colors.fillSecondary }]}
            >
              <Ionicons name="heart-outline" size={18} color={colors.accentText} />
              <Text allowFontScaling style={[styles.secondaryActionText, { color: colors.label }]}>
                全部喜欢
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="存为歌单"
              onPress={handleSaveAsPlaylist}
              style={[styles.secondaryAction, { backgroundColor: colors.fillSecondary }]}
            >
              <Ionicons name="bookmark-outline" size={18} color={colors.label} />
              <Text allowFontScaling style={[styles.secondaryActionText, { color: colors.label }]}>
                收藏歌单
              </Text>
            </Pressable>
          </View>
        ) : null}

        {loading ? (
          <View style={styles.centerBlock}>
            <ActivityIndicator color={colors.accentText} />
            <Text allowFontScaling style={[styles.hintText, { color: colors.label2 }]}>
              正在加载合集曲目…
            </Text>
          </View>
        ) : error ? (
          <View style={styles.centerBlock}>
            <Ionicons name="cloud-offline-outline" size={30} color={colors.label2} />
            <Text allowFontScaling style={[styles.hintText, { color: colors.label2 }]}>
              {error}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => void load(true)}
              style={[styles.retryButton, { backgroundColor: colors.fillSecondary }]}
            >
              <Text allowFontScaling style={[styles.retryText, { color: colors.accentText }]}>
                重新加载
              </Text>
            </Pressable>
          </View>
        ) : tracks.length === 0 ? (
          <View style={styles.centerBlock}>
            <Text allowFontScaling style={[styles.hintText, { color: colors.label2 }]}>
              该合集暂无曲目
            </Text>
          </View>
        ) : (
          <View
            style={styles.listWrap}
            onLayout={(e) => {
              listYRef.current = e.nativeEvent.layout.y;
            }}
          >
            <View style={[styles.listCard, { backgroundColor: colors.bgCell, borderColor: colors.separator }]}>
              {tracks.slice(0, visibleCount).map((track, idx) => (
                <TrackRow
                  key={`${track.canonicalKey}_${track.primaryBinding.sourceTrackId}_${idx}`}
                  track={track}
                  showSourceBadge={false}
                  onPress={() => playTrack(track, tracks)}
                  isFavorite={favoriteKeySet.has(track.canonicalKey)}
                  onToggleFavorite={() => toggleFavorite(track)}
                  downloadStatus={downloadStatusMap.get(track.canonicalKey)}
                  onDownload={() => {
                    getDownloadManager().enqueue(track);
                  }}
                  onCoverFailed={handleTrackCoverFailed}
                />
              ))}
            </View>
            {visibleCount < tracks.length ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="加载更多歌曲"
                onPress={() => {
                  setVisibleCount((prev) => prev + 200);
                }}
                style={[styles.loadMoreButton, { backgroundColor: colors.fillSecondary }]}
              >
                <Text allowFontScaling style={[styles.loadMoreText, { color: colors.accentText }]}>
                  加载更多（剩余 {tracks.length - visibleCount} 首）
                </Text>
              </Pressable>
            ) : null}
          </View>
        )}
        </View>
      </ScrollView>
      )}

      <LocatePlayingButton
        visible={currentTrackIndex >= 0 && locateVisible}
        onPress={handleLocateCurrentTrack}
        bottomOffset={isDesktop ? 28 : Math.max(12, insets.bottom + 8) + 84}
        rightOffset={isDesktop ? 28 : 18}
      />
    </View>
    </DesktopPageShell>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  mobileList: { flex: 1 },
  mobileHeaderWrap: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
    gap: spacing.md,
  },
  mobileRowWrap: {
    marginHorizontal: spacing.lg,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderRightWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  mobileFooterWrap: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 52,
    paddingHorizontal: spacing.sm,
  },
  backButton: {
    width: touchTarget.minWidth,
    height: touchTarget.minHeight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topTitle: {
    flex: 1,
    ...typeScale.headline,
    textAlign: 'center',
  },
  content: {
    paddingHorizontal: spacing.lg,
    paddingBottom: 120,
    gap: spacing.md,
  },
  pageWrap: {
    width: '100%',
    gap: spacing.md,
  },
  heroCard: {
    flexDirection: 'row',
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
  },
  heroCardDesktop: {
    padding: spacing.xl,
    gap: spacing.xl,
  },
  cover: {
    width: 104,
    height: 104,
    borderRadius: radii.md,
  },
  coverDesktop: {
    width: 172,
    height: 172,
    borderRadius: radii.lg,
  },
  coverFallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroMeta: {
    flex: 1,
    gap: 6,
  },
  title: {
    ...typeScale.title3,
    fontWeight: '700',
  },
  titleDesktop: {
    ...typeScale.title1,
    fontWeight: '700',
  },
  actionRowDesktop: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  primaryActionDesktop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 42,
    borderRadius: radii.md,
    paddingHorizontal: spacing.xl,
  },
  secondaryActionDesktop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 42,
    borderRadius: radii.md,
    paddingHorizontal: spacing.lg,
  },
  subtitle: {
    ...typeScale.footnote,
  },
  countText: {
    ...typeScale.caption1,
  },
  actionRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  primaryAction: {
    flex: 1.2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: touchTarget.minHeight,
    borderRadius: radii.md,
    paddingHorizontal: spacing.sm,
  },
  primaryActionText: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  secondaryAction: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    minHeight: touchTarget.minHeight,
    borderRadius: radii.md,
    paddingHorizontal: spacing.sm,
  },
  secondaryActionText: {
    ...typeScale.footnote,
    fontWeight: '600',
  },
  centerBlock: {
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.xxxl,
  },
  hintText: {
    ...typeScale.footnote,
    textAlign: 'center',
  },
  retryButton: {
    minHeight: touchTarget.minHeight,
    paddingHorizontal: spacing.xl,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  retryText: {
    ...typeScale.body,
    fontWeight: '600',
  },
  listWrap: {
    gap: spacing.sm,
  },
  listCard: {
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  loadMoreButton: {
    minHeight: touchTarget.minHeight,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadMoreText: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  miniWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 12,
  },
});
