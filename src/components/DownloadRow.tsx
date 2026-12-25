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
import type { DownloadRecord, SourceBinding, UnifiedTrack } from '../core/models';
import { resolveWebDownloadUri } from '../platform/webDownloadStore';
import { useTheme } from '../theme';
import { radii, spacing, typeScale, touchTarget } from '../theme/tokens';
import { CoverImage } from './CoverImage';
import { PlayingSpectrum } from './PlayingSpectrum';
import { TapFeedbackOverlay, useTapFeedback } from './TapFeedback';

export interface DownloadRowProps {
  record: DownloadRecord;
  covers: string[];
  isCurrent: boolean;
  isPlaying: boolean;
  onPress: () => void;
  onRetry: () => void;
  onDelete: () => void;
  hideBottomBorder?: boolean;
  style?: StyleProp<ViewStyle>;
}

export function getDownloadRecordCovers(
  record: DownloadRecord,
  libraryCoverMap: Map<string, string>,
): string[] {
  const out: string[] = [];
  if (record.coverUri) {
    const local =
      Platform.OS === 'web'
        ? resolveWebDownloadUri(record.coverUri)
        : record.coverUri;
    if (local && /^(https?:|file:|blob:|data:)/i.test(local)) {
      out.push(local);
    }
  }
  const remote = record.coverUrl?.trim();
  if (remote && !out.includes(remote)) out.push(remote);
  const fromLib = libraryCoverMap.get(record.canonicalKey);
  if (fromLib && !out.includes(fromLib)) out.push(fromLib);
  return out;
}

export function trackFromDownloadRecord(
  record: {
    canonicalKey: string;
    title: string;
    artists: string[];
    album?: string;
    durationMs: number;
    providerId: string;
    sourceTrackId: string;
    quality: UnifiedTrack['primaryBinding']['quality'];
    coverUrl?: string;
  },
  resolvedCoverUrl?: string,
): UnifiedTrack {
  const binding: SourceBinding = {
    providerId: record.providerId,
    sourceTrackId: record.sourceTrackId,
    quality: record.quality,
  };
  return {
    canonicalKey: record.canonicalKey,
    meta: {
      title: record.title,
      artists: record.artists,
      album: record.album,
      coverUrl: resolvedCoverUrl ?? record.coverUrl,
      durationMs: record.durationMs,
    },
    primaryBinding: binding,
    bindings: [binding],
  };
}

export const DownloadRow = React.memo(function DownloadRow({
  record,
  covers,
  isCurrent,
  isPlaying,
  onPress,
  onRetry,
  onDelete,
  hideBottomBorder = false,
  style,
}: DownloadRowProps): React.ReactElement {
  const { colors } = useTheme();
  const { opacity, overlayColor, triggerTap } = useTapFeedback();

  const completed = record.status === 'completed';
  const failed = record.status === 'failed';
  const active = record.status === 'downloading' || record.status === 'queued';
  const statusText = completed
    ? `已完成 · ${record.quality === 'unknown' ? '自动' : record.quality.toUpperCase()}`
    : failed
      ? `下载失败${record.error ? `：${record.error}` : ''}`
      : active
        ? `下载中 ${Math.round(record.progress * 100)}%`
        : record.status === 'cancelled'
          ? '已取消'
          : '排队中';

  return (
    <View
      style={[
        styles.downloadRow,
        {
          borderBottomColor: colors.separator,
          borderBottomWidth: hideBottomBorder ? 0 : StyleSheet.hairlineWidth,
        },
        style,
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`播放 ${record.title}`}
        onPress={() => {
          if (completed) {
            triggerTap();
            onPress();
          }
        }}
        style={[
          styles.downloadMain,
          Platform.OS === 'web' && completed ? ({ cursor: 'pointer' } as never) : null,
        ]}
      >
        <View style={[styles.downloadCover, { backgroundColor: colors.fillSecondary }]}>
          <CoverImage
            uri={covers[0]}
            fallbackUris={covers.slice(1)}
            style={styles.downloadCoverImg}
            fallbackIcon="musical-note"
            fallbackIconSize={20}
            fallbackIconColor={colors.label2}
          />
          {isCurrent ? (
            <PlayingSpectrum playing={isPlaying} borderRadius={radii.sm} />
          ) : null}
        </View>
        <View style={styles.downloadText}>
          <Text
            allowFontScaling
            numberOfLines={1}
            style={[
              styles.downloadTitle,
              {
                color: isCurrent ? colors.accentText : colors.label,
              },
            ]}
          >
            {record.title}
          </Text>
          <Text
            allowFontScaling
            numberOfLines={1}
            style={[styles.downloadMeta, { color: failed ? colors.danger : colors.label2 }]}
          >
            {record.artists.join(' / ')} · {statusText}
          </Text>
          {active ? (
            <View style={[styles.progressTrack, { backgroundColor: colors.separator }]}>
              <View
                style={[
                  styles.progressFill,
                  {
                    backgroundColor: colors.accentFill,
                    width: `${Math.round(record.progress * 100)}%` as `${number}%`,
                  },
                ]}
              />
            </View>
          ) : null}
        </View>
      </Pressable>
      <View style={styles.downloadActions}>
        {failed ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="重试下载"
            onPress={onRetry}
            style={[
              styles.iconButton,
              Platform.OS === 'web' ? ({ cursor: 'pointer' } as never) : null,
            ]}
          >
            <Ionicons name="refresh-outline" size={20} color={colors.accentText} />
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="删除下载"
          onPress={onDelete}
          style={[
            styles.iconButton,
            Platform.OS === 'web' ? ({ cursor: 'pointer' } as never) : null,
          ]}
        >
          <Ionicons name="trash-outline" size={20} color={colors.label2} />
        </Pressable>
      </View>
      <TapFeedbackOverlay opacity={opacity} color={overlayColor} />
    </View>
  );
});

const styles = StyleSheet.create({
  downloadRow: {
    position: 'relative',
    overflow: 'hidden',
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 68,
    paddingLeft: spacing.lg,
    paddingRight: spacing.xs,
  },
  downloadMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.sm,
  },
  downloadCover: {
    position: 'relative',
    width: 48,
    height: 48,
    borderRadius: radii.sm,
    overflow: 'hidden',
  },
  downloadCoverImg: {
    width: 48,
    height: 48,
    borderRadius: radii.sm,
  },
  downloadText: {
    flex: 1,
    gap: 3,
  },
  downloadTitle: {
    ...typeScale.body,
    fontWeight: '500',
  },
  downloadMeta: {
    ...typeScale.footnote,
  },
  progressTrack: {
    height: 3,
    borderRadius: 2,
    overflow: 'hidden',
    marginTop: 4,
  },
  progressFill: {
    height: '100%',
    borderRadius: 2,
  },
  downloadActions: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  iconButton: {
    width: touchTarget.minWidth,
    height: touchTarget.minHeight,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
