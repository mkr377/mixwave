import React, { useEffect, useMemo, useRef, useState } from 'react';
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
import {
  buildCoverCandidates,
  isMajorDirectCoverHost,
  markCoverHostFailed,
  markCoverHostSuccess,
  normalizeCoverUri,
  type CoverSizeHint,
} from '../utils/coverUrl';
import { resolveWebDownloadUri } from '../platform/webDownloadStore';

export { buildCoverCandidates, normalizeCoverUri };

const FRAGILE_LOAD_TIMEOUT_MS = 3500;
const DIRECT_CDN_LOAD_TIMEOUT_MS = 10000;
const MAX_DIRECT_CDN_RETRIES = 2;

export interface CoverImageProps {
  uri?: string | null;
  fallbackUris?: Array<string | null | undefined>;
  sizeHint?: CoverSizeHint;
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
  sizeHint = 'card',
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
    () =>
      buildCoverCandidates(uri, fallbackUris, sizeHint).map((candidate) =>
        Platform.OS === 'web' ? resolveWebDownloadUri(candidate) : candidate,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [uri, fallbackKey, sizeHint],
  );
  const candidatesKey = candidates.join('|');
  const [index, setIndex] = useState(0);
  const [retryCount, setRetryCount] = useState(0);
  const loadedUriRef = useRef<string | null>(null);
  const failedNotifiedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    loadedUriRef.current = null;
    failedNotifiedKeyRef.current = null;
    setIndex(0);
    setRetryCount(0);
  }, [candidatesKey]);

  const activeUri = candidates[index];

  // Auto-retry transient Fresco/OkHttp bursts on major direct CDNs before giving up to placeholder.
  useEffect(() => {
    if (activeUri) return;
    if (candidates.length === 0) return;
    const primaryCandidate = candidates[0];
    if (
      retryCount < MAX_DIRECT_CDN_RETRIES &&
      primaryCandidate &&
      isMajorDirectCoverHost(primaryCandidate)
    ) {
      const delayMs = retryCount === 0 ? 1200 : 2600;
      const timer = setTimeout(() => {
        loadedUriRef.current = null;
        setRetryCount((prev) => prev + 1);
        setIndex(0);
      }, delayMs);
      return () => clearTimeout(timer);
    }
    if (!uri || !onAllFailed) return;
    if (failedNotifiedKeyRef.current === candidatesKey) return;
    failedNotifiedKeyRef.current = candidatesKey;
    onAllFailed(uri);
  }, [activeUri, candidates, candidatesKey, onAllFailed, retryCount, uri]);

  useEffect(() => {
    if (!activeUri) return;
    if (
      activeUri.startsWith('data:') ||
      activeUri.startsWith('file:') ||
      activeUri.includes('/__downloads/')
    ) return;
    if (index + 1 >= candidates.length) return;

    const isDirectCdn = isMajorDirectCoverHost(activeUri);
    const timeoutMs = isDirectCdn ? DIRECT_CDN_LOAD_TIMEOUT_MS : FRAGILE_LOAD_TIMEOUT_MS;

    const timer = setTimeout(() => {
      if (loadedUriRef.current === activeUri) return;
      if (!isDirectCdn) {
        markCoverHostFailed(activeUri);
      }
      setIndex((prev) => (prev === index ? prev + 1 : prev));
    }, timeoutMs);

    return () => clearTimeout(timer);
  }, [activeUri, candidates.length, index]);

  if (activeUri) {
    return (
      <Image
        key={`${activeUri}#r${retryCount}`}
        source={{ uri: activeUri }}
        resizeMethod="resize"
        fadeDuration={0}
        onLoad={() => {
          loadedUriRef.current = activeUri;
          markCoverHostSuccess(activeUri);
        }}
        onError={() => {
          if (!isMajorDirectCoverHost(activeUri)) {
            markCoverHostFailed(activeUri);
          }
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
