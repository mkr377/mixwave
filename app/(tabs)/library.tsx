import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  InteractionManager,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { UnifiedTrack } from '../../src/core/models';
import type { PlaylistPlatformInput } from '../../src/core/playlist/PlaylistImporter';
import {
  AddTracksPickerModal,
  CoverImage,
  DownloadRow,
  GlassSurface,
  LocatePlayingButton,
  ReorderTracksModal,
  TrackRow,
  getDownloadRecordCovers,
  trackFromDownloadRecord,
  type TrackPickerSource,
  useScrollLocateVisibility,
} from '../../src/components';
import { useResponsive, useTheme } from '../../src/theme';
import { computeTabBarMetrics, radii, spacing, typeScale, touchTarget } from '../../src/theme/tokens';
import { useLibraryStore } from '../../src/store/libraryStore';
import { useDownloadStore } from '../../src/store/downloadStore';
import { usePlayerStore } from '../../src/store/playerStore';
import { useSyncStore } from '../../src/store/syncStore';
import { getDownloadManager } from '../../src/services/downloadService';
import { playTrack } from '../../src/services/playbackService';
import { importAndSavePlaylist } from '../../src/services/playlistImportService';
import {
  enrichMissingTrackCovers,
  needsCoverEnrichment,
} from '../../src/services/coverEnrichService';
import { prefetchCoverRgb } from '../../src/utils/coverColorExtractor';
import { isUnreliableCoverUrl } from '../../src/utils/coverUrl';

const IMPORT_PLATFORMS: Array<{ key: PlaylistPlatformInput; label: string }> = [
  { key: 'auto', label: '自动识别' },
  { key: 'netease', label: '网易云' },
  { key: 'qq', label: 'QQ音乐' },
  { key: 'kuwo', label: '酷我' },
];

type SectionKey = 'all' | 'favorites' | 'playlists' | 'downloads' | 'recent';

const SECTIONS: Array<{ key: SectionKey; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'favorites', label: '我喜欢的' },
  { key: 'playlists', label: '歌单' },
  { key: 'downloads', label: '本地下载' },
  { key: 'recent', label: '最近播放' },
];

export default function LibraryScreen(): React.ReactElement {
  const router = useRouter();
  const params = useLocalSearchParams<{
    action?: string;
    section?: string;
    playlistId?: string;
    ts?: string;
  }>();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { miniPlayerBottom } = computeTabBarMetrics(insets.bottom);
  const { isDesktop, contentWidth, contentPadding } = useResponsive();
  const innerDesktopWidth = Math.min(1160, Math.max(480, contentWidth - contentPadding * 2));
  const favorites = useLibraryStore((s) => s.favorites);
  const favoritesCoverUrl = useLibraryStore((s) => s.favoritesCoverUrl);
  const playlists = useLibraryStore((s) => s.playlists);
  const recentTracks = useLibraryStore((s) => s.recentTracks);
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite);
  const addFavorites = useLibraryStore((s) => s.addFavorites);
  const setFavoritesCover = useLibraryStore((s) => s.setFavoritesCover);
  const createPlaylist = useLibraryStore((s) => s.createPlaylist);
  const renamePlaylist = useLibraryStore((s) => s.renamePlaylist);
  const setPlaylistCover = useLibraryStore((s) => s.setPlaylistCover);
  const deletePlaylist = useLibraryStore((s) => s.deletePlaylist);
  const addTrackToPlaylist = useLibraryStore((s) => s.addTrackToPlaylist);
  const removeTrackFromPlaylist = useLibraryStore((s) => s.removeTrackFromPlaylist);
  const reorderFavorite = useLibraryStore((s) => s.reorderFavorite);
  const reorderPlaylistTrack = useLibraryStore((s) => s.reorderPlaylistTrack);
  const downloadRecords = useDownloadStore((s) => s.records);
  const [section, setSection] = useState<SectionKey>('all');
  const [libraryQuery, setLibraryQuery] = useState('');
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const trackPlayerState = isDesktop || libraryQuery.trim().length > 0;
  const currentTrack = usePlayerStore((s) => (trackPlayerState ? s.currentTrack : null));
  const isPlaying = usePlayerStore((s) => (trackPlayerState ? s.isPlaying : false));
  const [reorderTarget, setReorderTarget] = useState<
    { kind: 'favorites' } | { kind: 'playlist'; id: string } | null
  >(null);
  const scrollRef = useRef<ScrollView>(null);
  const sectionYRef = useRef<Record<string, number>>({});
  const playlistCardYRef = useRef<Record<string, number>>({});
  const { visible: locateVisible, notifyScroll } = useScrollLocateVisibility(2400);
  const [favoritesExpanded, setFavoritesExpanded] = useState(false);
  const [recentExpanded, setRecentExpanded] = useState(false);
  const [expandedPlaylistId, setExpandedPlaylistId] = useState<string | null>(null);
  const [visibleLimits, setVisibleLimits] = useState<Record<string, number>>({});
  const [coverPickerTarget, setCoverPickerTarget] = useState<
    { kind: 'favorites' } | { kind: 'playlist'; id: string } | null
  >(null);
  const [actionSheetTarget, setActionSheetTarget] = useState<
    { kind: 'favorites' } | { kind: 'playlist'; id: string } | null
  >(null);
  const [addTracksTarget, setAddTracksTarget] = useState<
    { kind: 'favorites' } | { kind: 'playlist'; id: string } | null
  >(null);
  const [playlistModalVisible, setPlaylistModalVisible] = useState(false);
  const [playlistModalMode, setPlaylistModalMode] = useState<'create' | 'rename'>('create');
  const [playlistModalTargetId, setPlaylistModalTargetId] = useState<string | null>(null);
  const [playlistName, setPlaylistName] = useState('');

  const [importModalVisible, setImportModalVisible] = useState(false);
  const [importPlatform, setImportPlatform] = useState<PlaylistPlatformInput>('auto');
  const [importInput, setImportInput] = useState('');
  const [importCustomName, setImportCustomName] = useState('');
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  useEffect(() => {
    getDownloadManager();
  }, []);

  const libraryCoverMap = useMemo(() => {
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
  }, [favorites, playlists, recentTracks]);

  const getDownloadCovers = (record: (typeof downloadRecords)[number]): string[] =>
    getDownloadRecordCovers(record, libraryCoverMap);

  const openLibraryDetail = (
    kind: 'favorites' | 'playlist' | 'downloads' | 'recent',
    playlistId?: string,
  ) => {
    router.push({
      pathname: '/library-detail',
      params: {
        kind,
        ...(playlistId ? { playlistId } : {}),
      },
    });
  };

  const favVisibleLimit = visibleLimits['favorites'] ?? 30;
  const expandedPlVisibleLimit = expandedPlaylistId
    ? visibleLimits[`pl:${expandedPlaylistId}`] ?? 30
    : 30;
  const recentVisibleLimit = visibleLimits['recent'] ?? 30;

  useEffect(() => {
    const slice = recentExpanded ? recentTracks.slice(0, recentVisibleLimit) : recentTracks.slice(0, 12);
    const needEnrich = slice.filter(needsCoverEnrichment);
    if (needEnrich.length > 0) {
      void enrichMissingTrackCovers(needEnrich, Math.max(needEnrich.length, 50));
    }
  }, [recentTracks, recentExpanded, recentVisibleLimit]);

  useEffect(() => {
    // When expanded (or after "加载更多"), enrich ALL visible tracks in favorites;
    // when collapsed, still warm the first 30 so card covers & initial view are crisp.
    const scope = favoritesExpanded ? favorites.slice(0, favVisibleLimit) : favorites.slice(0, 30);
    const needEnrich = scope.filter(needsCoverEnrichment);
    if (needEnrich.length > 0) {
      void enrichMissingTrackCovers(needEnrich, Math.max(needEnrich.length, 200));
    }
  }, [favorites, favoritesExpanded, favVisibleLimit]);

  useEffect(() => {
    if (expandedPlaylistId) {
      const pl = playlists.find((p) => p.id === expandedPlaylistId);
      if (pl) {
        const visibleSlice = pl.tracks.slice(0, expandedPlVisibleLimit);
        const needEnrich = visibleSlice.filter(needsCoverEnrichment);
        if (needEnrich.length > 0) {
          void enrichMissingTrackCovers(needEnrich, Math.max(needEnrich.length, 200));
        }
      }
    }
    // Warm up cover thumbnails for collapsed playlist cards that currently lack reliable artwork.
    const cardSeeds: UnifiedTrack[] = [];
    for (const pl of playlists) {
      if (pl.coverUrl && !isUnreliableCoverUrl(pl.coverUrl)) continue;
      if (pl.tracks.some((t) => !needsCoverEnrichment(t))) continue;
      for (const t of pl.tracks.slice(0, 3)) {
        if (needsCoverEnrichment(t)) cardSeeds.push(t);
      }
    }
    if (cardSeeds.length > 0) {
      void enrichMissingTrackCovers(cardSeeds, Math.min(cardSeeds.length, 40));
    }
  }, [expandedPlaylistId, expandedPlVisibleLimit, playlists]);

  useEffect(() => {
    const missing = downloadRecords
      .filter((r) => isUnreliableCoverUrl(r.coverUrl) && !libraryCoverMap.has(r.canonicalKey))
      .map((r) => trackFromDownloadRecord(r));
    if (missing.length > 0) {
      void enrichMissingTrackCovers(missing, Math.max(missing.length, 50));
    }
  }, [downloadRecords, libraryCoverMap]);

  useEffect(() => {
    if (params.action === 'import') {
      setImportError(null);
      setImportModalVisible(true);
    }
  }, [params.action, params.ts]);

  useEffect(() => {
    const nextSection = params.section as SectionKey | undefined;
    if (
      nextSection === 'all' ||
      nextSection === 'favorites' ||
      nextSection === 'playlists' ||
      nextSection === 'downloads' ||
      nextSection === 'recent'
    ) {
      setSection(nextSection);
      if (nextSection === 'favorites') setFavoritesExpanded(true);
      if (nextSection === 'recent') setRecentExpanded(true);
    }
    if (typeof params.playlistId === 'string' && params.playlistId.length > 0) {
      setSection('playlists');
      setExpandedPlaylistId(params.playlistId);
    }
  }, [params.section, params.playlistId, params.ts]);

  const downloadedKeys = useMemo(
    () =>
      new Set(
        downloadRecords
          .filter((r) => r.status === 'completed')
          .map((r) => r.canonicalKey),
      ),
    [downloadRecords],
  );

  const favoriteKeySet = useMemo(
    () => new Set(favorites.map((t) => t.canonicalKey)),
    [favorites],
  );

  const downloadStatusMap = useMemo(
    () => new Map(downloadRecords.map((r) => [r.canonicalKey, r.status])),
    [downloadRecords],
  );

  const coverPickerMeta = useMemo(() => {
    if (!coverPickerTarget) return null;
    if (coverPickerTarget.kind === 'favorites') {
      return {
        title: '我喜欢的音乐',
        currentCoverUrl: favoritesCoverUrl,
        tracks: favorites,
      };
    }
    const playlist = playlists.find((p) => p.id === coverPickerTarget.id);
    if (!playlist) return null;
    return {
      title: playlist.name,
      currentCoverUrl: playlist.coverUrl,
      tracks: playlist.tracks,
    };
  }, [coverPickerTarget, favorites, favoritesCoverUrl, playlists]);

  const coverCandidateTracks = useMemo(() => {
    if (!coverPickerMeta) return [];
    const seenCover = new Set<string>();
    const list: UnifiedTrack[] = [];
    for (const track of coverPickerMeta.tracks) {
      const url = track.meta.coverUrl;
      if (!url || seenCover.has(url)) continue;
      seenCover.add(url);
      list.push(track);
    }
    return list;
  }, [coverPickerMeta]);

  const normalizedQuery = libraryQuery.trim().toLowerCase();
  const isSearchingLibrary = normalizedQuery.length > 0;

  const matchesTrackQuery = (track: UnifiedTrack): boolean => {
    if (!isSearchingLibrary) return true;
    const haystack = [
      track.meta.title,
      track.meta.artists.join(' '),
      track.meta.album ?? '',
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(normalizedQuery);
  };

  const filterTracks = (tracks: UnifiedTrack[]) =>
    tracks.filter((track) => matchesTrackQuery(track));

  const visibleFavorites = filterTracks(favorites);
  const visibleRecent = filterTracks(recentTracks);
  const visibleDownloads = useMemo(() => {
    if (!isSearchingLibrary) return downloadRecords;
    return downloadRecords.filter((record) => {
      const haystack = [record.title, record.artists.join(' '), record.album ?? '']
        .join(' ')
        .toLowerCase();
      return haystack.includes(normalizedQuery);
    });
  }, [downloadRecords, isSearchingLibrary, normalizedQuery]);

  const openImportModal = () => {
    setImportError(null);
    setImportModalVisible(true);
  };

  const submitImportModal = async () => {
    const trimmed = importInput.trim();
    if (!trimmed) {
      setImportError('请粘贴网易云、QQ音乐或酷我歌单链接或歌单 ID');
      return;
    }
    setImporting(true);
    setImportError(null);
    try {
      const { playlist } = await importAndSavePlaylist(trimmed, {
        platform: importPlatform,
        customName: importCustomName,
      });
      setImportModalVisible(false);
      setImportInput('');
      setImportCustomName('');
      if (isDesktop) {
        setSection('playlists');
        setExpandedPlaylistId(playlist.id);
      } else {
        openLibraryDetail('playlist', playlist.id);
      }
      Alert.alert('导入成功', `已导入歌单「${playlist.name}」，共 ${playlist.tracks.length} 首歌曲`);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : '导入失败，请检查链接或歌单公开权限');
    } finally {
      setImporting(false);
    }
  };

  const openCreatePlaylist = () => {
    setPlaylistModalMode('create');
    setPlaylistModalTargetId(null);
    setPlaylistName('');
    setPlaylistModalVisible(true);
  };

  const openRenamePlaylist = (id: string, name: string) => {
    setPlaylistModalMode('rename');
    setPlaylistModalTargetId(id);
    setPlaylistName(name);
    setPlaylistModalVisible(true);
  };

  const submitPlaylistModal = () => {
    const name = playlistName.trim();
    if (!name) return;
    if (playlistModalMode === 'create') {
      const playlist = createPlaylist(name);
      if (isDesktop) {
        setExpandedPlaylistId(playlist.id);
      } else {
        openLibraryDetail('playlist', playlist.id);
      }
    } else if (playlistModalTargetId) {
      renamePlaylist(playlistModalTargetId, name);
    }
    setPlaylistModalVisible(false);
  };

  const confirmDeletePlaylist = (id: string, name: string) => {
    Alert.alert('删除歌单', `确定删除「${name}」吗？`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          deletePlaylist(id);
          if (expandedPlaylistId === id) setExpandedPlaylistId(null);
        },
      },
    ]);
  };

  const handleFavoriteAllPlaylist = (name: string, tracks: UnifiedTrack[]) => {
    if (tracks.length === 0) return;
    const added = addFavorites(tracks);
    if (added > 0) {
      useSyncStore.getState().markDirty(`favorites:${Date.now()}`);
      Alert.alert('已全部喜欢', `已将「${name}」中 ${added} 首新歌曲加入「我喜欢的音乐」`);
    } else {
      Alert.alert('已全部喜欢', `「${name}」里的歌曲都已经在「我喜欢的音乐」中了`);
    }
  };

  const renderTrackList = (tracks: UnifiedTrack[], listKey: string) => {
    const limit = visibleLimits[listKey] ?? 30;
    const shown = tracks.slice(0, limit);
    const remaining = tracks.length - shown.length;
    return (
      <View style={styles.listGroup}>
        <View style={[styles.listCard, { backgroundColor: colors.bgCell, borderColor: colors.separator }]}>
          {shown.map((track, idx) => (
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
            />
          ))}
        </View>
        {remaining > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`加载更多歌曲，剩余 ${remaining} 首`}
            onPress={() =>
              setVisibleLimits((prev) => ({
                ...prev,
                [listKey]: (prev[listKey] ?? 30) + 200,
              }))
            }
            style={[styles.loadMoreButton, { backgroundColor: colors.fillSecondary }]}
          >
            <Text allowFontScaling style={[styles.loadMoreText, { color: colors.accentText }]}>
              加载更多（剩余 {remaining} 首）
            </Text>
          </Pressable>
        ) : null}
      </View>
    );
  };

  const visiblePlaylists = playlists
    .map((playlist) => {
      const nameMatches =
        isSearchingLibrary && playlist.name.toLowerCase().includes(normalizedQuery);
      const tracks = nameMatches
        ? playlist.tracks
        : filterTracks(playlist.tracks);
      return {
        ...playlist,
        tracks,
        _nameMatches: nameMatches,
      };
    })
    .filter((playlist) =>
      isSearchingLibrary
        ? playlist._nameMatches || playlist.tracks.length > 0
        : true,
    );

  const useMobileDirectory = !isDesktop && !isSearchingLibrary;
  const activeDownloadCount = useMemo(
    () =>
      downloadRecords.filter(
        (r) => r.status === 'downloading' || r.status === 'queued',
      ).length,
    [downloadRecords],
  );

  const showFavorites =
    !useMobileDirectory &&
    (section === 'all' || section === 'favorites') &&
    (!isSearchingLibrary || visibleFavorites.length > 0);
  const showPlaylists =
    !useMobileDirectory &&
    (section === 'all' || section === 'playlists') &&
    (!isSearchingLibrary || visiblePlaylists.length > 0);
  const showDownloads =
    !useMobileDirectory &&
    (section === 'all' || section === 'downloads') &&
    (!isSearchingLibrary || visibleDownloads.length > 0);
  const showRecent =
    !useMobileDirectory &&
    (section === 'all' || section === 'recent') &&
    (!isSearchingLibrary || visibleRecent.length > 0);

  const totalSearchHits = isSearchingLibrary
    ? visibleFavorites.length +
      visiblePlaylists.reduce((sum, p) => sum + p.tracks.length, 0) +
      visibleDownloads.length +
      visibleRecent.length
    : 0;
  const hasAnySearchMatch =
    visibleFavorites.length > 0 ||
    visiblePlaylists.length > 0 ||
    visibleDownloads.length > 0 ||
    visibleRecent.length > 0;

  const collectTrackCovers = (tracks: UnifiedTrack[], limit = 8): string[] => {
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
  };

  const favoritesCoverCandidates = useMemo(
    () => collectTrackCovers(favorites),
    [favorites],
  );
  const playlistsCoverCandidates = useMemo(() => {
    const reliable: string[] = [];
    const fallback: string[] = [];
    const pushUrl = (raw?: string) => {
      const url = raw?.trim();
      if (!url) return;
      if (!isUnreliableCoverUrl(url)) {
        if (!reliable.includes(url)) reliable.push(url);
      } else if (!fallback.includes(url) && fallback.length < 8) {
        fallback.push(url);
      }
    };
    for (const playlist of playlists) {
      pushUrl(playlist.coverUrl);
      for (const track of playlist.tracks) {
        pushUrl(track.meta.coverUrl);
        if (reliable.length >= 8) return reliable;
      }
    }
    return [...reliable, ...fallback].slice(0, 8);
  }, [playlists]);
  const recentCoverCandidates = useMemo(
    () => collectTrackCovers(recentTracks),
    [recentTracks],
  );
  const downloadCoverCandidates = useMemo(() => {
    const out: string[] = [];
    for (const record of downloadRecords) {
      for (const uri of getDownloadCovers(record)) {
        if (!out.includes(uri)) {
          out.push(uri);
          if (out.length >= 8) return out;
        }
      }
    }
    return out;
  }, [downloadRecords, libraryCoverMap]);

  const firstDownloadCovers = useMemo(() => {
    for (const record of downloadRecords) {
      const covers = getDownloadCovers(record);
      if (covers.length > 0) return covers;
    }
    return [];
  }, [downloadRecords, libraryCoverMap]);

  // Pre-warm ambient palette colors for all mobile library-detail entries so
  // navigating into Downloads / Favorites / Recent / Playlists renders the final
  // tinted canvas synchronously on frame 0 without a post-transition color jump.
  useEffect(() => {
    if (isDesktop) return;
    const task = InteractionManager.runAfterInteractions(() => {
      if (firstDownloadCovers.length > 0) {
        prefetchCoverRgb(firstDownloadCovers[0], firstDownloadCovers.slice(1));
      }
      const favHero = favoritesCoverUrl ?? favoritesCoverCandidates[0];
      if (favHero) {
        prefetchCoverRgb(favHero);
      }
      if (recentCoverCandidates[0]) {
        prefetchCoverRgb(recentCoverCandidates[0]);
      }
      for (const playlist of playlists.slice(0, 15)) {
        const cover = playlist.coverUrl ?? collectTrackCovers(playlist.tracks, 1)[0];
        if (cover) {
          prefetchCoverRgb(cover);
        }
      }
    });
    return () => {
      task.cancel();
    };
  }, [
    favoritesCoverCandidates,
    favoritesCoverUrl,
    firstDownloadCovers,
    isDesktop,
    playlists,
    recentCoverCandidates,
  ]);

  const handleSelectSection = (next: SectionKey) => {
    setSection(next);
    if (next === 'favorites') setFavoritesExpanded(true);
    if (next === 'recent') setRecentExpanded(true);
  };

  const currentTrackLocation = useMemo(() => {
    const key = currentTrack?.canonicalKey;
    if (!key) return null;

    // Prefer already-expanded visible sections first.
    if (showFavorites && (isSearchingLibrary || favoritesExpanded)) {
      const idx = visibleFavorites.findIndex((t) => t.canonicalKey === key);
      if (idx >= 0) return { listKey: 'favorites', kind: 'favorites' as const, index: idx };
    }
    if (showPlaylists) {
      for (const p of visiblePlaylists) {
        if (isSearchingLibrary || expandedPlaylistId === p.id) {
          const idx = p.tracks.findIndex((t) => t.canonicalKey === key);
          if (idx >= 0) {
            return {
              listKey: `pl:${p.id}`,
              kind: 'playlist' as const,
              playlistId: p.id,
              index: idx,
            };
          }
        }
      }
    }
    if (showDownloads) {
      const idx = visibleDownloads.findIndex((r) => r.canonicalKey === key);
      if (idx >= 0) return { listKey: 'downloads', kind: 'downloads' as const, index: idx };
    }
    if (showRecent && (isSearchingLibrary || recentExpanded)) {
      const idx = visibleRecent.findIndex((t) => t.canonicalKey === key);
      if (idx >= 0) return { listKey: 'recent', kind: 'recent' as const, index: idx };
    }

    // Fallback: locate in any collapsed visible section.
    if (showFavorites) {
      const idx = visibleFavorites.findIndex((t) => t.canonicalKey === key);
      if (idx >= 0) return { listKey: 'favorites', kind: 'favorites' as const, index: idx };
    }
    if (showPlaylists) {
      for (const p of visiblePlaylists) {
        const idx = p.tracks.findIndex((t) => t.canonicalKey === key);
        if (idx >= 0) {
          return {
            listKey: `pl:${p.id}`,
            kind: 'playlist' as const,
            playlistId: p.id,
            index: idx,
          };
        }
      }
    }
    if (showRecent) {
      const idx = visibleRecent.findIndex((t) => t.canonicalKey === key);
      if (idx >= 0) return { listKey: 'recent', kind: 'recent' as const, index: idx };
    }
    return null;
  }, [
    currentTrack?.canonicalKey,
    expandedPlaylistId,
    favoritesExpanded,
    isSearchingLibrary,
    recentExpanded,
    showDownloads,
    showFavorites,
    showPlaylists,
    showRecent,
    visibleDownloads,
    visibleFavorites,
    visiblePlaylists,
    visibleRecent,
  ]);

  const handleLocateCurrentTrack = () => {
    if (!currentTrackLocation) return;
    let needsDelay = false;

    if (currentTrackLocation.kind === 'favorites' && !favoritesExpanded) {
      setFavoritesExpanded(true);
      needsDelay = true;
    } else if (
      currentTrackLocation.kind === 'playlist' &&
      currentTrackLocation.playlistId &&
      expandedPlaylistId !== currentTrackLocation.playlistId
    ) {
      setExpandedPlaylistId(currentTrackLocation.playlistId);
      needsDelay = true;
    } else if (currentTrackLocation.kind === 'recent' && !recentExpanded) {
      setRecentExpanded(true);
      needsDelay = true;
    }

    const curLimit = visibleLimits[currentTrackLocation.listKey] ?? 30;
    if (currentTrackLocation.index >= curLimit) {
      setVisibleLimits((prev) => ({
        ...prev,
        [currentTrackLocation.listKey]: currentTrackLocation.index + 20,
      }));
      needsDelay = true;
    }

    const doScroll = () => {
      const rowHeight = currentTrackLocation.kind === 'downloads' ? 68 : 64;
      let baseY = 0;
      let headerOffset = 156;
      if (currentTrackLocation.kind === 'favorites') {
        baseY = sectionYRef.current.favorites ?? 0;
      } else if (currentTrackLocation.kind === 'playlist' && currentTrackLocation.playlistId) {
        baseY =
          (sectionYRef.current.playlists ?? 0) +
          (playlistCardYRef.current[currentTrackLocation.playlistId] ?? 0);
      } else if (currentTrackLocation.kind === 'downloads') {
        baseY = sectionYRef.current.downloads ?? 0;
        headerOffset = 44;
      } else if (currentTrackLocation.kind === 'recent') {
        baseY = sectionYRef.current.recent ?? 0;
      }
      const targetY = Math.max(0, baseY + headerOffset + currentTrackLocation.index * rowHeight - 120);
      scrollRef.current?.scrollTo({ y: targetY, animated: true });
    };

    if (needsDelay) {
      setTimeout(doScroll, 90);
    } else {
      doScroll();
    }
  };

  return (
    <View style={[styles.safe, { backgroundColor: colors.bgGrouped, paddingTop: insets.top }]}>
      <ScrollView
        ref={scrollRef}
        onScroll={notifyScroll}
        onScrollBeginDrag={notifyScroll}
        scrollEventThrottle={100}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.content,
          isDesktop && {
            paddingHorizontal: contentPadding,
            paddingTop: spacing.xl,
            paddingBottom: spacing.xxxl,
            alignItems: 'center',
          },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <View style={[styles.pageWrap, isDesktop && { width: innerDesktopWidth }]}>
        <View
          style={[
            styles.titleRow,
            !isDesktop && styles.titleRowMobile,
            isDesktop && styles.titleRowDesktop,
          ]}
        >
          {!isDesktop && (mobileSearchOpen || isSearchingLibrary) ? (
            <View style={[styles.librarySearchRow, styles.mobileInlineSearchRow]}>
              <View
                style={[
                  styles.librarySearchBar,
                  styles.mobileInlineSearchBar,
                  { backgroundColor: colors.bgCell, borderColor: colors.separator },
                ]}
              >
                <Ionicons name="search" size={17} color={colors.label3} />
                <TextInput
                  value={libraryQuery}
                  onChangeText={setLibraryQuery}
                  placeholder="搜索歌名、歌手、专辑或歌单"
                  placeholderTextColor={colors.label3}
                  returnKeyType="search"
                  autoFocus={mobileSearchOpen}
                  clearButtonMode="never"
                  style={[
                    styles.librarySearchInput,
                    { color: colors.label },
                    Platform.OS === 'web' ? ({ outlineStyle: 'none' } as never) : null,
                  ]}
                />
                {isSearchingLibrary ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="清空音乐库搜索"
                    hitSlop={8}
                    onPress={() => setLibraryQuery('')}
                    style={styles.librarySearchClear}
                  >
                    <Ionicons name="close-circle" size={18} color={colors.label3} />
                  </Pressable>
                ) : null}
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="取消搜索"
                hitSlop={8}
                onPress={() => {
                  Keyboard.dismiss();
                  setLibraryQuery('');
                  setMobileSearchOpen(false);
                }}
                style={styles.mobileSearchCancelBtn}
              >
                <Text allowFontScaling style={[styles.mobileSearchCancelText, { color: colors.accentText }]}>
                  取消
                </Text>
              </Pressable>
            </View>
          ) : (
            <>
              <Text
                allowFontScaling
                accessibilityRole="header"
                style={[styles.largeTitle, { color: colors.label }]}
              >
                音乐库
              </Text>
              <View style={styles.titleActions}>
                {isDesktop ? (
                  <>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="导入歌单"
                      onPress={() => {
                        setImportError(null);
                        setImportModalVisible(true);
                      }}
                      style={[styles.offlineChip, { backgroundColor: colors.fillSecondary }]}
                    >
                      <Ionicons name="cloud-download-outline" size={15} color={colors.accentText} />
                      <Text allowFontScaling style={[styles.offlineChipText, { color: colors.label }]}>
                        导入歌单
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="新建歌单"
                      onPress={() => {
                        setPlaylistModalMode('create');
                        setPlaylistModalTargetId(null);
                        setPlaylistName('');
                        setPlaylistModalVisible(true);
                      }}
                      style={[styles.offlineChip, { backgroundColor: colors.fillSecondary }]}
                    >
                      <Ionicons name="add" size={16} color={colors.accentText} />
                      <Text allowFontScaling style={[styles.offlineChipText, { color: colors.label }]}>
                        新建歌单
                      </Text>
                    </Pressable>
                  </>
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="搜索音乐库"
                    onPress={() => setMobileSearchOpen(true)}
                    style={styles.iconButton}
                  >
                    <Ionicons name="search" size={23} color={colors.label} />
                  </Pressable>
                )}
              </View>
            </>
          )}
        </View>

        {isDesktop ? (
          <View style={styles.librarySearchRow}>
            <View
              style={[
                styles.librarySearchBar,
                { backgroundColor: colors.bgCell, borderColor: colors.separator },
              ]}
            >
              <Ionicons name="search" size={17} color={colors.label3} />
              <TextInput
                value={libraryQuery}
                onChangeText={setLibraryQuery}
                placeholder="搜索歌名、歌手、专辑或歌单"
                placeholderTextColor={colors.label3}
                returnKeyType="search"
                clearButtonMode="never"
                style={[
                  styles.librarySearchInput,
                  { color: colors.label },
                  Platform.OS === 'web' ? ({ outlineStyle: 'none' } as never) : null,
                ]}
              />
              {isSearchingLibrary ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="清空音乐库搜索"
                  hitSlop={8}
                  onPress={() => setLibraryQuery('')}
                  style={styles.librarySearchClear}
                >
                  <Ionicons name="close-circle" size={18} color={colors.label3} />
                </Pressable>
              ) : null}
            </View>
          </View>
        ) : null}

        {isSearchingLibrary && hasAnySearchMatch ? (
          <Text allowFontScaling style={[styles.searchSummaryText, { color: colors.label2 }]}>
            音乐库匹配结果 · 共 {totalSearchHits} 项
          </Text>
        ) : null}

        {isDesktop && section === 'all' && !isSearchingLibrary ? (
          <View style={styles.desktopStatsGrid}>
            <Pressable
              accessibilityRole="button"
              onPress={() => handleSelectSection('favorites')}
              style={[
                styles.desktopStatCard,
                { backgroundColor: colors.bgCell, borderColor: colors.separator },
              ]}
            >
              <CoverImage
                uri={favoritesCoverUrl ?? favoritesCoverCandidates[0]}
                fallbackUris={favoritesCoverCandidates}
                style={styles.desktopStatCover}
                fallbackStyle={styles.desktopStatIcon}
                fallbackIcon="heart"
                fallbackIconSize={24}
                fallbackIconColor={colors.accentFill}
              />
              <View style={styles.desktopStatText}>
                <Text style={[styles.desktopStatTitle, { color: colors.label }]}>我喜欢的音乐</Text>
                <Text style={[styles.desktopStatSub, { color: colors.label2 }]}>{favorites.length} 首歌曲</Text>
              </View>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => handleSelectSection('playlists')}
              style={[
                styles.desktopStatCard,
                { backgroundColor: colors.bgCell, borderColor: colors.separator },
              ]}
            >
              <CoverImage
                uri={playlistsCoverCandidates[0]}
                fallbackUris={playlistsCoverCandidates.slice(1)}
                style={styles.desktopStatCover}
                fallbackStyle={styles.desktopStatIcon}
                fallbackIcon="albums"
                fallbackIconSize={24}
                fallbackIconColor={colors.accentText}
              />
              <View style={styles.desktopStatText}>
                <Text style={[styles.desktopStatTitle, { color: colors.label }]}>我的歌单</Text>
                <Text style={[styles.desktopStatSub, { color: colors.label2 }]}>{playlists.length} 个歌单</Text>
              </View>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => handleSelectSection('recent')}
              style={[
                styles.desktopStatCard,
                { backgroundColor: colors.bgCell, borderColor: colors.separator },
              ]}
            >
              <CoverImage
                uri={recentCoverCandidates[0]}
                fallbackUris={recentCoverCandidates.slice(1)}
                style={styles.desktopStatCover}
                fallbackStyle={styles.desktopStatIcon}
                fallbackIcon="time"
                fallbackIconSize={24}
                fallbackIconColor={colors.accentText}
              />
              <View style={styles.desktopStatText}>
                <Text style={[styles.desktopStatTitle, { color: colors.label }]}>最近播放</Text>
                <Text style={[styles.desktopStatSub, { color: colors.label2 }]}>{recentTracks.length} 首记录</Text>
              </View>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => handleSelectSection('downloads')}
              style={[
                styles.desktopStatCard,
                { backgroundColor: colors.bgCell, borderColor: colors.separator },
              ]}
            >
              <CoverImage
                uri={downloadCoverCandidates[0]}
                fallbackUris={downloadCoverCandidates.slice(1)}
                style={styles.desktopStatCover}
                fallbackStyle={styles.desktopStatIcon}
                fallbackIcon="download"
                fallbackIconSize={24}
                fallbackIconColor={colors.accentText}
              />
              <View style={styles.desktopStatText}>
                <Text style={[styles.desktopStatTitle, { color: colors.label }]}>本地下载</Text>
                <Text style={[styles.desktopStatSub, { color: colors.label2 }]}>{downloadedKeys.size} 首已离线</Text>
              </View>
            </Pressable>
          </View>
        ) : null}

        {useMobileDirectory ? (
          <View style={styles.mobileDirRoot}>
            {/* Featured Entry: Favorites */}
            <View
              style={[
                styles.mobileFavCard,
                { backgroundColor: colors.bgCell, borderColor: colors.separator },
              ]}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`我喜欢的音乐，${visibleFavorites.length} 首`}
                onPress={() => openLibraryDetail('favorites')}
                style={({ pressed }) => [
                  styles.mobileFavMain,
                  pressed ? styles.mobileRowPressed : null,
                ]}
              >
                <CoverImage
                  uri={favoritesCoverUrl ?? favoritesCoverCandidates[0]}
                  fallbackUris={favoritesCoverCandidates}
                  style={styles.mobileFavCover}
                  fallbackStyle={styles.mobileFavCover}
                  fallbackIcon="heart"
                  fallbackIconSize={24}
                  fallbackIconColor={colors.accentFill}
                />
                <View style={styles.mobileDirText}>
                  <Text
                    allowFontScaling
                    numberOfLines={1}
                    style={[styles.mobileFavTitle, { color: colors.label }]}
                  >
                    我喜欢的音乐
                  </Text>
                  <Text
                    allowFontScaling
                    numberOfLines={1}
                    style={[styles.mobileDirSub, { color: colors.label2 }]}
                  >
                    {visibleFavorites.length} 首歌曲
                  </Text>
                </View>
                {visibleFavorites.length > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="播放我喜欢的音乐"
                    hitSlop={6}
                    onPress={(e) => {
                      e.stopPropagation();
                      playTrack(visibleFavorites[0], visibleFavorites);
                    }}
                    style={[
                      styles.mobileQuickPlayBtn,
                      { backgroundColor: colors.accentFill },
                    ]}
                  >
                    <Ionicons
                      name="play"
                      size={15}
                      color={colors.onAccent}
                      style={styles.mobileQuickPlayIcon}
                    />
                  </Pressable>
                ) : null}
              </Pressable>
            </View>

            {/* Quick 2-Column Entries: Downloads & Recent */}
            <View style={styles.mobileQuickGrid}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`本地下载，${downloadedKeys.size} 首已离线`}
                onPress={() => openLibraryDetail('downloads')}
                style={({ pressed }) => [
                  styles.mobileQuickCard,
                  { backgroundColor: colors.bgCell, borderColor: colors.separator },
                  pressed ? styles.mobileRowPressed : null,
                ]}
              >
                <CoverImage
                  uri={downloadCoverCandidates[0]}
                  fallbackUris={downloadCoverCandidates.slice(1)}
                  style={styles.mobileQuickCover}
                  fallbackStyle={styles.mobileQuickCover}
                  fallbackIcon="download-outline"
                  fallbackIconSize={20}
                  fallbackIconColor={colors.accentText}
                />
                <View style={styles.mobileQuickText}>
                  <Text
                    allowFontScaling
                    numberOfLines={1}
                    style={[styles.mobileQuickTitle, { color: colors.label }]}
                  >
                    本地下载
                  </Text>
                  <Text
                    allowFontScaling
                    numberOfLines={1}
                    style={[
                      styles.mobileDirSub,
                      { color: activeDownloadCount > 0 ? colors.accentText : colors.label2 },
                    ]}
                  >
                    {activeDownloadCount > 0
                      ? `下载中 ${activeDownloadCount} 首`
                      : `${downloadedKeys.size} 首离线`}
                  </Text>
                </View>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`最近播放，${visibleRecent.length} 首`}
                onPress={() => openLibraryDetail('recent')}
                style={({ pressed }) => [
                  styles.mobileQuickCard,
                  { backgroundColor: colors.bgCell, borderColor: colors.separator },
                  pressed ? styles.mobileRowPressed : null,
                ]}
              >
                <CoverImage
                  uri={recentCoverCandidates[0]}
                  fallbackUris={recentCoverCandidates.slice(1)}
                  style={styles.mobileQuickCover}
                  fallbackStyle={styles.mobileQuickCover}
                  fallbackIcon="time-outline"
                  fallbackIconSize={20}
                  fallbackIconColor={colors.accentText}
                />
                <View style={styles.mobileQuickText}>
                  <Text
                    allowFontScaling
                    numberOfLines={1}
                    style={[styles.mobileQuickTitle, { color: colors.label }]}
                  >
                    最近播放
                  </Text>
                  <Text
                    allowFontScaling
                    numberOfLines={1}
                    style={[styles.mobileDirSub, { color: colors.label2 }]}
                  >
                    {visibleRecent.length} 首记录
                  </Text>
                </View>
              </Pressable>
            </View>

            {/* Playlists Directory Section */}
            <View style={styles.section}>
              <View style={styles.sectionHeader}>
                <View style={styles.mobileSectionTitleRow}>
                  <Text allowFontScaling style={[styles.sectionTitle, { color: colors.label }]}>
                    我的歌单
                  </Text>
                  <Text allowFontScaling style={[styles.sectionCount, { color: colors.label2 }]}>
                    {visiblePlaylists.length}
                  </Text>
                </View>
                <View style={styles.sectionHeaderActions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="导入外部歌单"
                    onPress={openImportModal}
                    style={styles.headerAction}
                  >
                    <Ionicons name="cloud-download-outline" size={18} color={colors.accentText} />
                    <Text allowFontScaling style={[styles.headerActionText, { color: colors.accentText }]}>
                      导入
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="新建歌单"
                    onPress={openCreatePlaylist}
                    style={styles.headerAction}
                  >
                    <Ionicons name="add-circle-outline" size={18} color={colors.accentText} />
                    <Text allowFontScaling style={[styles.headerActionText, { color: colors.accentText }]}>
                      新建
                    </Text>
                  </Pressable>
                </View>
              </View>

              {visiblePlaylists.length === 0 ? (
                <GlassSurface style={styles.emptyCard} borderRadius={radii.lg}>
                  <Ionicons name="albums-outline" size={24} color={colors.label2} />
                  <Text allowFontScaling style={[styles.emptyText, { color: colors.label2 }]}>
                    还没有歌单，可点击「导入」同步网易云 / QQ音乐歌单，或点击「新建」
                  </Text>
                </GlassSurface>
              ) : (
                <View
                  style={[
                    styles.listCard,
                    { backgroundColor: colors.bgCell, borderColor: colors.separator },
                  ]}
                >
                  {visiblePlaylists.map((playlist) => {
                    const trackCovers = collectTrackCovers(playlist.tracks);
                    const displayCover = playlist.coverUrl ?? trackCovers[0];
                    return (
                      <View
                        key={playlist.id}
                        style={styles.mobilePlaylistRow}
                      >
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`打开歌单 ${playlist.name}，${playlist.tracks.length} 首`}
                          onPress={() => openLibraryDetail('playlist', playlist.id)}
                          style={({ pressed }) => [
                            styles.mobilePlaylistMain,
                            pressed ? styles.mobileRowPressed : null,
                          ]}
                        >
                          <CoverImage
                            uri={displayCover}
                            fallbackUris={trackCovers}
                            style={styles.mobilePlaylistCover}
                            fallbackStyle={styles.mobilePlaylistCover}
                            fallbackIcon="albums-outline"
                            fallbackIconSize={22}
                            fallbackIconColor={colors.accentText}
                          />
                          <View style={styles.mobileDirText}>
                            <Text
                              allowFontScaling
                              numberOfLines={1}
                              style={[styles.mobilePlaylistName, { color: colors.label }]}
                            >
                              {playlist.name}
                            </Text>
                            <Text
                              allowFontScaling
                              numberOfLines={1}
                              style={[styles.mobileDirSub, { color: colors.label2 }]}
                            >
                              {playlist.tracks.length} 首歌曲
                            </Text>
                          </View>
                        </Pressable>
                      </View>
                    );
                  })}
                </View>
              )}
            </View>
          </View>
        ) : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.sectionRow}
        >
          {SECTIONS.map((item) => {
            const active = section === item.key;
            return (
              <Pressable
                key={item.key}
                accessibilityRole="button"
                accessibilityLabel={item.label}
                onPress={() => handleSelectSection(item.key)}
                style={[
                  styles.sectionChip,
                  {
                    backgroundColor: active ? colors.accentFill : colors.bgCell,
                    borderColor: active ? colors.accentFill : colors.separator,
                  },
                ]}
              >
                <Text
                  allowFontScaling
                  style={[
                    styles.sectionChipText,
                    { color: active ? colors.onAccent : colors.label },
                  ]}
                >
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
        )}

        {isSearchingLibrary && !hasAnySearchMatch ? (
          <GlassSurface style={styles.emptyCard} borderRadius={radii.lg}>
            <Ionicons name="search-outline" size={24} color={colors.label2} />
            <Text allowFontScaling style={[styles.emptyText, { color: colors.label2 }]}>
              未在音乐库中找到与「{libraryQuery.trim()}」相关的歌曲或歌单
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => setLibraryQuery('')}
              style={[styles.emptySearchResetBtn, { backgroundColor: colors.fillSecondary }]}
            >
              <Text allowFontScaling style={[styles.emptySearchResetText, { color: colors.accentText }]}>
                清空搜索
              </Text>
            </Pressable>
          </GlassSurface>
        ) : null}

        {showFavorites ? (
          <View
            style={styles.section}
            onLayout={(e) => {
              sectionYRef.current.favorites = e.nativeEvent.layout.y;
            }}
          >
            <View style={styles.sectionHeader}>
              <Text allowFontScaling style={[styles.sectionTitle, { color: colors.label }]}>
                我喜欢的音乐
              </Text>
              <Text allowFontScaling style={[styles.sectionCount, { color: colors.label2 }]}>
                {visibleFavorites.length} 首
              </Text>
            </View>
            {visibleFavorites.length === 0 ? (
              <GlassSurface style={styles.emptyCard} borderRadius={radii.lg}>
                <Ionicons name="heart-outline" size={24} color={colors.label2} />
                <Text allowFontScaling style={[styles.emptyText, { color: colors.label2 }]}>
                  还没有喜欢的歌曲，去发现页或歌单点亮红心吧
                </Text>
              </GlassSurface>
            ) : (
              (() => {
                const expanded = isSearchingLibrary || favoritesExpanded;
                const visibleFavCovers = collectTrackCovers(visibleFavorites);
                const firstFavCover =
                  favoritesCoverUrl ?? visibleFavCovers[0] ?? favoritesCoverCandidates[0];
                return (
                  <GlassSurface style={styles.playlistCard} borderRadius={radii.lg}>
                    <View style={styles.playlistHeader}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="设置我喜欢的音乐封面"
                        onPress={() => {
                          if (favorites.some((t) => Boolean(t.meta.coverUrl))) {
                            setCoverPickerTarget({ kind: 'favorites' });
                          }
                        }}
                        style={styles.coverThumbPress}
                      >
                        <CoverImage
                          uri={firstFavCover}
                          fallbackUris={[...visibleFavCovers, ...favoritesCoverCandidates]}
                          style={styles.playlistCover}
                          fallbackIcon="heart"
                          fallbackIconSize={20}
                          fallbackIconColor={colors.accentText}
                        />
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`我喜欢的音乐，${visibleFavorites.length} 首`}
                        onPress={() => setFavoritesExpanded((v) => !v)}
                        style={styles.playlistMain}
                      >
                        <View style={styles.playlistText}>
                          <Text
                            allowFontScaling
                            numberOfLines={1}
                            style={[styles.playlistName, { color: colors.label }]}
                          >
                            我喜欢的音乐
                          </Text>
                          <Text allowFontScaling style={[styles.playlistMeta, { color: colors.label2 }]}>
                            {visibleFavorites.length} 首歌曲 · {expanded ? '点击收起' : '点击展开'}
                          </Text>
                        </View>
                        <Ionicons
                          name={expanded ? 'chevron-up' : 'chevron-down'}
                          size={18}
                          color={colors.label3}
                        />
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="我喜欢的音乐更多操作"
                        onPress={() => setActionSheetTarget({ kind: 'favorites' })}
                        style={styles.iconButton}
                      >
                        <Ionicons name="ellipsis-horizontal" size={20} color={colors.label2} />
                      </Pressable>
                    </View>
                    {expanded ? (
                      <View style={styles.playlistBody}>
                        <View style={styles.playlistQuickActions}>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="播放全部我喜欢的音乐"
                            onPress={() => playTrack(visibleFavorites[0], visibleFavorites)}
                            style={[
                              styles.playlistActionBtn,
                              { backgroundColor: colors.accentFill },
                            ]}
                          >
                            <Ionicons name="play" size={16} color={colors.onAccent} />
                            <Text
                              allowFontScaling
                              numberOfLines={1}
                              style={[styles.playlistActionText, { color: colors.onAccent }]}
                            >
                              播放全部
                            </Text>
                          </Pressable>
                          {!isSearchingLibrary && visibleFavorites.length > 1 ? (
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel="调节顺序"
                              onPress={() => setReorderTarget({ kind: 'favorites' })}
                              style={[
                                styles.playlistActionBtn,
                                styles.playlistActionBtnSecondary,
                                { backgroundColor: colors.fillSecondary },
                              ]}
                            >
                              <Ionicons
                                name="swap-vertical-outline"
                                size={16}
                                color={colors.label}
                              />
                              <Text
                                allowFontScaling
                                numberOfLines={1}
                                style={[styles.playlistActionText, { color: colors.label }]}
                              >
                                排序
                              </Text>
                            </Pressable>
                          ) : null}
                        </View>
                        {renderTrackList(visibleFavorites, 'favorites')}
                      </View>
                    ) : null}
                  </GlassSurface>
                );
              })()
            )}
          </View>
        ) : null}

        {showPlaylists ? (
          <View
            style={styles.section}
            onLayout={(e) => {
              sectionYRef.current.playlists = e.nativeEvent.layout.y;
            }}
          >
            <View style={styles.sectionHeader}>
              <Text allowFontScaling style={[styles.sectionTitle, { color: colors.label }]}>
                我的歌单
              </Text>
              <View style={styles.sectionHeaderActions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="导入外部歌单"
                  onPress={openImportModal}
                  style={styles.headerAction}
                >
                  <Ionicons name="cloud-download-outline" size={18} color={colors.accentText} />
                  <Text allowFontScaling style={[styles.headerActionText, { color: colors.accentText }]}>
                    导入
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="新建歌单"
                  onPress={openCreatePlaylist}
                  style={styles.headerAction}
                >
                  <Ionicons name="add-circle-outline" size={18} color={colors.accentText} />
                  <Text allowFontScaling style={[styles.headerActionText, { color: colors.accentText }]}>
                    新建
                  </Text>
                </Pressable>
              </View>
            </View>
            {visiblePlaylists.length === 0 ? (
              <GlassSurface style={styles.emptyCard} borderRadius={radii.lg}>
                <Ionicons name="albums-outline" size={24} color={colors.label2} />
                <Text allowFontScaling style={[styles.emptyText, { color: colors.label2 }]}>
                  还没有歌单，可点击「导入」同步网易云 / QQ音乐歌单，或点击「新建」
                </Text>
              </GlassSurface>
            ) : (
              visiblePlaylists.map((playlist) => {
                const expanded = isSearchingLibrary || expandedPlaylistId === playlist.id;
                const trackCovers = collectTrackCovers(playlist.tracks);
                const displayCover = playlist.coverUrl ?? trackCovers[0];
                return (
                  <View
                    key={playlist.id}
                    onLayout={(e) => {
                      playlistCardYRef.current[playlist.id] = e.nativeEvent.layout.y;
                    }}
                  >
                  <GlassSurface
                    style={styles.playlistCard}
                    borderRadius={radii.lg}
                  >
                    <View style={styles.playlistHeader}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`设置 ${playlist.name} 歌单封面`}
                        onPress={() => {
                          if (playlist.tracks.some((t) => Boolean(t.meta.coverUrl))) {
                            setCoverPickerTarget({ kind: 'playlist', id: playlist.id });
                          }
                        }}
                        style={styles.coverThumbPress}
                      >
                        <CoverImage
                          uri={displayCover}
                          fallbackUris={trackCovers}
                          style={styles.playlistCover}
                          fallbackIcon="albums-outline"
                          fallbackIconSize={20}
                          fallbackIconColor={colors.accentText}
                        />
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${playlist.name}，${playlist.tracks.length} 首`}
                        onPress={() =>
                          setExpandedPlaylistId(expanded ? null : playlist.id)
                        }
                        style={styles.playlistMain}
                      >
                        <View style={styles.playlistText}>
                          <Text
                            allowFontScaling
                            numberOfLines={1}
                            style={[styles.playlistName, { color: colors.label }]}
                          >
                            {playlist.name}
                          </Text>
                          <Text allowFontScaling style={[styles.playlistMeta, { color: colors.label2 }]}>
                            {playlist.tracks.length} 首歌曲
                          </Text>
                        </View>
                        <Ionicons
                          name={expanded ? 'chevron-up' : 'chevron-down'}
                          size={18}
                          color={colors.label3}
                        />
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${playlist.name} 更多操作`}
                        onPress={() => setActionSheetTarget({ kind: 'playlist', id: playlist.id })}
                        style={styles.iconButton}
                      >
                        <Ionicons name="ellipsis-horizontal" size={20} color={colors.label2} />
                      </Pressable>
                    </View>
                    {expanded ? (
                      <View style={styles.playlistBody}>
                        {playlist.tracks.length > 0 ? (
                          <View style={styles.playlistQuickActions}>
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={`播放全部 ${playlist.name}`}
                              onPress={() => playTrack(playlist.tracks[0], playlist.tracks)}
                              style={[
                                styles.playlistActionBtn,
                                { backgroundColor: colors.accentFill },
                              ]}
                            >
                              <Ionicons name="play" size={16} color={colors.onAccent} />
                              <Text
                                allowFontScaling
                                numberOfLines={1}
                                style={[styles.playlistActionText, { color: colors.onAccent }]}
                              >
                                播放全部
                              </Text>
                            </Pressable>
                            {!isSearchingLibrary && playlist.tracks.length > 1 ? (
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={`调节 ${playlist.name} 顺序`}
                                onPress={() =>
                                  setReorderTarget({ kind: 'playlist', id: playlist.id })
                                }
                                style={[
                                  styles.playlistActionBtn,
                                  styles.playlistActionBtnSecondary,
                                  { backgroundColor: colors.fillSecondary },
                                ]}
                              >
                                <Ionicons
                                  name="swap-vertical-outline"
                                  size={16}
                                  color={colors.label}
                                />
                                <Text
                                  allowFontScaling
                                  numberOfLines={1}
                                  style={[styles.playlistActionText, { color: colors.label }]}
                                >
                                  排序
                                </Text>
                              </Pressable>
                            ) : null}
                          </View>
                        ) : null}
                        {playlist.tracks.length > 0 ? (
                          renderTrackList(playlist.tracks, `pl:${playlist.id}`)
                        ) : (
                          <Text allowFontScaling style={[styles.playlistEmpty, { color: colors.label2 }]}>
                            歌单还没有歌曲
                          </Text>
                        )}
                        {currentTrack ? (
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => addTrackToPlaylist(playlist.id, currentTrack)}
                            style={[styles.addCurrentButton, { backgroundColor: colors.fillSecondary }]}
                          >
                            <Ionicons name="add" size={16} color={colors.accentText} />
                            <Text allowFontScaling style={[styles.addCurrentText, { color: colors.accentText }]}>
                              添加正在播放：{currentTrack.meta.title}
                            </Text>
                          </Pressable>
                        ) : null}
                        {playlist.tracks.length > 0 ? (
                          <Pressable
                            accessibilityRole="button"
                            onPress={() =>
                              removeTrackFromPlaylist(
                                playlist.id,
                                playlist.tracks[playlist.tracks.length - 1].canonicalKey,
                              )
                            }
                            style={styles.removeLastButton}
                          >
                            <Text allowFontScaling style={[styles.removeLastText, { color: colors.label2 }]}>
                              移除最后一首
                            </Text>
                          </Pressable>
                        ) : null}
                      </View>
                    ) : null}
                  </GlassSurface>
                  </View>
                );
              })
            )}
          </View>
        ) : null}

        {showDownloads ? (
          <View
            style={styles.section}
            onLayout={(e) => {
              sectionYRef.current.downloads = e.nativeEvent.layout.y;
            }}
          >
            <View style={styles.sectionHeader}>
              <Text allowFontScaling style={[styles.sectionTitle, { color: colors.label }]}>
                本地下载
              </Text>
              {downloadRecords.some((r) => r.status === 'completed') ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="清理已完成下载"
                  onPress={() => void getDownloadManager().clearCompleted()}
                  style={styles.headerAction}
                >
                  <Text allowFontScaling style={[styles.headerActionText, { color: colors.accentText }]}>
                    清理已完成
                  </Text>
                </Pressable>
              ) : null}
            </View>
            {visibleDownloads.length === 0 ? (
              <GlassSurface style={styles.emptyCard} borderRadius={radii.lg}>
                <Ionicons name="download-outline" size={24} color={colors.label2} />
                <Text allowFontScaling style={[styles.emptyText, { color: colors.label2 }]}>
                  还没有本地下载，在歌曲列表点击下载按钮即可离线收听
                </Text>
              </GlassSurface>
            ) : (
              <View style={[styles.listCard, { backgroundColor: colors.bgCell, borderColor: colors.separator }]}>
                {visibleDownloads.map((record) => (
                  <DownloadRow
                    key={record.canonicalKey}
                    record={record}
                    covers={getDownloadCovers(record)}
                    isCurrent={currentTrack?.canonicalKey === record.canonicalKey}
                    isPlaying={isPlaying}
                    onPress={() => {
                      const completedQueue = visibleDownloads
                        .filter((item) => item.status === 'completed')
                        .map((item) =>
                          trackFromDownloadRecord(
                            item,
                            item.coverUrl ?? libraryCoverMap.get(item.canonicalKey),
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
                ))}
              </View>
            )}
          </View>
        ) : null}

        {showRecent ? (
          <View
            style={styles.section}
            onLayout={(e) => {
              sectionYRef.current.recent = e.nativeEvent.layout.y;
            }}
          >
            <View style={styles.sectionHeader}>
              <Text allowFontScaling style={[styles.sectionTitle, { color: colors.label }]}>
                最近播放
              </Text>
              <Text allowFontScaling style={[styles.sectionCount, { color: colors.label2 }]}>
                {visibleRecent.length} 首
              </Text>
            </View>
            {visibleRecent.length === 0 ? (
              <GlassSurface style={styles.emptyCard} borderRadius={radii.lg}>
                <Ionicons name="time-outline" size={24} color={colors.label2} />
                <Text allowFontScaling style={[styles.emptyText, { color: colors.label2 }]}>
                  还没有播放记录
                </Text>
              </GlassSurface>
            ) : (
              (() => {
                const expanded = isSearchingLibrary || recentExpanded;
                const visibleRecentCovers = collectTrackCovers(visibleRecent);
                const firstRecentCover = visibleRecentCovers[0] ?? recentCoverCandidates[0];
                return (
                  <GlassSurface style={styles.playlistCard} borderRadius={radii.lg}>
                    <View style={styles.playlistHeader}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`最近播放，${visibleRecent.length} 首`}
                        onPress={() => setRecentExpanded((v) => !v)}
                        style={styles.playlistMain}
                      >
                        <CoverImage
                          uri={firstRecentCover}
                          fallbackUris={[...visibleRecentCovers, ...recentCoverCandidates]}
                          style={styles.playlistCover}
                          fallbackIcon="time-outline"
                          fallbackIconSize={20}
                          fallbackIconColor={colors.accentText}
                        />
                        <View style={styles.playlistText}>
                          <Text
                            allowFontScaling
                            numberOfLines={1}
                            style={[styles.playlistName, { color: colors.label }]}
                          >
                            最近播放
                          </Text>
                          <Text allowFontScaling style={[styles.playlistMeta, { color: colors.label2 }]}>
                            {visibleRecent.length} 首歌曲 · {expanded ? '点击收起' : '点击展开'}
                          </Text>
                        </View>
                        <Ionicons
                          name={expanded ? 'chevron-up' : 'chevron-down'}
                          size={18}
                          color={colors.label3}
                        />
                      </Pressable>
                    </View>
                    {expanded ? (
                      <View style={styles.playlistBody}>
                        {renderTrackList(visibleRecent, 'recent')}
                      </View>
                    ) : null}
                  </GlassSurface>
                );
              })()
            )}
          </View>
        ) : null}
        </View>
      </ScrollView>

      {coverPickerMeta !== null ? (
      <Modal
        visible
        transparent
        statusBarTranslucent
        animationType="fade"
        onRequestClose={() => setCoverPickerTarget(null)}
      >
        <View style={styles.modalRoot}>
          <Pressable
            style={[styles.modalBackdrop, { backgroundColor: colors.scrim }]}
            onPress={() => setCoverPickerTarget(null)}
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
            <Text allowFontScaling style={[styles.importHint, { color: colors.label2 }]}>
              点击下方任意歌曲，即可使用该歌曲的专辑封面作为「{coverPickerMeta?.title}」的封面
            </Text>
            {coverCandidateTracks.length === 0 ? (
              <Text allowFontScaling style={[styles.emptyText, { color: colors.label2 }]}>
                当前列表暂无带封面的歌曲
              </Text>
            ) : (
              <ScrollView
                style={styles.coverPickerList}
                showsVerticalScrollIndicator={false}
              >
                {coverCandidateTracks.slice(0, 80).map((track, idx) => {
                  const selected = coverPickerMeta?.currentCoverUrl === track.meta.coverUrl;
                  return (
                    <Pressable
                      key={`${track.canonicalKey}_${idx}`}
                      accessibilityRole="button"
                      onPress={() => {
                        if (coverPickerTarget?.kind === 'favorites') {
                          setFavoritesCover(track.meta.coverUrl);
                          useSyncStore.getState().markDirty('favorites:cover');
                        } else if (coverPickerTarget?.kind === 'playlist') {
                          setPlaylistCover(coverPickerTarget.id, track.meta.coverUrl);
                          useSyncStore.getState().markDirty(`playlist:${coverPickerTarget.id}`);
                        }
                        setCoverPickerTarget(null);
                      }}
                      style={[
                        styles.coverPickerRow,
                        { borderBottomColor: colors.separator },
                      ]}
                    >
                      <CoverImage
                        uri={track.meta.coverUrl}
                        style={styles.coverPickerThumb}
                      />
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
              {coverPickerMeta?.currentCoverUrl ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    if (coverPickerTarget?.kind === 'favorites') {
                      setFavoritesCover(undefined);
                      useSyncStore.getState().markDirty('favorites:cover');
                    } else if (coverPickerTarget?.kind === 'playlist') {
                      setPlaylistCover(coverPickerTarget.id, undefined);
                      useSyncStore.getState().markDirty(`playlist:${coverPickerTarget.id}`);
                    }
                    setCoverPickerTarget(null);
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
                onPress={() => setCoverPickerTarget(null)}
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


      {importModalVisible ? (
      <Modal
        visible
        transparent
        statusBarTranslucent
        animationType="fade"
        onRequestClose={() => {
          if (!importing) setImportModalVisible(false);
        }}
      >
        <View style={styles.modalRoot}>
          <Pressable
            style={[styles.modalBackdrop, { backgroundColor: colors.scrim }]}
            onPress={() => {
              if (!importing) setImportModalVisible(false);
            }}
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
              导入外部歌单
            </Text>
            <View style={styles.platformRow}>
              {IMPORT_PLATFORMS.map((item) => {
                const active = importPlatform === item.key;
                return (
                  <Pressable
                    key={item.key}
                    accessibilityRole="button"
                    accessibilityLabel={item.label}
                    disabled={importing}
                    onPress={() => setImportPlatform(item.key)}
                    style={[
                      styles.platformChip,
                      {
                        backgroundColor: active ? colors.accentFill : colors.fillSecondary,
                      },
                    ]}
                  >
                    <Text
                      allowFontScaling
                      style={[
                        styles.platformChipText,
                        { color: active ? colors.onAccent : colors.label },
                      ]}
                    >
                      {item.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <TextInput
              accessibilityLabel="歌单链接或 ID"
              value={importInput}
              onChangeText={(text) => {
                setImportInput(text);
                if (importError) setImportError(null);
              }}
              placeholder="粘贴网易云 / QQ音乐 / 酷我歌单分享链接或纯数字 ID"
              placeholderTextColor={colors.label2}
              multiline
              numberOfLines={3}
              editable={!importing}
              style={[
                styles.importTextArea,
                { color: colors.label, backgroundColor: colors.fillSecondary },
              ]}
              allowFontScaling
            />
            <TextInput
              accessibilityLabel="自定义歌单名称（可选）"
              value={importCustomName}
              onChangeText={setImportCustomName}
              placeholder="自定义歌单名称（留空使用原歌单名）"
              placeholderTextColor={colors.label2}
              editable={!importing}
              style={[
                styles.modalInput,
                { color: colors.label, backgroundColor: colors.fillSecondary },
              ]}
              allowFontScaling
            />
            <Text allowFontScaling style={[styles.importHint, { color: colors.label2 }]}>
              在音乐 App 中打开公开歌单 → 分享 → 复制链接，粘贴到上方即可一键导入。
            </Text>
            {importError ? (
              <Text allowFontScaling style={[styles.importError, { color: colors.danger }]}>
                {importError}
              </Text>
            ) : null}
            <View style={styles.modalActions}>
              <Pressable
                accessibilityRole="button"
                disabled={importing}
                onPress={() => setImportModalVisible(false)}
                style={[styles.modalButton, { backgroundColor: colors.fillSecondary }]}
              >
                <Text allowFontScaling style={[styles.modalButtonText, { color: colors.label }]}>
                  取消
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={importing}
                onPress={() => void submitImportModal()}
                style={[styles.modalButton, { backgroundColor: colors.accentFill }]}
              >
                {importing ? (
                  <ActivityIndicator color={colors.onAccent} />
                ) : (
                  <Text allowFontScaling style={[styles.modalButtonText, { color: colors.onAccent }]}>
                    开始导入
                  </Text>
                )}
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
      ) : null}


      {playlistModalVisible ? (
      <Modal
        visible
        transparent
        statusBarTranslucent
        animationType="fade"
        onRequestClose={() => setPlaylistModalVisible(false)}
      >
        <View style={styles.modalRoot}>
          <Pressable
            style={[styles.modalBackdrop, { backgroundColor: colors.scrim }]}
            onPress={() => setPlaylistModalVisible(false)}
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
              {playlistModalMode === 'create' ? '新建歌单' : '重命名歌单'}
            </Text>
            <TextInput
              accessibilityLabel="歌单名称"
              value={playlistName}
              onChangeText={setPlaylistName}
              placeholder="输入歌单名称"
              placeholderTextColor={colors.label2}
              style={[
                styles.modalInput,
                { color: colors.label, backgroundColor: colors.fillSecondary },
              ]}
              autoFocus
              onSubmitEditing={submitPlaylistModal}
              allowFontScaling
            />
            <View style={styles.modalActions}>
              <Pressable
                accessibilityRole="button"
                onPress={() => setPlaylistModalVisible(false)}
                style={[styles.modalButton, { backgroundColor: colors.fillSecondary }]}
              >
                <Text allowFontScaling style={[styles.modalButtonText, { color: colors.label }]}>
                  取消
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={submitPlaylistModal}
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

      {(() => {
        if (!actionSheetTarget) return null;
        const isFavTarget = actionSheetTarget.kind === 'favorites';
        const targetPlaylist =
          actionSheetTarget.kind === 'playlist'
            ? playlists.find((p) => p.id === actionSheetTarget.id)
            : undefined;
        if (!isFavTarget && !targetPlaylist) return null;

        const sheetTitle = isFavTarget ? '我喜欢的音乐' : targetPlaylist!.name;
        const sheetTracks = isFavTarget ? favorites : targetPlaylist!.tracks;
        const sheetCoverCandidates = isFavTarget
          ? favoritesCoverCandidates
          : collectTrackCovers(targetPlaylist!.tracks);
        const sheetCover = isFavTarget
          ? favoritesCoverUrl ?? sheetCoverCandidates[0]
          : targetPlaylist!.coverUrl ?? sheetCoverCandidates[0];
        const canPickCover = sheetTracks.some((t) => Boolean(t.meta.coverUrl));

        return (
          <Modal
            visible
            transparent
            statusBarTranslucent
            animationType="fade"
            onRequestClose={() => setActionSheetTarget(null)}
          >
            <View style={[styles.sheetRoot, isDesktop && styles.sheetRootDesktop]}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="关闭更多操作"
                style={[styles.sheetBackdrop, { backgroundColor: colors.scrim }]}
                onPress={() => setActionSheetTarget(null)}
              />
              <GlassSurface
                style={[
                  styles.sheetCard,
                  isDesktop && styles.sheetCardDesktop,
                  { paddingBottom: Math.max(spacing.lg, insets.bottom + spacing.md) },
                ]}
                borderRadius={radii.lg}
                intensity={75}
              >
                {!isDesktop ? (
                  <View style={[styles.sheetHandle, { backgroundColor: colors.separator }]} />
                ) : null}
                <View style={[styles.sheetHeader, { borderBottomColor: colors.separator }]}>
                  <CoverImage
                    uri={sheetCover}
                    fallbackUris={sheetCoverCandidates}
                    style={styles.sheetThumb}
                    fallbackIcon={isFavTarget ? 'heart' : 'albums-outline'}
                    fallbackIconSize={18}
                    fallbackIconColor={colors.accentText}
                  />
                  <View style={styles.sheetHeaderText}>
                    <Text
                      allowFontScaling
                      numberOfLines={1}
                      style={[styles.sheetTitle, { color: colors.label }]}
                    >
                      {sheetTitle}
                    </Text>
                    <Text allowFontScaling style={[styles.sheetSub, { color: colors.label2 }]}>
                      {sheetTracks.length} 首歌曲
                    </Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="关闭"
                    onPress={() => setActionSheetTarget(null)}
                    style={styles.iconButton}
                  >
                    <Ionicons name="close" size={20} color={colors.label2} />
                  </Pressable>
                </View>

                <View style={styles.sheetList}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      const target = actionSheetTarget;
                      setActionSheetTarget(null);
                      setAddTracksTarget(target);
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
                        const target = actionSheetTarget;
                        setActionSheetTarget(null);
                        setCoverPickerTarget(target);
                      }}
                      style={[styles.sheetRow, { borderBottomColor: colors.separator }]}
                    >
                      <Ionicons name="image-outline" size={20} color={colors.label} />
                      <Text allowFontScaling style={[styles.sheetRowText, { color: colors.label }]}>
                        更换封面
                      </Text>
                    </Pressable>
                  ) : null}

                  {!isFavTarget ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        setActionSheetTarget(null);
                        openRenamePlaylist(targetPlaylist!.id, targetPlaylist!.name);
                      }}
                      style={[styles.sheetRow, { borderBottomColor: colors.separator }]}
                    >
                      <Ionicons name="pencil-outline" size={20} color={colors.label} />
                      <Text allowFontScaling style={[styles.sheetRowText, { color: colors.label }]}>
                        重命名歌单
                      </Text>
                    </Pressable>
                  ) : null}

                  {!isFavTarget ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        setActionSheetTarget(null);
                        confirmDeletePlaylist(targetPlaylist!.id, targetPlaylist!.name);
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
        );
      })()}

      {(() => {
        if (!addTracksTarget) return null;
        const isFavTarget = addTracksTarget.kind === 'favorites';
        const targetPlaylist =
          addTracksTarget.kind === 'playlist'
            ? playlists.find((p) => p.id === addTracksTarget.id)
            : undefined;
        if (!isFavTarget && !targetPlaylist) return null;

        const targetTitle = isFavTarget ? '我喜欢的音乐' : targetPlaylist!.name;
        const existingKeys = new Set(
          (isFavTarget ? favorites : targetPlaylist!.tracks).map((t) => t.canonicalKey),
        );
        const sources: TrackPickerSource[] = [];
        if (!isFavTarget && favorites.length > 0) {
          sources.push({ id: 'favorites', label: '我喜欢的音乐', tracks: favorites });
        }
        for (const pl of playlists) {
          if (!isFavTarget && pl.id === targetPlaylist!.id) continue;
          if (pl.tracks.length === 0) continue;
          sources.push({ id: `pl:${pl.id}`, label: pl.name, tracks: pl.tracks });
        }
        if (recentTracks.length > 0) {
          sources.push({ id: 'recent', label: '最近播放', tracks: recentTracks });
        }

        return (
          <AddTracksPickerModal
            visible
            targetTitle={targetTitle}
            existingKeys={existingKeys}
            sources={sources}
            onConfirm={(selectedTracks) => {
              if (isFavTarget) {
                const added = addFavorites(selectedTracks);
                if (added > 0) {
                  useSyncStore.getState().markDirty(`favorites:add:${Date.now()}`);
                }
              } else {
                for (const track of selectedTracks) {
                  addTrackToPlaylist(targetPlaylist!.id, track);
                }
                useSyncStore.getState().markDirty(`playlist:${targetPlaylist!.id}:${Date.now()}`);
              }
            }}
            onClose={() => setAddTracksTarget(null)}
          />
        );
      })()}
      <LocatePlayingButton
        visible={!useMobileDirectory && Boolean(currentTrackLocation) && locateVisible}
        onPress={handleLocateCurrentTrack}
        bottomOffset={isDesktop ? 28 : miniPlayerBottom + 92}
        rightOffset={isDesktop ? 28 : 18}
      />

      {(() => {
        if (!reorderTarget) return null;
        if (reorderTarget.kind === 'favorites') {
          return (
            <ReorderTracksModal
              visible
              title="我喜欢的音乐"
              tracks={favorites}
              currentTrackKey={currentTrack?.canonicalKey}
              onPlayTrack={(track) => {
                void playTrack(track, favorites);
              }}
              onReorder={(from, to) => {
                reorderFavorite(from, to);
                useSyncStore.getState().markDirty(`favorites:reorder:${Date.now()}`);
              }}
              onClose={() => setReorderTarget(null)}
            />
          );
        }
        const pl = playlists.find((p) => p.id === reorderTarget.id);
        if (!pl) return null;
        return (
          <ReorderTracksModal
            visible
            title={pl.name}
            tracks={pl.tracks}
            currentTrackKey={currentTrack?.canonicalKey}
            onPlayTrack={(track) => {
              void playTrack(track, pl.tracks);
            }}
            onReorder={(from, to) => {
              reorderPlaylistTrack(pl.id, from, to);
              useSyncStore.getState().markDirty(`playlist:${pl.id}:reorder:${Date.now()}`);
            }}
            onClose={() => setReorderTarget(null)}
          />
        );
      })()}
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  content: {
    paddingHorizontal: spacing.lg,
    paddingBottom: 180,
    gap: spacing.md,
  },
  pageWrap: {
    width: '100%',
    gap: spacing.md,
  },
  librarySearchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  mobileInlineSearchRow: {
    flex: 1,
  },
  librarySearchBar: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.md,
    minHeight: 42,
  },
  mobileInlineSearchBar: {
    height: 40,
    minHeight: 40,
  },
  mobileSearchCancelBtn: {
    paddingHorizontal: spacing.xs,
    paddingVertical: spacing.sm,
  },
  mobileSearchCancelText: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  librarySearchInput: {
    flex: 1,
    ...typeScale.subhead,
    paddingVertical: spacing.xs,
  },
  librarySearchClear: {
    padding: 2,
  },
  searchSummaryText: {
    ...typeScale.caption1,
    marginTop: -spacing.xs,
  },
  emptySearchResetBtn: {
    marginTop: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: 999,
  },
  emptySearchResetText: {
    ...typeScale.footnote,
    fontWeight: '600',
  },
  reorderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  reorderBtn: {
    width: 34,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reorderBtnDisabled: {
    opacity: 0.35,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: spacing.sm,
  },
  titleRowMobile: {
    height: 52,
  },
  titleRowDesktop: {
    paddingTop: 0,
  },
  titleActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  desktopStatsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.md,
  },
  desktopStatCard: {
    flex: 1,
    minWidth: 210,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  desktopStatCover: {
    width: 56,
    height: 56,
    borderRadius: radii.md,
  },
  desktopStatIcon: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  desktopStatText: {
    flex: 1,
    gap: 3,
  },
  desktopStatTitle: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  desktopStatSub: {
    ...typeScale.caption1,
  },
  largeTitle: {
    ...typeScale.largeTitle,
  },
  offlineChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing.md,
    minHeight: 40,
    borderRadius: radii.lg,
  },
  offlineChipText: {
    ...typeScale.footnote,
    fontWeight: '600',
  },
  sectionRow: {
    gap: spacing.sm,
    paddingRight: spacing.lg,
  },
  sectionChip: {
    paddingHorizontal: spacing.md,
    minHeight: 36,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sectionChipText: {
    ...typeScale.footnote,
    fontWeight: '600',
  },
  section: {
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  sectionTitle: {
    ...typeScale.title3,
  },
  sectionCount: {
    ...typeScale.footnote,
  },
  headerAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: touchTarget.minHeight,
    paddingHorizontal: spacing.xs,
  },
  headerActionText: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  emptyCard: {
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.xl,
  },
  emptyText: {
    ...typeScale.footnote,
    textAlign: 'center',
  },
  listGroup: {
    gap: spacing.sm,
  },
  listCard: {
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  loadMoreButton: {
    minHeight: 42,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadMoreText: {
    ...typeScale.footnote,
    fontWeight: '600',
  },
  coverThumbPress: {
    marginRight: spacing.md,
    paddingVertical: spacing.sm,
  },
  coverPickerCard: {
    maxHeight: '78%',
  },
  coverPickerList: {
    maxHeight: 320,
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
    fontWeight: '600',
  },
  coverPickerSub: {
    ...typeScale.caption1,
  },
  playlistCard: {
    marginBottom: spacing.sm,
  },
  playlistHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: spacing.md,
    paddingRight: spacing.xs,
  },
  playlistMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 64,
  },
  playlistIcon: {
    width: 40,
    height: 40,
    borderRadius: radii.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playlistCover: {
    width: 40,
    height: 40,
    borderRadius: radii.sm,
  },
  playlistText: {
    flex: 1,
    gap: 2,
  },
  playlistName: {
    ...typeScale.body,
    fontWeight: '600',
  },
  playlistMeta: {
    ...typeScale.caption1,
  },
  iconButton: {
    width: touchTarget.minWidth,
    height: touchTarget.minHeight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playlistBody: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.md,
    gap: spacing.sm,
  },
  playlistQuickActions: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  playlistActionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 40,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
  },
  playlistActionBtnSecondary: {
    flex: 0,
    minWidth: 92,
  },
  playlistActionText: {
    ...typeScale.footnote,
    fontWeight: '600',
  },
  playlistEmpty: {
    ...typeScale.footnote,
    paddingVertical: spacing.md,
  },
  addCurrentButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 44,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
  },
  addCurrentText: {
    ...typeScale.footnote,
    fontWeight: '600',
    flexShrink: 1,
  },
  removeLastButton: {
    minHeight: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  removeLastText: {
    ...typeScale.footnote,
  },
  downloadRow: {
    position: 'relative',
    overflow: 'hidden',
    flexDirection: 'row',
    alignItems: 'center',
    paddingRight: spacing.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
    minHeight: 68,
  },
  downloadMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingLeft: spacing.md,
    paddingVertical: spacing.sm,
    minHeight: 68,
  },
  downloadCover: {
    position: 'relative',
    overflow: 'hidden',
    width: 42,
    height: 42,
    borderRadius: radii.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  downloadCoverImg: {
    width: 42,
    height: 42,
    borderRadius: radii.sm,
  },
  downloadText: {
    flex: 1,
    gap: 3,
  },
  downloadTitle: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  downloadMeta: {
    ...typeScale.caption1,
  },
  progressTrack: {
    height: 3,
    borderRadius: 2,
    overflow: 'hidden',
    marginTop: 2,
  },
  progressFill: {
    height: 3,
    borderRadius: 2,
  },
  downloadActions: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  modalRoot: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
  },
  modalBackdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  modalCard: {
    width: '100%',
    maxWidth: 500,
    padding: spacing.xl,
    gap: spacing.lg,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    shadowOpacity: 0.22,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 10 },
    elevation: 12,
  },
  modalTitle: {
    ...typeScale.title3,
  },
  platformRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  platformChip: {
    paddingHorizontal: spacing.md,
    minHeight: 34,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  platformChipText: {
    ...typeScale.footnote,
    fontWeight: '600',
  },
  importTextArea: {
    minHeight: 84,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    textAlignVertical: 'top',
    ...typeScale.subhead,
  },
  importHint: {
    ...typeScale.caption1,
  },
  importError: {
    ...typeScale.caption1,
    fontWeight: '600',
  },
  modalInput: {
    minHeight: touchTarget.minHeight,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    ...typeScale.body,
  },
  modalActions: {
    flexDirection: 'row',
    gap: spacing.md,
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
  sheetRoot: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheetRootDesktop: {
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.xl,
  },
  sheetBackdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  sheetCard: {
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
    paddingTop: spacing.sm,
    overflow: 'hidden',
  },
  sheetCardDesktop: {
    width: '100%',
    maxWidth: 400,
    borderBottomLeftRadius: radii.lg,
    borderBottomRightRadius: radii.lg,
    paddingTop: spacing.md,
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
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sheetThumb: {
    width: 42,
    height: 42,
    borderRadius: radii.sm,
  },
  sheetHeaderText: {
    flex: 1,
    gap: 2,
  },
  sheetTitle: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  sheetSub: {
    ...typeScale.caption1,
  },
  sheetList: {
    paddingHorizontal: spacing.lg,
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
    marginTop: spacing.xs,
  },
  sheetRowText: {
    ...typeScale.body,
  },
  mobileDirRoot: {
    gap: spacing.md,
  },
  mobileFavCard: {
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  mobileFavMain: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
  },
  mobileFavCover: {
    width: 60,
    height: 60,
    borderRadius: radii.md,
  },
  mobileFavTitle: {
    ...typeScale.headline,
  },
  mobileDirText: {
    flex: 1,
    gap: 3,
  },
  mobileDirSub: {
    ...typeScale.footnote,
  },
  mobileQuickPlayBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mobileQuickPlayIcon: {
    marginLeft: 2,
  },
  mobileQuickGrid: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  mobileQuickCard: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  mobileQuickCover: {
    width: 42,
    height: 42,
    borderRadius: radii.sm,
  },
  mobileQuickText: {
    flex: 1,
    gap: 2,
  },
  mobileQuickTitle: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  mobileSectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: spacing.xs,
  },
  mobilePlaylistRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 72,
    paddingLeft: spacing.md,
    paddingRight: spacing.xs,
  },
  mobilePlaylistMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.sm,
  },
  mobilePlaylistCover: {
    width: 54,
    height: 54,
    borderRadius: radii.md,
  },
  mobilePlaylistName: {
    ...typeScale.body,
    fontWeight: '600',
  },
  mobileChevronWrap: {
    paddingRight: spacing.sm,
    paddingVertical: spacing.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mobileRowPressed: {
    opacity: 0.72,
  },
});
