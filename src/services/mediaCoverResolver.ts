import * as FileSystem from 'expo-file-system';
import type { UnifiedTrack } from '../core/models';
import { buildCoverCandidates } from '../utils/coverUrl';
import { useDownloadStore } from '../store/downloadStore';
import { useLibraryStore } from '../store/libraryStore';

export interface ResolvedMediaCover {
  /** Direct HTTP(S)/file URI suitable for native downloaders (already mirror-resolved). */
  url: string;
  /** Local cached file:// URI if downloaded to app cache. */
  localUri?: string;
  /** Verified pure single-line data:image/...;base64,... payload (for iOS LiveContainer zero-network delivery). */
  dataUri?: string;
}

const MAX_CACHE_ENTRIES = 30;
const MAX_INLINE_DATA_URI_BYTES = 550 * 1024;
const resolvedCache = new Map<string, ResolvedMediaCover>();
const inFlightCache = new Map<string, Promise<ResolvedMediaCover | null>>();

function getCoverHeaders(url: string): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    Accept: 'image/png,image/jpeg,image/webp,image/*;q=0.8,*/*;q=0.5',
  };
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host.endsWith('kuwo.cn')) {
      headers.Referer = 'https://www.kuwo.cn/';
    } else if (host.endsWith('126.net') || host.endsWith('163.com')) {
      headers.Referer = 'https://music.163.com/';
    } else if (host.endsWith('gtimg.cn') || host.endsWith('qq.com')) {
      headers.Referer = 'https://y.qq.com/';
    } else if (host.endsWith('kugou.com')) {
      headers.Referer = 'https://www.kugou.com/';
    } else if (host.endsWith('migu.cn')) {
      headers.Referer = 'https://music.migu.cn/';
    }
  } catch {
    // Ignore URL parsing errors.
  }
  return headers;
}

export function detectImageMimeFromBase64(cleanBase64: string): string | null {
  if (!cleanBase64 || cleanBase64.length < 16) return null;
  if (cleanBase64.startsWith('/9j/')) return 'image/jpeg';
  if (cleanBase64.startsWith('iVBORw0KGgo')) return 'image/png';
  if (cleanBase64.startsWith('R0lGOD')) return 'image/gif';
  if (cleanBase64.startsWith('UklGR')) return 'image/webp';
  return null;
}

function hashKey(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function setCached(cacheKey: string, value: ResolvedMediaCover): void {
  if (resolvedCache.has(cacheKey)) {
    resolvedCache.delete(cacheKey);
  }
  resolvedCache.set(cacheKey, value);
  while (resolvedCache.size > MAX_CACHE_ENTRIES) {
    const oldest = resolvedCache.keys().next().value;
    if (!oldest) break;
    resolvedCache.delete(oldest);
  }
}

/**
 * Collects every possible cover URL for a track (same multi-source logic as PlayerScreen + CoverImage):
 * track.meta.coverUrl -> libraryStore (favorites / recentTracks / playlists) -> downloadStore,
 * then expands Meting mirrors (qijieya before injahow) and Kuwo HTTPS/img4 fallbacks.
 */
export function collectTrackCoverCandidates(track: UnifiedTrack): string[] {
  const key = track.canonicalKey;
  const fallbacks: Array<string | undefined> = [];

  try {
    const lib = useLibraryStore.getState();
    const fav = lib.favorites.find((t) => t.canonicalKey === key && t.meta.coverUrl);
    if (fav?.meta.coverUrl) fallbacks.push(fav.meta.coverUrl);
    const rec = lib.recentTracks.find((t) => t.canonicalKey === key && t.meta.coverUrl);
    if (rec?.meta.coverUrl) fallbacks.push(rec.meta.coverUrl);
    for (const pl of lib.playlists) {
      const hit = pl.tracks.find((t) => t.canonicalKey === key && t.meta.coverUrl);
      if (hit?.meta.coverUrl) {
        fallbacks.push(hit.meta.coverUrl);
        break;
      }
    }
  } catch {
    // Ignore store lookup errors in isolated tests.
  }

  try {
    const dl = useDownloadStore.getState().getByKey(key);
    if (dl?.coverUri) fallbacks.push(dl.coverUri);
    if (dl?.coverUrl) fallbacks.push(dl.coverUrl);
  } catch {
    // Ignore store lookup errors in isolated tests.
  }

  return buildCoverCandidates(track.meta.coverUrl, fallbacks).filter(
    (uri) => Boolean(uri) && !/no_pic/i.test(uri),
  );
}

async function readLocalImageAsDataUri(localUri: string): Promise<string | undefined> {
  if (
    typeof FileSystem.getInfoAsync !== 'function' ||
    typeof FileSystem.readAsStringAsync !== 'function'
  ) {
    return undefined;
  }
  try {
    const info = await FileSystem.getInfoAsync(localUri);
    if (!info.exists || typeof info.size !== 'number' || info.size < 128) {
      return undefined;
    }
    if (info.size > MAX_INLINE_DATA_URI_BYTES) {
      return undefined;
    }
    const rawBase64 = await FileSystem.readAsStringAsync(localUri, {
      encoding: FileSystem.EncodingType.Base64,
    });
    const cleanBase64 = rawBase64.replace(/\s+/g, '');
    const mime = detectImageMimeFromBase64(cleanBase64);
    if (!mime) return undefined;
    return `data:${mime};base64,${cleanBase64}`;
  } catch {
    return undefined;
  }
}

async function tryDownloadCandidate(
  candidate: string,
  cachePrefix: string,
  wantInlineDataUri: boolean,
): Promise<ResolvedMediaCover | null> {
  if (candidate.startsWith('data:image')) {
    return { url: candidate, dataUri: candidate };
  }

  if (candidate.startsWith('file://')) {
    const dataUri = wantInlineDataUri ? await readLocalImageAsDataUri(candidate) : undefined;
    return { url: candidate, localUri: candidate, dataUri };
  }

  const cacheDir = FileSystem.cacheDirectory;
  if (cacheDir && typeof FileSystem.downloadAsync === 'function') {
    const targetUri = `${cacheDir}mixwave_np_cover_${cachePrefix}.img`;
    try {
      const res = await FileSystem.downloadAsync(candidate, targetUri, {
        headers: getCoverHeaders(candidate),
      });
      if (res.status < 200 || res.status >= 300) {
        return null;
      }
      const info = await FileSystem.getInfoAsync(res.uri);
      if (!info.exists || typeof info.size !== 'number' || info.size < 256) {
        return null;
      }

      // Always verify actual image magic bytes so rate-limit JSON / HTML error pages are rejected.
      const rawBase64 = await FileSystem.readAsStringAsync(res.uri, {
        encoding: FileSystem.EncodingType.Base64,
      });
      const cleanBase64 = rawBase64.replace(/\s+/g, '');
      const mime = detectImageMimeFromBase64(cleanBase64);
      if (!mime) {
        try {
          await FileSystem.deleteAsync(res.uri, { idempotent: true });
        } catch {
          // Ignore cleanup errors.
        }
        return null;
      }

      const dataUri =
        wantInlineDataUri && info.size <= MAX_INLINE_DATA_URI_BYTES
          ? `data:${mime};base64,${cleanBase64}`
          : undefined;
      return {
        url: candidate,
        localUri: res.uri,
        dataUri,
      };
    } catch {
      return null;
    }
  }

  // Fallback for Node/test environments without expo-file-system native downloadAsync.
  if (typeof fetch === 'function') {
    try {
      const res = await fetch(candidate, { headers: getCoverHeaders(candidate) });
      if (!res.ok) return null;
      const ct = (res.headers.get('content-type') ?? '').toLowerCase();
      if (!ct.includes('image/')) return null;
      return { url: res.url || candidate };
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Resolves a verified playable cover image across all candidate URLs.
 * Rejects HTTP 200 JSON/HTML error pages (e.g. rate-limited api.injahow.cn) by checking magic bytes.
 */
export async function resolveVerifiedMediaCover(
  track: UnifiedTrack,
  options: { wantInlineDataUri?: boolean } = {},
): Promise<ResolvedMediaCover | null> {
  const candidates = collectTrackCoverCandidates(track);
  if (candidates.length === 0) return null;

  const wantInlineDataUri = Boolean(options.wantInlineDataUri);
  const cacheKey = `${track.canonicalKey}::${candidates[0]}::${wantInlineDataUri ? 'inline' : 'file'}`;
  const cached = resolvedCache.get(cacheKey);
  if (cached) return cached;

  const existing = inFlightCache.get(cacheKey);
  if (existing) return existing;

  const task = (async (): Promise<ResolvedMediaCover | null> => {
    const prefix = hashKey(`${track.canonicalKey}:${candidates[0]}`);
    for (const candidate of candidates) {
      const result = await tryDownloadCandidate(candidate, prefix, wantInlineDataUri);
      if (result) {
        setCached(cacheKey, result);
        return result;
      }
    }
    return null;
  })();

  inFlightCache.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightCache.delete(cacheKey);
  }
}

export function clearResolvedMediaCoverCache(): void {
  resolvedCache.clear();
  inFlightCache.clear();
}
