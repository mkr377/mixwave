import React from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { SourceBinding, UnifiedTrack } from '../core/models';
import { useSourceStore } from '../store/sourceStore';
import { useTheme } from '../theme';
import { radii, spacing, typeScale, touchTarget } from '../theme/tokens';
import { GlassSurface } from './GlassSurface';
import { providerLabel } from './SourceBadge';

export interface SourcePickerSheetProps {
  track: UnifiedTrack | null;
  visible: boolean;
  onClose: () => void;
  onSelect: (binding: SourceBinding) => void;
  localAvailable?: boolean;
  onSelectLocal?: () => void;
}

function bindingKey(binding: SourceBinding): string {
  return `${binding.providerId}::${binding.sourceTrackId}::${binding.subSource ?? ''}`;
}

/** Bottom sheet for manually switching a track's playback source. */
export function SourcePickerSheet({
  track,
  visible,
  onClose,
  onSelect,
  localAvailable = false,
  onSelectLocal,
}: SourcePickerSheetProps): React.ReactElement {
  const { colors } = useTheme();
  const health = useSourceStore((s) => s.health);

  if (!track) {
    return (
      <Modal visible={false} transparent animationType="none" onRequestClose={onClose}>
        <View />
      </Modal>
    );
  }

  const primaryKey = bindingKey(track.primaryBinding);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.root}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭音源选择"
          style={[styles.backdrop, { backgroundColor: colors.scrim }]}
          onPress={onClose}
        />
        <GlassSurface style={styles.sheet} borderRadius={radii.lg} intensity={70}>
          <View style={[styles.handle, { backgroundColor: colors.separator }]} />
          <View style={styles.header}>
            <View style={styles.headerText}>
              <Text allowFontScaling style={[styles.title, { color: colors.label }]}>
                切换音源
              </Text>
              <Text
                allowFontScaling
                numberOfLines={1}
                style={[styles.subtitle, { color: colors.label2 }]}
              >
                {track.meta.title} · {track.meta.artists.join(' / ')}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭"
              onPress={onClose}
              style={styles.closeButton}
            >
              <Ionicons name="close" size={22} color={colors.label2} />
            </Pressable>
          </View>

          <ScrollView
            style={styles.list}
            contentContainerStyle={styles.listContent}
            showsVerticalScrollIndicator={false}
          >
            {localAvailable && onSelectLocal ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  onSelectLocal();
                  onClose();
                }}
                style={[styles.row, { borderBottomColor: colors.separator }]}
              >
                <View
                  style={[
                    styles.rowIcon,
                    { backgroundColor: colors.fillSecondary },
                  ]}
                >
                  <Ionicons name="phone-portrait-outline" size={20} color={colors.label} />
                </View>
                <View style={styles.rowText}>
                  <Text allowFontScaling style={[styles.rowTitle, { color: colors.label }]}>
                    本地离线文件
                  </Text>
                  <Text allowFontScaling style={[styles.rowMeta, { color: colors.label2 }]}>
                    已下载 · 无需网络
                  </Text>
                </View>
              </Pressable>
            ) : null}

            {track.bindings.map((binding) => {
              const isPrimary = bindingKey(binding) === primaryKey;
              const providerHealth = health[binding.providerId];
              const isOpen = providerHealth?.circuitState === 'open';
              const qualityLabel =
                binding.quality === 'unknown' ? '自动' : binding.quality.toUpperCase();
              const latency =
                binding.latencyMs !== undefined
                  ? `${Math.round(binding.latencyMs)} ms`
                  : '延迟未知';
              return (
                <Pressable
                  key={bindingKey(binding)}
                  accessibilityRole="button"
                  onPress={() => {
                    onSelect(binding);
                    onClose();
                  }}
                  style={[styles.row, { borderBottomColor: colors.separator }]}
                >
                  <View
                    style={[
                      styles.rowIcon,
                      {
                        backgroundColor: isPrimary
                          ? colors.accentFill
                          : colors.fillSecondary,
                      },
                    ]}
                  >
                    <Ionicons
                      name="musical-notes-outline"
                      size={20}
                      color={isPrimary ? colors.onAccent : colors.label}
                    />
                  </View>
                  <View style={styles.rowText}>
                    <View style={styles.rowTitleLine}>
                      <Text
                        allowFontScaling
                        style={[styles.rowTitle, { color: colors.label }]}
                      >
                        {providerLabel(binding.providerId)}
                        {binding.subSource ? ` · ${binding.subSource}` : ''}
                      </Text>
                      {isPrimary ? (
                        <View
                          style={[
                            styles.tag,
                            { backgroundColor: colors.fillSecondary },
                          ]}
                        >
                          <Text
                            allowFontScaling
                            style={[styles.tagText, { color: colors.label2 }]}
                          >
                            当前
                          </Text>
                        </View>
                      ) : null}
                    </View>
                    <Text
                      allowFontScaling
                      style={[styles.rowMeta, { color: colors.label2 }]}
                    >
                      {qualityLabel} · {latency}
                      {isOpen ? ' · 熔断冷却中' : ''}
                      {binding.expiresAt
                        ? ` · ${binding.expiresAt > Date.now() ? '链接有效' : '链接已过期'}`
                        : ''}
                    </Text>
                  </View>
                  <Ionicons
                    name={isPrimary ? 'checkmark-circle' : 'chevron-forward'}
                    size={20}
                    color={isPrimary ? colors.accentText : colors.label3}
                  />
                </Pressable>
              );
            })}
          </ScrollView>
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
  backdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  sheet: {
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
    paddingBottom: spacing.xxxl,
    maxHeight: '72%',
  },
  handle: {
    alignSelf: 'center',
    width: 36,
    height: 5,
    borderRadius: 3,
    marginTop: spacing.sm,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
    gap: spacing.sm,
  },
  headerText: {
    flex: 1,
    gap: 2,
  },
  title: {
    ...typeScale.title3,
  },
  subtitle: {
    ...typeScale.footnote,
  },
  closeButton: {
    width: touchTarget.minWidth,
    height: touchTarget.minHeight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  list: {
    paddingHorizontal: spacing.lg,
  },
  listContent: {
    paddingBottom: spacing.lg,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 64,
    gap: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: spacing.sm,
  },
  rowIcon: {
    width: 40,
    height: 40,
    borderRadius: radii.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowText: {
    flex: 1,
    gap: 3,
  },
  rowTitleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  rowTitle: {
    ...typeScale.body,
    fontWeight: '500',
  },
  rowMeta: {
    ...typeScale.footnote,
  },
  tag: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  tagText: {
    ...typeScale.caption2,
    fontWeight: '600',
  },
});
