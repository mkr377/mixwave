import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Image,
  StyleSheet,
  View,
  type ImageStyle,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../theme';
import {
  buildCoverCandidates,
  markCoverHostFailed,
  markCoverHostSuccess,
  normalizeCoverUri,
} from '../utils/coverUrl';

export { buildCoverCandidates, normalizeCoverUri };

const COVER_LOAD_TIMEOUT_MS = 3500;

export interface CoverImageProps {
  uri?: string | null;
  fallbackUris?: Array<string | null | undefined>;
  style?: StyleProp<ImageStyle>;
  fallbackStyle?: StyleProp<ViewStyle>;
  fallbackIcon?: keyof typeof Ionicons.glyphMap;
  fallbackIconSize?: number;
  fallbackIconColor?: string;
  renderFallback?: () => React.ReactElement;
  onAllFailed?: (failedUri: string) => void;
}

/**
 * Resilient album/playlist cover image with automatic Web proxy fallback,
 * fast timeout failover, and failed-host cooldown memory.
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
  onAllFailed,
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
  const loadedUriRef = useRef<string | null>(null);
  const failedNotifiedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    loadedUriRef.current = null;
    failedNotifiedKeyRef.current = null;
    setIndex(0);
  }, [candidatesKey]);

  const activeUri = candidates[index];

  useEffect(() => {
    if (activeUri) return;
    if (candidates.length === 0 || !uri) return;
    if (!onAllFailed) return;
    if (failedNotifiedKeyRef.current === candidatesKey) return;
    failedNotifiedKeyRef.current = candidatesKey;
    onAllFailed(uri);
  }, [activeUri, candidates.length, candidatesKey, onAllFailed, uri]);

  useEffect(() => {
    if (!activeUri) return;
    if (activeUri.startsWith('data:') || activeUri.startsWith('file:')) return;
    if (index + 1 >= candidates.length) return;

    const timer = setTimeout(() => {
      if (loadedUriRef.current === activeUri) return;
      markCoverHostFailed(activeUri);
      setIndex((prev) => (prev === index ? prev + 1 : prev));
    }, COVER_LOAD_TIMEOUT_MS);

    return () => clearTimeout(timer);
  }, [activeUri, candidates.length, index]);

  if (activeUri) {
    return (
      <Image
        source={{ uri: activeUri }}
        onLoad={() => {
          loadedUriRef.current = activeUri;
          markCoverHostSuccess(activeUri);
        }}
        onError={() => {
          markCoverHostFailed(activeUri);
          setIndex((prev) => (prev === index ? prev + 1 : prev));
        }}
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
