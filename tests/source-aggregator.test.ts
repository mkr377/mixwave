import { describe, expect, it, vi } from 'vitest';
import type { TrackMeta } from '../src/core/models';
import type {
  SourceAdapter,
  SourceSearchOptions,
  SourceSearchResult,
} from '../src/core/sources/adapter';
import { SourceAggregator } from '../src/core/sources/SourceAggregator';
import { SourceHealthTracker } from '../src/core/fallback/SourceHealthTracker';
import { MetingAdapter } from '../src/core/sources/MetingAdapter';
import { GoMusicApiAdapter } from '../src/core/sources/GoMusicApiAdapter';
import { NeteasePublicAdapter } from '../src/core/sources/NeteasePublicAdapter';
import { BilibiliAudioAdapter } from '../src/core/sources/BilibiliAudioAdapter';
import { CustomAggregatorAdapter } from '../src/core/sources/CustomAggregatorAdapter';
import {
  buildCanonicalKey,
  isSameFingerprint,
  normalizeTitle,
} from '../src/core/sources/fingerprint';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class FakeAdapter implements SourceAdapter {
  constructor(
    readonly id: string,
    readonly name: string,
    private readonly handler: (
      query: string,
      options?: SourceSearchOptions,
    ) => Promise<SourceSearchResult[]>,
    readonly priority = 50,
  ) {}

  search(query: string, options?: SourceSearchOptions): Promise<SourceSearchResult[]> {
    return this.handler(query, options);
  }
}

function makeMeta(partial: Partial<TrackMeta> & { title: string; artists: string[] }): TrackMeta {
  return {
    durationMs: 240_000,
    ...partial,
  };
}

function makeResult(
  providerId: string,
  meta: TrackMeta,
  sourceTrackId = `${providerId}-1`,
  extra: Partial<SourceSearchResult['binding']> = {},
): SourceSearchResult {
  return {
    meta,
    binding: {
      providerId,
      sourceTrackId,
      quality: '320k',
      playUrl: `https://cdn.example.com/${providerId}/${sourceTrackId}.mp3`,
      ...extra,
    },
  };
}

describe('fingerprint normalization', () => {
  it('normalizes width/case/noise annotations but preserves version tags', () => {
    expect(normalizeTitle(' 晴天 (Album Version) ')).toBe('晴天');
    expect(buildCanonicalKey({ title: '晴天', artists: ['周杰伦'] })).toBe(
      buildCanonicalKey({ title: '晴天（Remastered）', artists: ['周杰伦'] }),
    );
    expect(buildCanonicalKey({ title: '晴天 (Live)', artists: ['周杰伦'] })).not.toBe(
      buildCanonicalKey({ title: '晴天', artists: ['周杰伦'] }),
    );
    expect(buildCanonicalKey({ title: '晴天（伴奏）', artists: ['周杰伦'] })).toContain(
      'instrumental',
    );
    expect(buildCanonicalKey({ title: 'ＡＢＣ　Ｄｅｆ', artists: ['Artist'] })).toBe(
      buildCanonicalKey({ title: 'abc def', artists: ['artist'] }),
    );
  });

  it('checks duration tolerance within ±5 seconds', () => {
    const a = { title: '晴天', artists: ['周杰伦'], durationMs: 269_000 };
    const b = { title: '晴天', artists: ['周杰伦'], durationMs: 273_500 };
    const c = { title: '晴天', artists: ['周杰伦'], durationMs: 276_000 };
    expect(isSameFingerprint(a, b)).toBe(true);
    expect(isSameFingerprint(a, c)).toBe(false);
  });
});

describe('SourceAggregator concurrency', () => {
  it('queries all enabled sources concurrently before any resolves', async () => {
    const gate = deferred<void>();
    const started: string[] = [];
    const makeAdapter = (id: string, meta: TrackMeta) =>
      new FakeAdapter(id, id, async () => {
        started.push(id);
        await gate.promise;
        return [makeResult(id, meta)];
      });
    const aggregator = new SourceAggregator(
      [
        makeAdapter('alpha', makeMeta({ title: 'Alpha', artists: ['A'] })),
        makeAdapter('beta', makeMeta({ title: 'Beta', artists: ['B'] })),
      ],
      { timeoutMs: 500 },
    );
    const promise = aggregator.search('query');
    await Promise.resolve();
    expect(started.sort()).toEqual(['alpha', 'beta']);
    gate.resolve();
    const tracks = await promise;
    expect(tracks).toHaveLength(2);
  });

  it('isolates slow timeouts and failures from healthy sources', async () => {
    const health = new SourceHealthTracker();
    const fast = new FakeAdapter('fast', 'Fast', async () =>
      [makeResult('fast', makeMeta({ title: '晴天', artists: ['周杰伦'], durationMs: 269_000 }))],
    );
    const failing = new FakeAdapter('failing', 'Failing', async () => {
      throw new Error('boom');
    });
    const hanging = new FakeAdapter('hanging', 'Hanging', () => new Promise(() => undefined));
    const aggregator = new SourceAggregator([fast, failing, hanging], {
      timeoutMs: 40,
      healthTracker: health,
    });

    const startedAt = Date.now();
    const response = await aggregator.searchDetailed('晴天');
    const elapsed = Date.now() - startedAt;

    expect(response.tracks).toHaveLength(1);
    expect(response.tracks[0].canonicalKey).toBe(buildCanonicalKey({ title: '晴天', artists: ['周杰伦'] }));
    expect(response.failures).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ providerId: 'failing', timedOut: false }),
        expect.objectContaining({ providerId: 'hanging', timedOut: true }),
      ]),
    );
    expect(elapsed).toBeLessThan(1000);
    expect(health.getHealth('fast').successCount).toBe(1);
    expect(health.getHealth('failing').failureCount).toBe(1);
    expect(health.getHealth('hanging').failureCount).toBe(1);
    expect(health.getHealth('hanging').consecutiveFailures).toBe(1);
  });

  it('skips sources whose circuit breaker is open', async () => {
    const health = new SourceHealthTracker({ now: () => 1000 });
    health.recordFailure('blocked');
    health.recordFailure('blocked');
    health.recordFailure('blocked');
    expect(health.isAvailable('blocked')).toBe(false);

    const blockedSearch = vi.fn(async () => [] as SourceSearchResult[]);
    const openAdapter = new FakeAdapter('blocked', 'Blocked', blockedSearch);
    const okAdapter = new FakeAdapter('ok', 'OK', async () =>
      [makeResult('ok', makeMeta({ title: 'OK', artists: ['Singer'] }))],
    );
    const aggregator = new SourceAggregator([openAdapter, okAdapter], { healthTracker: health });
    const tracks = await aggregator.search('OK');
    expect(tracks).toHaveLength(1);
    expect(blockedSearch).not.toHaveBeenCalled();
  });
});

describe('SourceAggregator cross-source dedup', () => {
  it('merges same track across sources within duration tolerance and keeps version variants separate', async () => {
    const metaA = makeMeta({ title: '晴天', artists: ['周杰伦'], album: '叶惠美', durationMs: 269_000 });
    const metaB = makeMeta({ title: '晴天 (Album Version)', artists: ['周杰伦'], durationMs: 271_500, coverUrl: 'https://img/b.jpg' });
    const metaLive = makeMeta({ title: '晴天 (Live)', artists: ['周杰伦'], durationMs: 269_000 });
    const metaLong = makeMeta({ title: '晴天', artists: ['周杰伦'], durationMs: 300_000 });

    const adapterA = new FakeAdapter('netease', 'Netease', async () => [
      makeResult('netease', metaA, 'n1', { quality: '320k', playUrl: 'https://cdn/n1.mp3' }),
      makeResult('netease', metaA, 'n1', { quality: 'flac', playUrl: 'https://cdn/n1.flac' }),
    ], 55);
    const adapterB = new FakeAdapter('bilibili', 'Bilibili', async () => [
      makeResult('bilibili', metaB, 'b1', { quality: '128k', playUrl: 'https://cdn/b1.m4a' }),
      makeResult('bilibili', metaLive, 'b2'),
      makeResult('bilibili', metaLong, 'b3'),
    ], 30);
    const aggregator = new SourceAggregator([adapterB, adapterA]);

    const tracks = await aggregator.search('晴天');
    expect(tracks).toHaveLength(3);

    const merged = tracks.find((t) => t.meta.title === '晴天');
    expect(merged).toBeDefined();
    // Higher priority adapter becomes primary.
    expect(merged!.primaryBinding.providerId).toBe('netease');
    // Duplicate binding from the same source is de-duplicated, other source merged.
    expect(merged!.bindings).toHaveLength(2);
    expect(merged!.bindings.map((b) => b.providerId).sort()).toEqual(['bilibili', 'netease']);
    expect(merged!.bindings.find((b) => b.providerId === 'netease')!.quality).toBe('flac');
    expect(merged!.meta.album).toBe('叶惠美');
    expect(merged!.meta.coverUrl).toBe('https://img/b.jpg');

    expect(tracks.some((t) => t.meta.title.includes('Live'))).toBe(true);
    expect(tracks.some((t) => t.meta.durationMs === 300_000)).toBe(true);
  });

  it('supports restricting providers and empty queries', async () => {
    const called: string[] = [];
    const adapter = (id: string) =>
      new FakeAdapter(id, id, async () => {
        called.push(id);
        return [makeResult(id, makeMeta({ title: id, artists: ['Artist'] }))];
      });
    const aggregator = new SourceAggregator([adapter('a'), adapter('b')]);
    expect(await aggregator.search('   ')).toEqual([]);
    expect(called).toEqual([]);

    const tracks = await aggregator.search('test', { providers: ['b'] });
    expect(tracks).toHaveLength(1);
    expect(tracks[0].primaryBinding.providerId).toBe('b');
    expect(called).toEqual(['b']);
  });

  it('resolves play URLs through adapters and records health', async () => {
    const adapter = new FakeAdapter('p', 'P', async () => []);
    (adapter as SourceAdapter).resolvePlayUrl = vi.fn(async (binding) => ({
      ...binding,
      playUrl: 'https://fresh.example.com/audio.mp3',
    }));
    const health = new SourceHealthTracker();
    const aggregator = new SourceAggregator([adapter], { healthTracker: health });
    const resolved = await aggregator.resolvePlayUrl({
      providerId: 'p',
      sourceTrackId: '1',
      quality: '320k',
    });
    expect(resolved.playUrl).toBe('https://fresh.example.com/audio.mp3');
    expect(resolved.verifiedAt).toBeTypeOf('number');
    expect(health.getHealth('p').successCount).toBe(1);
    expect(aggregator.getProviderName('p')).toBe('P');
  });
});

describe('built-in source adapters (dependency-injected fetch)', () => {
  it('MetingAdapter queries sub-sources, parses results and resolves URLs/lyrics', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const type = url.searchParams.get('type');
      const server = url.searchParams.get('server');
      if (type === 'search') {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: `${server}-1`,
                title: '晴天',
                author: '周杰伦',
                album: '叶惠美',
                duration: 269000,
                pic: 'https://img/cover.jpg',
                url: server === 'netease' ? 'https://cdn/n.mp3' : '',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (type === 'url') {
        return new Response(JSON.stringify({ data: { url: 'https://cdn/resolved.mp3' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ lyric: '[00:00.00]故事的小黄花' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const adapter = new MetingAdapter({
      fetchImpl: fetchMock as unknown as typeof fetch,
      baseUrl: 'https://meting.example.com/api.php',
      subSources: ['netease', 'tencent'],
    });
    const results = await adapter.search('晴天', { limit: 5 });
    expect(results).toHaveLength(2);
    expect(results.map((r) => r.binding.subSource).sort()).toEqual(['netease', 'tencent']);
    expect(results[0].meta.durationMs).toBe(269000);
    expect(results[0].meta.artists).toEqual(['周杰伦']);
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes('server=netease') && u.includes('type=search'))).toBe(true);

    const resolved = await adapter.resolvePlayUrl({
      providerId: 'meting',
      sourceTrackId: 'tencent-1',
      subSource: 'tencent',
      quality: '320k',
    });
    expect(resolved.playUrl).toBe('https://cdn/resolved.mp3');
    expect(await adapter.getLyrics(results[0].binding)).toContain('故事的小黄花');
  });

  it('GoMusicApiAdapter parses list payload and resolves missing URLs', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/music/search')) {
        return new Response(
          JSON.stringify({
            data: {
              list: [
                {
                  id: 'g1',
                  name: '稻香',
                  artist: '周杰伦',
                  albumName: '魔杰座',
                  duration: 223000,
                  quality: '320k',
                  url: '',
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ data: { url: 'https://cdn/go.mp3' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const adapter = new GoMusicApiAdapter({
      fetchImpl: fetchMock as unknown as typeof fetch,
      baseUrl: 'https://go.example.com',
    });
    const results = await adapter.search('稻香');
    expect(results).toHaveLength(1);
    expect(results[0].meta.title).toBe('稻香');
    expect(results[0].binding.quality).toBe('320k');
    const resolved = await adapter.resolvePlayUrl(results[0].binding);
    expect(resolved.playUrl).toBe('https://cdn/go.mp3');
    expect(String(fetchMock.mock.calls[1][0])).toContain('id=g1');
  });

  it('NeteasePublicAdapter parses search results and builds outer play URL', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          result: {
            songs: [
              {
                id: 186016,
                name: '晴天',
                artists: [{ name: '周杰伦' }],
                album: { name: '叶惠美', picUrl: 'https://img/n.jpg' },
                duration: 269000,
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const adapter = new NeteasePublicAdapter({
      fetchImpl: fetchMock as unknown as typeof fetch,
      baseUrl: 'https://music.163.com',
    });
    const results = await adapter.search('晴天');
    expect(results).toHaveLength(1);
    expect(results[0].meta.artists).toEqual(['周杰伦']);
    expect(results[0].binding.playUrl).toContain('song/media/outer/url?id=186016.mp3');
  });

  it('BilibiliAudioAdapter parses video search and extracts dash audio URL', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/search/type')) {
        return new Response(
          JSON.stringify({
            data: {
              result: [
                {
                  bvid: 'BV1xx',
                  title: '<em class="keyword">晴天</em> 周杰伦',
                  author: '音乐UP',
                  duration: '4:29',
                  pic: '//i0.hdslb.com/pic.jpg',
                  cid: 9988,
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          data: {
            dash: {
              audio: [
                { baseUrl: 'https://cdn/low.m4s', bandwidth: 128000 },
                { baseUrl: 'https://cdn/high.m4s', bandwidth: 320000 },
              ],
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    const adapter = new BilibiliAudioAdapter({
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const results = await adapter.search('晴天');
    expect(results).toHaveLength(1);
    expect(results[0].meta.title).toBe('晴天 周杰伦');
    expect(results[0].meta.coverUrl).toBe('https://i0.hdslb.com/pic.jpg');
    expect(results[0].meta.durationMs).toBe(269000);
    expect(results[0].binding.subSource).toBe('cid:9988');
    const resolved = await adapter.resolvePlayUrl(results[0].binding);
    expect(resolved.playUrl).toBe('https://cdn/high.m4s');
  });

  it('CustomAggregatorAdapter sends auth header and has highest priority', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(
        JSON.stringify({
          results: [
            {
              id: 'c1',
              title: '夜曲',
              artists: ['周杰伦'],
              durationMs: 226000,
              quality: 'flac',
              url: 'https://cdn/c1.flac',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const adapter = new CustomAggregatorAdapter({
      fetchImpl: fetchMock as unknown as typeof fetch,
      baseUrl: 'https://my.backend.example.com',
      apiKey: 'secret-token',
    });
    const results = await adapter.search('夜曲');
    expect(results).toHaveLength(1);
    expect(results[0].binding.quality).toBe('flac');
    expect(results[0].binding.playUrl).toBe('https://cdn/c1.flac');
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer secret-token');
    expect(adapter.priority).toBe(100);
    expect(adapter.id).toBe('custom');
  });
});
