import React, { useEffect, useMemo } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useDownloadStore } from '../store/downloadStore';
import { useLibraryStore } from '../store/libraryStore';
import { usePlayerStore } from '../store/playerStore';
import { enrichMissingTrackCovers } from '../services/coverEnrichService';
import { togglePlayPause } from '../services/playbackService';
import { useTheme } from '../theme';
import { radii, spacing, typeScale } from '../theme/tokens';
import { GlassSurface } from './GlassSurface';
import { CoverImage } from './CoverImage';

export interface MiniPlayerProps {
  style?: StyleProp<ViewStyle>;
}

/**
 * Floating Liquid Glass mini player pinned above the tab bar. Tapping the
 * metadata area opens the full-screen player modal.
 */
export function MiniPlayer({ style }: MiniPlayerProps): React.ReactElement | null {
  const router = useRouter();
  const { colors } = useTheme();
  const track = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isLoading = usePlayerStore((s) => s.isLoading);
  const positionMs = usePlayerStore((s) => s.positionMs);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const downloadRecord = useDownloadStore((s) =>
    track ? s.records.find((r) => r.canonicalKey === track.canonicalKey) : undefined,
  );
  const libraryCoverUrl = useLibraryStore((s) => {
    if (!track) return undefined;
    const key = track.canonicalKey;
    const fav = s.favorites.find((t) => t.canonicalKey === key && t.meta.coverUrl);
    if (fav?.meta.coverUrl) return fav.meta.coverUrl;
    const rec = s.recentTracks.find((t) => t.canonicalKey === key && t.meta.coverUrl);
    if (rec?.meta.coverUrl) return rec.meta.coverUrl;
    for (const pl of s.playlists) {
      const hit = pl.tracks.find((t) => t.canonicalKey === key && t.meta.coverUrl);
      if (hit?.meta.coverUrl) return hit.meta.coverUrl;
    }
    return undefined;
  });

  const fallbackCoverUris = useMemo(
    () => [libraryCoverUrl, downloadRecord?.coverUri, downloadRecord?.coverUrl],
    [downloadRecord?.coverUri, downloadRecord?.coverUrl, libraryCoverUrl],
  );

  useEffect(() => {
    if (track && !track.meta.coverUrl && !libraryCoverUrl && !downloadRecord?.coverUri && !downloadRecord?.coverUrl) {
      void enrichMissingTrackCovers([track], 1);
    }
  }, [downloadRecord?.coverUri, downloadRecord?.coverUrl, libraryCoverUrl, track]);

  if (!track) return null;

  const progress =
    durationMs > 0 ? Math.max(0, Math.min(1, positionMs / durationMs)) : 0;

  return (
    <GlassSurface style={[styles.container, style]} borderRadius={radii.lg} blurOnAndroid>
      <View style={styles.row}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="打开播放器"
          onPress={() => router.push('/player')}
          style={styles.metaButton}
        >
          <CoverImage
            uri={track.meta.coverUrl ?? libraryCoverUrl ?? downloadRecord?.coverUri ?? downloadRecord?.coverUrl}
            fallbackUris={fallbackCoverUris}
            sizeHint="thumb"
            style={styles.cover}
            fallbackIcon="musical-notes"
            fallbackIconSize={20}
            fallbackIconColor={colors.label2}
          />
          <View style={styles.textBlock}>
            <Text
              allowFontScaling
              numberOfLines={1}
              style={[styles.title, { color: colors.label }]}
            >
              {track.meta.title}
            </Text>
            <View style={styles.subRow}>
              <Text
                allowFontScaling
                numberOfLines={1}
                style={[styles.subtitle, { color: colors.label2 }]}
              >
                {track.meta.artists.join(' / ')}
              </Text>
            </View>
          </View>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={isPlaying ? '暂停' : '播放'}
          onPress={togglePlayPause}
          style={styles.playButton}
        >
          <Ionicons
            name={isLoading ? 'hourglass-outline' : isPlaying ? 'pause' : 'play'}
            size={26}
            color={colors.accentText}
          />
        </Pressable>
      </View>
      <View style={[styles.progressTrack, { backgroundColor: colors.separator }]}>
        <View
          style={[
            styles.progressFill,
            { backgroundColor: colors.accentFill, width: `${Math.round(progress * 100)}%` as `${number}%` },
          ]}
        />
      </View>
    </GlassSurface>
  );
}

const styles = StyleSheet.create({
  container: {
    marginHorizontal: spacing.md,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: spacing.md,
    paddingRight: spacing.sm,
    paddingVertical: spacing.sm,
    gap: spacing.sm,
  },
  metaButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 48,
  },
  cover: {
    width: 44,
    height: 44,
    borderRadius: radii.sm,
  },
  coverFallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  textBlock: {
    flex: 1,
    gap: 3,
  },
  title: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  subRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  subtitle: {
    ...typeScale.caption1,
    flex: 1,
  },
  playButton: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  progressTrack: {
    height: 2,
    marginHorizontal: spacing.md,
    marginBottom: spacing.sm,
    borderRadius: 1,
    overflow: 'hidden',
  },
  progressFill: {
    height: 2,
    borderRadius: 1,
  },
});
