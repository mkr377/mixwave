import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { UnifiedTrack } from '../src/core/models';
import { DesktopPageShell, MiniPlayer, TrackRow } from '../src/components';
import { useResponsive, useTheme } from '../src/theme';
import { radii, spacing, typeScale, touchTarget } from '../src/theme/tokens';
import { useLibraryStore } from '../src/store/libraryStore';
import { useDownloadStore } from '../src/store/downloadStore';
import { searchTracks } from '../src/services/musicService';
import { getDownloadManager } from '../src/services/downloadService';
import { playTrack } from '../src/services/playbackService';

export default function SearchScreen(): React.ReactElement {
  const router = useRouter();
  const params = useLocalSearchParams<{ q?: string }>();
  const { colors } = useTheme();
  const { isDesktop, contentWidth, contentPadding } = useResponsive();
  const innerDesktopWidth = Math.min(1040, Math.max(480, contentWidth - contentPadding * 2));
  const favorites = useLibraryStore((s) => s.favorites);
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite);
  const downloadRecords = useDownloadStore((s) => s.records);

  const initialQuery = typeof params.q === 'string' ? params.q : '';
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<UnifiedTrack[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [history, setHistory] = useState<string[]>([]);
  const requestIdRef = useRef(0);

  useEffect(() => {
    if (typeof params.q === 'string' && params.q.length > 0) {
      setQuery(params.q);
    }
  }, [params.q]);

  const addHistory = useCallback((text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setHistory((prev) => [trimmed, ...prev.filter((item) => item !== trimmed)].slice(0, 8));
  }, []);

  const executeSearch = useCallback(async (text: string) => {
    const trimmed = text.trim();
    const requestId = ++requestIdRef.current;
    if (!trimmed) {
      setResults([]);
      setLoading(false);
      setError(undefined);
      return;
    }
    setLoading(true);
    setError(undefined);
    try {
      const response = await searchTracks(trimmed);
      if (requestIdRef.current !== requestId) return;
      setResults(response.tracks);
    } catch (err) {
      if (requestIdRef.current !== requestId) return;
      setResults([]);
      setError(err instanceof Error ? err.message : '搜索失败');
    } finally {
      if (requestIdRef.current === requestId) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!query.trim()) {
      requestIdRef.current += 1;
      setResults([]);
      setLoading(false);
      return;
    }
    const timer = setTimeout(() => {
      void executeSearch(query);
    }, 350);
    return () => clearTimeout(timer);
  }, [query, executeSearch]);

  const onSubmit = () => {
    const trimmed = query.trim();
    if (!trimmed) return;
    addHistory(trimmed);
    Keyboard.dismiss();
    void executeSearch(trimmed);
  };

  const onSelectResult = (track: UnifiedTrack) => {
    addHistory(query);
    playTrack(track, results);
  };

  return (
    <DesktopPageShell activeKey="search">
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.bgGrouped }]} edges={['top', 'bottom']}>
      <View
        style={[
          styles.topBar,
          isDesktop && {
            paddingHorizontal: contentPadding,
            paddingTop: spacing.xl,
            justifyContent: 'center',
          },
        ]}
      >
        <View style={[styles.topBarInner, isDesktop && { width: innerDesktopWidth }]}>
        {!isDesktop ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="返回"
            onPress={() => router.back()}
            style={styles.backButton}
          >
            <Ionicons name="chevron-back" size={26} color={colors.label} />
          </Pressable>
        ) : null}
        <View style={[styles.searchBox, { backgroundColor: colors.fillSecondary }]}>
          <Ionicons name="search" size={19} color={colors.label2} />
          <TextInput
            accessibilityLabel="搜索歌曲"
            value={query}
            onChangeText={setQuery}
            onSubmitEditing={onSubmit}
            placeholder="搜索歌曲、歌手、专辑"
            placeholderTextColor={colors.label2}
            style={[styles.input, { color: colors.label }]}
            autoFocus={!initialQuery}
            autoCorrect={false}
            returnKeyType="search"
            allowFontScaling
          />
          {query.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="清空搜索"
              onPress={() => setQuery('')}
              style={styles.clearButton}
            >
              <Ionicons name="close-circle" size={20} color={colors.label2} />
            </Pressable>
          ) : null}
        </View>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.content,
          isDesktop && {
            paddingHorizontal: contentPadding,
            paddingBottom: spacing.xxxl,
            alignItems: 'center',
          },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={[styles.pageWrap, isDesktop && { width: innerDesktopWidth }]}>
        {!query.trim() ? (
          <View style={styles.emptyBlock}>
            {history.length > 0 ? (
              <>
                <Text allowFontScaling style={[styles.sectionTitle, { color: colors.label }]}>
                  搜索历史
                </Text>
                <View style={styles.historyWrap}>
                  {history.map((item) => (
                    <Pressable
                      key={item}
                      accessibilityRole="button"
                      onPress={() => {
                        setQuery(item);
                        addHistory(item);
                      }}
                      style={[
                        styles.historyChip,
                        { backgroundColor: colors.bgCell, borderColor: colors.separator },
                      ]}
                    >
                      <Ionicons name="time-outline" size={14} color={colors.label2} />
                      <Text allowFontScaling style={[styles.historyText, { color: colors.label }]}>
                        {item}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </>
            ) : null}
            <Text allowFontScaling style={[styles.sectionTitle, { color: colors.label }]}>
              试试搜索
            </Text>
            <View style={styles.historyWrap}>
              {['周杰伦 晴天', '陈奕迅 十年', '林俊杰 江南', '五月天 倔强'].map((item) => (
                <Pressable
                  key={item}
                  accessibilityRole="button"
                  onPress={() => setQuery(item)}
                  style={[
                    styles.historyChip,
                    { backgroundColor: colors.bgCell, borderColor: colors.separator },
                  ]}
                >
                  <Ionicons name="trending-up-outline" size={14} color={colors.accentText} />
                  <Text allowFontScaling style={[styles.historyText, { color: colors.label }]}>
                    {item}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Text allowFontScaling style={[styles.hint, { color: colors.label2 }]}>
              输入歌名、歌手或专辑名即可搜索播放。
            </Text>
          </View>
        ) : loading ? (
          <View style={styles.loadingBlock}>
            <ActivityIndicator color={colors.accentText} />
            <Text allowFontScaling style={[styles.hint, { color: colors.label2 }]}>
              正在搜索…
            </Text>
          </View>
        ) : error ? (
          <View style={styles.loadingBlock}>
            <Ionicons name="cloud-offline-outline" size={30} color={colors.label2} />
            <Text allowFontScaling style={[styles.hint, { color: colors.label2 }]}>
              {error}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => void executeSearch(query)}
              style={[styles.retryButton, { backgroundColor: colors.fillSecondary }]}
            >
              <Text allowFontScaling style={[styles.retryText, { color: colors.accentText }]}>
                重试
              </Text>
            </Pressable>
          </View>
        ) : results.length === 0 ? (
          <View style={styles.loadingBlock}>
            <Ionicons name="musical-notes-outline" size={30} color={colors.label2} />
            <Text allowFontScaling style={[styles.hint, { color: colors.label2 }]}>
              未找到相关歌曲，试试换个关键词
            </Text>
          </View>
        ) : (
          <View style={styles.resultsBlock}>
            <Text allowFontScaling style={[styles.resultSummary, { color: colors.label2 }]}>
              共 {results.length} 首
            </Text>
            <View
              style={[
                styles.resultCard,
                { backgroundColor: colors.bgCell, borderColor: colors.separator },
              ]}
            >
              {results.map((track, idx) => {
                const favorite = favorites.some((t) => t.canonicalKey === track.canonicalKey);
                const downloadRecord = downloadRecords.find(
                  (r) => r.canonicalKey === track.canonicalKey,
                );
                return (
                  <TrackRow
                    key={`${track.canonicalKey}_${idx}`}
                    track={track}
                    showSourceBadge={false}
                    onPress={() => onSelectResult(track)}
                    isFavorite={favorite}
                    onToggleFavorite={() => toggleFavorite(track)}
                    downloadStatus={downloadRecord?.status}
                    onDownload={() => {
                      getDownloadManager().enqueue(track);
                    }}
                  />
                );
              })}
            </View>
          </View>
        )}
        </View>
      </ScrollView>

      {!isDesktop ? (
        <View pointerEvents="box-none" style={styles.miniWrap}>
          <MiniPlayer />
        </View>
      ) : null}
    </SafeAreaView>
    </DesktopPageShell>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: spacing.xs,
    paddingRight: spacing.lg,
    paddingVertical: spacing.sm,
    gap: spacing.xs,
  },
  topBarInner: {
    flexDirection: 'row',
    alignItems: 'center',
    width: '100%',
    gap: spacing.xs,
  },
  pageWrap: {
    width: '100%',
    gap: spacing.md,
  },
  backButton: {
    width: touchTarget.minWidth,
    height: touchTarget.minHeight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: touchTarget.minHeight,
    paddingLeft: spacing.md,
    borderRadius: radii.md,
  },
  input: {
    flex: 1,
    ...typeScale.body,
    paddingVertical: spacing.sm,
  },
  clearButton: {
    width: touchTarget.minWidth,
    height: touchTarget.minHeight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    paddingHorizontal: spacing.lg,
    paddingBottom: 120,
    gap: spacing.md,
  },
  emptyBlock: {
    gap: spacing.md,
    marginTop: spacing.sm,
  },
  sectionTitle: {
    ...typeScale.headline,
  },
  historyWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  historyChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  historyText: {
    ...typeScale.subhead,
  },
  hint: {
    ...typeScale.footnote,
    textAlign: 'center',
  },
  loadingBlock: {
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.xxxl,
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
  resultsBlock: {
    gap: spacing.sm,
  },
  resultSummary: {
    ...typeScale.footnote,
  },
  resultCard: {
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  miniWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 12,
  },
});
