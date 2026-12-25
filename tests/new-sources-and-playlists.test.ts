import { describe, expect, it, vi } from 'vitest';
import { KuwoAdapter } from '../src/core/sources/KuwoAdapter';
import { FiveSingAdapter } from '../src/core/sources/FiveSingAdapter';
import { AudiusAdapter } from '../src/core/sources/AudiusAdapter';
import { MetingAdapter } from '../src/core/sources/MetingAdapter';
import { MetingMirrorAdapter } from '../src/core/sources/MetingMirrorAdapter';
import { AudioPlayerEngine } from '../src/core/player/AudioPlayerEngine';
import type { AudioPlaybackBackend } from '../src/core/player/AudioPlaybackEngineTypes';
import {
  defaultProviderConfigs,
  normalizeProviderConfigs,
  createAdaptersFromConfigs,
} from '../src/core/sources/factory';
import {
  importExternalPlaylist,
  parsePlaylistInput,
} from '../src/core/playlist/PlaylistImporter';
import {
  clearDiscoverCache,
  fetchDiscoverCollectionDetail,
  fetchDiscoverFeed,
} from '../src/core/playlist/DiscoverCatalog';
import { useLibraryStore } from '../src/store/libraryStore';
import { FallbackResolver } from '../src/core/fallback/FallbackResolver';
import { SourceHealthTracker } from '../src/core/fallback/SourceHealthTracker';
import { PlaybackValidator } from '../src/core/fallback/PlaybackValidator';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Multi-source replacements, covers, and migration', () => {
  it('excludes netease and bilibili from defaults and migrates legacy persisted providers', () => {
    const defaults = defaultProviderConfigs();
    const ids = defaults.map((p) => p.id);
    expect(ids).not.toContain('netease');
    expect(ids).not.toContain('bilibili');
    expect(ids).toEqual(expect.arrayContaining(['kuwo', 'meting', 'fivesing', 'audius']));

    const migrated = normalizeProviderConfigs([
      { id: 'netease', name: '网易云音乐', enabled: true, priority: 55 },
      { id: 'bilibili', name: 'Bilibili 音频', enabled: true, priority: 30 },
      { id: 'meting', name: 'Meting 音乐台', enabled: true, priority: 60 },
    ]);
    const migratedIds = migrated.map((p) => p.id);
    expect(migratedIds).not.toContain('netease');
    expect(migratedIds).not.toContain('bilibili');
    expect(migratedIds).toEqual(expect.arrayContaining(['kuwo', 'meting', 'fivesing', 'audius']));

    const adapters = createAdaptersFromConfigs([
      { id: 'netease', name: '网易云', enabled: true, priority: 55 },
      { id: 'bilibili', name: 'B站', enabled: true, priority: 30 },
      { id: 'kuwo', name: '酷我', enabled: true, priority: 85 },
    ]);
    expect(adapters.map((a) => a.id)).toEqual(['kuwo']);
  });

  it('MetingAdapter populates JOOX covers directly and resolves Netease pic_id via types=pic', async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('types=search') && url.includes('source=joox')) {
        return jsonResponse([
          {
            id: 'jx1',
            name: '晴天',
            artist: ['周杰伦'],
            album: '叶惠美',
            pic_id: 'aaf707b7fa2e2c8c',
            source: 'joox',
          },
        ]);
      }
      if (url.includes('types=search') && url.includes('source=netease')) {
        return jsonResponse([
          {
            id: 'wy1',
            name: '稻香',
            artist: ['周杰伦'],
            album: '魔杰座',
            pic_id: '109951170413587092',
            source: 'netease',
          },
        ]);
      }
      if (url.includes('types=pic') && url.includes('source=netease')) {
        return jsonResponse({
          url: 'http://p2.music.126.net/cover/109951170413587092.jpg?param=500y500',
        });
      }
      return jsonResponse([]);
    }) as unknown as typeof fetch;

    const adapter = new MetingAdapter({ fetchImpl: mockFetch });
    const results = await adapter.search('周杰伦');
    const jooxTrack = results.find((r) => r.binding.subSource === 'joox');
    const wyTrack = results.find((r) => r.binding.subSource === 'netease');

    expect(jooxTrack?.meta.coverUrl).toBe('https://image.joox.com/JOOXcover/0/aaf707b7fa2e2c8c/500');
    expect(wyTrack?.meta.coverUrl).toBe(
      'https://p2.music.126.net/cover/109951170413587092.jpg?param=500y500',
    );
  });

  it('KuwoAdapter parses pseudo-JSON search, decodes &nbsp;, builds 500px covers, resolves dual play endpoints, and formats LRC', async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('search.kuwo.cn')) {
        return new Response(
          "{'abslist':[{'MUSICRID':'MUSIC_228908','NAME':'晴天','ARTIST':'周杰伦','ALBUM':'叶惠美&nbsp;CD','DURATION':'269','web_albumpic_short':'120/s3s94/93/211513640.jpg'}]}",
          { status: 200 },
        );
      }
      if (url.includes('mobi.kuwo.cn')) {
        return new Response('unavailable', { status: 500 });
      }
      if (url.includes('antiserver.kuwo.cn')) {
        return new Response('https://kw-bj.kuwo.cn/resource/228908.mp3', { status: 200 });
      }
      if (url.includes('songinfoandlrc')) {
        return jsonResponse({
          data: {
            lrclist: [
              { time: '0.0', lineLyric: '晴天 - 周杰伦' },
              { time: '12.5', lineLyric: '故事的小黄花' },
            ],
          },
        });
      }
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;

    const adapter = new KuwoAdapter({ fetchImpl: mockFetch });
    const list = await adapter.search('周杰伦 晴天');
    expect(list).toHaveLength(1);
    expect(list[0].meta.title).toBe('晴天');
    expect(list[0].meta.album).toBe('叶惠美 CD');
    expect(list[0].meta.durationMs).toBe(269000);
    expect(list[0].meta.coverUrl).toBe('https://img4.kuwo.cn/star/albumcover/500/s3s94/93/211513640.jpg');

    const resolved = await adapter.resolvePlayUrl(list[0].binding);
    expect(resolved.playUrl).toBe('https://kw-bj.kuwo.cn/resource/228908.mp3');

    const lrc = await adapter.getLyrics(list[0].binding);
    expect(lrc).toContain('[00:00.00]晴天 - 周杰伦');
    expect(lrc).toContain('[00:12.50]故事的小黄花');
  });

  it('FiveSingAdapter and AudiusAdapter parse tracks with covers and playable URLs', async () => {
    const fsFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('search.5sing.kugou.com')) {
        return jsonResponse({
          list: [
            {
              songId: 15622111,
              typeEname: 'fc',
              songName: '<em class="keyword">晴天</em>',
              singer: 'Vk',
              originSinger: '周杰伦',
            },
          ],
        });
      }
      if (url.includes('song/newget')) {
        return jsonResponse({
          data: {
            user: { I: 'https://img.5sing.example/vk.jpg' },
            dynamicWords: '[00:01.00]晴天歌词',
          },
        });
      }
      if (url.includes('getSongUrl')) {
        return jsonResponse({
          data: { squrl: 'https://cdn.kugou.example/15622111.mp3' },
        });
      }
      return jsonResponse({});
    }) as unknown as typeof fetch;

    const fiveSing = new FiveSingAdapter({ fetchImpl: fsFetch });
    const fsResults = await fiveSing.search('晴天');
    expect(fsResults).toHaveLength(1);
    expect(fsResults[0].meta.title).toBe('晴天');
    expect(fsResults[0].meta.coverUrl).toBe('https://img.5sing.example/vk.jpg');
    expect((await fiveSing.resolvePlayUrl(fsResults[0].binding)).playUrl).toBe(
      'https://cdn.kugou.example/15622111.mp3',
    );
    expect(await fiveSing.getLyrics(fsResults[0].binding)).toBe('[00:01.00]晴天歌词');

    const audiusFetch = vi.fn(async () =>
      jsonResponse({
        data: [
          {
            id: 'YmJWK',
            title: 'Piano Fala',
            duration: 185,
            is_streamable: true,
            user: { name: 'wn6' },
            artwork: { '480x480': 'https://audius.example/cover480.jpg' },
          },
        ],
      }),
    ) as unknown as typeof fetch;

    const audius = new AudiusAdapter({ fetchImpl: audiusFetch });
    const audResults = await audius.search('piano');
    expect(audResults).toHaveLength(1);
    expect(audResults[0].meta.coverUrl).toBe('https://audius.example/cover480.jpg');
    expect(audResults[0].binding.playUrl).toContain('/tracks/YmJWK/stream');
  });
});

describe('External playlist importer (Netease, QQ Music, Kuwo) and first-play resolution', () => {
  it('parses Netease, QQ Music, and Kuwo share links and numeric IDs', async () => {
    expect(
      await parsePlaylistInput('分享歌单: https://music.163.com/#/playlist?id=3778678&userid=1'),
    ).toEqual({ platform: 'netease', playlistId: '3778678' });

    expect(
      await parsePlaylistInput('https://y.qq.com/n/ryqq/playlist/2646688496'),
    ).toEqual({ platform: 'qq', playlistId: '2646688496' });

    expect(
      await parsePlaylistInput('https://www.kuwo.cn/playlist_detail/1082685104'),
    ).toEqual({ platform: 'kuwo', playlistId: '1082685104' });

    expect(
      await parsePlaylistInput('2646688496', { platform: 'qq' }),
    ).toEqual({ platform: 'qq', playlistId: '2646688496' });
  });

  it('imports QQ Music and Netease playlists with covers and resolves imported tracks seamlessly on play', async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('fcg_ucc_getcdinfo_byids_cp.fcg')) {
        return jsonResponse({
          cdlist: [
            {
              dissname: '演唱会大合唱',
              logo: 'http://qpic.y.qq.com/cover.jpg',
              songlist: [
                {
                  songmid: '0039MnYb0qxYhV',
                  songname: '晴天',
                  singer: [{ name: '周杰伦' }],
                  albumname: '叶惠美',
                  albummid: '000MkMni19ClKG',
                  interval: 269,
                },
              ],
            },
          ],
        });
      }
      if (url.includes('music.163.com/api/playlist/detail')) {
        return jsonResponse({
          code: 200,
          result: {
            name: '热歌榜',
            coverImgUrl: 'http://p1.music.126.net/hot.jpg',
            tracks: [
              {
                id: 186016,
                name: '晴天',
                duration: 269000,
                artists: [{ name: '周杰伦' }],
                album: { name: '叶惠美', picUrl: 'http://p2.music.126.net/qingtian.jpg' },
              },
            ],
          },
        });
      }
      return jsonResponse({}, 404);
    }) as unknown as typeof fetch;

    const qqResult = await importExternalPlaylist(
      'https://y.qq.com/n/ryqq/playlist/2646688496',
      { fetchImpl: mockFetch },
    );
    expect(qqResult.name).toBe('演唱会大合唱');
    expect(qqResult.tracks).toHaveLength(1);
    expect(qqResult.tracks[0].meta.coverUrl).toBe(
      'https://y.gtimg.cn/music/photo_new/T002R500x500M000000MkMni19ClKG.jpg',
    );

    const wyResult = await importExternalPlaylist(
      'https://music.163.com/#/playlist?id=3778678',
      { fetchImpl: mockFetch },
    );
    expect(wyResult.name).toBe('热歌榜');
    expect(wyResult.tracks[0].meta.coverUrl).toBe('https://p2.music.126.net/qingtian.jpg');

    // Imported track resolves automatically to a concrete playable source even when autoFallback is off.
    const resolver = new FallbackResolver({
      health: new SourceHealthTracker(),
      validator: new PlaybackValidator({ now: () => 10_000 }),
      isAutoFallbackEnabled: () => false,
      search: async () => [
        {
          canonicalKey: qqResult.tracks[0].canonicalKey,
          meta: { title: '晴天', artists: ['周杰伦'], durationMs: 269000 },
          primaryBinding: {
            providerId: 'kuwo',
            sourceTrackId: '228908',
            quality: '320k',
            playUrl: 'https://kw.example/228908.mp3',
          },
          bindings: [
            {
              providerId: 'kuwo',
              sourceTrackId: '228908',
              quality: '320k',
              playUrl: 'https://kw.example/228908.mp3',
            },
          ],
        },
      ],
    });

    const playback = await resolver.resolvePlayback(qqResult.tracks[0], { probe: false });
    expect(playback.ok).toBe(true);
    expect(playback.binding?.providerId).toBe('kuwo');
    expect(playback.track.bindings.some((b) => b.providerId === 'imported')).toBe(false);
    // Preserves imported high-res cover art.
    expect(playback.track.meta.coverUrl).toBe(
      'https://y.gtimg.cn/music/photo_new/T002R500x500M000000MkMni19ClKG.jpg',
    );
  });

  it('imports >200-track playlists without truncating at 200 and extracts playlist name from share text', async () => {
    const bigList = Array.from({ length: 245 }, (_, i) => ({
      name: `歌曲 ${i + 1}`,
      artist: `歌手 ${i % 10}`,
      url: `https://api.injahow.cn/meting/?server=netease&type=url&id=${100000 + i}`,
      pic: `https://p2.music.126.net/cover/${i}.jpg`,
    }));
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('music.163.com/api/playlist/detail')) {
        return jsonResponse({ code: 20001 });
      }
      if (url.includes('api.injahow.cn/meting/')) {
        return jsonResponse(bigList);
      }
      return jsonResponse({}, 404);
    }) as unknown as typeof fetch;

    const result = await importExternalPlaylist(
      '分享歌单: sat_46喜欢的音乐 sat_46 https://music.163.com/m/playlist?id=963456234&creatorId=622228962',
      { fetchImpl: mockFetch },
    );
    expect(result.name).toBe('sat_46喜欢的音乐');
    expect(result.tracks).toHaveLength(245);

    useLibraryStore.getState().reset();
    const pl = useLibraryStore.getState().importPlaylist(result.name, result.tracks);
    expect(pl.tracks).toHaveLength(245);

    // Batch favorite all tracks from playlist without duplicating already-favorited songs.
    useLibraryStore.getState().addFavorite(pl.tracks[0]);
    const added = useLibraryStore.getState().addFavorites(pl.tracks);
    expect(added).toBe(244);
    expect(useLibraryStore.getState().favorites).toHaveLength(245);
  });

  it('DiscoverCatalog loads real recommended playlists and Kuwo chart tracks', async () => {
    clearDiscoverCache();
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('getRcmPlayList')) {
        return jsonResponse({
          code: 200,
          data: {
            data: [
              {
                id: '3676640706',
                name: '开口即惊艳！好评如潮的神仙歌曲',
                total: '261',
                listencnt: '128000',
                img: 'http://img1.kuwo.cn/star/userpl2015/cover.jpg',
              },
            ],
          },
        });
      }
      if (url.includes('kbangserver.kuwo.cn')) {
        return jsonResponse({
          name: '酷我热歌榜',
          pic: 'http://img1.kuwo.cn/bang.jpg',
          musiclist: [
            {
              id: '228908',
              name: '晴天',
              artist: '周杰伦',
              album: '叶惠美',
              duration: '269',
              web_albumpic_short: '120/s3s94/93/211513640.jpg',
            },
          ],
        });
      }
      return jsonResponse({}, 404);
    }) as unknown as typeof fetch;

    const feed = await fetchDiscoverFeed({ fetchImpl: mockFetch, forceRefresh: true });
    expect(feed.featuredPlaylists[0]?.title).toBe('开口即惊艳！好评如潮的神仙歌曲');
    expect(feed.featuredPlaylists[0]?.coverUrl).toBe('https://img1.kuwo.cn/star/userpl2015/cover.jpg');
    expect(feed.hotCharts.length).toBeGreaterThanOrEqual(4);

    const chart = feed.hotCharts.find((c) => c.source === 'kuwo-chart')!;
    const detail = await fetchDiscoverCollectionDetail(chart, {
      fetchImpl: mockFetch,
      forceRefresh: true,
    });
    expect(detail.tracks).toHaveLength(1);
    expect(detail.tracks[0].meta.title).toBe('晴天');
    expect(detail.tracks[0].primaryBinding.providerId).toBe('kuwo');
  });

  it('MetingMirrorAdapter resolves dual-mirror streams and AudioPlayerEngine rolls back UI state + notifies on unplayable track', async () => {
    const mirrorFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('gdstudio')) {
        return jsonResponse({ url: '', size: 0 });
      }
      if (url.includes('injahow')) {
        // 470 KB (30s VIP preview) must be rejected.
        return new Response('preview', {
          status: 206,
          headers: {
            'Content-Type': 'audio/mpeg',
            'Content-Range': 'bytes 0-1023/481280',
          },
        });
      }
      if (url.includes('qijieya')) {
        return new Response('audio', {
          status: 206,
          headers: {
            'Content-Type': 'audio/mpeg',
            'Content-Range': 'bytes 0-1023/10882000',
          },
        });
      }
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;

    const mirror = new MetingMirrorAdapter({ fetchImpl: mirrorFetch });
    const resolved = await mirror.resolvePlayUrl({
      providerId: 'meting_mirror',
      sourceTrackId: 'netease:4877778',
      subSource: 'netease',
      quality: '320k',
    });
    expect(resolved.playUrl).toContain('qijieya');

    // PlaybackValidator also rejects <1.05 MB preview streams by Content-Range total bytes.
    const validator = new PlaybackValidator({
      fetchImpl: (async () =>
        new Response('x', {
          status: 206,
          headers: {
            'Content-Type': 'audio/mpeg',
            'Content-Range': 'bytes 0-0/481280',
          },
        })) as unknown as typeof fetch,
    });
    const probeRes = await validator.probeBinding(
      {
        providerId: 'meting_mirror',
        sourceTrackId: 'netease:469410729',
        quality: '320k',
        playUrl: 'https://cdn.example/preview30s.mp3',
      },
      { expectedDurationMs: 276_000 },
    );
    expect(probeRes.valid).toBe(false);
    expect(probeRes.reason).toBe('preview_truncated');

    // Library playlist custom cover persists in store state.
    useLibraryStore.getState().reset();
    const customPl = useLibraryStore.getState().createPlaylist('日落精选');
    useLibraryStore.getState().setPlaylistCover(customPl.id, 'https://cover.example/sunset.jpg');
    expect(useLibraryStore.getState().playlists[0]?.coverUrl).toBe(
      'https://cover.example/sunset.jpg',
    );

    const backend: AudioPlaybackBackend = {
      async load() {},
      async play() {},
      async pause() {},
      async seekTo() {},
      async unload() {},
    };
    const onFailed = vi.fn();
    const onStarted = vi.fn();
    const engine = new AudioPlayerEngine({
      backend,
      fallbackResolver: new FallbackResolver({
        health: new SourceHealthTracker(),
        validator: new PlaybackValidator({ now: () => 10_000 }),
        now: () => 10_000,
      }),
      now: () => 10_000,
      onPlaybackStarted: onStarted,
      onPlaybackFailed: onFailed,
    });

    const playableTrack = {
      canonicalKey: 'playable|a',
      meta: { title: '晴天', artists: ['周杰伦'], durationMs: 269000, coverUrl: 'https://cover/a.jpg' },
      primaryBinding: {
        providerId: 'kuwo',
        sourceTrackId: '228908',
        quality: '320k' as const,
        playUrl: 'https://cdn/a.mp3',
      },
      bindings: [
        {
          providerId: 'kuwo',
          sourceTrackId: '228908',
          quality: '320k' as const,
          playUrl: 'https://cdn/a.mp3',
        },
      ],
    };
    const unplayableTrack = {
      canonicalKey: 'missing|b',
      meta: { title: '找不到的歌', artists: ['某歌手'], durationMs: 200000, coverUrl: 'https://cover/missing.jpg' },
      primaryBinding: {
        providerId: 'imported',
        sourceTrackId: 'missing:1',
        quality: '320k' as const,
      },
      bindings: [
        {
          providerId: 'imported',
          sourceTrackId: 'missing:1',
          quality: '320k' as const,
        },
      ],
    };

    // When nothing is playing, clicking an unplayable track must not show its cover and must notify.
    await engine.playTrack(unplayableTrack);
    expect(engine.getState().currentTrack).toBeNull();
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(onStarted).toHaveBeenCalledTimes(0);

    // Play a valid track, then click an unplayable track -> must keep previous track & cover.
    await engine.playTrack(playableTrack);
    expect(engine.getState().currentTrack?.meta.coverUrl).toBe('https://cover/a.jpg');
    expect(onStarted).toHaveBeenCalledTimes(1);

    await engine.playTrack(unplayableTrack);
    expect(engine.getState().currentTrack?.meta.title).toBe('晴天');
    expect(engine.getState().currentTrack?.meta.coverUrl).toBe('https://cover/a.jpg');
    expect(onFailed).toHaveBeenCalledTimes(2);
  });

  it('notifies and skips unplayable tracks in sequential and shuffle modes without looping forever', async () => {
    const loadedUris: string[] = [];
    const backend: AudioPlaybackBackend = {
      async load(uri) {
        loadedUris.push(uri);
      },
      async play() {},
      async pause() {},
      async seekTo() {},
      async unload() {},
    };

    const makePlayable = (id: string, title: string) => ({
      canonicalKey: `ok|${id}`,
      meta: { title, artists: ['歌手'], durationMs: 200_000 },
      primaryBinding: {
        providerId: 'kuwo',
        sourceTrackId: id,
        quality: '320k' as const,
        playUrl: `https://cdn/${id}.mp3`,
      },
      bindings: [
        {
          providerId: 'kuwo',
          sourceTrackId: id,
          quality: '320k' as const,
          playUrl: `https://cdn/${id}.mp3`,
        },
      ],
    });
    const makeUnplayable = (id: string, title: string) => ({
      canonicalKey: `missing|${id}`,
      meta: { title, artists: ['歌手'], durationMs: 200_000 },
      primaryBinding: {
        providerId: 'imported',
        sourceTrackId: id,
        quality: '320k' as const,
      },
      bindings: [
        {
          providerId: 'imported',
          sourceTrackId: id,
          quality: '320k' as const,
        },
      ],
    });

    const a = makePlayable('a', '曲目A');
    const bad1 = makeUnplayable('b1', '无音源1');
    const bad2 = makeUnplayable('b2', '无音源2');
    const c = makePlayable('c', '曲目C');

    const onFailed = vi.fn();
    const engine = new AudioPlayerEngine({
      backend,
      fallbackResolver: new FallbackResolver({
        health: new SourceHealthTracker(),
        validator: new PlaybackValidator({ now: () => 10_000 }),
        now: () => 10_000,
      }),
      now: () => 10_000,
      random: () => 0,
      onPlaybackFailed: onFailed,
    });

    // Sequential: A -> bad1 -> bad2 -> C
    engine.setLoopMode('list');
    engine.setQueue([a, bad1, bad2, c], 0, false);
    await engine.playIndex(0);
    expect(engine.getState().currentTrack?.canonicalKey).toBe(a.canonicalKey);

    await engine.next();
    expect(engine.getState().currentTrack?.canonicalKey).toBe(c.canonicalKey);
    expect(engine.getState().isPlaying).toBe(true);
    expect(onFailed).toHaveBeenCalledTimes(2);
    expect(onFailed.mock.calls[0][0].canonicalKey).toBe(bad1.canonicalKey);
    expect(onFailed.mock.calls[0][2]).toEqual({ willSkipNext: true });
    expect(onFailed.mock.calls[1][0].canonicalKey).toBe(bad2.canonicalKey);
    expect(onFailed.mock.calls[1][2]).toEqual({ willSkipNext: true });

    // Previous from C skips bad2 and bad1 to reach A
    onFailed.mockClear();
    await engine.previous({ forcePreviousTrack: true });
    expect(engine.getState().currentTrack?.canonicalKey).toBe(a.canonicalKey);
    expect(onFailed).toHaveBeenCalledTimes(2);

    // Shuffle mode: picks an unplayable track first (random=0 -> index 1), notifies and skips to C
    onFailed.mockClear();
    engine.setLoopMode('shuffle');
    await engine.next();
    expect(engine.getState().currentTrack?.canonicalKey).toBe(c.canonicalKey);
    expect(onFailed).toHaveBeenCalled();
    expect(onFailed.mock.calls[0][2]).toEqual({ willSkipNext: true });

    // All unplayable queue: attempts each track once, notifies, and stops safely without infinite loop
    const allBadFailed = vi.fn();
    const allBadEngine = new AudioPlayerEngine({
      backend,
      fallbackResolver: new FallbackResolver({
        health: new SourceHealthTracker(),
        validator: new PlaybackValidator({ now: () => 10_000 }),
        now: () => 10_000,
      }),
      now: () => 10_000,
      onPlaybackFailed: allBadFailed,
    });
    allBadEngine.setQueue([bad1, bad2], 0, false);
    await allBadEngine.playIndex(0);
    expect(allBadEngine.getState().isPlaying).toBe(false);
    expect(allBadFailed).toHaveBeenCalledTimes(2);
    expect(allBadFailed.mock.calls[0][2]).toEqual({ willSkipNext: true });
    expect(allBadFailed.mock.calls[1][2]).toEqual({ willSkipNext: false });
    expect(loadedUris.length).toBeGreaterThanOrEqual(4);
  });

  it('does not let an unplayable track trip the provider circuit breaker and falsely skip the next playable track', async () => {
    const backend: AudioPlaybackBackend = {
      async load() {},
      async play() {},
      async pause() {},
      async seekTo() {},
      async unload() {},
    };
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const href = String(url);
      if (href.includes('/b.mp3')) {
        return new Response(null, { status: 404 });
      }
      return new Response(null, {
        status: 200,
        headers: {
          'content-type': 'audio/mpeg',
          'content-length': '4200000',
        },
      });
    });

    const makeTrack = (id: string, title: string) => ({
      canonicalKey: `kuwo|${id}`,
      meta: { title, artists: ['歌手'], durationMs: 210_000 },
      primaryBinding: {
        providerId: 'kuwo',
        sourceTrackId: id,
        quality: '320k' as const,
        playUrl: `https://cdn/${id}.mp3`,
      },
      bindings: [
        {
          providerId: 'kuwo',
          sourceTrackId: id,
          quality: '320k' as const,
          playUrl: `https://cdn/${id}.mp3`,
        },
      ],
    });

    const a = makeTrack('a', 'A');
    const b = makeTrack('b', 'B');
    const c = makeTrack('c', 'C');
    const d = makeTrack('d', 'D');

    const health = new SourceHealthTracker();
    const onFailed = vi.fn();
    const engine = new AudioPlayerEngine({
      backend,
      fallbackResolver: new FallbackResolver({
        health,
        validator: new PlaybackValidator({
          now: () => 10_000,
          fetchImpl: fetchMock as unknown as typeof fetch,
        }),
        now: () => 10_000,
      }),
      now: () => 10_000,
      onPlaybackFailed: onFailed,
    });

    engine.setLoopMode('list');
    engine.setQueue([a, b, c, d], 0, false);

    // Repeat A -> next (skips B -> plays C) -> back to A -> next (must still play C, never skip C to D)
    for (let round = 0; round < 5; round += 1) {
      await engine.playIndex(0);
      expect(engine.getState().currentTrack?.canonicalKey).toBe(a.canonicalKey);

      onFailed.mockClear();
      await engine.next();
      expect(engine.getState().currentTrack?.canonicalKey).toBe(c.canonicalKey);
      expect(onFailed).toHaveBeenCalledTimes(1);
      expect(onFailed.mock.calls[0][0].canonicalKey).toBe(b.canonicalKey);
    }

    // Even if the provider circuit is explicitly open, C's own playable binding must still succeed.
    health.recordFailure('kuwo');
    health.recordFailure('kuwo');
    health.recordFailure('kuwo');
    expect(health.isAvailable('kuwo')).toBe(false);

    await engine.playIndex(0);
    onFailed.mockClear();
    await engine.next();
    expect(engine.getState().currentTrack?.canonicalKey).toBe(c.canonicalKey);
    expect(onFailed).toHaveBeenCalledTimes(1);
    expect(onFailed.mock.calls[0][0].canonicalKey).toBe(b.canonicalKey);
  });
});
