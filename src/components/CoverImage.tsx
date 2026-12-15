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

const METING_MIRRORS = [
  'https://api.qijieya.cn/meting/',
  'https://api.injahow.cn/meting/',
];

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
    // Meting public pic endpoints (e.g. api.injahow.cn) frequently hit daily rate
    // limits and return JSON instead of redirecting to the image. Automatically
    // mirror across healthy Meting nodes so cached playlists keep their covers.
    const metingMatch = /^https?:\/\/(?:api\.injahow\.cn|api\.qijieya\.cn)\/meting\/(\?.*)$/i.exec(
      item,
    );
    if (metingMatch) {
      const query = metingMatch[1];
      for (const mirror of METING_MIRRORS) {
        const candidate = `${mirror}${query}`;
        pushUnique(candidate);
        if (Platform.OS === 'web') {
          pushUnique(buildWebProxyUrl(candidate));
        }
      }
      continue;
    }

    // *.kwcdn.kuwo.cn fails HTTPS TLS cert validation, while *.kuwo.cn serves
    // the exact same album art over valid HTTPS (critical under iOS ATS / LiveContainer).
    const kuwoMatch = /^https?:\/\/([^/]+)\.kwcdn\.kuwo\.cn(\/.*)$/i.exec(item);
    if (kuwoMatch) {
      const sub = kuwoMatch[1];
      const pathPart = kuwoMatch[2];
      const validHttps = `https://${sub}.kuwo.cn${pathPart}`;
      const img4Https = `https://img4.kuwo.cn${pathPart}`;
      const httpUrl = item.replace(/^https:\/\//i, 'http://');
      pushUnique(validHttps);
      if (sub.toLowerCase() !== 'img4') {
        pushUnique(img4Https);
      }
      if (Platform.OS === 'web') {
        pushUnique(buildWebProxyUrl(validHttps));
        pushUnique(buildWebProxyUrl(httpUrl));
      }
      pushUnique(httpUrl);
      continue;
    }

    if (Platform.OS === 'web') {
      pushUnique(item);
      pushUnique(buildWebProxyUrl(item));
      if (/^http:\/\//i.test(item)) {
        const httpsUrl = item.replace(/^http:\/\//i, 'https://');
        pushUnique(httpsUrl);
        pushUnique(buildWebProxyUrl(httpsUrl));
      }
    } else if (/^http:\/\//i.test(item)) {
      // On native (especially iOS / LiveContainer ATS), always prefer HTTPS first.
      pushUnique(item.replace(/^http:\/\//i, 'https://'));
      pushUnique(item);
    } else {
      pushUnique(item);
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
