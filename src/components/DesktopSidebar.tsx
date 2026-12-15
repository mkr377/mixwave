import React, { useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { usePathname, useRouter } from 'expo-router';
import { useTheme } from '../theme';
import { radii, spacing, typeScale } from '../theme/tokens';
import { useLibraryStore } from '../store/libraryStore';
import { useSettingsStore } from '../store/settingsStore';
import { isWebDavLoggedIn } from '../services/syncService';

export type SidebarActiveKey =
  | 'discover'
  | 'search'
  | 'library'
  | 'settings'
  | 'favorites'
  | 'recent'
  | 'downloads'
  | `playlist:${string}`;

export interface DesktopSidebarProps {
  width: number;
  activeKeyOverride?: SidebarActiveKey;
}

function NavRow({
  icon,
  label,
  badge,
  active,
  onPress,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  badge?: string | number;
  active?: boolean;
  onPress: () => void;
}): React.ReactElement {
  const { colors, isDark } = useTheme();
  const activeBg = isDark ? 'rgba(224, 36, 60, 0.20)' : 'rgba(215, 0, 34, 0.10)';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={(state) => {
        const hovered = (state as { hovered?: boolean }).hovered;
        return [
          styles.navItem,
          active && { backgroundColor: activeBg },
          !active && hovered && { backgroundColor: colors.fillSecondary },
          Platform.OS === 'web' ? ({ cursor: 'pointer' } as never) : null,
        ];
      }}
    >
      <Ionicons
        name={icon}
        size={18}
        color={active ? colors.accentText : colors.label2}
      />
      <Text
        numberOfLines={1}
        style={[
          styles.navLabel,
          {
            color: active ? colors.accentText : colors.label,
            fontWeight: active ? '600' : '500',
          },
        ]}
      >
        {label}
      </Text>
      {badge !== undefined && badge !== 0 ? (
        <Text
          numberOfLines={1}
          style={[
            styles.navBadge,
            { color: active ? colors.accentText : colors.label3 },
          ]}
        >
          {badge}
        </Text>
      ) : null}
    </Pressable>
  );
}

export function DesktopSidebar({
  width,
  activeKeyOverride,
}: DesktopSidebarProps): React.ReactElement {
  const router = useRouter();
  const pathname = usePathname();
  const { colors, isDark } = useTheme();
  const favoritesCount = useLibraryStore((s) => s.favorites.length);
  const recentCount = useLibraryStore((s) => s.recentTracks.length);
  const playlists = useLibraryStore((s) => s.playlists);
  const webdav = useSettingsStore((s) => s.webdav);
  const webdavLoggedIn = isWebDavLoggedIn(webdav);

  const [quickQuery, setQuickQuery] = useState('');

  const inferredKey: SidebarActiveKey = activeKeyOverride
    ? activeKeyOverride
    : pathname.includes('/search')
      ? 'search'
      : pathname.includes('/library')
        ? 'library'
        : pathname.includes('/settings')
          ? 'settings'
          : 'discover';

  const submitQuickSearch = () => {
    const q = quickQuery.trim();
    if (q) {
      router.push({ pathname: '/search', params: { q } });
    } else {
      router.push('/search');
    }
  };

  const sidebarBg = isDark ? 'rgba(24, 24, 27, 0.96)' : 'rgba(247, 247, 250, 0.96)';

  const syncStateLabel = webdavLoggedIn ? '已开启' : '未开启';

  const syncIconName: keyof typeof Ionicons.glyphMap = webdavLoggedIn
    ? 'cloud-done-outline'
    : 'cloud-outline';

  const syncDotColor = webdavLoggedIn ? colors.accentText : colors.label3;

  return (
    <View
      style={[
        styles.sidebar,
        {
          width,
          backgroundColor: sidebarBg,
          borderRightColor: colors.separator,
        },
      ]}
    >
      <View style={styles.brandRow}>
        <View style={[styles.brandIcon, { backgroundColor: colors.accentFill }]}>
          <Ionicons name="musical-notes" size={18} color={colors.onAccent} />
        </View>
        <View style={styles.brandTextWrap}>
          <Text style={[styles.brandTitle, { color: colors.label }]}>MixWave</Text>
          <Text style={[styles.brandSub, { color: colors.label3 }]}>Desktop</Text>
        </View>
      </View>

      <View
        style={[
          styles.searchWrap,
          { backgroundColor: colors.fillSecondary, borderColor: colors.separator },
        ]}
      >
        <Ionicons name="search" size={16} color={colors.label2} />
        <TextInput
          accessibilityLabel="搜索歌曲、歌手或专辑"
          value={quickQuery}
          onChangeText={setQuickQuery}
          onSubmitEditing={submitQuickSearch}
          placeholder="搜索歌曲、歌手…"
          placeholderTextColor={colors.label2}
          returnKeyType="search"
          style={[styles.searchInput, { color: colors.label }]}
        />
        {quickQuery.length > 0 ? (
          <Pressable onPress={() => setQuickQuery('')} hitSlop={6}>
            <Ionicons name="close-circle" size={16} color={colors.label3} />
          </Pressable>
        ) : null}
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <Text style={[styles.groupTitle, { color: colors.label3 }]}>浏览</Text>
        <NavRow
          icon="compass-outline"
          label="发现音乐"
          active={inferredKey === 'discover'}
          onPress={() => router.replace('/(tabs)/discover')}
        />
        <NavRow
          icon="search-outline"
          label="搜索"
          active={inferredKey === 'search'}
          onPress={() => router.push('/search')}
        />
        <NavRow
          icon="library-outline"
          label="音乐库总览"
          active={inferredKey === 'library'}
          onPress={() =>
            router.replace({
              pathname: '/(tabs)/library',
              params: { section: 'all', ts: String(Date.now()) },
            })
          }
        />

        <Text style={[styles.groupTitle, styles.groupSpacing, { color: colors.label3 }]}>
          我的资料库
        </Text>
        <NavRow
          icon="heart-outline"
          label="我喜欢的音乐"
          badge={favoritesCount}
          active={inferredKey === 'favorites'}
          onPress={() =>
            router.replace({
              pathname: '/(tabs)/library',
              params: { section: 'favorites', ts: String(Date.now()) },
            })
          }
        />
        <NavRow
          icon="time-outline"
          label="最近播放"
          badge={recentCount}
          active={inferredKey === 'recent'}
          onPress={() =>
            router.replace({
              pathname: '/(tabs)/library',
              params: { section: 'recent', ts: String(Date.now()) },
            })
          }
        />
        <NavRow
          icon="download-outline"
          label="本地下载"
          active={inferredKey === 'downloads'}
          onPress={() =>
            router.replace({
              pathname: '/(tabs)/library',
              params: { section: 'downloads', ts: String(Date.now()) },
            })
          }
        />

        <View style={[styles.playlistHeader, styles.groupSpacing]}>
          <Text style={[styles.groupTitle, { color: colors.label3 }]}>
            我的歌单 {playlists.length > 0 ? `(${playlists.length})` : ''}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="导入歌单"
            onPress={() =>
              router.replace({
                pathname: '/(tabs)/library',
                params: { action: 'import', ts: String(Date.now()) },
              })
            }
            hitSlop={6}
            style={Platform.OS === 'web' ? ({ cursor: 'pointer' } as never) : null}
          >
            <Ionicons name="add-circle-outline" size={17} color={colors.accentText} />
          </Pressable>
        </View>

        {playlists.length === 0 ? (
          <Text style={[styles.emptyPlaylist, { color: colors.label3 }]}>
            暂无歌单，点右上角导入
          </Text>
        ) : (
          playlists.map((pl) => (
            <NavRow
              key={pl.id}
              icon="musical-notes-outline"
              label={pl.name}
              badge={pl.tracks.length}
              active={inferredKey === `playlist:${pl.id}`}
              onPress={() =>
                router.replace({
                  pathname: '/(tabs)/library',
                  params: {
                    section: 'playlists',
                    playlistId: pl.id,
                    ts: String(Date.now()),
                  },
                })
              }
            />
          ))
        )}
      </ScrollView>

      <View style={[styles.footer, { borderTopColor: colors.separator }]}>
        <NavRow
          icon="settings-outline"
          label="设置"
          active={inferredKey === 'settings'}
          onPress={() => router.replace('/(tabs)/settings')}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`WebDAV 同步 ${syncStateLabel}`}
          onPress={() => router.replace('/(tabs)/settings')}
          style={[
            styles.syncChip,
            { backgroundColor: colors.fillSecondary },
            Platform.OS === 'web' ? ({ cursor: 'pointer' } as never) : null,
          ]}
        >
          <Ionicons name={syncIconName} size={16} color={syncDotColor} />
          <Text numberOfLines={1} style={[styles.syncText, { color: colors.label }]}>
            WebDAV 同步
          </Text>
          <Text
            numberOfLines={1}
            style={[styles.syncStateBadge, { color: syncDotColor }]}
          >
            {syncStateLabel}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  sidebar: {
    borderRightWidth: StyleSheet.hairlineWidth,
    paddingTop: spacing.lg,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.md,
    justifyContent: 'space-between',
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.xs,
    marginBottom: spacing.md,
  },
  brandIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandTextWrap: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 6,
  },
  brandTitle: {
    ...typeScale.headline,
    fontSize: 19,
    fontWeight: '700',
  },
  brandSub: {
    ...typeScale.caption2,
    fontWeight: '600',
  },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    height: 36,
    borderRadius: radii.sm,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.sm,
    marginBottom: spacing.md,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    paddingVertical: 0,
    ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as never) : {}),
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingBottom: spacing.md,
    gap: 2,
  },
  groupTitle: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.4,
    paddingHorizontal: spacing.sm,
    marginBottom: 4,
  },
  groupSpacing: {
    marginTop: spacing.md,
  },
  playlistHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingRight: spacing.xs,
  },
  navItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    height: 38,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.sm,
  },
  navLabel: {
    flex: 1,
    fontSize: 14,
  },
  navBadge: {
    fontSize: 12,
    fontWeight: '500',
  },
  emptyPlaylist: {
    fontSize: 12,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: spacing.sm,
    gap: spacing.xs,
  },
  syncChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: spacing.sm,
    paddingVertical: 7,
    borderRadius: radii.sm,
  },
  syncDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  syncText: {
    fontSize: 12,
    fontWeight: '500',
    flex: 1,
  },
  syncStateBadge: {
    fontSize: 11,
    fontWeight: '600',
  },
});
