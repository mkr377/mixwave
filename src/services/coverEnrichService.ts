import type { UnifiedTrack } from '../core/models';
import { useDownloadStore } from '../store/downloadStore';
import { useLibraryStore } from '../store/libraryStore';
import { usePlayerStore } from '../store/playerStore';
import { getAggregator } from './musicService';

const attemptedKeys = new Set<string>();
const inFlightKeys = new Set<string>();

function normalizePicUrl(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/no_pic/i.test(trimmed)) return undefined;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  if (!/^https?:\/\//i.test(trimmed)) return undefined;
  const kuwoMatch = /^https?:\/\/([^/]+)\.kwcdn\.kuwo\.cn(\/.*)$/i.exec(trimmed);
  if (kuwoMatch) {
    return `https://${kuwoMatch[1]}.kuwo.cn${kuwoMatch[2]}`;
  }
  return trimmed.replace(/^http:\/\//i, 'https://');
}

async function fetchKuwoCover(rid: string): Promise<string | undefined> {
  if (!rid || typeof fetch !== 'function') return undefined;
  try {
    const url = `https://artistpicserver.kuwo.cn/pic.web?corp=kuwo&type=rid_pic&pictype=500&size=500&rid=${encodeURIComponent(rid)}`;
    const res = await fetch(url);
    if (!res.ok) return undefined;
    const text = await res.text();
    return normalizePicUrl(text);
  } catch {
    return undefined;
  }
}

async function resolveCoverForTrack(track: UnifiedTrack): Promise<string | undefined> {
  // 1. Direct lookup for Kuwo bindings (fast & exact).
  const kuwoBinding =
    track.primaryBinding.providerId === 'kuwo'
      ? track.primaryBinding
      : track.bindings.find((b) => b.providerId === 'kuwo');
  if (kuwoBinding?.sourceTrackId) {
    const direct = await fetchKuwoCover(kuwoBinding.sourceTrackId);
    if (direct) return direct;
  }

  // 2. Fallback: query aggregator by title + primary artist and pick a matching cover.
  const query = [track.meta.title, track.meta.artists[0]].filter(Boolean).join(' ').trim();
  if (!query) return undefined;
  try {
    const results = await getAggregator().search(query, { limit: 5 });
    const exact = results.find(
      (r) => r.canonicalKey === track.canonicalKey && Boolean(r.meta.coverUrl),
    );
    if (exact?.meta.coverUrl) return normalizePicUrl(exact.meta.coverUrl);
    const sameTitle = results.find(
      (r) =>
        r.meta.title.trim().toLowerCase() === track.meta.title.trim().toLowerCase() &&
        Boolean(r.meta.coverUrl),
    );
    if (sameTitle?.meta.coverUrl) return normalizePicUrl(sameTitle.meta.coverUrl);
    const firstWithCover = results.find((r) => Boolean(r.meta.coverUrl));
    return firstWithCover?.meta.coverUrl ? normalizePicUrl(firstWithCover.meta.coverUrl) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Silently enrich missing cover URLs for a list of tracks (e.g. recentTracks),
 * persisting discovered covers back into libraryStore.
 */
export async function enrichMissingTrackCovers(
  tracks: UnifiedTrack[],
  maxCount = 15,
): Promise<void> {
  const store = useLibraryStore.getState();

  // First pass: fill any missing covers from existing entries in favorites/playlists/recentTracks.
  const knownCovers = new Map<string, string>();
  for (const t of [
    ...store.favorites,
    ...store.playlists.flatMap((p) => p.tracks),
    ...store.recentTracks,
  ]) {
    if (t.meta.coverUrl && !knownCovers.has(t.canonicalKey)) {
      knownCovers.set(t.canonicalKey, t.meta.coverUrl);
    }
  }

  const remoteQueue: UnifiedTrack[] = [];
  for (const track of tracks) {
    if (track.meta.coverUrl) continue;
    const localCover = knownCovers.get(track.canonicalKey);
    if (localCover) {
      useLibraryStore.getState().setTrackCover(track.canonicalKey, localCover);
      usePlayerStore.getState().setTrackCover(track.canonicalKey, localCover);
      const dl = useDownloadStore.getState().getByKey(track.canonicalKey);
      if (dl && !dl.coverUrl) {
        useDownloadStore.getState().upsertRecord({ ...dl, coverUrl: localCover });
      }
      continue;
    }
    if (attemptedKeys.has(track.canonicalKey) || inFlightKeys.has(track.canonicalKey)) {
      continue;
    }
    remoteQueue.push(track);
    if (remoteQueue.length >= maxCount) break;
  }

  if (remoteQueue.length === 0) return;

  // Bounded concurrency (3 at a time) so we never spam upstream sources.
  const concurrency = 3;
  let cursor = 0;
  const worker = async () => {
    while (cursor < remoteQueue.length) {
      const target = remoteQueue[cursor];
      cursor += 1;
      inFlightKeys.add(target.canonicalKey);
      attemptedKeys.add(target.canonicalKey);
      try {
        const cover = await resolveCoverForTrack(target);
        if (cover) {
          useLibraryStore.getState().setTrackCover(target.canonicalKey, cover);
          usePlayerStore.getState().setTrackCover(target.canonicalKey, cover);
          const dl = useDownloadStore.getState().getByKey(target.canonicalKey);
          if (dl && !dl.coverUrl) {
            useDownloadStore.getState().upsertRecord({ ...dl, coverUrl: cover });
          }
        }
      } finally {
        inFlightKeys.delete(target.canonicalKey);
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, remoteQueue.length) }, () => worker()),
  );
}
