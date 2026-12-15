import React, { useEffect, useMemo, useState } from 'react';
import {
  Image,
  Platform,
  StyleSheet,
  View,
  type ImageStyle,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../theme';
import { buildCoverCandidates, normalizeCoverUri } from '../utils/coverUrl';

export { buildCoverCandidates, normalizeCoverUri };

export interface CoverImageProps {
  uri?: string | null;
  fallbackUris?: Array<string | null | undefined>;
  style?: StyleProp<ImageStyle>;
  fallbackStyle?: StyleProp<ViewStyle>;
  fallbackIcon?: keyof typeof Ionicons.glyphMap;
  fallbackIconSize?: number;
  fallbackIconColor?: string;
  renderFallback?: () => React.ReactElement;
}

/**
 * Resilient album/playlist cover image with automatic Web proxy fallback and
 * multi-candidate URI recovery.
 */
export const CoverImage = React.memo(function CoverImage({
  uri,
  fallbackUris,
  style,
  fallbackStyle,
  fallbackIcon = 'musical-note',
  fallbackIconSize = 20,
  fallbackIconColor,
  renderFallback,
}: CoverImageProps): React.ReactElement {
  const { colors } = useTheme();

  const fallbackKey = fallbackUris ? fallbackUris.filter(Boolean).join('|') : '';
  const candidates = useMemo(
    () => buildCoverCandidates(uri, fallbackUris),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [uri, fallbackKey],
  );
  const candidatesKey = candidates.join('|');
  const [index, setIndex] = useState(0);

  useEffect(() => {
    setIndex(0);
  }, [candidatesKey]);

  const activeUri = candidates[index];

  if (activeUri) {
    return (
      <Image
        source={{ uri: activeUri }}
        onError={() => setIndex((prev) => prev + 1)}
        style={style}
      />
    );
  }

  if (renderFallback) {
    return renderFallback();
  }

  return (
    <View
      style={[
        style as StyleProp<ViewStyle>,
        styles.fallback,
        { backgroundColor: colors.fillSecondary },
        fallbackStyle,
      ]}
    >
      <Ionicons
        name={fallbackIcon}
        size={fallbackIconSize}
        color={fallbackIconColor ?? colors.label2}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  fallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});
