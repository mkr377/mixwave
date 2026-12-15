import React from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '../theme';
import { radii, spacing, typeScale } from '../theme/tokens';

export const PROVIDER_LABELS: Record<string, string> = {
  kuwo: '酷我音乐',
  meting: 'GD 聚合音乐',
  meting_mirror: '多节点镜像源',
  fivesing: '5sing 音乐',
  audius: 'Audius 音乐',
  gomusic: 'GoMusic',
  custom: '自定义',
  local: '本地',
};

export function providerLabel(providerId: string): string {
  return PROVIDER_LABELS[providerId] ?? providerId;
}

export interface SourceBadgeProps {
  providerId: string;
  label?: string;
  compact?: boolean;
  style?: StyleProp<ViewStyle>;
}

export function SourceBadge({
  providerId,
  label,
  compact = false,
  style,
}: SourceBadgeProps): React.ReactElement {
  const { colors } = useTheme();
  return (
    <View
      style={[
        styles.badge,
        compact && styles.badgeCompact,
        { backgroundColor: colors.fillSecondary, borderColor: colors.separator },
        style,
      ]}
    >
      <View style={[styles.dot, { backgroundColor: colors.accentFill }]} />
      <Text
        allowFontScaling
        numberOfLines={1}
        style={[
          styles.label,
          compact && styles.labelCompact,
          { color: colors.label },
        ]}
      >
        {label ?? providerLabel(providerId)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
    borderRadius: radii.sm,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 5,
  },
  badgeCompact: {
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  label: {
    ...typeScale.caption1,
    fontWeight: '600',
    includeFontPadding: false,
  },
  labelCompact: {
    ...typeScale.caption2,
    fontWeight: '600',
    includeFontPadding: false,
  },
});
