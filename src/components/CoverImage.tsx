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

export function normalizeCoverUri(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  if (/^(https?:|data:|file:|blob:)/i.test(trimmed)) return trimmed;
  return undefined;
}

function buildWebProxyUrl(targetUrl: string): string | undefined {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return undefined;
  try {
    const resolved = new URL(targetUrl, window.location.href);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return undefined;
    if (resolved.origin === window.location.origin) return undefined;
    const host = resolved.hostname.toLowerCase();
    let referer: string | undefined;
    if (host.endsWith('hdslb.com') || host.endsWith('bilibili.com')) {
      referer = 'https://www.bilibili.com/';
    } else if (host.endsWith('gtimg.cn') || host.endsWith('qq.com')) {
      referer = 'https://y.qq.com/';
    } else if (host.endsWith('kuwo.cn')) {
      referer = 'https://www.kuwo.cn/';
    } else if (host.endsWith('126.net') || host.endsWith('163.com')) {
      referer = 'https://music.163.com/';
    }
    const base = `${window.location.origin}/__proxy?url=${encodeURIComponent(resolved.href)}`;
    if (!referer) return base;
    return `${base}&headers=${encodeURIComponent(JSON.stringify({ Referer: referer }))}`;
  } catch {
    return undefined;
  }
}

function buildNativeCoverHeaders(targetUrl: string): Record<string, string> | undefined {
  if (Platform.OS === 'web') return undefined;
  if (!/^https?:\/\//i.test(targetUrl)) return undefined;
  const headers: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  };
  try {
    const host = new URL(targetUrl).hostname.toLowerCase();
    if (host.endsWith('hdslb.com') || host.endsWith('bilibili.com')) {
      headers.Referer = 'https://www.bilibili.com/';
    } else if (host.endsWith('gtimg.cn') || host.endsWith('qq.com')) {
      headers.Referer = 'https://y.qq.com/';
    } else if (host.endsWith('kuwo.cn')) {
      headers.Referer = 'https://www.kuwo.cn/';
    } else if (host.endsWith('126.net') || host.endsWith('163.com')) {
      headers.Referer = 'https://music.163.com/';
    }
  } catch {
    // Ignore invalid URL.
  }
  return headers;
}

export function buildCoverCandidates(
  uri?: string | null,
  fallbackUris?: Array<string | null | undefined>,
): string[] {
  const rawList: string[] = [];
  const primary = normalizeCoverUri(uri);
  if (primary) rawList.push(primary);
  if (fallbackUris) {
    for (const item of fallbackUris) {
      const normalized = normalizeCoverUri(item);
      if (normalized && !rawList.includes(normalized)) {
        rawList.push(normalized);
      }
    }
  }

  const expanded: string[] = [];
  const pushUnique = (value?: string) => {
    if (value && !expanded.includes(value)) expanded.push(value);
  };

  for (const item of rawList) {
    // *.kwcdn.kuwo.cn fails HTTPS TLS cert validation on web, iOS and Android;
    // try HTTP first (via local proxy on web) before falling back to HTTPS.
    const isKuwoHttps = /^https:\/\/[^/]*kwcdn\.kuwo\.cn\//i.test(item);
    if (isKuwoHttps) {
      const httpUrl = item.replace(/^https:\/\//i, 'http://');
      if (Platform.OS === 'web') {
        pushUnique(buildWebProxyUrl(httpUrl));
      }
      pushUnique(httpUrl);
      pushUnique(item);
      continue;
    }

    pushUnique(item);
    if (Platform.OS === 'web') {
      pushUnique(buildWebProxyUrl(item));
      if (/^http:\/\//i.test(item)) {
        const httpsUrl = item.replace(/^http:\/\//i, 'https://');
        pushUnique(httpsUrl);
        pushUnique(buildWebProxyUrl(httpsUrl));
      }
    } else if (/^http:\/\//i.test(item)) {
      const httpsUrl = item.replace(/^http:\/\//i, 'https://');
      pushUnique(httpsUrl);
    }
  }

  return expanded;
}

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
  const nativeHeaders = useMemo(
    () => (activeUri ? buildNativeCoverHeaders(activeUri) : undefined),
    [activeUri],
  );

  if (activeUri) {
    return (
      <Image
        source={nativeHeaders ? { uri: activeUri, headers: nativeHeaders } : { uri: activeUri }}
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
