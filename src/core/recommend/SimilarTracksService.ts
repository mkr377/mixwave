import type { SourceBinding, TrackMeta, UnifiedTrack } from '../models';
import {
  asArray,
  asRecord,
  fetchJson,
  normalizeDurationMs,
  num,
  resolveFetch,
  str,
} from '../sources/adapter';
import { buildCanonicalKey } from '../sources/fingerprint';
import { NeteasePublicAdapter } from '../sources/NeteasePublicAdapter';

const DEFAULT_NETEASE_BASE = 'https://music.163.com';
const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const DEFAULT_LIMIT = 30;
const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX_ENTRIES = 60;

const LOW_PRIORITY_VARIANT_RE =
  /(\(|\[|（|\s|-)(伴奏|纯音乐|instrumental|karaoke|off\s*vocal|消音)(\)|\]|）|$)/i;

export interface SimilarTracksOptions {
  /** Target number of tracks to return (default 30). */
  limit?: number;
  /** Skip cache and re-fetch from upstream. */
  forceRefresh?: boolean;
  /** Optional abort signal. */
  signal?: AbortSignal;
  /** Fallback cross-source search (e.g. SourceAggregator.searchDetailed). */
  fallbackSearch?: (query: string) => Promise<UnifiedTrack[]>;
  /** Keys of tracks the user already favorited (lightly deprioritized). */
  favoriteKeys?: ReadonlySet<string>;
  /** Keys of tracks recently played (lightly deprioritized). */
  recentKeys?: ReadonlySet<string>;
  /** Optional custom fetch implementation for testing. */
  fetchImpl?: typeof fetch;
  /** Request timeout in ms (default 8000). */
  timeoutMs?: number;
  /** Netease base URL override (default https://music.163.com). */
  baseUrl?: string;
}

export interface SimilarTracksResult {
  seed: UnifiedTrack;
  tracks: UnifiedTrack[];
  neteaseSongId?: string;
  source: 'simi-song' | 'simi-playlist' | 'mixed' | 'artist-fallback' | 'empty';
}

interface CacheEntry {
  result: SimilarTracksResult;
  expiresAt: number;
}

interface ScoredCandidate {
  track: UnifiedTrack;
  baseScore: number;
  playlistHits: number;
  orderIndex: number;
}

const similarCache = new Map<string, CacheEntry>();
const inFlightSimilar = new Map<string, Promise<SimilarTracksResult>>();

export function clearSimilarTracksCache(): void {
  similarCache.clear();
  inFlightSimilar.clear();
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, '').replace(/[()（）\[\]【】·\-_'".,!?！？，。]/g, '');
}

/**
 * Extract a Netease numeric song ID directly from a track's bindings if present.
 */
export function extractNeteaseSongId(track: UnifiedTrack): string | undefined {
  const bindings: SourceBinding[] = [track.primaryBinding, ...(track.bindings ?? [])];
  for (const b of bindings) {
    if (!b) continue;
    const isNetease = b.providerId === 'netease' || b.subSource === 'netease';
    if (!isNetease) continue;
    const id = String(b.sourceTrackId ?? '').trim();
    if (/^\d+$/.test(id)) return id;
  }
  return undefined;
}

function toHttpsCover(url?: string): string | undefined {
  if (!url) return undefined;
  const trimmed = url.trim();
  if (!trimmed) return undefined;
  return trimmed.replace(/^http:\/\//i, 'https://');
}

function parseNeteaseSong(raw: unknown, baseUrl: string): UnifiedTrack | null {
  const rec = asRecord(raw);
  const id = str(rec.id);
  const title = str(rec.name);
  if (!id || !title) return null;

  const artistRecs = asArray(rec.artists ?? rec.ar);
  const artists = artistRecs.map((a) => str(asRecord(a).name)).filter(Boolean);
  const resolvedArtists = artists.length > 0 ? artists : ['未知歌手'];
  const albumRec = asRecord(rec.album ?? rec.al);
  const durationMs = normalizeDurationMs(num(rec.duration ?? rec.dt, 0));
  const coverUrl = toHttpsCover(str(albumRec.picUrl));

  const meta: TrackMeta = {
    title,
    artists: resolvedArtists,
    album: str(albumRec.name) || undefined,
    durationMs,
    coverUrl,
  };
  const binding: SourceBinding = {
    providerId: 'netease',
    sourceTrackId: id,
    subSource: 'netease',
    quality: '128k',
    playUrl: `${baseUrl}/song/media/outer/url?id=${encodeURIComponent(id)}.mp3`,
  };
  return {
    canonicalKey: buildCanonicalKey(meta),
    meta,
    primaryBinding: binding,
    bindings: [binding],
  };
}

function scoreMatch(seed: UnifiedTrack, candidate: UnifiedTrack): number {
  const seedTitle = normalizeText(seed.meta.title);
  const candTitle = normalizeText(candidate.meta.title);
  let score = 0;

  if (seedTitle && candTitle) {
    if (seedTitle === candTitle) score += 60;
    else if (candTitle.includes(seedTitle) || seedTitle.includes(candTitle)) score += 30;
  }

  const seedArtists = seed.meta.artists.map(normalizeText).filter(Boolean);
  const candArtists = candidate.meta.artists.map(normalizeText).filter(Boolean);
  if (seedArtists.some((a) => candArtists.includes(a))) {
    score += 35;
  } else if (
    seedArtists.some((sa) => candArtists.some((ca) => ca.includes(sa) || sa.includes(ca)))
  ) {
    score += 18;
  }

  if (seed.meta.durationMs > 0 && candidate.meta.durationMs > 0) {
    const diff = Math.abs(seed.meta.durationMs - candidate.meta.durationMs);
    if (diff <= 4000) score += 15;
    else if (diff <= 12000) score += 6;
  }

  if (LOW_PRIORITY_VARIANT_RE.test(candidate.meta.title) && !LOW_PRIORITY_VARIANT_RE.test(seed.meta.title)) {
    score -= 25;
  }
  return score;
}

function neteaseHeaders(): Record<string, string> {
  return {
    'User-Agent': DEFAULT_UA,
    Referer: 'https://music.163.com/',
  };
}

async function resolveNeteaseSongId(
  seed: UnifiedTrack,
  fetchImpl: typeof fetch,
  baseUrl: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const direct = extractNeteaseSongId(seed);
  if (direct) return direct;

  const artist = seed.meta.artists[0] && seed.meta.artists[0] !== '未知歌手' ? seed.meta.artists[0] : '';
  const query = [seed.meta.title, artist].filter(Boolean).join(' ').trim();
  if (!query) return undefined;

  try {
    const adapter = new NeteasePublicAdapter({ baseUrl, fetchImpl, timeoutMs });
    const results = await adapter.search(query, { limit: 6, signal });
    let bestId: string | undefined;
    let bestScore = -1;
    for (const r of results) {
      const candidate: UnifiedTrack = {
        canonicalKey: buildCanonicalKey(r.meta),
        meta: r.meta,
        primaryBinding: r.binding,
        bindings: [r.binding],
      };
      const score = scoreMatch(seed, candidate);
      if (score > bestScore) {
        bestScore = score;
        bestId = r.binding.sourceTrackId;
      }
    }
    return bestScore >= 40 ? bestId : results[0]?.binding.sourceTrackId;
  } catch {
    return undefined;
  }
}

async function fetchSimiSongs(
  songId: string,
  fetchImpl: typeof fetch,
  baseUrl: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<UnifiedTrack[]> {
  const url = `${baseUrl}/api/v1/discovery/simiSong?songid=${encodeURIComponent(songId)}&limit=20&offset=0`;
  const payload = await fetchJson<unknown>(
    fetchImpl,
    url,
    { signal, headers: neteaseHeaders() },
    timeoutMs,
  );
  const root = asRecord(payload);
  if (typeof root.code === 'number' && root.code !== 200) return [];
  const songs = asArray(root.songs);
  const tracks: UnifiedTrack[] = [];
  for (const raw of songs) {
    const track = parseNeteaseSong(raw, baseUrl);
    if (track) tracks.push(track);
  }
  return tracks;
}

async function fetchSimiPlaylistTracks(
  songId: string,
  fetchImpl: typeof fetch,
  baseUrl: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Array<{ track: UnifiedTrack; playlistId: string }>> {
  const url = `${baseUrl}/api/discovery/simiPlaylist?songid=${encodeURIComponent(songId)}&limit=3&offset=0`;
  const payload = await fetchJson<unknown>(
    fetchImpl,
    url,
    { signal, headers: neteaseHeaders() },
    timeoutMs,
  );
  const root = asRecord(payload);
  if (typeof root.code === 'number' && root.code !== 200) return [];
  const playlists = asArray(root.playlists).slice(0, 3);
  const out: Array<{ track: UnifiedTrack; playlistId: string }> = [];

  for (const pl of playlists) {
    const plId = str(asRecord(pl).id);
    if (!plId) continue;
    try {
      const detailUrl = `${baseUrl}/api/v6/playlist/detail?id=${encodeURIComponent(plId)}&n=40`;
      const detail = await fetchJson<unknown>(
        fetchImpl,
        detailUrl,
        { signal, headers: neteaseHeaders() },
        timeoutMs,
      );
      const dRoot = asRecord(detail);
      const playlistRec = asRecord(dRoot.playlist);
      const rawTracks = asArray(playlistRec.tracks).slice(0, 35);
      for (const raw of rawTracks) {
        const track = parseNeteaseSong(raw, baseUrl);
        if (track) out.push({ track, playlistId: plId });
      }
    } catch {
      // Ignore individual playlist failures so other playlists still contribute.
    }
  }
  return out;
}

function writeCache(key: string, result: SimilarTracksResult): void {
  if (result.tracks.length === 0) return;
  if (similarCache.has(key)) similarCache.delete(key);
  similarCache.set(key, {
    result,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });
  if (similarCache.size > CACHE_MAX_ENTRIES) {
    const oldest = similarCache.keys().next().value;
    if (oldest !== undefined) similarCache.delete(oldest);
  }
}

export function getCachedSimilarTracks(seedKey: string): SimilarTracksResult | null {
  const entry = similarCache.get(seedKey);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    similarCache.delete(seedKey);
    return null;
  }
  similarCache.delete(seedKey);
  similarCache.set(seedKey, entry);
  return entry.result;
}

/**
 * Find tracks similar to the given seed track using a 3-tier recall pipeline:
 * 1) Netease public simiSong API
 * 2) Netease public simiPlaylist co-occurrence tracks
 * 3) Artist-based fallback search (cross-source aggregator when supplied)
 */
export async function fetchSimilarTracks(
  seed: UnifiedTrack,
  options: SimilarTracksOptions = {},
): Promise<SimilarTracksResult> {
  const cacheKey = seed.canonicalKey;
  if (!options.forceRefresh) {
    const cached = getCachedSimilarTracks(cacheKey);
    if (cached) return cached;
    const inflight = inFlightSimilar.get(cacheKey);
    if (inflight) return inflight;
  }

  const limit = Math.max(1, options.limit ?? DEFAULT_LIMIT);
  const fetchImpl = resolveFetch(options.fetchImpl);
  const timeoutMs = options.timeoutMs ?? 8000;
  const baseUrl = (options.baseUrl ?? DEFAULT_NETEASE_BASE).replace(/\/+$/, '');
  const seedKey = seed.canonicalKey;
  const seedArtistLower = (seed.meta.artists[0] ?? '').trim().toLowerCase();
  const favoriteKeys = options.favoriteKeys;
  const recentKeys = options.recentKeys;

  const task = (async (): Promise<SimilarTracksResult> => {
    const candidates = new Map<string, ScoredCandidate>();
    const playlistSeen = new Map<string, Set<string>>();
    let orderCounter = 0;
    let simiSongCount = 0;
    let playlistTrackCount = 0;
    let fallbackCount = 0;

    const addCandidate = (track: UnifiedTrack, baseScore: number, playlistId?: string) => {
      if (!track.canonicalKey || track.canonicalKey === seedKey) return;
      if (playlistId) {
        let seen = playlistSeen.get(track.canonicalKey);
        if (!seen) {
          seen = new Set();
          playlistSeen.set(track.canonicalKey, seen);
        }
        seen.add(playlistId);
      }
      const existing = candidates.get(track.canonicalKey);
      if (existing) {
        existing.baseScore = Math.max(existing.baseScore, baseScore);
        existing.playlistHits = playlistSeen.get(track.canonicalKey)?.size ?? existing.playlistHits;
        return;
      }
      candidates.set(track.canonicalKey, {
        track,
        baseScore,
        playlistHits: playlistId ? 1 : 0,
        orderIndex: orderCounter++,
      });
    };

    const neteaseSongId = await resolveNeteaseSongId(
      seed,
      fetchImpl,
      baseUrl,
      timeoutMs,
      options.signal,
    );

    if (neteaseSongId) {
      try {
        const simiSongs = await fetchSimiSongs(
          neteaseSongId,
          fetchImpl,
          baseUrl,
          timeoutMs,
          options.signal,
        );
        for (let i = 0; i < simiSongs.length; i += 1) {
          const track = simiSongs[i];
          if (track.canonicalKey === seedKey) continue;
          addCandidate(track, 100 - Math.min(25, i));
          simiSongCount += 1;
        }
      } catch {
        // Continue to simiPlaylist / artist fallback.
      }

      if (candidates.size < limit) {
        try {
          const coTracks = await fetchSimiPlaylistTracks(
            neteaseSongId,
            fetchImpl,
            baseUrl,
            timeoutMs,
            options.signal,
          );
          for (const item of coTracks) {
            if (item.track.canonicalKey === seedKey) continue;
            addCandidate(item.track, 52, item.playlistId);
            playlistTrackCount += 1;
          }
        } catch {
          // Continue to artist fallback.
        }
      }
    }

    if (candidates.size < Math.min(limit, 12) && seedArtistLower && seedArtistLower !== '未知歌手') {
      const artistQuery = seed.meta.artists[0].trim();
      try {
        const fallbackTracks = options.fallbackSearch
          ? await options.fallbackSearch(artistQuery)
          : (
              await new NeteasePublicAdapter({ baseUrl, fetchImpl, timeoutMs }).search(
                artistQuery,
                { limit: 15, signal: options.signal },
              )
            ).map((r) => ({
              canonicalKey: buildCanonicalKey(r.meta),
              meta: r.meta,
              primaryBinding: r.binding,
              bindings: [r.binding],
            }));
        for (let i = 0; i < fallbackTracks.length; i += 1) {
          const track = fallbackTracks[i];
          if (track.canonicalKey === seedKey) continue;
          addCandidate(track, 32 - Math.min(10, i * 0.5));
          fallbackCount += 1;
        }
      } catch {
        // Return whatever was already gathered.
      }
    }

    const ranked = [...candidates.values()]
      .map((entry) => {
        let score = entry.baseScore;
        if (entry.playlistHits > 1) {
          score += Math.min(24, (entry.playlistHits - 1) * 12);
        }
        if (
          LOW_PRIORITY_VARIANT_RE.test(entry.track.meta.title) &&
          !LOW_PRIORITY_VARIANT_RE.test(seed.meta.title)
        ) {
          score -= 30;
        }
        if (favoriteKeys?.has(entry.track.canonicalKey)) {
          score -= 8;
        }
        if (recentKeys?.has(entry.track.canonicalKey)) {
          score -= 5;
        }
        return { entry, score };
      })
      .sort((a, b) => b.score - a.score || a.entry.orderIndex - b.entry.orderIndex)
      .slice(0, limit)
      .map((x) => x.entry.track);

    let source: SimilarTracksResult['source'] = 'empty';
    if (ranked.length > 0) {
      if (simiSongCount > 0 && playlistTrackCount === 0 && fallbackCount === 0) {
        source = 'simi-song';
      } else if (simiSongCount === 0 && playlistTrackCount > 0 && fallbackCount === 0) {
        source = 'simi-playlist';
      } else if (simiSongCount === 0 && playlistTrackCount === 0 && fallbackCount > 0) {
        source = 'artist-fallback';
      } else {
        source = 'mixed';
      }
    }

    const result: SimilarTracksResult = {
      seed,
      tracks: ranked,
      neteaseSongId,
      source,
    };
    writeCache(cacheKey, result);
    return result;
  })();

  if (!options.forceRefresh) {
    inFlightSimilar.set(cacheKey, task);
  }
  try {
    return await task;
  } finally {
    if (inFlightSimilar.get(cacheKey) === task) {
      inFlightSimilar.delete(cacheKey);
    }
  }
}
