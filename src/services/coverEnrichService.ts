import type { UnifiedTrack } from '../core/models';
import { fetchNeteaseSongDetailCovers } from '../core/playlist/PlaylistImporter';
import { asArray, asRecord, fetchWithTimeout, resolveFetch, str } from '../core/sources/adapter';
import { useDownloadStore } from '../store/downloadStore';
import { useLibraryStore } from '../store/libraryStore';
import { usePlayerStore } from '../store/playerStore';
import {
  isUnreliableCoverUrl,
  normalizeCoverUri,
  normalizeKuwoCoverUrl,
} from '../utils/coverUrlCheck';
import { getAggregator } from './musicService';

const DEFAULT_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const FAILED_RETRY_COOLDOWN_MS = 60 * 1000;
const REPAIR_COOLDOWN_MS = 2 * 60 * 1000;

const failedAtMap = new Map<string, number>();
const inFlightKeys = new Set<string>();
const repairedAtMap = new Map<string, number>();

export function resetCoverEnrichState(): void {
  failedAtMap.clear();
  inFlightKeys.clear();
  repairedAtMap.clear();
}

export function needsCoverEnrichment(track: UnifiedTrack): boolean {
  return isUnreliableCoverUrl(track.meta.coverUrl);
}

function normalizeReliableCoverUrl(raw?: string | null): string | undefined {
  const normalized = normalizeCoverUri(raw);
  if (!normalized || isUnreliableCoverUrl(normalized)) return undefined;
  if (/kwcdn\.kuwo\.cn|kuwo\.cn\/star\/albumcover\//i.test(normalized)) {
    return normalizeKuwoCoverUrl(normalized);
  }
  return normalized.replace(/^http:\/\//i, 'https://');
}

function allBindings(track: UnifiedTrack) {
  return [track.primaryBinding, ...track.bindings];
}

export function extractNeteaseSongId(track: UnifiedTrack): string | undefined {
  for (const b of allBindings(track)) {
    const raw = b.sourceTrackId?.trim() ?? '';
    const prefixed = /^netease:(\d+)$/i.exec(raw);
    if (prefixed) return prefixed[1];
    if ((b.providerId === 'netease' || b.subSource === 'netease') && /^\d+$/.test(raw)) {
      return raw;
    }
  }
  return undefined;
}

export function extractKuwoRid(track: UnifiedTrack): string | undefined {
  for (const b of allBindings(track)) {
    const raw = b.sourceTrackId?.trim() ?? '';
    if (b.providerId === 'kuwo') {
      const rid = raw.replace(/^MUSIC_/i, '').trim();
      if (rid) return rid;
    }
    const prefixed = /^kuwo:(?:MUSIC_)?(\d+)$/i.exec(raw);
    if (prefixed) return prefixed[1];
  }
  return undefined;
}

export function extractQqSongMid(track: UnifiedTrack): string | undefined {
  for (const b of allBindings(track)) {
    const raw = b.sourceTrackId?.trim() ?? '';
    const prefixed = /^qq:([A-Za-z0-9]+)$/i.exec(raw);
    if (prefixed) return prefixed[1];
    if (b.subSource === 'qq' && /^[A-Za-z0-9]{6,}$/.test(raw)) {
      return raw;
    }
  }
  return undefined;
}

async function fetchKuwoCover(
  rid: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (!rid) return undefined;
  try {
    const url = `https://artistpicserver.kuwo.cn/pic.web?corp=kuwo&type=rid_pic&pictype=500&size=500&rid=${encodeURIComponent(rid)}`;
    const res = await fetchWithTimeout(
      fetchImpl,
      url,
      { signal, headers: { 'User-Agent': DEFAULT_BROWSER_UA } },
      3000,
    );
    if (!res.ok) return undefined;
    const text = await res.text();
    return normalizeKuwoCoverUrl(text);
  } catch {
    return undefined;
  }
}

async function fetchQqCover(
  songMid: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (!songMid) return undefined;
  try {
    const param = /^\d+$/.test(songMid)
      ? `songid=${encodeURIComponent(songMid)}`
      : `songmid=${encodeURIComponent(songMid)}`;
    const url = `https://c.y.qq.com/v8/fcg-bin/fcg_play_single_song.fcg?${param}&tpl=yqq_song_detail&format=json`;
    const res = await fetchWithTimeout(
      fetchImpl,
      url,
      {
        signal,
        headers: { 'User-Agent': DEFAULT_BROWSER_UA, Referer: 'https://y.qq.com/' },
      },
      3500,
    );
    if (!res.ok) return undefined;
    const json = asRecord(await res.json());
    const first = asRecord(asArray(json.data)[0]);
    const albumMid = str(asRecord(first.album).mid).trim();
    if (!albumMid) return undefined;
    return `https://y.gtimg.cn/music/photo_new/T002R500x500M000${encodeURIComponent(albumMid)}.jpg`;
  } catch {
    return undefined;
  }
}

async function fetchAggregatorCover(
  track: UnifiedTrack,
  excludeUrl?: string,
): Promise<string | undefined> {
  const query = [track.meta.title, track.meta.artists[0]].filter(Boolean).join(' ').trim();
  if (!query) return undefined;
  try {
    const results = await getAggregator().search(query, { limit: 5 });
    const pick = (candidates: UnifiedTrack[]): string | undefined => {
      for (const r of candidates) {
        const clean = normalizeReliableCoverUrl(r.meta.coverUrl);
        if (clean && clean !== excludeUrl) return clean;
      }
      return undefined;
    };
    const exact = results.filter((r) => r.canonicalKey === track.canonicalKey);
    const exactCover = pick(exact);
    if (exactCover) return exactCover;

    const titleLower = track.meta.title.trim().toLowerCase();
    const sameTitle = results.filter(
      (r) => r.meta.title.trim().toLowerCase() === titleLower,
    );
    const titleCover = pick(sameTitle);
    if (titleCover) return titleCover;

    return pick(results);
  } catch {
    return undefined;
  }
}

export interface ResolveCoversBatchOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  force?: boolean;
  excludeUrl?: (track: UnifiedTrack) => string | undefined;
  onBatchResolved?: (batch: Record<string, string>) => void;
  allowSearchFallback?: boolean;
  maxSearchFallback?: number;
}

/**
 * Resolve direct CDN covers for a batch of tracks using the fastest exact
 * platform endpoints first (Netease batch song/detail -> Kuwo rid_pic -> QQ
 * single song detail -> optional aggregator search fallback).
 */
export async function resolveTrackCoversBatch(
  tracks: UnifiedTrack[],
  options: ResolveCoversBatchOptions = {},
): Promise<Map<string, string>> {
  const resolved = new Map<string, string>();
  if (tracks.length === 0) return resolved;

  const fetchImpl = resolveFetch(options.fetchImpl);
  const deduped: UnifiedTrack[] = [];
  const seen = new Set<string>();
  for (const track of tracks) {
    if (seen.has(track.canonicalKey)) continue;
    if (!options.force && !needsCoverEnrichment(track)) continue;
    seen.add(track.canonicalKey);
    deduped.push(track);
  }
  if (deduped.length === 0) return resolved;

  const emitBatch = (batch: Record<string, string>) => {
    const entries = Object.entries(batch);
    if (entries.length === 0) return;
    for (const [k, v] of entries) resolved.set(k, v);
    options.onBatchResolved?.(batch);
  };

  const accept = (track: UnifiedTrack, candidate?: string): string | undefined => {
    const clean = normalizeReliableCoverUrl(candidate);
    if (!clean) return undefined;
    const excluded = options.excludeUrl?.(track);
    if (excluded && clean === excluded) return undefined;
    return clean;
  };

  // Phase 1: Batch Netease official song/detail (50 songs per ~110ms request).
  const neteaseTracks: Array<{ track: UnifiedTrack; songId: string }> = [];
  for (const track of deduped) {
    const songId = extractNeteaseSongId(track);
    if (songId) neteaseTracks.push({ track, songId });
  }
  if (neteaseTracks.length > 0 && !options.signal?.aborted) {
    const idToCover = await fetchNeteaseSongDetailCovers(
      neteaseTracks.map((x) => x.songId),
      {
        fetchImpl,
        signal: options.signal,
        batchSize: 50,
        maxBatches: Math.ceil(neteaseTracks.length / 50),
      },
    );
    const batch: Record<string, string> = {};
    for (const { track, songId } of neteaseTracks) {
      const pic = accept(track, idToCover.get(songId));
      if (pic) batch[track.canonicalKey] = pic;
    }
    emitBatch(batch);
  }

  // Phase 2: Kuwo rid_pic with bounded concurrency and progressive flushing.
  const kuwoTracks: Array<{ track: UnifiedTrack; rid: string }> = [];
  for (const track of deduped) {
    if (resolved.has(track.canonicalKey)) continue;
    const rid = extractKuwoRid(track);
    if (rid) kuwoTracks.push({ track, rid });
  }
  if (kuwoTracks.length > 0 && !options.signal?.aborted) {
    const concurrency = 6;
    let cursor = 0;
    let pendingBatch: Record<string, string> = {};
    let pendingCount = 0;
    const flush = () => {
      if (pendingCount === 0) return;
      const toEmit = pendingBatch;
      pendingBatch = {};
      pendingCount = 0;
      emitBatch(toEmit);
    };
    const worker = async () => {
      while (cursor < kuwoTracks.length && !options.signal?.aborted) {
        const entry = kuwoTracks[cursor];
        cursor += 1;
        const pic = accept(
          entry.track,
          await fetchKuwoCover(entry.rid, fetchImpl, options.signal),
        );
        if (pic) {
          pendingBatch[entry.track.canonicalKey] = pic;
          pendingCount += 1;
          if (pendingCount >= 12) flush();
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(concurrency, kuwoTracks.length) }, () => worker()),
    );
    flush();
  }

  // Phase 3: QQ Music direct single-song detail lookup.
  const qqTracks: Array<{ track: UnifiedTrack; songMid: string }> = [];
  for (const track of deduped) {
    if (resolved.has(track.canonicalKey)) continue;
    const songMid = extractQqSongMid(track);
    if (songMid) qqTracks.push({ track, songMid });
  }
  if (qqTracks.length > 0 && !options.signal?.aborted) {
    const concurrency = 4;
    let cursor = 0;
    const batch: Record<string, string> = {};
    const worker = async () => {
      while (cursor < qqTracks.length && !options.signal?.aborted) {
        const entry = qqTracks[cursor];
        cursor += 1;
        const pic = accept(
          entry.track,
          await fetchQqCover(entry.songMid, fetchImpl, options.signal),
        );
        if (pic) batch[entry.track.canonicalKey] = pic;
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(concurrency, qqTracks.length) }, () => worker()),
    );
    emitBatch(batch);
  }

  // Phase 4: Optional aggregator search fallback for tracks without direct platform IDs.
  const allowSearch = options.allowSearchFallback ?? true;
  if (allowSearch && !options.signal?.aborted) {
    const maxSearch = options.maxSearchFallback ?? 25;
    const remaining = deduped
      .filter((t) => !resolved.has(t.canonicalKey))
      .slice(0, maxSearch);
    if (remaining.length > 0) {
      const concurrency = 3;
      let cursor = 0;
      const worker = async () => {
        while (cursor < remaining.length && !options.signal?.aborted) {
          const target = remaining[cursor];
          cursor += 1;
          const pic = accept(
            target,
            await fetchAggregatorCover(target, options.excludeUrl?.(target)),
          );
          if (pic) {
            emitBatch({ [target.canonicalKey]: pic });
          }
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(concurrency, remaining.length) }, () => worker()),
      );
    }
  }

  return resolved;
}

function applyCoversToStores(
  updates: Record<string, string>,
  options: { force?: boolean } = {},
): void {
  const entries = Object.entries(updates);
  if (entries.length === 0) return;

  useLibraryStore.getState().setTrackCovers(updates, options);
  usePlayerStore.getState().setTrackCovers(updates, options);

  const dlStore = useDownloadStore.getState();
  for (const [canonicalKey, cover] of entries) {
    const dl = dlStore.getByKey(canonicalKey);
    if (dl && (options.force || isUnreliableCoverUrl(dl.coverUrl))) {
      dlStore.upsertRecord({ ...dl, coverUrl: cover });
    }
  }
}

function collectKnownReliableCovers(excludeKey?: string, excludeUrl?: string): Map<string, string> {
  const store = useLibraryStore.getState();
  const known = new Map<string, string>();
  for (const t of [
    ...store.favorites,
    ...store.playlists.flatMap((p) => p.tracks),
    ...store.recentTracks,
  ]) {
    const clean = normalizeReliableCoverUrl(t.meta.coverUrl);
    if (!clean) continue;
    if (excludeKey && t.canonicalKey === excludeKey && excludeUrl && clean === excludeUrl) {
      continue;
    }
    if (!known.has(t.canonicalKey)) {
      known.set(t.canonicalKey, clean);
    }
  }
  return known;
}

/**
 * Silently enrich missing or unreliable (e.g. broken Meting proxy) cover URLs for
 * a list of tracks, persisting discovered direct CDN covers back into libraryStore,
 * playerStore, and downloadStore in batches.
 */
export async function enrichMissingTrackCovers(
  tracks: UnifiedTrack[],
  maxCount = 200,
): Promise<void> {
  if (tracks.length === 0) return;

  const now = Date.now();
  const knownCovers = collectKnownReliableCovers();
  const localUpdates: Record<string, string> = {};
  const remoteQueue: UnifiedTrack[] = [];
  const queuedKeys = new Set<string>();

  for (const track of tracks) {
    if (!needsCoverEnrichment(track)) continue;
    if (queuedKeys.has(track.canonicalKey)) continue;

    const localCover = knownCovers.get(track.canonicalKey);
    if (localCover) {
      localUpdates[track.canonicalKey] = localCover;
      queuedKeys.add(track.canonicalKey);
      continue;
    }

    if (inFlightKeys.has(track.canonicalKey)) continue;
    const failedAt = failedAtMap.get(track.canonicalKey);
    if (failedAt && now - failedAt < FAILED_RETRY_COOLDOWN_MS) continue;

    queuedKeys.add(track.canonicalKey);
    remoteQueue.push(track);
    if (remoteQueue.length >= maxCount) break;
  }

  if (Object.keys(localUpdates).length > 0) {
    applyCoversToStores(localUpdates);
  }

  if (remoteQueue.length === 0) return;

  for (const t of remoteQueue) inFlightKeys.add(t.canonicalKey);
  try {
    const resolved = await resolveTrackCoversBatch(remoteQueue, {
      onBatchResolved: (batch) => {
        for (const key of Object.keys(batch)) {
          failedAtMap.delete(key);
        }
        applyCoversToStores(batch);
      },
    });
    const finishedAt = Date.now();
    for (const t of remoteQueue) {
      if (!resolved.has(t.canonicalKey)) {
        failedAtMap.set(t.canonicalKey, finishedAt);
      }
    }
  } finally {
    for (const t of remoteQueue) inFlightKeys.delete(t.canonicalKey);
  }
}

/**
 * Self-heal a single track when all CoverImage candidates fail to load at runtime
 * (for example, an expired or 404 CDN URL stored in an older playlist).
 */
export async function repairBrokenTrackCover(track: UnifiedTrack): Promise<string | undefined> {
  const brokenUrl = normalizeCoverUri(track.meta.coverUrl);
  const repairKey = `${track.canonicalKey}::${brokenUrl ?? ''}`;
  const now = Date.now();
  const lastAttempt = repairedAtMap.get(repairKey);
  if (lastAttempt && now - lastAttempt < REPAIR_COOLDOWN_MS) {
    return undefined;
  }
  if (inFlightKeys.has(track.canonicalKey)) return undefined;
  repairedAtMap.set(repairKey, now);

  // First check if another entry in the library already holds a different reliable cover.
  const known = collectKnownReliableCovers(track.canonicalKey, brokenUrl);
  const localReplacement = known.get(track.canonicalKey);
  if (localReplacement && localReplacement !== brokenUrl) {
    applyCoversToStores({ [track.canonicalKey]: localReplacement }, { force: true });
    return localReplacement;
  }

  inFlightKeys.add(track.canonicalKey);
  try {
    const resolved = await resolveTrackCoversBatch([track], {
      force: true,
      excludeUrl: () => brokenUrl,
      allowSearchFallback: true,
      maxSearchFallback: 1,
    });
    const nextCover = resolved.get(track.canonicalKey);
    if (nextCover && nextCover !== brokenUrl) {
      failedAtMap.delete(track.canonicalKey);
      applyCoversToStores({ [track.canonicalKey]: nextCover }, { force: true });
      return nextCover;
    }
    return undefined;
  } finally {
    inFlightKeys.delete(track.canonicalKey);
  }
}
