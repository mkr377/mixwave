import type { UnifiedTrack } from '../core/models';
import {
  fetchSimilarTracks,
  type SimilarTracksResult,
} from '../core/recommend/SimilarTracksService';
import { useLibraryStore } from '../store/libraryStore';
import { searchTracks } from './musicService';

const seedRegistry = new Map<string, UnifiedTrack>();

export function registerSimilarSeed(track: UnifiedTrack): void {
  seedRegistry.set(track.canonicalKey, track);
}

export function getSimilarSeed(canonicalKey: string): UnifiedTrack | null {
  const direct = seedRegistry.get(canonicalKey);
  if (direct) return direct;
  const lib = useLibraryStore.getState();
  return (
    lib.favorites.find((t) => t.canonicalKey === canonicalKey) ??
    lib.recentTracks.find((t) => t.canonicalKey === canonicalKey) ??
    lib.playlists.flatMap((p) => p.tracks).find((t) => t.canonicalKey === canonicalKey) ??
    null
  );
}

export async function loadSimilarTracks(
  seed: UnifiedTrack,
  options: { forceRefresh?: boolean; limit?: number } = {},
): Promise<SimilarTracksResult> {
  const lib = useLibraryStore.getState();
  const favoriteKeys = new Set(lib.favorites.map((t) => t.canonicalKey));
  const recentKeys = new Set(lib.recentTracks.map((t) => t.canonicalKey));

  return fetchSimilarTracks(seed, {
    limit: options.limit ?? 30,
    forceRefresh: options.forceRefresh,
    favoriteKeys,
    recentKeys,
    fallbackSearch: async (query) => {
      const res = await searchTracks(query, { limit: 15 });
      return res.tracks;
    },
  });
}
