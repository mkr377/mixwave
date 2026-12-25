import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncTrackRecord, UnifiedTrack } from '../src/core/models';
import { importExternalPlaylist } from '../src/core/playlist/PlaylistImporter';
import { rehydrateTrack, useLibraryStore } from '../src/store/libraryStore';
import { usePlayerStore } from '../src/store/playerStore';
import {
  buildTinyColorSampleUri,
  derivePlaylistSurfaceRgb,
  extractCoverRgb,
  extractJpegDcRgb,
  getCachedCoverRgb,
  hydrateCoverColorCache,
  prefetchCoverRgb,
  resetCoverColorCacheForTests,
} from '../src/utils/coverColorExtractor';
import { clearMemoryFallbackStorage } from '../src/store/storage';
import {
  buildCoverCandidates,
  isUnreliableCoverUrl,
  normalizeKuwoCoverUrl,
  resetCoverHostHealth,
} from '../src/utils/coverUrl';
import {
  enrichMissingTrackCovers,
  repairBrokenTrackCover,
  resetCoverEnrichState,
  resolveTrackCoversBatch,
} from '../src/services/coverEnrichService';

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
}));

vi.mock('../src/services/musicService', () => ({
  getAggregator: () => ({
    search: vi.fn().mockResolvedValue([
      {
        canonicalKey: 'fallbacksong::singer',
        meta: {
          title: 'FallbackSong',
          artists: ['Singer'],
          durationMs: 200000,
          coverUrl: 'https://p1.music.126.net/from-search.jpg',
        },
        primaryBinding: { providerId: 'kuwo', sourceTrackId: '999', quality: '320k' },
        bindings: [{ providerId: 'kuwo', sourceTrackId: '999', quality: '320k' }],
      },
    ]),
  }),
}));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeTrack(
  key: string,
  title: string,
  providerId: string,
  sourceTrackId: string,
  coverUrl?: string,
  subSource?: string,
): UnifiedTrack {
  const binding = {
    providerId,
    sourceTrackId,
    subSource,
    quality: '320k' as const,
  };
  return {
    canonicalKey: key,
    meta: {
      title,
      artists: ['歌手'],
      durationMs: 210000,
      coverUrl,
    },
    primaryBinding: binding,
    bindings: [binding],
  };
}

describe('playlist/favorites/discover cover enrichment & self-healing', () => {
  beforeEach(() => {
    useLibraryStore.getState().reset();
    usePlayerStore.getState().reset();
    resetCoverEnrichState();
    resetCoverHostHealth();
  });

  it('classifies missing, no_pic, truncated, and Meting proxy URLs as unreliable and prefers direct CDN covers', () => {
    expect(isUnreliableCoverUrl(undefined)).toBe(true);
    expect(isUnreliableCoverUrl('')).toBe(true);
    expect(isUnreliableCoverUrl('https://img1.kuwo.cn/star/mboxAlbum/BangPic/')).toBe(true);
    expect(isUnreliableCoverUrl('https://img1.kuwo.cn/star/no_pic.jpg')).toBe(true);
    expect(
      isUnreliableCoverUrl('https://api.injahow.cn/meting/?server=netease&type=pic&id=186016'),
    ).toBe(true);
    expect(
      isUnreliableCoverUrl('https://api.qijieya.cn/meting/?server=netease&type=pic&id=186016'),
    ).toBe(true);
    expect(isUnreliableCoverUrl('https://p1.music.126.net/ok.jpg')).toBe(false);

    expect(
      normalizeKuwoCoverUrl('http://img2.kwcdn.kuwo.cn/star/albumcover/120/s4/12/345.jpg'),
    ).toBe('https://img2.kuwo.cn/star/albumcover/500/s4/12/345.jpg');

    const candidates = buildCoverCandidates(
      'https://api.injahow.cn/meting/?server=netease&type=pic&id=186016',
      ['https://p1.music.126.net/direct.jpg'],
    );
    expect(candidates[0]).toBe('https://p1.music.126.net/direct.jpg');
  });

  it('extracts albumpic from Kuwo playlist tracks and upgrades 120px to 500px HTTPS without rid_pic calls', async () => {
    const ridPicCalls: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('artistpicserver.kuwo.cn')) {
        ridPicCalls.push(url);
        return new Response('http://img1.kwcdn.kuwo.cn/star/albumcover/500/fallback.jpg');
      }
      if (url.includes('nplserver.kuwo.cn/pl.svc')) {
        const musiclist = Array.from({ length: 65 }, (_, idx) => ({
          id: String(10000 + idx),
          name: `歌曲 ${idx + 1}`,
          artist: '测试歌手',
          album: '测试专辑',
          duration: 200,
          albumpic: `http://img1.kuwo.cn/star/albumcover/120/s4/1/${idx + 1}.jpg`,
        }));
        return jsonResponse({ title: '推荐歌单', pic: 'http://img1.kuwo.cn/pl.jpg', musiclist });
      }
      return jsonResponse({}, 404);
    }) as unknown as typeof fetch;

    const result = await importExternalPlaylist('https://www.kuwo.cn/playlist_detail/1082685104', {
      fetchImpl: mockFetch,
    });
    expect(result.tracks).toHaveLength(65);
    expect(result.tracks[0].meta.coverUrl).toBe(
      'https://img1.kuwo.cn/star/albumcover/500/s4/1/1.jpg',
    );
    expect(result.tracks[64].meta.coverUrl).toBe(
      'https://img1.kuwo.cn/star/albumcover/500/s4/1/65.jpg',
    );
    expect(ridPicCalls).toHaveLength(0);
  });

  it('upgrades fragile Meting pic URLs via Netease batch song/detail when importing large Netease playlists', async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('music.163.com/api/playlist/detail')) {
        return jsonResponse({
          result: {
            name: '我喜欢的音乐',
            trackCount: 3,
            coverImgUrl: 'https://p1.music.126.net/pl-cover.jpg',
            tracks: [
              {
                id: 1001,
                name: '第一首',
                duration: 210000,
                artists: [{ name: '歌手A' }],
                album: { name: '专辑A', picUrl: 'http://p1.music.126.net/direct-1001.jpg' },
              },
            ],
          },
        });
      }
      if (url.includes('/meting/?server=netease&type=playlist')) {
        return jsonResponse([
          {
            name: '第一首',
            artist: '歌手A',
            url: 'https://api.injahow.cn/meting/?server=netease&type=url&id=1001',
            pic: 'https://api.injahow.cn/meting/?server=netease&type=pic&id=9001',
          },
          {
            name: '第二首',
            artist: '歌手B',
            url: 'https://api.injahow.cn/meting/?server=netease&type=url&id=1002',
            pic: 'https://api.injahow.cn/meting/?server=netease&type=pic&id=9002',
          },
          {
            name: '第三首',
            artist: '歌手C',
            url: 'https://api.injahow.cn/meting/?server=netease&type=url&id=1003',
            pic: 'https://api.injahow.cn/meting/?server=netease&type=pic&id=9003',
          },
        ]);
      }
      if (url.includes('music.163.com/api/song/detail')) {
        return jsonResponse({
          songs: [
            { id: 1002, album: { picUrl: 'http://p2.music.126.net/direct-1002.jpg' } },
            { id: 1003, album: { picUrl: 'http://p2.music.126.net/direct-1003.jpg' } },
          ],
        });
      }
      return jsonResponse({}, 404);
    }) as unknown as typeof fetch;

    const imported = await importExternalPlaylist('https://music.163.com/#/playlist?id=999999', {
      fetchImpl: mockFetch,
    });
    expect(imported.tracks).toHaveLength(3);
    expect(imported.tracks.map((t) => t.meta.coverUrl)).toEqual([
      'https://p1.music.126.net/direct-1001.jpg',
      'https://p2.music.126.net/direct-1002.jpg',
      'https://p2.music.126.net/direct-1003.jpg',
    ]);
  });

  it('batch-resolves >30 tracks across Netease, Kuwo, and QQ and upgrades broken Meting covers in libraryStore', async () => {
    const neteaseTracks = Array.from({ length: 45 }, (_, idx) =>
      makeTrack(
        `ne_${idx}::singer`,
        `网易歌 ${idx}`,
        'meting_mirror',
        `netease:${2000 + idx}`,
        'https://api.injahow.cn/meting/?server=netease&type=pic&id=bad',
        'netease',
      ),
    );
    const kuwoTrack = makeTrack('kw_1::singer', '酷我歌', 'kuwo', '556677', undefined);
    const qqTrack = makeTrack('qq_1::singer', 'QQ歌', 'imported', 'qq:0039MnYb0qxYhV', undefined, 'qq');
    const allTracks = [...neteaseTracks, kuwoTrack, qqTrack];

    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('music.163.com/api/song/detail')) {
        const m = /ids=\[([^\]]+)\]/.exec(url);
        const ids = (m?.[1] ?? '').split(',').filter(Boolean);
        return jsonResponse({
          songs: ids.map((id) => ({
            id: Number(id),
            album: { picUrl: `https://p1.music.126.net/song-${id}.jpg` },
          })),
        });
      }
      if (url.includes('artistpicserver.kuwo.cn')) {
        return new Response('http://img3.kwcdn.kuwo.cn/star/albumcover/120/kw/556677.jpg');
      }
      if (url.includes('fcg_play_single_song.fcg')) {
        return jsonResponse({ data: [{ album: { mid: '000MkMni19ClKG' } }] });
      }
      return jsonResponse({}, 404);
    }) as unknown as typeof fetch;

    try {
      useLibraryStore.getState().addFavorites(allTracks);
      useLibraryStore
        .getState()
        .setFavoritesCover('https://api.injahow.cn/meting/?server=netease&type=pic&id=bad');

      await enrichMissingTrackCovers(useLibraryStore.getState().favorites, 200);

      const updatedFavs = useLibraryStore.getState().favorites;
      expect(updatedFavs).toHaveLength(47);
      expect(updatedFavs.every((t) => Boolean(t.meta.coverUrl) && !isUnreliableCoverUrl(t.meta.coverUrl))).toBe(
        true,
      );
      expect(
        updatedFavs.find((t) => t.canonicalKey === 'kw_1::singer')?.meta.coverUrl,
      ).toBe('https://img3.kuwo.cn/star/albumcover/500/kw/556677.jpg');
      expect(
        updatedFavs.find((t) => t.canonicalKey === 'qq_1::singer')?.meta.coverUrl,
      ).toBe('https://y.gtimg.cn/music/photo_new/T002R500x500M000000MkMni19ClKG.jpg');
      // Broken Meting favoritesCoverUrl should also be cleared so card falls back to direct covers.
      expect(useLibraryStore.getState().favoritesCoverUrl).toBeUndefined();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('keeps local reliable direct cover over remote broken Meting URL during sync rehydration and supports runtime repair', async () => {
    const existing = makeTrack(
      'fallbacksong::singer',
      'FallbackSong',
      'meting_mirror',
      'netease:777',
      'https://p1.music.126.net/already-fixed.jpg',
      'netease',
    );
    const remoteRecord: SyncTrackRecord = {
      canonicalKey: existing.canonicalKey,
      title: existing.meta.title,
      artists: existing.meta.artists,
      durationMs: existing.meta.durationMs,
      coverUrl: 'https://api.injahow.cn/meting/?server=netease&type=pic&id=777',
      primarySource: {
        providerId: 'meting_mirror',
        sourceTrackId: 'netease:777',
        subSource: 'netease',
        quality: '320k',
      },
      fallbackSources: [],
      addedAt: 1000,
      updatedAt: 2000,
    };
    const merged = rehydrateTrack(remoteRecord, existing);
    expect(merged.meta.coverUrl).toBe('https://p1.music.126.net/already-fixed.jpg');

    // Simulate runtime broken CDN cover triggering repairBrokenTrackCover (with QQ batch returning empty).
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => jsonResponse({})) as unknown as typeof fetch;
    try {
      const brokenTrack = makeTrack(
        'fallbacksong::singer',
        'FallbackSong',
        'imported',
        'other:1',
        'https://expired.cdn.example/dead.jpg',
      );
      useLibraryStore.getState().addFavorite(brokenTrack);
      usePlayerStore.getState().setQueue([brokenTrack], 0);

      const fixed = await repairBrokenTrackCover(brokenTrack);
      expect(fixed).toBe('https://p1.music.126.net/from-search.jpg');
      expect(useLibraryStore.getState().favorites[0].meta.coverUrl).toBe(
        'https://p1.music.126.net/from-search.jpg',
      );
      expect(usePlayerStore.getState().currentTrack?.meta.coverUrl).toBe(
        'https://p1.music.126.net/from-search.jpg',
      );

      // resolveTrackCoversBatch progressive callback works for collection "load more" slices.
      const seenBatches: Array<Record<string, string>> = [];
      const batchResult = await resolveTrackCoversBatch(
        [makeTrack('fallbacksong::singer', 'FallbackSong', 'imported', 'other:2', undefined)],
        {
          onBatchResolved: (b) => seenBatches.push(b),
        },
      );
      expect(batchResult.get('fallbacksong::singer')).toBe(
        'https://p1.music.126.net/from-search.jpg',
      );
      expect(seenBatches).toHaveLength(1);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('applies CDN thumbnail size hints for list rows and falls back to QQ musicu batch when Netease returns 405', async () => {
    const thumbNetease = buildCoverCandidates(
      'https://p1.music.126.net/abc/109951165566379710.jpg',
      undefined,
      'thumb',
    );
    expect(thumbNetease[0]).toBe(
      'https://p1.music.126.net/abc/109951165566379710.jpg?param=180y180',
    );
    expect(thumbNetease[1]).toBe('https://p1.music.126.net/abc/109951165566379710.jpg');

    const thumbQq = buildCoverCandidates(
      'https://y.gtimg.cn/music/photo_new/T002R500x500M000000MkMni19ClKG.jpg',
      undefined,
      'thumb',
    );
    expect(thumbQq[0]).toBe(
      'https://y.gtimg.cn/music/photo_new/T002R150x150M000000MkMni19ClKG.jpg',
    );

    const tracks = [
      makeTrack(
        'qingtian::zhoujielun',
        '晴天',
        'meting_mirror',
        'netease:186016',
        'https://api.injahow.cn/meting/?server=netease&type=pic&id=bad1',
        'netease',
      ),
      makeTrack(
        'qilixiang::zhoujielun',
        '七里香',
        'meting_mirror',
        'netease:186001',
        'https://api.injahow.cn/meting/?server=netease&type=pic&id=bad2',
        'netease',
      ),
    ];

    let neteaseCalls = 0;
    let qqBatchCalls = 0;
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('music.163.com/api/song/detail')) {
        neteaseCalls += 1;
        return jsonResponse({ code: 405, msg: '操作频繁，请稍候再试' });
      }
      if (url.includes('u.y.qq.com/cgi-bin/musicu.fcg')) {
        qqBatchCalls += 1;
        const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        expect(Object.keys(parsed)).toHaveLength(2);
        return jsonResponse({
          req_0: {
            data: {
              body: {
                song: {
                  list: [
                    {
                      name: '晴天',
                      singer: [{ name: '歌手' }],
                      album: { mid: '000MkMni19ClKG' },
                    },
                  ],
                },
              },
            },
          },
          req_1: {
            data: {
              body: {
                song: {
                  list: [
                    {
                      name: '七里香',
                      singer: [{ name: '歌手' }],
                      album: { mid: '003DFRzD192KKD' },
                    },
                  ],
                },
              },
            },
          },
        });
      }
      return jsonResponse({}, 404);
    }) as unknown as typeof fetch;

    const resolved = await resolveTrackCoversBatch(tracks, {
      fetchImpl: mockFetch,
      allowSearchFallback: false,
    });
    expect(neteaseCalls).toBe(1);
    expect(qqBatchCalls).toBe(1);
    expect(resolved.get('qingtian::zhoujielun')).toBe(
      'https://y.gtimg.cn/music/photo_new/T002R500x500M000000MkMni19ClKG.jpg',
    );
    expect(resolved.get('qilixiang::zhoujielun')).toBe(
      'https://y.gtimg.cn/music/photo_new/T002R500x500M000003DFRzD192KKD.jpg',
    );
  });

  it('derives hue-matched light/dark playlist surface colors and compact sample URIs', () => {
    const warmLight = derivePlaylistSurfaceRgb([210, 145, 70], false);
    const violetLight = derivePlaylistSurfaceRgb([110, 82, 200], false);
    const warmDark = derivePlaylistSurfaceRgb([210, 145, 70], true);

    // Warm cover tints surface visibly warm (like #F7EAE2); violet cover tints visibly lavender.
    expect(warmLight[0] - warmLight[2]).toBeGreaterThanOrEqual(16);
    expect(violetLight[2] - violetLight[0]).toBeGreaterThanOrEqual(12);
    expect(warmLight[0]).toBeGreaterThanOrEqual(235);
    expect(warmDark[0]).toBeGreaterThan(warmDark[2]);
    expect(warmDark[0]).toBeLessThan(48);

    expect(
      buildTinyColorSampleUri('https://p2.music.126.net/abc/123.jpg?param=360y360'),
    ).toBe('https://p2.music.126.net/abc/123.jpg?imageView=1&thumbnail=48y48&type=jpg');
    expect(
      buildTinyColorSampleUri('https://img1.kuwo.cn/star/albumcover/500/49/4/835663815.jpg'),
    ).toBe('https://img1.kuwo.cn/star/albumcover/120/49/4/835663815.jpg');
    expect(extractJpegDcRgb(new Uint8Array([0, 1, 2, 3]))).toBeNull();
  });

  it('decodes base64 JPEG covers, persists RGB cache across cold starts, and supports fallback cache hits', async () => {
    vi.useFakeTimers();
    try {
      clearMemoryFallbackStorage();
      resetCoverColorCacheForTests();

      // Build a minimal valid 8x8 Baseline JPEG (SOF0, 1 MCU, DC quant = 8)
      // with warm orange-ish DC values: Y=+22, Cb=-48, Cr=+52.
      const dqt = [0xff, 0xdb, 0x00, 0x43, 0x00, 8, ...new Array(63).fill(1)];
      const sof0 = [
        0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x08, 0x00, 0x08, 0x03,
        0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00,
      ];
      const dhtDc = [
        0xff, 0xc4, 0x00, 0x16, 0x00,
        1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 6, 5,
      ];
      const dhtAc = [
        0xff, 0xc4, 0x00, 0x14, 0x10,
        1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0,
      ];
      const sos = [
        0xff, 0xda, 0x00, 0x0c, 0x03, 0x01, 0x00, 0x02, 0x00, 0x03, 0x00, 0x00, 0x3f, 0x00,
      ];
      const scan = [0xd6, 0x47, 0xad, 0x1f];
      const jpegBytes = new Uint8Array([0xff, 0xd8, ...dqt, ...sof0, ...dhtDc, ...dhtAc, ...sos, ...scan, 0xff, 0xd9]);
      const dataUri = `data:image/jpeg;base64,${Buffer.from(jpegBytes).toString('base64')}`;

      const localKey = 'file:///downloads/covers/warm-track.jpg';
      const extracted = await extractCoverRgb(localKey, [dataUri]);
      expect(extracted).not.toBeNull();
      // Warm orange: R > B
      expect(extracted![0]).toBeGreaterThan(extracted![2]);

      // Synchronous hit by primary local key and by fallback dataUri.
      expect(getCachedCoverRgb(localKey)).toEqual(extracted);
      expect(getCachedCoverRgb('file:///downloads/covers/other.jpg', [dataUri])).toEqual(extracted);
      expect(getCachedCoverRgb('file:///downloads/covers/unrelated.jpg')).toBeNull();

      // Flush debounced persistence write to storage.
      await vi.advanceTimersByTimeAsync(700);

      // Simulate cold start: clear in-memory cache and re-hydrate from storage.
      resetCoverColorCacheForTests();
      expect(getCachedCoverRgb(localKey)).toBeNull();
      await hydrateCoverColorCache();
      expect(getCachedCoverRgb(localKey)).toEqual(extracted);

      // Background prefetch aliases an already-cached same-track fallback directly onto primary key.
      const aliasedKey = 'file:///downloads/covers/aliased.jpg';
      prefetchCoverRgb(aliasedKey, [dataUri]);
      expect(getCachedCoverRgb(aliasedKey)).toEqual(extracted);

      // Background prefetch also extracts and caches a brand-new uncached cover asynchronously.
      resetCoverColorCacheForTests();
      clearMemoryFallbackStorage();
      const prefetchedKey = 'file:///downloads/covers/prefetched.jpg';
      prefetchCoverRgb(prefetchedKey, [dataUri]);
      await vi.runAllTimersAsync();
      expect(getCachedCoverRgb(prefetchedKey)).toEqual(extracted);
    } finally {
      vi.useRealTimers();
      resetCoverColorCacheForTests();
    }
  });
});
