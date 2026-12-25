import React from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { DownloadStatus, UnifiedTrack } from '../core/models';
import { usePlayerStore } from '../store/playerStore';
import { repairBrokenTrackCover } from '../services/coverEnrichService';
import { useTheme } from '../theme';
import { radii, spacing, typeScale, touchTarget } from '../theme/tokens';
import { CoverImage } from './CoverImage';
import { PlayingSpectrum } from './PlayingSpectrum';
import { SourceBadge } from './SourceBadge';
import {
  TapFeedbackOverlay,
  useTapFeedback,
} from './TapFeedback';

export interface TrackRowProps {
  track: UnifiedTrack;
  onPress?: () => void;
  onToggleFavorite?: () => void;
  onDownload?: () => void;
  onSwitchSource?: () => void;
  isFavorite?: boolean;
  downloadStatus?: DownloadStatus;
  subtitle?: string;
  trailing?: React.ReactNode;
  showSourceBadge?: boolean;
  hideBottomBorder?: boolean;
  onCoverFailed?: (track: UnifiedTrack) => void;
  style?: StyleProp<ViewStyle>;
}

function downloadIcon(status?: DownloadStatus): keyof typeof Ionicons.glyphMap {
  switch (status) {
    case 'completed':
      return 'checkmark-circle';
    case 'downloading':
    case 'queued':
      return 'cloud-download-outline';
    case 'failed':
      return 'alert-circle-outline';
    default:
      return 'download-outline';
  }
}

/** Standard 56dp+ list row with cover, metadata, source badge and quick actions. */
export const TrackRow = React.memo(function TrackRow({
  track,
  onPress,
  onToggleFavorite,
  onDownload,
  onSwitchSource,
  isFavorite = false,
  downloadStatus,
  subtitle,
  trailing,
  showSourceBadge = false,
  hideBottomBorder = false,
  onCoverFailed,
  style,
}: TrackRowProps): React.ReactElement {
  const { colors } = useTheme();
  const handleCoverAllFailed = React.useCallback(() => {
    if (onCoverFailed) {
      onCoverFailed(track);
      return;
    }
    void repairBrokenTrackCover(track);
  }, [onCoverFailed, track]);
  const isCurrent = usePlayerStore(
    (s) => s.currentTrack?.canonicalKey === track.canonicalKey,
  );
  const isCurrentPlaying = usePlayerStore(
    (s) => s.currentTrack?.canonicalKey === track.canonicalKey && s.isPlaying,
  );
  const { opacity, overlayColor, triggerTap } = useTapFeedback();

  const secondary =
    subtitle ??
    [track.meta.artists.join(' / '), track.meta.album].filter(Boolean).join(' · ');

  const downloadColor =
    downloadStatus === 'completed'
      ? colors.accentText
      : downloadStatus === 'failed'
        ? colors.danger
        : downloadStatus === 'downloading' || downloadStatus === 'queued'
          ? colors.accentText
          : colors.label2;

  return (
    <View
      style={[
        styles.row,
        {
          borderBottomColor: colors.separator,
          borderBottomWidth: hideBottomBorder ? 0 : StyleSheet.hairlineWidth,
        },
        style,
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`播放 ${track.meta.title}`}
        onPress={() => {
          triggerTap();
          onPress?.();
        }}
        style={[
          styles.main,
          Platform.OS === 'web' ? ({ cursor: 'pointer' } as never) : null,
        ]}
      >
        <View style={styles.coverWrap}>
          <CoverImage
            uri={track.meta.coverUrl}
            sizeHint="thumb"
            style={styles.cover}
            fallbackIcon="musical-note"
            fallbackIconSize={20}
            fallbackIconColor={colors.label2}
            onAllFailed={handleCoverAllFailed}
          />
          {isCurrent ? (
            <PlayingSpectrum playing={isCurrentPlaying} borderRadius={radii.sm} />
          ) : null}
        </View>
        <View style={styles.info}>
          <Text
            allowFontScaling
            numberOfLines={1}
            style={[
              styles.title,
              {
                color: isCurrent ? colors.accentText : colors.label,
                fontWeight: isCurrent ? '600' : '500',
              },
            ]}
          >
            {track.meta.title}
          </Text>
          <View style={styles.metaRow}>
            <Text
              allowFontScaling
              numberOfLines={1}
              style={[styles.subtitle, { color: colors.label2 }]}
            >
              {secondary || '未知歌手'}
            </Text>
            {showSourceBadge ? (
              <SourceBadge providerId={track.primaryBinding.providerId} compact />
            ) : null}
            {showSourceBadge && track.bindings.length > 1 ? (
              <View
                style={[
                  styles.fallbackPill,
                  { backgroundColor: colors.fillSecondary },
                ]}
              >
                <Text
                  allowFontScaling
                  style={[styles.fallbackText, { color: colors.label2 }]}
                >
                  +{track.bindings.length - 1}
                </Text>
              </View>
            ) : null}
          </View>
        </View>
      </Pressable>

      <View style={styles.actions}>
        {trailing}
        {onSwitchSource ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="切换音源"
            onPress={onSwitchSource}
            style={styles.iconButton}
          >
            <Ionicons name="swap-horizontal-outline" size={21} color={colors.label2} />
          </Pressable>
        ) : null}
        {onDownload ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="下载"
            onPress={onDownload}
            style={styles.iconButton}
          >
            <Ionicons name={downloadIcon(downloadStatus)} size={21} color={downloadColor} />
          </Pressable>
        ) : null}
        {onToggleFavorite ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isFavorite ? '取消喜欢' : '喜欢'}
            onPress={onToggleFavorite}
            style={styles.iconButton}
          >
            <Ionicons
              name={isFavorite ? 'heart' : 'heart-outline'}
              size={22}
              color={isFavorite ? colors.accentText : colors.label2}
            />
          </Pressable>
        ) : null}
      </View>

      <TapFeedbackOverlay opacity={opacity} color={overlayColor} />
    </View>
  );
});

const styles = StyleSheet.create({
  row: {
    position: 'relative',
    overflow: 'hidden',
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 64,
    paddingLeft: spacing.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  main: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.sm,
    minHeight: 56,
  },
  coverWrap: {
    position: 'relative',
    width: 48,
    height: 48,
    borderRadius: radii.sm,
    overflow: 'hidden',
  },
  cover: {
    width: 48,
    height: 48,
    borderRadius: radii.sm,
  },
  info: {
    flex: 1,
    gap: 3,
  },
  title: {
    ...typeScale.body,
    fontWeight: '500',
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  subtitle: {
    ...typeScale.footnote,
    flexShrink: 1,
  },
  fallbackPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radii.sm,
  },
  fallbackText: {
    ...typeScale.caption2,
    fontWeight: '600',
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingRight: spacing.xs,
  },
  iconButton: {
    width: touchTarget.minWidth,
    height: touchTarget.minHeight,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
