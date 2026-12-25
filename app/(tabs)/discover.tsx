import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  InteractionManager,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import {
  BUILTIN_HOT_CHARTS,
  NETEASE_DAILY_RECOMMEND_COLLECTION,
  fetchDiscoverCollectionDetail,
  fetchDiscoverFeed,
  type DiscoverCollection,
} from '../../src/core/playlist/DiscoverCatalog';
import { CoverImage, GlassSurface } from '../../src/components';
import { useResponsive, useTheme } from '../../src/theme';
import { radii, spacing, typeScale, touchTarget } from '../../src/theme/tokens';
import { prefetchCoverRgb } from '../../src/utils/coverColorExtractor';

function SafeCoverImage({
  uri,
  style,
  iconSize,
  iconName = 'musical-notes',
  sizeHint = 'card',
}: {
  uri?: string;
  style: object;
  iconSize: number;
  iconName?: keyof typeof Ionicons.glyphMap;
  sizeHint?: 'thumb' | 'card' | 'full';
}): React.ReactElement {
  const { colors } = useTheme();
  return (
    <CoverImage
      uri={uri}
      sizeHint={sizeHint}
      style={style}
      fallbackStyle={styles.coverFallback}
      fallbackIcon={iconName}
      fallbackIconSize={iconSize}
      fallbackIconColor={colors.accentText}
    />
  );
}

export default function DiscoverScreen(): React.ReactElement {
  const router = useRouter();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const {
    isDesktop,
    contentWidth,
    contentPadding,
    playlistColumns,
    chartColumns,
  } = useResponsive();
  const [featuredPlaylists, setFeaturedPlaylists] = useState<DiscoverCollection[]>([]);
  const [hotCharts, setHotCharts] = useState<DiscoverCollection[]>(BUILTIN_HOT_CHARTS);
  const [loading, setLoading] = useState(true);

  const loadFeed = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    try {
      const feed = await fetchDiscoverFeed({ forceRefresh });
      const dailyBase: DiscoverCollection = { ...NETEASE_DAILY_RECOMMEND_COLLECTION };
      setFeaturedPlaylists([dailyBase, ...feed.featuredPlaylists]);
      // Prefetch daily recommendation tracks so its cover is fresh and opening it is instant.
      const hydrateDaily = (attempt = 0) => {
        void fetchDiscoverCollectionDetail(dailyBase, {
          forceRefresh: forceRefresh || attempt > 0,
          timeoutMs: 9000,
        })
          .then((detail) => {
            setFeaturedPlaylists((prev) =>
              prev.map((item) =>
                item.id === dailyBase.id ? detail.collection : item,
              ),
            );
          })
          .catch(() => {
            if (attempt < 1) {
              setTimeout(() => hydrateDaily(attempt + 1), 1500);
            }
          });
      };
      hydrateDaily(0);
      setHotCharts(feed.hotCharts);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFeed(false);
  }, [loadFeed]);

  // Pre-warm cover dominant colors for visible Discover playlists & charts on mobile
  // so opening /collection hits cache synchronously on frame 0 with no background snap.
  useEffect(() => {
    if (isDesktop) return;
    const task = InteractionManager.runAfterInteractions(() => {
      for (const item of featuredPlaylists.slice(0, 12)) {
        if (item.coverUrl) {
          prefetchCoverRgb(item.coverUrl);
        }
      }
      for (const chart of hotCharts.slice(0, 12)) {
        if (chart.coverUrl) {
          prefetchCoverRgb(chart.coverUrl);
        }
      }
    });
    return () => {
      task.cancel();
    };
  }, [featuredPlaylists, hotCharts, isDesktop]);

  const openSearch = () => {
    router.push('/search');
  };

  const openCollection = (item: DiscoverCollection) => {
    if (!isDesktop && item.coverUrl) {
      prefetchCoverRgb(item.coverUrl);
    }
    router.push({
      pathname: '/collection',
      params: {
        id: item.id,
        source: item.source,
        sourceId: item.sourceId,
        title: item.title,
        subtitle: item.subtitle,
        coverUrl: item.coverUrl ?? '',
      },
    });
  };

  const innerDesktopWidth = Math.min(1380, Math.max(480, contentWidth - contentPadding * 2));
  const gridGap = spacing.lg;
  const desktopCardWidth = Math.floor(
    (innerDesktopWidth - gridGap * (playlistColumns - 1)) / playlistColumns,
  );
  const desktopChartWidth =
    chartColumns > 1
      ? Math.floor((innerDesktopWidth - gridGap * (chartColumns - 1)) / chartColumns)
      : innerDesktopWidth;

  return (
    <View style={[styles.safe, { backgroundColor: colors.bgGrouped, paddingTop: insets.top }]}>
      <ScrollView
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
          <View style={[styles.header, isDesktop && styles.headerDesktop]}>
            <View style={styles.headerTitles}>
              <Text
                allowFontScaling
                accessibilityRole="header"
                style={[styles.largeTitle, { color: colors.label }]}
              >
                发现
              </Text>
              <Text allowFontScaling style={[styles.headerSub, { color: colors.label2 }]}>
                发现好音乐 · 离线随心听
              </Text>
            </View>
            {isDesktop ? (
              <Pressable
                accessibilityRole="search"
                accessibilityLabel="搜索歌曲、歌手、专辑"
                onPress={openSearch}
                style={[
                  styles.searchBarDesktop,
                  { backgroundColor: colors.bgCell, borderColor: colors.separator },
                  Platform.OS === 'web' ? ({ cursor: 'pointer' } as never) : null,
                ]}
              >
                <Ionicons name="search" size={18} color={colors.label2} />
                <Text allowFontScaling style={[styles.searchPlaceholderDesktop, { color: colors.label2 }]}>
                  搜索歌曲、歌手、专辑
                </Text>
              </Pressable>
            ) : (
              <Pressable
                accessibilityRole="search"
                accessibilityLabel="搜索歌曲、歌手、专辑"
                onPress={openSearch}
                style={styles.searchIconBtn}
              >
                <Ionicons name="search" size={24} color={colors.label} />
              </Pressable>
            )}
          </View>

          <View style={styles.sectionHeader}>
            <Text allowFontScaling style={[styles.sectionTitle, { color: colors.label }]}>
              精选歌单
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="刷新精选歌单"
              onPress={() => void loadFeed(true)}
              style={[
                styles.sectionAction,
                Platform.OS === 'web' ? ({ cursor: 'pointer' } as never) : null,
              ]}
            >
              <Text allowFontScaling style={[styles.sectionActionText, { color: colors.accentText }]}>
                {loading ? '刷新中…' : '刷新'}
              </Text>
            </Pressable>
          </View>

          {loading && featuredPlaylists.length === 0 ? (
            <View style={styles.loadingRow}>
              <ActivityIndicator color={colors.accentText} />
            </View>
          ) : isDesktop ? (
            <View style={[styles.desktopGrid, { gap: gridGap }]}>
              {featuredPlaylists.map((item) => (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityLabel={item.title}
                  onPress={() => openCollection(item)}
                  style={(state) => {
                    const hovered = (state as { hovered?: boolean }).hovered;
                    return [
                      { width: desktopCardWidth },
                      hovered && styles.cardHover,
                      Platform.OS === 'web' ? ({ cursor: 'pointer' } as never) : null,
                    ];
                  }}
                >
                  <View
                    style={[
                      styles.playlistCard,
                      { backgroundColor: colors.bgCell, borderColor: colors.separator },
                    ]}
                  >
                    <SafeCoverImage
                      uri={item.coverUrl}
                      style={{ width: desktopCardWidth, height: desktopCardWidth }}
                      iconSize={40}
                    />
                    <View style={styles.cardTextDesktop}>
                      <Text
                        allowFontScaling
                        numberOfLines={2}
                        style={[styles.cardTitleDesktop, { color: colors.label }]}
                      >
                        {item.title}
                      </Text>
                      <Text
                        allowFontScaling
                        numberOfLines={1}
                        style={[styles.cardSub, { color: colors.label2 }]}
                      >
                        {item.subtitle}
                      </Text>
                    </View>
                  </View>
                </Pressable>
              ))}
            </View>
          ) : (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.cardsRow}
            >
              {featuredPlaylists.map((item) => (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityLabel={item.title}
                  onPress={() => openCollection(item)}
                  style={styles.cardPress}
                >
                  <View
                    style={[
                      styles.playlistCard,
                      { backgroundColor: colors.bgCell, borderColor: colors.separator },
                    ]}
                  >
                    <SafeCoverImage
                      uri={item.coverUrl}
                      style={styles.playlistCover}
                      iconSize={34}
                    />
                    <View style={styles.cardText}>
                      <Text allowFontScaling numberOfLines={2} style={[styles.cardTitle, { color: colors.label }]}>
                        {item.title}
                      </Text>
                      <Text allowFontScaling numberOfLines={1} style={[styles.cardSub, { color: colors.label2 }]}>
                        {item.subtitle}
                      </Text>
                    </View>
                  </View>
                </Pressable>
              ))}
            </ScrollView>
          )}

          <View style={styles.sectionHeader}>
            <Text allowFontScaling style={[styles.sectionTitle, { color: colors.label }]}>
              热门榜单
            </Text>
          </View>

          {isDesktop ? (
            <View style={[styles.desktopGrid, { gap: gridGap }]}>
              {hotCharts.map((item, index) => (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityLabel={item.title}
                  onPress={() => openCollection(item)}
                  style={(state) => {
                    const hovered = (state as { hovered?: boolean }).hovered;
                    return [
                      styles.chartCardDesktop,
                      {
                        width: desktopChartWidth,
                        backgroundColor: colors.bgCell,
                        borderColor: colors.separator,
                      },
                      hovered && styles.cardHover,
                      Platform.OS === 'web' ? ({ cursor: 'pointer' } as never) : null,
                    ];
                  }}
                >
                  <Text allowFontScaling style={[styles.rankDesktop, { color: colors.accentText }]}>
                    {String(index + 1).padStart(2, '0')}
                  </Text>
                  <SafeCoverImage
                    uri={item.coverUrl}
                    style={styles.chartCoverDesktop}
                    iconSize={26}
                    iconName="flame-outline"
                  />
                  <View style={styles.chartText}>
                    <Text allowFontScaling numberOfLines={1} style={[styles.chartTitle, { color: colors.label }]}>
                      {item.title}
                    </Text>
                    <Text allowFontScaling numberOfLines={1} style={[styles.chartSub, { color: colors.label2 }]}>
                      {item.subtitle}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color={colors.label3} />
                </Pressable>
              ))}
            </View>
          ) : (
            <GlassSurface style={styles.chartList} borderRadius={radii.lg}>
              {hotCharts.map((item, index) => (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityLabel={item.title}
                  onPress={() => openCollection(item)}
                  style={styles.chartRow}
                >
                  <Text allowFontScaling style={[styles.rank, { color: colors.accentText }]}>
                    {index + 1}
                  </Text>
                  <SafeCoverImage
                    uri={item.coverUrl}
                    sizeHint="thumb"
                    style={styles.chartCover}
                    iconSize={20}
                    iconName="flame-outline"
                  />
                  <View style={styles.chartText}>
                    <Text allowFontScaling numberOfLines={1} style={[styles.chartTitle, { color: colors.label }]}>
                      {item.title}
                    </Text>
                    <Text allowFontScaling numberOfLines={1} style={[styles.chartSub, { color: colors.label2 }]}>
                      {item.subtitle}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color={colors.label3} />
                </Pressable>
              ))}
            </GlassSurface>
          )}
        </View>
      </ScrollView>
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
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: spacing.sm,
    gap: spacing.md,
  },
  headerDesktop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.lg,
    paddingTop: 0,
    marginBottom: spacing.xs,
  },
  searchIconBtn: {
    width: touchTarget.minWidth,
    height: touchTarget.minHeight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitles: {
    gap: 2,
  },
  largeTitle: {
    ...typeScale.largeTitle,
  },
  headerSub: {
    ...typeScale.subhead,
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: touchTarget.minHeight,
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
  },
  searchBarDesktop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    height: 42,
    width: 340,
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  searchPlaceholder: {
    ...typeScale.body,
  },
  searchPlaceholderDesktop: {
    ...typeScale.subhead,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: spacing.sm,
  },
  sectionTitle: {
    ...typeScale.title3,
  },
  sectionAction: {
    minHeight: touchTarget.minHeight,
    justifyContent: 'center',
    paddingHorizontal: spacing.xs,
  },
  sectionActionText: {
    ...typeScale.subhead,
    fontWeight: '500',
  },
  loadingRow: {
    height: 180,
    alignItems: 'center',
    justifyContent: 'center',
  },
  desktopGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  cardHover: {
    opacity: 0.92,
  },
  cardsRow: {
    gap: spacing.md,
    paddingRight: spacing.lg,
  },
  cardPress: {
    width: 156,
  },
  playlistCard: {
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  playlistCover: {
    width: 156,
    height: 156,
  },
  coverFallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardText: {
    padding: spacing.sm,
    gap: 3,
    minHeight: 68,
    justifyContent: 'space-between',
  },
  cardTextDesktop: {
    padding: spacing.md,
    gap: 4,
    minHeight: 74,
    justifyContent: 'space-between',
  },
  cardTitle: {
    ...typeScale.footnote,
    fontWeight: '600',
  },
  cardTitleDesktop: {
    ...typeScale.subhead,
    fontSize: 14,
    fontWeight: '600',
  },
  cardSub: {
    ...typeScale.caption2,
  },
  chartList: {
    paddingHorizontal: spacing.lg,
  },
  chartRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 68,
    gap: spacing.md,
    paddingVertical: spacing.sm,
  },
  chartCardDesktop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  rank: {
    ...typeScale.title3,
    width: 22,
    textAlign: 'center',
  },
  rankDesktop: {
    ...typeScale.title2,
    width: 34,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  chartCover: {
    width: 46,
    height: 46,
    borderRadius: radii.sm,
  },
  chartCoverDesktop: {
    width: 60,
    height: 60,
    borderRadius: radii.md,
  },
  chartIcon: {
    width: 46,
    height: 46,
    borderRadius: radii.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chartText: {
    flex: 1,
    gap: 2,
  },
  chartTitle: {
    ...typeScale.body,
    fontWeight: '600',
  },
  chartSub: {
    ...typeScale.caption1,
  },
});
