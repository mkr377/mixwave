import { Platform } from 'react-native';
import {
  applyCoverSizeHint,
  isMajorDirectCoverHost,
  isMetingPicUrl,
  isUnreliableCoverUrl,
  normalizeCoverUri,
  normalizeKuwoCoverUrl,
  type CoverSizeHint,
} from './coverUrlCheck';

export {
  applyCoverSizeHint,
  isMajorDirectCoverHost,
  isMetingPicUrl,
  isUnreliableCoverUrl,
  normalizeCoverUri,
  normalizeKuwoCoverUrl,
  type CoverSizeHint,
};

const HOST_COOLDOWN_MS = 2 * 60 * 1000;
const failedHosts = new Map<string, number>();

function extractTargetHost(uri: string): string | null {
  try {
    const parsed = new URL(uri, 'http://127.0.0.1');
    if (parsed.pathname === '/__proxy') {
      const inner = parsed.searchParams.get('url');
      if (inner) {
        return new URL(inner).hostname.toLowerCase();
      }
    }
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.hostname.toLowerCase();
    }
  } catch {
    // Ignore malformed URIs.
  }
  return null;
}

export function markCoverHostFailed(uri?: string | null, now = Date.now()): void {
  if (!uri) return;
  const host = extractTargetHost(uri);
  if (!host) return;
  failedHosts.set(host, now + HOST_COOLDOWN_MS);
}

export function markCoverHostSuccess(uri?: string | null): void {
  if (!uri) return;
  const host = extractTargetHost(uri);
  if (!host) return;
  failedHosts.delete(host);
}

export function isCoverHostCoolingDown(uri: string, now = Date.now()): boolean {
  const host = extractTargetHost(uri);
  if (!host) return false;
  const until = failedHosts.get(host);
  if (!until) return false;
  if (until <= now) {
    failedHosts.delete(host);
    return false;
  }
  return true;
}

export function resetCoverHostHealth(): void {
  failedHosts.clear();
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

function orderedMetingMirrors(): string[] {
  const healthy: string[] = [];
  const cooling: string[] = [];
  const now = Date.now();
  for (const mirror of METING_MIRRORS) {
    if (isCoverHostCoolingDown(mirror, now)) {
      cooling.push(mirror);
    } else {
      healthy.push(mirror);
    }
  }
  return [...healthy, ...cooling];
}

export function buildCoverCandidates(
  uri?: string | null,
  fallbackUris?: Array<string | null | undefined>,
  sizeHint?: CoverSizeHint,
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
  // If direct CDN covers exist alongside fragile Meting proxy URLs, try direct CDN first.
  const directRaw: string[] = [];
  const fragileRaw: string[] = [];
  for (const item of rawList) {
    if (isMetingPicUrl(item)) {
      fragileRaw.push(item);
    } else {
      directRaw.push(item);
    }
  }
  const orderedRaw = [...directRaw, ...fragileRaw];

  const expanded: string[] = [];
  const pushUnique = (value?: string) => {
    if (value && !expanded.includes(value)) expanded.push(value);
  };
  const pushWithSize = (value?: string) => {
    if (!value) return;
    if (sizeHint) {
      const sized = applyCoverSizeHint(value, sizeHint);
      if (sized !== value) {
        pushUnique(sized);
      }
    }
    pushUnique(value);
    // Kuwo older tracks occasionally serve only the original 120px cover while 240/500 404.
    if (/^https?:\/\/[^/]+\.kuwo\.cn\/star\/albumcover\/500\//i.test(value)) {
      pushUnique(value.replace(/\/star\/albumcover\/500\//i, '/star/albumcover/120/'));
    }
  };

  for (const item of orderedRaw) {
    // Meting public pic endpoints may rate-limit or time out depending on time of day.
    // On desktop Web, route Meting through the local direct proxy first (bypasses slow VPN hops
    // and enforces fast timeout + image cache) and try every healthy mirror before repeating a host.
    const metingMatch = /^https?:\/\/(?:api\.injahow\.cn|api\.qijieya\.cn)\/meting\/(\?.*)$/i.exec(
      item,
    );
    if (metingMatch) {
      const query = metingMatch[1];
      const mirrors = orderedMetingMirrors();
      if (Platform.OS === 'web') {
        for (const mirror of mirrors) {
          pushUnique(buildWebProxyUrl(`${mirror}${query}`));
        }
        for (const mirror of mirrors) {
          pushUnique(`${mirror}${query}`);
        }
      } else {
        for (const mirror of mirrors) {
          pushUnique(`${mirror}${query}`);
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
      pushWithSize(validHttps);
      if (sub.toLowerCase() !== 'img4') {
        pushWithSize(img4Https);
      }
      if (Platform.OS === 'web') {
        pushUnique(buildWebProxyUrl(applyCoverSizeHint(validHttps, sizeHint)));
        pushUnique(buildWebProxyUrl(httpUrl));
      }
      pushUnique(httpUrl);
      continue;
    }

    if (Platform.OS === 'web') {
      pushWithSize(item);
      if (/^http:\/\//i.test(item)) {
        pushWithSize(item.replace(/^http:\/\//i, 'https://'));
      }
      pushUnique(buildWebProxyUrl(applyCoverSizeHint(item, sizeHint)));
      if (/^http:\/\//i.test(item)) {
        pushUnique(buildWebProxyUrl(applyCoverSizeHint(item.replace(/^http:\/\//i, 'https://'), sizeHint)));
      }
    } else if (/^http:\/\//i.test(item)) {
      // On native (especially iOS / LiveContainer ATS), always prefer HTTPS first.
      pushWithSize(item.replace(/^http:\/\//i, 'https://'));
      pushUnique(item);
    } else {
      pushWithSize(item);
    }
  }

  // Push any cooling-down hosts behind healthy candidates so one dead mirror
  // never stalls an entire playlist grid.
  const now = Date.now();
  const healthyOut: string[] = [];
  const coolingOut: string[] = [];
  for (const candidate of expanded) {
    if (isCoverHostCoolingDown(candidate, now)) {
      coolingOut.push(candidate);
    } else {
      healthyOut.push(candidate);
    }
  }

  return [...healthyOut, ...coolingOut];
}
