import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  FlatList,
  InteractionManager,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ListRenderItemInfo,
  type ViewToken,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { DownloadRecord, UnifiedTrack } from '../src/core/models';
import {
  AddTracksPickerModal,
  CoverImage,
  DownloadRow,
  GlassSurface,
  LocatePlayingButton,
  ReorderTracksModal,
  TapFeedbackOverlay,
  TrackRow,
  getDownloadRecordCovers,
  trackFromDownloadRecord,
  type TrackPickerSource,
  useScrollLocateVisibility,
  useTapFeedback,
} from '../src/components';
import { useTheme } from '../src/theme';
import { radii, spacing, typeScale, touchTarget } from '../src/theme/tokens';
import { useLibraryStore } from '../src/store/libraryStore';
import { useDownloadStore } from '../src/store/downloadStore';
import { usePlayerStore } from '../src/store/playerStore';
import { useSyncStore } from '../src/store/syncStore';
import { getDownloadManager } from '../src/services/downloadService';
import { playTrack, setShuffle } from '../src/services/playbackService';
import {
  enrichMissingTrackCovers,
  needsCoverEnrichment,
} from '../src/services/coverEnrichService';
import { isUnreliableCoverUrl } from '../src/utils/coverUrl';

type DetailKind = 'favorites' | 'playlist' | 'downloads' | 'recent';

type DetailListItem =
  | { kind: 'track'; track: UnifiedTrack; key: string }
  | { kind: 'download'; record: DownloadRecord; key: string };

const EMPTY_COVER_MAP = new Map<string, string>();
const EMPTY_KEY_SET = new Set<string>();
const TRACK_ROW_HEIGHT = 64;
const DOWNLOAD_ROW_HEIGHT = 68;

function collectTrackCovers(tracks: UnifiedTrack[], limit = 8): string[] {
  const reliable: string[] = [];
  const fallback: string[] = [];
  for (const track of tracks) {
    const url = track.meta.coverUrl?.trim();
    if (!url) continue;
    if (!isUnreliableCoverUrl(url)) {
      if (!reliable.includes(url)) {
        reliable.push(url);
        if (reliable.length >= limit) return reliable;
      }
    } else if (!fallback.includes(url) && fallback.length < limit) {
      fallback.push(url);
    }
  }
  return [...reliable, ...fallback].slice(0, limit);
}

export default function LibraryDetailScreen(): React.ReactElement {
  const router = useRouter();
  const params = useLocalSearchParams<{
    kind?: string;
    playlistId?: string;
  }>();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();

  const kind: DetailKind =
    params.kind === 'favorites' ||
    params.kind === 'playlist' ||
    params.kind === 'downloads' ||
    params.kind === 'recent'
      ? params.kind
      : 'favorites';
  const playlistId = typeof params.playlistId === 'string' ? params.playlistId : '';

  const favorites = useLibraryStore((s) => s.favorites);
  const favoritesCoverUrl = useLibraryStore((s) => s.favoritesCoverUrl);
  const playlists = useLibraryStore((s) => s.playlists);
  const recentTracks = useLibraryStore((s) => s.recentTracks);
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite);
  const addFavorites = useLibraryStore((s) => s.addFavorites);
  const setFavoritesCover = useLibraryStore((s) => s.setFavoritesCover);
  const renamePlaylist = useLibraryStore((s) => s.renamePlaylist);
  const setPlaylistCover = useLibraryStore((s) => s.setPlaylistCover);
  const deletePlaylist = useLibraryStore((s) => s.deletePlaylist);
  const addTrackToPlaylist = useLibraryStore((s) => s.addTrackToPlaylist);
  const removeTrackFromPlaylist = useLibraryStore((s) => s.removeTrackFromPlaylist);
  const reorderFavorite = useLibraryStore((s) => s.reorderFavorite);
  const reorderPlaylistTrack = useLibraryStore((s) => s.reorderPlaylistTrack);

  const downloadRecords = useDownloadStore((s) => s.records);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);

  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [actionSheetVisible, setActionSheetVisible] = useState(false);
  const [coverPickerVisible, setCoverPickerVisible] = useState(false);
  const [addTracksVisible, setAddTracksVisible] = useState(false);
  const [reorderVisible, setReorderVisible] = useState(false);
  const [renameVisible, setRenameVisible] = useState(false);
  const [renameInput, setRenameInput] = useState('');

  const flatListRef = useRef<FlatList<DetailListItem>>(null);
  const enrichedKeysRef = useRef<Set<string>>(new Set());
  const { visible: locateVisible, notifyScroll } = useScrollLocateVisibility(2400);
  const shuffleTap = useTapFeedback();
  const playAllTap = useTapFeedback();
  const reorderTap = useTapFeedback();

  const playlist = useMemo(
    () => (kind === 'playlist' ? playlists.find((p) => p.id === playlistId) : undefined),
    [kind, playlistId, playlists],
  );

  const libraryCoverMap = useMemo(() => {
    if (kind !== 'downloads') return EMPTY_COVER_MAP;
    const map = new Map<string, string>();
    for (const track of [
      ...favorites,
      ...playlists.flatMap((p) => p.tracks),
      ...recentTracks,
    ]) {
      const url = track.meta.coverUrl?.trim();
      if (url && !isUnreliableCoverUrl(url) && !map.has(track.canonicalKey)) {
        map.set(track.canonicalKey, url);
      }
    }
    return map;
  }, [favorites, kind, playlists, recentTracks]);

  const favoriteKeySet = useMemo(
    () => (kind === 'downloads' ? EMPTY_KEY_SET : new Set(favorites.map((t) => t.canonicalKey))),
    [favorites, kind],
  );

  const downloadStatusMap = useMemo(
    () =>
      kind === 'downloads'
        ? new Map()
        : new Map(downloadRecords.map((r) => [r.canonicalKey, r.status])),
    [downloadRecords, kind],
  );

  const normalizedQuery = query.trim().toLowerCase();
  const isFiltering = normalizedQuery.length > 0;

  const baseTracks: UnifiedTrack[] = useMemo(() => {
    if (kind === 'favorites') return favorites;
    if (kind === 'playlist') return playlist?.tracks ?? [];
    if (kind === 'recent') return recentTracks;
    return [];
  }, [favorites, kind, playlist, recentTracks]);

  const filteredTracks = useMemo(() => {
    if (kind === 'downloads') return [];
    if (!isFiltering) return baseTracks;
    return baseTracks.filter((track) => {
      const haystack = [
        track.meta.title,
        track.meta.artists.join(' '),
        track.meta.album ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(normalizedQuery);
    });
  }, [baseTracks, isFiltering, kind, normalizedQuery]);

  const filteredDownloads = useMemo(() => {
    if (kind !== 'downloads') return [];
    if (!isFiltering) return downloadRecords;
    return downloadRecords.filter((record) => {
      const haystack = [record.title, record.artists.join(' '), record.album ?? '']
        .join(' ')
        .toLowerCase();
      return haystack.includes(normalizedQuery);
    });
  }, [downloadRecords, isFiltering, kind, normalizedQuery]);

  const completedDownloads = useMemo(
    () => filteredDownloads.filter((r) => r.status === 'completed'),
    [filteredDownloads],
  );

  const listData: DetailListItem[] = useMemo(() => {
    if (kind === 'downloads') {
      return filteredDownloads.map((record) => ({
        kind: 'download' as const,
        record,
        key: record.canonicalKey,
      }));
    }
    return filteredTracks.map((track, idx) => ({
      kind: 'track' as const,
      track,
      key: `${track.canonicalKey}_${track.primaryBinding.sourceTrackId}_${idx}`,
    }));
  }, [filteredDownloads, filteredTracks, kind]);

  useEffect(() => {
    enrichedKeysRef.current = new Set();
  }, [kind, playlistId]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const task = InteractionManager.runAfterInteractions(() => {
      timer = setTimeout(() => {
        if (cancelled) return;
        if (kind === 'downloads') {
          const missing = downloadRecords
            .slice(0, 30)
            .filter(
              (r) =>
                isUnreliableCoverUrl(r.coverUrl) && !libraryCoverMap.has(r.canonicalKey),
            )
            .map((r) => trackFromDownloadRecord(r));
          if (missing.length > 0) {
            void enrichMissingTrackCovers(missing, Math.max(missing.length, 30));
          }
          return;
        }
        const initialSlice = baseTracks.slice(0, 30);
        const needEnrich = initialSlice.filter(
          (t) => needsCoverEnrichment(t) && !enrichedKeysRef.current.has(t.canonicalKey),
        );
        if (needEnrich.length > 0) {
          for (const t of needEnrich) enrichedKeysRef.current.add(t.canonicalKey);
          void enrichMissingTrackCovers(needEnrich, Math.max(needEnrich.length, 30));
        }
      }, 220);
    });
    return () => {
      cancelled = true;
      task.cancel();
      if (timer) clearTimeout(timer);
    };
  }, [baseTracks, downloadRecords, kind, libraryCoverMap]);

  const viewabilityConfigRef = useRef({
    itemVisiblePercentThreshold: 15,
    minimumViewTime: 120,
  });

  const onViewableItemsChangedRef = useRef(
    ({ viewableItems }: { viewableItems: ViewToken<DetailListItem>[] }) => {
      const pending: UnifiedTrack[] = [];
      for (const token of viewableItems) {
        const item = token.item;
        if (!item || item.kind !== 'track') continue;
        const track = item.track;
        if (
          needsCoverEnrichment(track) &&
          !enrichedKeysRef.current.has(track.canonicalKey)
        ) {
          enrichedKeysRef.current.add(track.canonicalKey);
          pending.push(track);
        }
      }
      if (pending.length > 0) {
        void enrichMissingTrackCovers(pending, Math.max(pending.length, 24));
      }
    },
  );

  const pageTitle =
    kind === 'favorites'
      ? '我喜欢的音乐'
      : kind === 'playlist'
        ? playlist?.name ?? '歌单'
        : kind === 'downloads'
          ? '本地下载'
          : '最近播放';

  const heroCoverCandidates = useMemo(() => {
    if (kind === 'downloads') {
      const out: string[] = [];
      for (const record of downloadRecords) {
        for (const uri of getDownloadRecordCovers(record, libraryCoverMap)) {
          if (!out.includes(uri)) {
            out.push(uri);
            if (out.length >= 8) return out;
          }
        }
      }
      return out;
    }
    return collectTrackCovers(baseTracks, 8);
  }, [baseTracks, downloadRecords, kind, libraryCoverMap]);

  const heroCoverUri =
    kind === 'favorites'
      ? favoritesCoverUrl ?? heroCoverCandidates[0]
      : kind === 'playlist'
        ? playlist?.coverUrl ?? heroCoverCandidates[0]
        : heroCoverCandidates[0];

  const heroFallbackIcon: keyof typeof Ionicons.glyphMap =
    kind === 'favorites'
      ? 'heart'
      : kind === 'playlist'
        ? 'albums-outline'
        : kind === 'downloads'
          ? 'download-outline'
          : 'time-outline';

  const canManageCollection = kind === 'favorites' || (kind === 'playlist' && Boolean(playlist));
  const canPickCover =
    canManageCollection && baseTracks.some((t) => Boolean(t.meta.coverUrl));
  const canReorder =
    canManageCollection && !isFiltering && baseTracks.length > 1;

  const coverCandidateTracks = useMemo(() => {
    if (!coverPickerVisible || !canManageCollection) return [];
    const seen = new Set<string>();
    const out: UnifiedTrack[] = [];
    for (const track of baseTracks) {
      const url = track.meta.coverUrl;
      if (!url || seen.has(url)) continue;
      seen.add(url);
      out.push(track);
    }
    return out;
  }, [baseTracks, canManageCollection, coverPickerVisible]);

  const addTrackSources: TrackPickerSource[] = useMemo(() => {
    if (!addTracksVisible || !canManageCollection) return [];
    const sources: TrackPickerSource[] = [];
    if (kind === 'playlist' && favorites.length > 0) {
      sources.push({ id: 'favorites', label: '我喜欢的音乐', tracks: favorites });
    }
    for (const pl of playlists) {
      if (kind === 'playlist' && pl.id === playlist?.id) continue;
      if (pl.tracks.length === 0) continue;
      sources.push({ id: `pl:${pl.id}`, label: pl.name, tracks: pl.tracks });
    }
    if (recentTracks.length > 0) {
      sources.push({ id: 'recent', label: '最近播放', tracks: recentTracks });
    }
    return sources;
  }, [addTracksVisible, canManageCollection, favorites, kind, playlist?.id, playlists, recentTracks]);

  const existingKeys = useMemo(
    () => (addTracksVisible ? new Set(baseTracks.map((t) => t.canonicalKey)) : EMPTY_KEY_SET),
    [addTracksVisible, baseTracks],
  );

  const playableTracksForActions = useMemo(() => {
    if (kind === 'downloads') {
      return completedDownloads.map((item) =>
        trackFromDownloadRecord(
          item,
          item.coverUrl ?? libraryCoverMap.get(item.canonicalKey),
        ),
      );
    }
    return filteredTracks;
  }, [completedDownloads, filteredTracks, kind, libraryCoverMap]);

  const handlePlayAll = useCallback(() => {
    if (playableTracksForActions.length === 0) return;
    playAllTap.triggerTap();
    setShuffle(false);
    playTrack(playableTracksForActions[0], playableTracksForActions);
  }, [playAllTap, playableTracksForActions]);

  const handleShufflePlay = useCallback(() => {
    if (playableTracksForActions.length === 0) return;
    shuffleTap.triggerTap();
    setShuffle(true);
    const randomIndex = Math.floor(Math.random() * playableTracksForActions.length);
    playTrack(playableTracksForActions[randomIndex], playableTracksForActions);
  }, [playableTracksForActions, shuffleTap]);

  const handleFavoriteAllPlaylist = useCallback(() => {
    if (!playlist || playlist.tracks.length === 0) return;
    const added = addFavorites(playlist.tracks);
    if (added > 0) {
      useSyncStore.getState().markDirty(`favorites:${Date.now()}`);
      Alert.alert(
        '已全部喜欢',
        `已将「${playlist.name}」中 ${added} 首新歌曲加入「我喜欢的音乐」`,
      );
    } else {
      Alert.alert(
        '已全部喜欢',
        `「${playlist.name}」里的歌曲都已经在「我喜欢的音乐」中了`,
      );
    }
  }, [addFavorites, playlist]);

  const confirmDeletePlaylist = useCallback(() => {
    if (!playlist) return;
    Alert.alert('删除歌单', `确定删除「${playlist.name}」吗？`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          deletePlaylist(playlist.id);
          router.back();
        },
      },
    ]);
  }, [deletePlaylist, playlist, router]);

  const currentTrackIndex = useMemo(() => {
    const key = currentTrack?.canonicalKey;
    if (!key) return -1;
    if (kind === 'downloads') {
      return filteredDownloads.findIndex((r) => r.canonicalKey === key);
    }
    return filteredTracks.findIndex((t) => t.canonicalKey === key);
  }, [currentTrack?.canonicalKey, filteredDownloads, filteredTracks, kind]);

  const handleLocateCurrentTrack = useCallback(() => {
    if (currentTrackIndex < 0) return;
    flatListRef.current?.scrollToIndex({
      index: currentTrackIndex,
      animated: true,
      viewPosition: 0.35,
    });
  }, [currentTrackIndex]);

  const totalCount =
    kind === 'downloads' ? downloadRecords.length : baseTracks.length;
  const shownCount = listData.length;

  const subtitleText = isFiltering
    ? `匹配 ${shownCount} / ${totalCount} 首`
    : `共 ${totalCount} 首歌曲`;

  const filteredTracksRef = useRef(filteredTracks);
  filteredTracksRef.current = filteredTracks;
  const filteredDownloadsRef = useRef(filteredDownloads);
  filteredDownloadsRef.current = filteredDownloads;

  const rowHeight = kind === 'downloads' ? DOWNLOAD_ROW_HEIGHT : TRACK_ROW_HEIGHT;
  const getItemLayout = useCallback(
    (_data: ArrayLike<DetailListItem> | null | undefined, index: number) => ({
      length: rowHeight,
      offset: rowHeight * index,
      index,
    }),
    [rowHeight],
  );

  const renderItem = useCallback(
    ({ item, index }: ListRenderItemInfo<DetailListItem>) => {
      const isFirst = index === 0;
      const isLast = index === listData.length - 1;
      const cardEdgeStyle = [
        styles.rowCardWrap,
        {
          backgroundColor: colors.bgCell,
          borderColor: colors.separator,
        },
        isFirst ? styles.rowCardFirst : null,
        isLast ? styles.rowCardLast : null,
      ];

      if (item.kind === 'download') {
        const record = item.record;
        const covers = getDownloadRecordCovers(record, libraryCoverMap);
        return (
          <View style={cardEdgeStyle}>
            <DownloadRow
              record={record}
              covers={covers}
              isCurrent={currentTrack?.canonicalKey === record.canonicalKey}
              isPlaying={isPlaying}
              hideBottomBorder={isLast}
              onPress={() => {
                const completedQueue = filteredDownloadsRef.current
                  .filter((r) => r.status === 'completed')
                  .map((r) =>
                    trackFromDownloadRecord(
                      r,
                      r.coverUrl ?? libraryCoverMap.get(r.canonicalKey),
                    ),
                  );
                const target =
                  completedQueue.find((t) => t.canonicalKey === record.canonicalKey) ??
                  trackFromDownloadRecord(
                    record,
                    record.coverUrl ?? libraryCoverMap.get(record.canonicalKey),
                  );
                playTrack(target, completedQueue.length > 0 ? completedQueue : [target]);
              }}
              onRetry={() => void getDownloadManager().retry(record.canonicalKey)}
              onDelete={() => void getDownloadManager().deleteDownload(record.canonicalKey)}
            />
          </View>
        );
      }

      const track = item.track;
      return (
        <View style={cardEdgeStyle}>
          <TrackRow
            track={track}
            showSourceBadge={false}
            onPress={() => playTrack(track, filteredTracksRef.current)}
            isFavorite={favoriteKeySet.has(track.canonicalKey)}
            onToggleFavorite={() => toggleFavorite(track)}
            downloadStatus={downloadStatusMap.get(track.canonicalKey)}
            onDownload={() => {
              getDownloadManager().enqueue(track);
            }}
            style={isLast ? styles.noBottomBorder : undefined}
          />
        </View>
      );
    },
    [
      colors.bgCell,
      colors.separator,
      kind === 'downloads' ? currentTrack?.canonicalKey : null,
      kind === 'downloads' ? isPlaying : false,
      downloadStatusMap,
      favoriteKeySet,
      kind,
      libraryCoverMap,
      listData.length,
      toggleFavorite,
    ],
  );

  const keyExtractor = useCallback((item: DetailListItem) => item.key, []);

  const currentCoverForPicker =
    kind === 'favorites' ? favoritesCoverUrl : playlist?.coverUrl;

  const isCurrentTrackInPlaylist =
    kind === 'playlist' &&
    Boolean(currentTrack) &&
    Boolean(playlist?.tracks.some((t) => t.canonicalKey === currentTrack?.canonicalKey));

  const headerElement =
    kind === 'recent' ? null : (
      <View style={styles.headerContent}>
        <View
          style={[
            styles.heroCard,
            { backgroundColor: colors.bgCell, borderColor: colors.separator },
          ]}
        >
          <Pressable
            accessibilityRole={canPickCover ? 'button' : undefined}
            accessibilityLabel={canPickCover ? '更换封面' : pageTitle}
            disabled={!canPickCover}
            onPress={() => setCoverPickerVisible(true)}
            style={styles.heroCoverWrap}
          >
            <CoverImage
              uri={heroCoverUri}
              fallbackUris={heroCoverCandidates}
              style={styles.heroCover}
              fallbackStyle={styles.heroCoverFallback}
              fallbackIcon={heroFallbackIcon}
              fallbackIconSize={40}
              fallbackIconColor={kind === 'favorites' ? colors.accentFill : colors.accentText}
            />
            {canPickCover ? (
              <View
                style={[
                  styles.heroCoverBadge,
                  { backgroundColor: 'rgba(0, 0, 0, 0.54)' },
                ]}
              >
                <Ionicons name="image-outline" size={12} color="#FFFFFF" />
              </View>
            ) : null}
          </Pressable>
          <View style={styles.heroMeta}>
            <Text
              allowFontScaling
              numberOfLines={2}
              style={[styles.heroTitle, { color: colors.label }]}
            >
              {pageTitle}
            </Text>
            <Text allowFontScaling style={[styles.heroSub, { color: colors.label2 }]}>
              {subtitleText}
            </Text>
            {kind === 'playlist' && currentTrack && !isCurrentTrackInPlaylist ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  if (!playlist) return;
                  addTrackToPlaylist(playlist.id, currentTrack);
                  useSyncStore.getState().markDirty(`playlist:${playlist.id}:${Date.now()}`);
                }}
                style={[styles.addCurrentPill, { backgroundColor: colors.fillSecondary }]}
              >
                <Ionicons name="add" size={14} color={colors.accentText} />
                <Text
                  allowFontScaling
                  numberOfLines={1}
                  style={[styles.addCurrentPillText, { color: colors.accentText }]}
                >
                  加入正在播放：{currentTrack.meta.title}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        {playableTracksForActions.length > 0 ? (
          <View style={styles.actionRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="播放全部"
              onPress={handlePlayAll}
              style={({ pressed }) => [
                styles.primaryAction,
                { backgroundColor: colors.accentFill },
                pressed ? styles.actionPressed : null,
              ]}
            >
              <Ionicons name="play" size={17} color={colors.onAccent} />
              <Text allowFontScaling style={[styles.primaryActionText, { color: colors.onAccent }]}>
                播放全部
              </Text>
              <TapFeedbackOverlay opacity={playAllTap.opacity} color="rgba(255,255,255,0.28)" />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="随机播放"
              onPress={handleShufflePlay}
              style={({ pressed }) => [
                styles.secondaryAction,
                { backgroundColor: colors.fillSecondary },
                pressed ? styles.actionPressed : null,
              ]}
            >
              <Ionicons name="shuffle" size={17} color={colors.label} />
              <Text allowFontScaling style={[styles.secondaryActionText, { color: colors.label }]}>
                随机播放
              </Text>
              <TapFeedbackOverlay opacity={shuffleTap.opacity} color={shuffleTap.overlayColor} />
            </Pressable>
            {canReorder ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="排序"
                onPress={() => {
                  reorderTap.triggerTap();
                  setReorderVisible(true);
                }}
                style={({ pressed }) => [
                  styles.compactAction,
                  { backgroundColor: colors.fillSecondary },
                  pressed ? styles.actionPressed : null,
                ]}
              >
                <Ionicons name="swap-vertical-outline" size={17} color={colors.label} />
                <Text allowFontScaling style={[styles.secondaryActionText, { color: colors.label }]}>
                  排序
                </Text>
                <TapFeedbackOverlay opacity={reorderTap.opacity} color={reorderTap.overlayColor} />
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>
    );

  const emptyElement = (
    <View style={styles.emptyWrap}>
      <GlassSurface style={styles.emptyCard} borderRadius={radii.lg}>
        <Ionicons name={heroFallbackIcon} size={28} color={colors.label2} />
        <Text allowFontScaling style={[styles.emptyText, { color: colors.label2 }]}>
          {isFiltering
            ? `未在当前列表中找到「${query.trim()}」`
            : kind === 'favorites'
              ? '还没有喜欢的歌曲，去发现页或歌单点亮红心吧'
              : kind === 'playlist'
                ? '歌单还没有歌曲，点击下方按钮即可添加'
                : kind === 'downloads'
                  ? '还没有本地下载，在歌曲列表点击下载按钮即可离线收听'
                  : '还没有播放记录'}
        </Text>
        {isFiltering ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => setQuery('')}
            style={[styles.emptyActionBtn, { backgroundColor: colors.fillSecondary }]}
          >
            <Text allowFontScaling style={[styles.emptyActionText, { color: colors.accentText }]}>
              清空搜索
            </Text>
          </Pressable>
        ) : canManageCollection ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => setAddTracksVisible(true)}
            style={[styles.emptyActionBtn, { backgroundColor: colors.accentFill }]}
          >
            <Text allowFontScaling style={[styles.emptyActionText, { color: colors.onAccent }]}>
              添加歌曲
            </Text>
          </Pressable>
        ) : null}
      </GlassSurface>
    </View>
  );

  const footerElement =
    kind === 'playlist' && playlist && playlist.tracks.length > 0 && !isFiltering ? (
      <View style={styles.footerActions}>
        <Pressable
          accessibilityRole="button"
          onPress={() => setAddTracksVisible(true)}
          style={[styles.footerBtn, { backgroundColor: colors.fillSecondary }]}
        >
          <Ionicons name="add-circle-outline" size={17} color={colors.accentText} />
          <Text allowFontScaling style={[styles.footerBtnText, { color: colors.accentText }]}>
            添加歌曲到歌单
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            const last = playlist.tracks[playlist.tracks.length - 1];
            if (!last) return;
            removeTrackFromPlaylist(playlist.id, last.canonicalKey);
          }}
          style={styles.removeLastBtn}
        >
          <Text allowFontScaling style={[styles.removeLastText, { color: colors.label2 }]}>
            移除最后一首
          </Text>
        </Pressable>
      </View>
    ) : null;

  return (
    <View style={[styles.safe, { backgroundColor: colors.bgGrouped, paddingTop: insets.top }]}>
      <View style={styles.topBar}>
        {searchOpen ? (
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭搜索"
              onPress={() => {
                setQuery('');
                setSearchOpen(false);
              }}
              style={styles.topIconBtn}
            >
              <Ionicons name="chevron-back" size={26} color={colors.label} />
            </Pressable>
            <View
              style={[
                styles.topSearchBar,
                { backgroundColor: colors.bgCell, borderColor: colors.separator },
              ]}
            >
              <Ionicons name="search" size={16} color={colors.label3} />
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder={
                  kind === 'downloads' ? '搜索已下载歌曲' : '搜索歌名、歌手或专辑'
                }
                placeholderTextColor={colors.label3}
                returnKeyType="search"
                autoFocus
                clearButtonMode="never"
                style={[
                  styles.searchInput,
                  { color: colors.label },
                  Platform.OS === 'web' ? ({ outlineStyle: 'none' } as never) : null,
                ]}
              />
              {isFiltering ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="清空列表搜索"
                  hitSlop={8}
                  onPress={() => setQuery('')}
                  style={styles.searchClear}
                >
                  <Ionicons name="close-circle" size={17} color={colors.label3} />
                </Pressable>
              ) : null}
            </View>
          </>
        ) : (
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="返回音乐库"
              onPress={() => router.back()}
              style={styles.topIconBtn}
            >
              <Ionicons name="chevron-back" size={26} color={colors.label} />
            </Pressable>
            <View pointerEvents="none" style={styles.topTitleOverlay}>
              <Text allowFontScaling numberOfLines={1} style={[styles.topTitle, { color: colors.label }]}>
                {pageTitle}
              </Text>
            </View>
            <View style={styles.topSpacer} />
            <View style={styles.topRightActions}>
              {kind !== 'recent' && totalCount > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="搜索当前列表"
                  onPress={() => setSearchOpen(true)}
                  style={styles.topIconBtn}
                >
                  <Ionicons name="search" size={21} color={colors.label} />
                </Pressable>
              ) : null}
              {canManageCollection ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="更多操作"
                  onPress={() => setActionSheetVisible(true)}
                  style={styles.topIconBtn}
                >
                  <Ionicons name="ellipsis-horizontal" size={22} color={colors.label} />
                </Pressable>
              ) : null}
              {(kind === 'recent' || totalCount === 0) && !canManageCollection ? (
                <View style={styles.topIconBtn} />
              ) : null}
            </View>
          </>
        )}
      </View>

      <FlatList
        ref={flatListRef}
        style={[styles.list, { backgroundColor: colors.bgGrouped }]}
        data={listData}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        getItemLayout={getItemLayout}
        ListHeaderComponent={headerElement}
        ListEmptyComponent={emptyElement}
        ListFooterComponent={footerElement}
        contentContainerStyle={{
          paddingTop: kind === 'recent' ? spacing.xs : 0,
          paddingBottom: 118 + insets.bottom,
        }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={9}
        maxToRenderPerBatch={6}
        updateCellsBatchingPeriod={40}
        windowSize={5}
        removeClippedSubviews={false}
        onScroll={notifyScroll}
        onScrollBeginDrag={notifyScroll}
        scrollEventThrottle={100}
        viewabilityConfig={viewabilityConfigRef.current}
        onViewableItemsChanged={onViewableItemsChangedRef.current}
        onScrollToIndexFailed={(info) => {
          flatListRef.current?.scrollToOffset({
            offset: Math.max(0, info.averageItemLength * info.index),
            animated: true,
          });
        }}
      />

      <LocatePlayingButton
        visible={currentTrackIndex >= 0 && locateVisible}
        onPress={handleLocateCurrentTrack}
        bottomOffset={Math.max(12, insets.bottom + 8) + 84}
        rightOffset={18}
      />

      {/* Action Sheet */}
      {actionSheetVisible && canManageCollection ? (
        <Modal
          visible
          transparent
          statusBarTranslucent
          animationType="fade"
          onRequestClose={() => setActionSheetVisible(false)}
        >
          <View style={styles.sheetRoot}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭更多操作"
              style={[styles.sheetBackdrop, { backgroundColor: colors.scrim }]}
              onPress={() => setActionSheetVisible(false)}
            />
            <GlassSurface
              style={[
                styles.sheetCard,
                { paddingBottom: Math.max(spacing.lg, insets.bottom + spacing.md) },
              ]}
              borderRadius={radii.lg}
              intensity={75}
            >
              <View style={[styles.sheetHandle, { backgroundColor: colors.separator }]} />
              <View style={[styles.sheetHeader, { borderBottomColor: colors.separator }]}>
                <CoverImage
                  uri={heroCoverUri}
                  fallbackUris={heroCoverCandidates}
                  style={styles.sheetThumb}
                  fallbackIcon={heroFallbackIcon}
                  fallbackIconSize={18}
                  fallbackIconColor={colors.accentText}
                />
                <View style={styles.sheetHeaderText}>
                  <Text
                    allowFontScaling
                    numberOfLines={1}
                    style={[styles.sheetTitle, { color: colors.label }]}
                  >
                    {pageTitle}
                  </Text>
                  <Text allowFontScaling style={[styles.sheetSub, { color: colors.label2 }]}>
                    {baseTracks.length} 首歌曲
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="关闭"
                  onPress={() => setActionSheetVisible(false)}
                  style={styles.topIconBtn}
                >
                  <Ionicons name="close" size={20} color={colors.label2} />
                </Pressable>
              </View>

              <View style={styles.sheetList}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setActionSheetVisible(false);
                    setAddTracksVisible(true);
                  }}
                  style={[styles.sheetRow, { borderBottomColor: colors.separator }]}
                >
                  <Ionicons name="add-circle-outline" size={20} color={colors.accentText} />
                  <Text allowFontScaling style={[styles.sheetRowText, { color: colors.label }]}>
                    添加歌曲
                  </Text>
                </Pressable>

                {canPickCover ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      setActionSheetVisible(false);
                      setCoverPickerVisible(true);
                    }}
                    style={[styles.sheetRow, { borderBottomColor: colors.separator }]}
                  >
                    <Ionicons name="image-outline" size={20} color={colors.label} />
                    <Text allowFontScaling style={[styles.sheetRowText, { color: colors.label }]}>
                      更换封面
                    </Text>
                  </Pressable>
                ) : null}

                {kind === 'playlist' && playlist && playlist.tracks.length > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      setActionSheetVisible(false);
                      handleFavoriteAllPlaylist();
                    }}
                    style={[styles.sheetRow, { borderBottomColor: colors.separator }]}
                  >
                    <Ionicons name="heart-outline" size={20} color={colors.accentText} />
                    <Text allowFontScaling style={[styles.sheetRowText, { color: colors.label }]}>
                      全部喜欢
                    </Text>
                  </Pressable>
                ) : null}

                {kind === 'playlist' && playlist ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      setActionSheetVisible(false);
                      setRenameInput(playlist.name);
                      setRenameVisible(true);
                    }}
                    style={[styles.sheetRow, { borderBottomColor: colors.separator }]}
                  >
                    <Ionicons name="pencil-outline" size={20} color={colors.label} />
                    <Text allowFontScaling style={[styles.sheetRowText, { color: colors.label }]}>
                      重命名歌单
                    </Text>
                  </Pressable>
                ) : null}

                {kind === 'playlist' && playlist ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      setActionSheetVisible(false);
                      confirmDeletePlaylist();
                    }}
                    style={styles.sheetRowDanger}
                  >
                    <Ionicons name="trash-outline" size={20} color={colors.danger} />
                    <Text allowFontScaling style={[styles.sheetRowText, { color: colors.danger }]}>
                      删除歌单
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            </GlassSurface>
          </View>
        </Modal>
      ) : null}

      {/* Cover Picker Modal */}
      {coverPickerVisible && canManageCollection ? (
      <Modal
        visible
        transparent
        statusBarTranslucent
        animationType="fade"
        onRequestClose={() => setCoverPickerVisible(false)}
      >
        <View style={styles.modalRoot}>
          <Pressable
            style={[styles.modalBackdrop, { backgroundColor: colors.scrim }]}
            onPress={() => setCoverPickerVisible(false)}
          />
          <View
            style={[
              styles.modalCard,
              styles.coverPickerCard,
              {
                backgroundColor: colors.bgElevated,
                borderColor: colors.separator,
                shadowColor: colors.shadow,
              },
            ]}
          >
            <Text allowFontScaling style={[styles.modalTitle, { color: colors.label }]}>
              选择封面
            </Text>
            <Text allowFontScaling style={[styles.modalHint, { color: colors.label2 }]}>
              点击下方任意歌曲，即可使用该歌曲的专辑封面作为「{pageTitle}」的封面
            </Text>
            {coverCandidateTracks.length === 0 ? (
              <Text allowFontScaling style={[styles.emptyText, { color: colors.label2 }]}>
                当前列表暂无带封面的歌曲
              </Text>
            ) : (
              <ScrollView style={styles.coverPickerList} showsVerticalScrollIndicator={false}>
                {coverCandidateTracks.slice(0, 80).map((track, idx) => {
                  const selected = currentCoverForPicker === track.meta.coverUrl;
                  return (
                    <Pressable
                      key={`${track.canonicalKey}_${idx}`}
                      accessibilityRole="button"
                      onPress={() => {
                        if (kind === 'favorites') {
                          setFavoritesCover(track.meta.coverUrl);
                          useSyncStore.getState().markDirty('favorites:cover');
                        } else if (playlist) {
                          setPlaylistCover(playlist.id, track.meta.coverUrl);
                          useSyncStore.getState().markDirty(`playlist:${playlist.id}`);
                        }
                        setCoverPickerVisible(false);
                      }}
                      style={[styles.coverPickerRow, { borderBottomColor: colors.separator }]}
                    >
                      <CoverImage uri={track.meta.coverUrl} style={styles.coverPickerThumb} />
                      <View style={styles.coverPickerInfo}>
                        <Text
                          allowFontScaling
                          numberOfLines={1}
                          style={[styles.coverPickerTitle, { color: colors.label }]}
                        >
                          {track.meta.title}
                        </Text>
                        <Text
                          allowFontScaling
                          numberOfLines={1}
                          style={[styles.coverPickerSub, { color: colors.label2 }]}
                        >
                          {track.meta.artists.join(' / ')}
                        </Text>
                      </View>
                      {selected ? (
                        <Ionicons name="checkmark-circle" size={20} color={colors.accentText} />
                      ) : null}
                    </Pressable>
                  );
                })}
              </ScrollView>
            )}
            <View style={styles.modalActions}>
              {currentCoverForPicker ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    if (kind === 'favorites') {
                      setFavoritesCover(undefined);
                      useSyncStore.getState().markDirty('favorites:cover');
                    } else if (playlist) {
                      setPlaylistCover(playlist.id, undefined);
                      useSyncStore.getState().markDirty(`playlist:${playlist.id}`);
                    }
                    setCoverPickerVisible(false);
                  }}
                  style={[styles.modalButton, { backgroundColor: colors.fillSecondary }]}
                >
                  <Text allowFontScaling style={[styles.modalButtonText, { color: colors.label }]}>
                    恢复默认
                  </Text>
                </Pressable>
              ) : null}
              <Pressable
                accessibilityRole="button"
                onPress={() => setCoverPickerVisible(false)}
                style={[styles.modalButton, { backgroundColor: colors.accentFill }]}
              >
                <Text allowFontScaling style={[styles.modalButtonText, { color: colors.onAccent }]}>
                  完成
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
      ) : null}

      {/* Rename Playlist Modal */}
      {renameVisible && kind === 'playlist' && Boolean(playlist) ? (
      <Modal
        visible
        transparent
        statusBarTranslucent
        animationType="fade"
        onRequestClose={() => setRenameVisible(false)}
      >
        <View style={styles.modalRoot}>
          <Pressable
            style={[styles.modalBackdrop, { backgroundColor: colors.scrim }]}
            onPress={() => setRenameVisible(false)}
          />
          <View
            style={[
              styles.modalCard,
              {
                backgroundColor: colors.bgElevated,
                borderColor: colors.separator,
                shadowColor: colors.shadow,
              },
            ]}
          >
            <Text allowFontScaling style={[styles.modalTitle, { color: colors.label }]}>
              重命名歌单
            </Text>
            <TextInput
              accessibilityLabel="歌单名称"
              value={renameInput}
              onChangeText={setRenameInput}
              placeholder="输入歌单名称"
              placeholderTextColor={colors.label2}
              style={[
                styles.modalInput,
                { color: colors.label, backgroundColor: colors.fillSecondary },
              ]}
              autoFocus
              onSubmitEditing={() => {
                const trimmed = renameInput.trim();
                if (trimmed && playlist) {
                  renamePlaylist(playlist.id, trimmed);
                }
                setRenameVisible(false);
              }}
              allowFontScaling
            />
            <View style={styles.modalActions}>
              <Pressable
                accessibilityRole="button"
                onPress={() => setRenameVisible(false)}
                style={[styles.modalButton, { backgroundColor: colors.fillSecondary }]}
              >
                <Text allowFontScaling style={[styles.modalButtonText, { color: colors.label }]}>
                  取消
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  const trimmed = renameInput.trim();
                  if (trimmed && playlist) {
                    renamePlaylist(playlist.id, trimmed);
                  }
                  setRenameVisible(false);
                }}
                style={[styles.modalButton, { backgroundColor: colors.accentFill }]}
              >
                <Text allowFontScaling style={[styles.modalButtonText, { color: colors.onAccent }]}>
                  保存
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
      ) : null}

      {/* Add Tracks Modal */}
      {addTracksVisible && canManageCollection ? (
        <AddTracksPickerModal
          visible
          targetTitle={pageTitle}
          existingKeys={existingKeys}
          sources={addTrackSources}
          onConfirm={(selectedTracks) => {
            if (kind === 'favorites') {
              const added = addFavorites(selectedTracks);
              if (added > 0) {
                useSyncStore.getState().markDirty(`favorites:add:${Date.now()}`);
              }
            } else if (playlist) {
              for (const track of selectedTracks) {
                addTrackToPlaylist(playlist.id, track);
              }
              useSyncStore.getState().markDirty(`playlist:${playlist.id}:${Date.now()}`);
            }
          }}
          onClose={() => setAddTracksVisible(false)}
        />
      ) : null}

      {/* Reorder Tracks Modal */}
      {reorderVisible && canManageCollection ? (
        <ReorderTracksModal
          visible
          title={pageTitle}
          tracks={baseTracks}
          currentTrackKey={currentTrack?.canonicalKey}
          onPlayTrack={(track) => {
            void playTrack(track, baseTracks);
          }}
          onReorder={(from, to) => {
            if (kind === 'favorites') {
              reorderFavorite(from, to);
              useSyncStore.getState().markDirty(`favorites:reorder:${Date.now()}`);
            } else if (playlist) {
              reorderPlaylistTrack(playlist.id, from, to);
              useSyncStore.getState().markDirty(`playlist:${playlist.id}:reorder:${Date.now()}`);
            }
          }}
          onClose={() => setReorderVisible(false)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  topBar: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
    height: 52,
    paddingHorizontal: spacing.sm,
  },
  topSpacer: {
    flex: 1,
  },
  topTitleOverlay: {
    position: 'absolute',
    left: 96,
    right: 96,
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topRightActions: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  topSearchBar: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.md,
    marginRight: spacing.sm,
    height: 38,
  },
  list: {
    flex: 1,
  },
  topIconBtn: {
    width: touchTarget.minWidth,
    height: touchTarget.minHeight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topTextBtn: {
    minWidth: touchTarget.minWidth,
    height: touchTarget.minHeight,
    paddingHorizontal: spacing.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topTextBtnLabel: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  topTitle: {
    ...typeScale.headline,
    textAlign: 'center',
  },
  headerContent: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.xs,
    paddingBottom: spacing.md,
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
  heroCoverWrap: {
    position: 'relative',
    width: 100,
    height: 100,
    borderRadius: radii.md,
    overflow: 'hidden',
  },
  heroCover: {
    width: 100,
    height: 100,
    borderRadius: radii.md,
  },
  heroCoverFallback: {
    width: 100,
    height: 100,
    borderRadius: radii.md,
  },
  heroCoverBadge: {
    position: 'absolute',
    right: 6,
    bottom: 6,
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroMeta: {
    flex: 1,
    gap: 6,
  },
  heroTitle: {
    ...typeScale.title2,
  },
  heroSub: {
    ...typeScale.footnote,
  },
  addCurrentPill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: spacing.sm,
    paddingVertical: 5,
    borderRadius: 999,
    marginTop: 2,
    maxWidth: '100%',
  },
  addCurrentPillText: {
    ...typeScale.caption1,
    fontWeight: '600',
    flexShrink: 1,
  },
  actionRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  primaryAction: {
    position: 'relative',
    overflow: 'hidden',
    flex: 1.25,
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
    position: 'relative',
    overflow: 'hidden',
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    minHeight: touchTarget.minHeight,
    borderRadius: radii.md,
    paddingHorizontal: spacing.sm,
  },
  compactAction: {
    position: 'relative',
    overflow: 'hidden',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    minHeight: touchTarget.minHeight,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
  },
  actionPressed: {
    opacity: 0.72,
    transform: [{ scale: 0.96 }],
  },
  secondaryActionText: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  searchFilterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  searchBar: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.md,
    minHeight: 40,
  },
  searchInput: {
    flex: 1,
    ...typeScale.subhead,
    paddingVertical: spacing.xs,
  },
  searchClear: {
    padding: 2,
  },
  offlineToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 40,
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  offlineToggleText: {
    ...typeScale.footnote,
    fontWeight: '600',
  },
  rowCardWrap: {
    marginHorizontal: spacing.lg,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderRightWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  rowCardFirst: {
    borderTopLeftRadius: radii.lg,
    borderTopRightRadius: radii.lg,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  rowCardLast: {
    borderBottomLeftRadius: radii.lg,
    borderBottomRightRadius: radii.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  noBottomBorder: {
    borderBottomWidth: 0,
  },
  emptyWrap: {
    paddingHorizontal: spacing.lg,
  },
  emptyCard: {
    padding: spacing.xl,
    alignItems: 'center',
    gap: spacing.sm,
  },
  emptyText: {
    ...typeScale.footnote,
    textAlign: 'center',
  },
  emptyActionBtn: {
    marginTop: spacing.xs,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: 999,
  },
  emptyActionText: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  footerActions: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    gap: spacing.xs,
    alignItems: 'center',
  },
  footerBtn: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: touchTarget.minHeight,
    borderRadius: radii.md,
  },
  footerBtnText: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  removeLastBtn: {
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
  },
  removeLastText: {
    ...typeScale.caption1,
  },
  miniWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
  },
  sheetRoot: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheetBackdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  sheetCard: {
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
    paddingTop: spacing.sm,
    paddingHorizontal: spacing.lg,
  },
  sheetHandle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
    marginBottom: spacing.sm,
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingBottom: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sheetThumb: {
    width: 44,
    height: 44,
    borderRadius: radii.sm,
  },
  sheetHeaderText: {
    flex: 1,
    gap: 2,
  },
  sheetTitle: {
    ...typeScale.headline,
  },
  sheetSub: {
    ...typeScale.caption1,
  },
  sheetList: {
    paddingTop: spacing.xs,
  },
  sheetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 50,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sheetRowDanger: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 50,
  },
  sheetRowText: {
    ...typeScale.body,
    fontWeight: '500',
  },
  modalRoot: {
    flex: 1,
    justifyContent: 'center',
    padding: spacing.xl,
  },
  modalBackdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  modalCard: {
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    padding: spacing.xl,
    gap: spacing.md,
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.24,
    shadowRadius: 24,
    elevation: 14,
  },
  coverPickerCard: {
    maxHeight: '78%',
  },
  modalTitle: {
    ...typeScale.title3,
  },
  modalHint: {
    ...typeScale.caption1,
    lineHeight: 18,
  },
  modalInput: {
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    ...typeScale.body,
  },
  modalActions: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  modalButton: {
    flex: 1,
    minHeight: touchTarget.minHeight,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalButtonText: {
    ...typeScale.body,
    fontWeight: '600',
  },
  coverPickerList: {
    maxHeight: 340,
  },
  coverPickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  coverPickerThumb: {
    width: 44,
    height: 44,
    borderRadius: radii.sm,
  },
  coverPickerInfo: {
    flex: 1,
    gap: 2,
  },
  coverPickerTitle: {
    ...typeScale.subhead,
    fontWeight: '500',
  },
  coverPickerSub: {
    ...typeScale.caption1,
  },
});
