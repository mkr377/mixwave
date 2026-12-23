import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UnifiedTrack } from '../src/core/models';
import {
  clearSimilarTracksCache,
  extractNeteaseSongId,
  fetchSimilarTracks,
} from '../src/core/recommend/SimilarTracksService';

function makeTrack(
  key: string,
  title: string,
  artist: string,
  providerId: string,
  sourceTrackId: string,
  subSource?: string,
): UnifiedTrack {
  return {
    canonicalKey: key,
    meta: {
      title,
      artists: [artist],
      album: '测试专辑',
      durationMs: 240_000,
      coverUrl: 'https://example.com/cover.jpg',
    },
    primaryBinding: {
      providerId,
      sourceTrackId,
      subSource,
      quality: '128k',
    },
    bindings: [
      {
        providerId,
        sourceTrackId,
        subSource,
        quality: '128k',
      },
    ],
  };
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('SimilarTracksService', () => {
  beforeEach(() => {
    clearSimilarTracksCache();
  });

  it('extracts Netease numeric song id from primary or secondary bindings', () => {
    const direct = makeTrack('a|b', 'A', 'B', 'netease', '1974443814', 'netease');
    expect(extractNeteaseSongId(direct)).toBe('1974443814');

    const secondary: UnifiedTrack = {
      ...makeTrack('c|d', 'C', 'D', 'kuwo', 'KW123'),
      bindings: [
        { providerId: 'kuwo', sourceTrackId: 'KW123', quality: '320k' },
        { providerId: 'meting', sourceTrackId: '208902', subSource: 'netease', quality: '128k' },
      ],
    };
    expect(extractNeteaseSongId(secondary)).toBe('208902');
    expect(extractNeteaseSongId(makeTrack('e|f', 'E', 'F', 'kuwo', 'KW999'))).toBeUndefined();
  });

  it('returns simiSong tracks, excludes seed, deduplicates, and caches result', async () => {
    const seed = makeTrack('我记得|赵雷', '我记得', '赵雷', 'netease', '1974443814', 'netease');
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/discovery/simiSong')) {
        return jsonResponse({
          code: 200,
          songs: [
            { id: 1974443814, name: '我记得', artists: [{ name: '赵雷' }], duration: 329000 },
            { id: 101, name: '我们的时光', artists: [{ name: '赵雷' }], duration: 280000 },
            { id: 102, name: '理想', artists: [{ name: '赵雷' }], duration: 240000 },
            { id: 101, name: '我们的时光', artists: [{ name: '赵雷' }], duration: 280000 },
          ],
        });
      }
      if (url.includes('/api/discovery/simiPlaylist')) {
        return jsonResponse({ code: 200, playlists: [] });
      }
      return jsonResponse({ code: 200 });
    });

    const first = await fetchSimilarTracks(seed, {
      limit: 10,
      fetchImpl: fetchMock as unknown as typeof fetch,
      fallbackSearch: async () => [],
    });

    expect(first.source).toBe('simi-song');
    expect(first.tracks.map((t) => t.meta.title)).toEqual(['我们的时光', '理想']);

    const callCountAfterFirst = fetchMock.mock.calls.length;
    const second = await fetchSimilarTracks(seed, {
      limit: 10,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(second.tracks).toHaveLength(2);
    expect(fetchMock.mock.calls.length).toBe(callCountAfterFirst);
  });

  it('falls back to simiPlaylist co-occurrence and ranks repeated tracks higher', async () => {
    const seed = makeTrack('晴天|周杰伦', '晴天', '周杰伦', 'netease', '186016', 'netease');
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v1/discovery/simiSong')) {
        return jsonResponse({ code: 200, songs: [] });
      }
      if (url.includes('/api/discovery/simiPlaylist')) {
        return jsonResponse({ code: 200, playlists: [{ id: 1 }, { id: 2 }] });
      }
      if (url.includes('playlist/detail?id=1')) {
        return jsonResponse({
          code: 200,
          playlist: {
            tracks: [
              { id: 11, name: '唯一歌曲A', ar: [{ name: '歌手A' }], dt: 200000 },
              { id: 12, name: '高频共现歌', ar: [{ name: '歌手B' }], dt: 210000 },
            ],
          },
        });
      }
      if (url.includes('playlist/detail?id=2')) {
        return jsonResponse({
          code: 200,
          playlist: {
            tracks: [
              { id: 12, name: '高频共现歌', ar: [{ name: '歌手B' }], dt: 210000 },
              { id: 13, name: '唯一歌曲C', ar: [{ name: '歌手C' }], dt: 220000 },
            ],
          },
        });
      }
      return jsonResponse({ code: 200 });
    });

    const result = await fetchSimilarTracks(seed, {
      limit: 10,
      fetchImpl: fetchMock as unknown as typeof fetch,
      fallbackSearch: async () => [],
    });

    expect(result.source).toBe('simi-playlist');
    expect(result.tracks[0]?.meta.title).toBe('高频共现歌');
    expect(result.tracks).toHaveLength(3);
  });

  it('falls back to artist search when Netease endpoints return empty', async () => {
    const seed = makeTrack('冷门歌|某歌手', '冷门歌', '某歌手', 'kuwo', 'KW777');
    const fetchMock = vi.fn(async () => jsonResponse({ code: 200, result: { songs: [] } }));
    const fallbackSearch = vi.fn(async () => [
      makeTrack('冷门歌|某歌手', '冷门歌', '某歌手', 'kuwo', 'KW777'),
      makeTrack('同歌手热门|某歌手', '同歌手热门', '某歌手', 'kuwo', 'KW888'),
    ]);

    const result = await fetchSimilarTracks(seed, {
      limit: 10,
      fetchImpl: fetchMock as unknown as typeof fetch,
      fallbackSearch,
    });

    expect(fallbackSearch).toHaveBeenCalledWith('某歌手');
    expect(result.source).toBe('artist-fallback');
    expect(result.tracks.map((t) => t.meta.title)).toEqual(['同歌手热门']);
  });
});
