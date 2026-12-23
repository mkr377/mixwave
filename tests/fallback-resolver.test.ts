import { describe, expect, it, vi } from 'vitest';
import type { SourceBinding, UnifiedTrack } from '../src/core/models';
import { SourceHealthTracker } from '../src/core/fallback/SourceHealthTracker';
import { PlaybackValidator } from '../src/core/fallback/PlaybackValidator';
import { TrackMatcher } from '../src/core/fallback/TrackMatcher';
import {
  FallbackResolver,
  type ResolvedPlayback,
} from '../src/core/fallback/FallbackResolver';
import { AudioPlayerEngine } from '../src/core/player/AudioPlayerEngine';
import type {
  AudioPlaybackBackend,
  BackendPlaybackStatus,
} from '../src/core/player/AudioPlaybackEngineTypes';

function makeTrack(overrides: Partial<UnifiedTrack> = {}): UnifiedTrack {
  const primary: SourceBinding = {
    providerId: 'netease',
    sourceTrackId: 'n1',
    quality: '320k',
    playUrl: 'https://cdn.example.com/n1.mp3',
  };
  return {
    canonicalKey: '晴天|周杰伦',
    meta: {
      title: '晴天',
      artists: ['周杰伦'],
      album: '叶惠美',
      durationMs: 269_000,
    },
    primaryBinding: primary,
    bindings: [primary],
    ...overrides,
  };
}

describe('SourceHealthTracker circuit breaker', () => {
  it('opens after 3 consecutive failures, allows half-open probe after cooldown and closes on success', () => {
    let now = 1_000;
    const tracker = new SourceHealthTracker({
      failureThreshold: 3,
      cooldownMs: 5 * 60 * 1000,
      now: () => now,
    });
    expect(tracker.isAvailable('netease')).toBe(true);
    tracker.recordFailure('netease', 100);
    tracker.recordFailure('netease', 200);
    expect(tracker.getCircuitState('netease')).toBe('closed');
    expect(tracker.getHealth('netease').consecutiveFailures).toBe(2);

    tracker.recordFailure('netease', 300);
    expect(tracker.getCircuitState('netease')).toBe('open');
    expect(tracker.isAvailable('netease')).toBe(false);
    expect(tracker.getHealth('netease').avgLatencyMs).toBe(200);

    // Still cooling down.
    now += 4 * 60 * 1000;
    expect(tracker.isAvailable('netease')).toBe(false);

    // Cooldown elapsed -> half-open probe allowed.
    now += 60 * 1000;
    expect(tracker.getCircuitState('netease')).toBe('half-open');
    expect(tracker.isAvailable('netease')).toBe(true);

    // Failed probe re-opens the circuit for another cooldown.
    tracker.recordFailure('netease', 50);
    expect(tracker.getCircuitState('netease')).toBe('open');
    expect(tracker.isAvailable('netease')).toBe(false);

    now += 5 * 60 * 1000;
    expect(tracker.isAvailable('netease')).toBe(true);
    tracker.recordSuccess('netease', 120);
    expect(tracker.getCircuitState('netease')).toBe('closed');
    expect(tracker.getHealth('netease').consecutiveFailures).toBe(0);
    expect(tracker.getHealth('netease').successCount).toBe(1);
  });

  it('ranks available providers by success rate then latency', () => {
    const tracker = new SourceHealthTracker();
    tracker.recordSuccess('a', 500);
    tracker.recordFailure('a', 500);
    tracker.recordSuccess('b', 300);
    tracker.recordSuccess('b', 300);
    tracker.recordFailure('c', 100);
    tracker.recordFailure('c', 100);
    tracker.recordFailure('c', 100);
    const ranked = tracker.rankProviders(['a', 'b', 'c']);
    expect(ranked[0]).toBe('b');
    expect(ranked[2]).toBe('c');
    expect(tracker.getSuccessRate('b')).toBe(1);
    expect(tracker.getSuccessRate('a')).toBe(0.5);
  });
});

describe('PlaybackValidator', () => {
  it('rejects missing URL, expired links and decoder errors', () => {
    const validator = new PlaybackValidator({ now: () => 10_000 });
    expect(
      validator.validateBinding({ providerId: 'p', sourceTrackId: '1', quality: '128k' }).reason,
    ).toBe('missing_url');
    expect(
      validator.validateBinding({
        providerId: 'p',
        sourceTrackId: '1',
        quality: '128k',
        playUrl: 'https://cdn/a.mp3',
        expiresAt: 9_999,
      }).reason,
    ).toBe('expired');
    expect(
      validator.validateBinding(
        { providerId: 'p', sourceTrackId: '1', quality: '128k', playUrl: 'https://cdn/a.mp3' },
        { playerError: new Error('decoder failed') },
      ).reason,
    ).toBe('decode_error');
  });

  it('classifies 403/404/410 and non-audio content types', () => {
    const validator = new PlaybackValidator();
    expect(validator.classifyHttpStatus(403)).toMatchObject({ valid: false, reason: 'http_403' });
    expect(validator.classifyHttpStatus(404)).toMatchObject({ valid: false, reason: 'http_404' });
    expect(validator.classifyHttpStatus(410)).toMatchObject({ valid: false, reason: 'http_410' });
    expect(validator.classifyHttpStatus(200)).toEqual({ valid: true });

    expect(validator.validateContentType('audio/mpeg')).toEqual({ valid: true });
    expect(validator.validateContentType('audio/mp4; codecs="mp4a"')).toEqual({ valid: true });
    expect(validator.validateContentType('text/html')).toMatchObject({
      valid: false,
      reason: 'non_audio_content_type',
    });
    expect(validator.validateContentType('application/json')).toMatchObject({
      valid: false,
      reason: 'non_audio_content_type',
    });

    const binding: SourceBinding = {
      providerId: 'p',
      sourceTrackId: '1',
      quality: '320k',
      playUrl: 'https://cdn/a.mp3',
    };
    expect(validator.validateBinding(binding, { httpStatus: 403 }).reason).toBe('http_403');
    expect(validator.validateBinding(binding, { httpStatus: 404 }).reason).toBe('http_404');
    expect(validator.validateBinding(binding, { contentType: 'text/html' }).reason).toBe(
      'non_audio_content_type',
    );
    expect(validator.validateBinding(binding, { contentType: 'audio/mpeg' }).valid).toBe(true);
  });

  it('detects preview truncation only for long tracks under 50% duration', () => {
    const validator = new PlaybackValidator();
    expect(validator.isPreviewTruncated(30_000, 240_000)).toBe(true);
    expect(validator.isPreviewTruncated(119_999, 240_000)).toBe(true);
    expect(validator.isPreviewTruncated(120_000, 240_000)).toBe(false);
    expect(validator.isPreviewTruncated(30_000, 90_000)).toBe(false);
    expect(validator.isPreviewTruncated(0, 240_000)).toBe(false);

    const binding: SourceBinding = {
      providerId: 'p',
      sourceTrackId: '1',
      quality: '320k',
      playUrl: 'https://cdn/a.mp3',
    };
    expect(
      validator.validateBinding(binding, {
        actualDurationMs: 30_000,
        expectedDurationMs: 240_000,
      }).reason,
    ).toBe('preview_truncated');
  });

  it('probes URLs with injected fetch (403, non-audio, HEAD->GET fallback)', async () => {
    const fetch403 = vi.fn(async () => new Response('', { status: 403 }));
    const validator403 = new PlaybackValidator({
      fetchImpl: fetch403 as unknown as typeof fetch,
    });
    const binding: SourceBinding = {
      providerId: 'p',
      sourceTrackId: '1',
      quality: '320k',
      playUrl: 'https://cdn/a.mp3',
    };
    const res403 = await validator403.probeBinding(binding);
    expect(res403).toMatchObject({ valid: false, reason: 'http_403' });
    expect(fetch403).toHaveBeenCalledTimes(1);

    const fetchHtml = vi.fn(
      async () =>
        new Response('', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        }),
    );
    const validatorHtml = new PlaybackValidator({
      fetchImpl: fetchHtml as unknown as typeof fetch,
    });
    expect(await validatorHtml.probeBinding(binding)).toMatchObject({
      valid: false,
      reason: 'non_audio_content_type',
    });

    const fetchFallback = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'HEAD') return new Response('', { status: 405 });
      return new Response('', {
        status: 206,
        headers: { 'Content-Type': 'audio/mpeg' },
      });
    });
    const validatorFallback = new PlaybackValidator({
      fetchImpl: fetchFallback as unknown as typeof fetch,
    });
    expect(await validatorFallback.probeBinding(binding)).toEqual({ valid: true });
    expect(fetchFallback).toHaveBeenCalledTimes(2);
    expect(fetchFallback.mock.calls[1][1]?.method).toBe('GET');
  });
});

describe('TrackMatcher', () => {
  const matcher = new TrackMatcher();
  const target = { title: '晴天', artists: ['周杰伦'], durationMs: 269_000 };

  it('scores identical tracks highly and rejects mismatched versions/artists', () => {
    const exact = matcher.score(target, target);
    expect(exact.total).toBeCloseTo(1, 5);
    expect(exact.versionMismatch).toBe(false);

    const instrumental = matcher.score(target, {
      title: '晴天 (伴奏)',
      artists: ['周杰伦'],
      durationMs: 269_000,
    });
    expect(instrumental.penalty).toBeGreaterThanOrEqual(0.5);
    expect(instrumental.total).toBeLessThan(0.68);
    expect(instrumental.mismatchedTags).toContain('instrumental');

    const dj = matcher.score(target, {
      title: '晴天 DJ版',
      artists: ['周杰伦'],
      durationMs: 269_000,
    });
    expect(dj.total).toBeLessThan(0.68);

    const cover = matcher.score(target, {
      title: '晴天 (翻唱)',
      artists: ['周杰伦'],
      durationMs: 269_000,
    });
    expect(cover.total).toBeLessThan(0.68);

    const live = matcher.score(target, {
      title: '晴天 (Live)',
      artists: ['周杰伦'],
      durationMs: 269_000,
    });
    expect(live.total).toBeLessThan(0.68);
  });

  it('weights title/artist/duration and tolerates small duration drift', () => {
    const near = matcher.score(target, {
      title: '晴天',
      artists: ['周杰伦'],
      durationMs: 270_500,
    });
    expect(near.total).toBeGreaterThan(0.95);
    expect(matcher.isAcceptable(target, {
      title: '晴天',
      artists: ['周杰伦'],
      durationMs: 270_500,
    })).toBe(true);

    const farDuration = matcher.score(target, {
      title: '晴天',
      artists: ['周杰伦'],
      durationMs: 320_000,
    });
    expect(farDuration.durationScore).toBe(0);
    expect(farDuration.total).toBeLessThan(near.total);

    const wrongArtist = matcher.score(target, {
      title: '晴天',
      artists: ['某翻唱歌手'],
      durationMs: 269_000,
    });
    expect(wrongArtist.artistScore).toBeLessThan(0.5);
    expect(wrongArtist.total).toBeLessThan(0.68);
  });

  it('findBest picks the highest-scoring acceptable candidate', () => {
    const candidates = [
      { meta: { title: '晴天 (Live)', artists: ['周杰伦'], durationMs: 269_000 } },
      { meta: { title: '晴天', artists: ['周杰伦'], durationMs: 268_000 } },
      { meta: { title: '晴天', artists: ['周杰伦'], durationMs: 300_000 } },
    ];
    const best = matcher.findBest(target, candidates);
    expect(best?.candidate.meta.durationMs).toBe(268_000);
    expect(matcher.findBest(target, [candidates[0]])).toBeNull();
  });
});

describe('FallbackResolver', () => {
  it('prefers local offline file before any network or health work', async () => {
    const health = new SourceHealthTracker();
    const search = vi.fn(async () => [] as UnifiedTrack[]);
    const validator = new PlaybackValidator({ now: () => 10_000 });
    const resolver = new FallbackResolver({
      health,
      validator,
      search,
      now: () => 10_000,
      getLocalUri: async () => 'file:///local/晴天.mp3',
    });
    const track = makeTrack({
      primaryBinding: {
        providerId: 'netease',
        sourceTrackId: 'n1',
        quality: '320k',
        playUrl: 'https://cdn/n1.mp3',
        expiresAt: 1,
      },
    });
    const result = await resolver.resolvePlayback(track);
    expect(result).toMatchObject({
      ok: true,
      origin: 'local',
      localUri: 'file:///local/晴天.mp3',
      switched: false,
    });
    expect(search).not.toHaveBeenCalled();
    expect(health.getHealth('netease').failureCount).toBe(0);
  });

  it('falls back to cached secondary binding, updates primary and notifies sync', async () => {
    const health = new SourceHealthTracker();
    const onTrackUpdated = vi.fn();
    const resolver = new FallbackResolver({
      health,
      validator: new PlaybackValidator({ now: () => 50_000 }),
      now: () => 50_000,
      onTrackUpdated,
      providerNames: { bilibili: 'B站音频' },
    });
    const expiredPrimary: SourceBinding = {
      providerId: 'netease',
      sourceTrackId: 'n1',
      quality: '320k',
      playUrl: 'https://cdn/n1.mp3',
      expiresAt: 40_000,
    };
    const secondary: SourceBinding = {
      providerId: 'bilibili',
      sourceTrackId: 'b1',
      quality: '128k',
      playUrl: 'https://cdn/b1.m4a',
    };
    const track = makeTrack({
      primaryBinding: expiredPrimary,
      bindings: [expiredPrimary, secondary],
    });
    const result = await resolver.resolvePlayback(track);
    expect(result.ok).toBe(true);
    expect(result.origin).toBe('cached-binding');
    expect(result.switched).toBe(true);
    expect(result.binding?.providerId).toBe('bilibili');
    expect(result.message).toBe('已自动切换至 B站音频');
    expect(result.track.primaryBinding.providerId).toBe('bilibili');
    expect(result.track.bindings[0].providerId).toBe('bilibili');
    expect(result.binding?.verifiedAt).toBe(50_000);
    expect(onTrackUpdated).toHaveBeenCalledTimes(1);
    expect(onTrackUpdated.mock.calls[0][0].primaryBinding.providerId).toBe('bilibili');
  });

  it('probes with fetch and rejects 403 primary before switching', async () => {
    const health = new SourceHealthTracker();
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes('n1')) return new Response('', { status: 403 });
      return new Response('', {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' },
      });
    });
    const validator = new PlaybackValidator({
      now: () => 1000,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const resolver = new FallbackResolver({
      health,
      validator,
      now: () => 1000,
      providerNames: { bilibili: 'B站音频' },
    });
    const primary: SourceBinding = {
      providerId: 'netease',
      sourceTrackId: 'n1',
      quality: '320k',
      playUrl: 'https://cdn/n1.mp3',
    };
    const secondary: SourceBinding = {
      providerId: 'bilibili',
      sourceTrackId: 'b1',
      quality: '128k',
      playUrl: 'https://cdn/b1.m4a',
    };
    const result = await resolver.resolvePlayback(
      makeTrack({ primaryBinding: primary, bindings: [primary, secondary] }),
    );
    expect(result.ok).toBe(true);
    expect(result.binding?.providerId).toBe('bilibili');
    expect(result.origin).toBe('cached-binding');
    expect(health.getHealth('netease').failureCount).toBe(1);
    expect(health.getHealth('bilibili').successCount).toBe(1);
  });

  it('cross-source re-search selects best match with similarity and writes back new primary', async () => {
    const health = new SourceHealthTracker();
    const onTrackUpdated = vi.fn();
    const failedPrimary: SourceBinding = {
      providerId: 'netease',
      sourceTrackId: 'n1',
      quality: '320k',
      playUrl: 'https://cdn/n1.mp3',
      expiresAt: 1,
    };
    const candidateTracks: UnifiedTrack[] = [
      {
        canonicalKey: '晴天|周杰伦|dj',
        meta: { title: '晴天 DJ版', artists: ['周杰伦'], durationMs: 269_000 },
        primaryBinding: {
          providerId: 'gomusic',
          sourceTrackId: 'dj1',
          quality: '128k',
          playUrl: 'https://cdn/dj.mp3',
        },
        bindings: [
          {
            providerId: 'gomusic',
            sourceTrackId: 'dj1',
            quality: '128k',
            playUrl: 'https://cdn/dj.mp3',
          },
        ],
      },
      {
        canonicalKey: '晴天|周杰伦',
        meta: {
          title: '晴天',
          artists: ['周杰伦'],
          album: '叶惠美',
          durationMs: 268_500,
          coverUrl: 'https://img/cover.jpg',
        },
        primaryBinding: {
          providerId: 'bilibili',
          sourceTrackId: 'b1',
          quality: '128k',
          playUrl: 'https://cdn/b1.m4a',
        },
        bindings: [
          {
            providerId: 'bilibili',
            sourceTrackId: 'b1',
            quality: '128k',
            playUrl: 'https://cdn/b1.m4a',
          },
          {
            providerId: 'gomusic',
            sourceTrackId: 'g1',
            quality: '320k',
            playUrl: 'https://cdn/g1.mp3',
          },
        ],
      },
    ];
    const search = vi.fn(async () => candidateTracks);
    const resolver = new FallbackResolver({
      health,
      validator: new PlaybackValidator({ now: () => 20_000 }),
      search,
      now: () => 20_000,
      onTrackUpdated,
      providerNames: { bilibili: 'B站音频' },
    });
    const track = makeTrack({
      primaryBinding: failedPrimary,
      bindings: [failedPrimary],
    });
    const result = await resolver.resolvePlayback(track);
    expect(search).toHaveBeenCalledWith('晴天 周杰伦');
    expect(result.ok).toBe(true);
    expect(result.origin).toBe('cross-source');
    expect(result.switched).toBe(true);
    expect(result.binding?.providerId).toBe('bilibili');
    expect(result.message).toBe('已自动切换至 B站音频');
    expect(result.track.canonicalKey).toBe('晴天|周杰伦');
    expect(result.track.primaryBinding.providerId).toBe('bilibili');
    expect(result.track.meta.coverUrl).toBe('https://img/cover.jpg');
    expect(result.track.bindings.map((b) => b.providerId)).toEqual([
      'bilibili',
      'gomusic',
      'netease',
    ]);
    expect(onTrackUpdated).toHaveBeenCalledTimes(1);
  });

  it('returns ok=false when no local, cached or search candidate works', async () => {
    const health = new SourceHealthTracker();
    const expired: SourceBinding = {
      providerId: 'netease',
      sourceTrackId: 'n1',
      quality: '320k',
      playUrl: 'https://cdn/n1.mp3',
      expiresAt: 1,
    };
    const resolver = new FallbackResolver({
      health,
      validator: new PlaybackValidator({ now: () => 10_000 }),
      search: async () => [],
      now: () => 10_000,
    });
    const result = await resolver.resolvePlayback(
      makeTrack({ primaryBinding: expired, bindings: [expired] }),
    );
    expect(result.ok).toBe(false);
    expect(result.origin).toBe('none');
    expect(result.failureReason).toBe('expired');
  });

  it('handlePlaybackFailure penalizes health, excludes failed binding and resolves next', async () => {
    const health = new SourceHealthTracker();
    const primary: SourceBinding = {
      providerId: 'netease',
      sourceTrackId: 'n1',
      quality: '320k',
      playUrl: 'https://cdn/n1.mp3',
    };
    const secondary: SourceBinding = {
      providerId: 'gomusic',
      sourceTrackId: 'g1',
      quality: '320k',
      playUrl: 'https://cdn/g1.mp3',
    };
    const resolver = new FallbackResolver({
      health,
      validator: new PlaybackValidator({ now: () => 5000 }),
      now: () => 5000,
      providerNames: { gomusic: 'Go Music API' },
    });
    const result = await resolver.handlePlaybackFailure(
      makeTrack({ primaryBinding: primary, bindings: [primary, secondary] }),
      primary,
      'decode_error',
    );
    expect(health.getHealth('netease').failureCount).toBe(1);
    expect(result.ok).toBe(true);
    expect(result.binding?.providerId).toBe('gomusic');
    expect(result.message).toBe('已自动切换至 Go Music API');
  });
});

describe('AudioPlayerEngine integration', () => {
  class FakeBackend implements AudioPlaybackBackend {
    loadedUris: string[] = [];
    playing = false;
    failOnUri = new Set<string>();
    statusListener?: (status: BackendPlaybackStatus) => void;

    async load(uri: string): Promise<void> {
      this.loadedUris.push(uri);
      if (this.failOnUri.has(uri)) throw new Error('decode failed');
    }
    async play(): Promise<void> {
      this.playing = true;
    }
    async pause(): Promise<void> {
      this.playing = false;
    }
    async seekTo(): Promise<void> {
      return undefined;
    }
    async unload(): Promise<void> {
      this.playing = false;
    }
    setStatusListener(listener: (status: BackendPlaybackStatus) => void): void {
      this.statusListener = listener;
    }
    emit(status: BackendPlaybackStatus): void {
      this.statusListener?.(status);
    }
  }

  it('plays local file first and silently switches on decode errors', async () => {
    const backend = new FakeBackend();
    const health = new SourceHealthTracker();
    const primary: SourceBinding = {
      providerId: 'netease',
      sourceTrackId: 'n1',
      quality: '320k',
      playUrl: 'https://cdn/n1.mp3',
    };
    const secondary: SourceBinding = {
      providerId: 'bilibili',
      sourceTrackId: 'b1',
      quality: '128k',
      playUrl: 'https://cdn/b1.m4a',
    };
    const track = makeTrack({ primaryBinding: primary, bindings: [primary, secondary] });

    const localEngine = new AudioPlayerEngine({
      backend,
      fallbackResolver: new FallbackResolver({
        health,
        validator: new PlaybackValidator({ now: () => 10_000 }),
        now: () => 10_000,
        getLocalUri: () => 'file:///local/track.mp3',
      }),
      now: () => 10_000,
    });
    await localEngine.playTrack(track);
    expect(backend.loadedUris).toEqual(['file:///local/track.mp3']);
    expect(localEngine.getState().currentOrigin).toBe('local');
    expect(localEngine.getState().isPlaying).toBe(true);

    // Online path: primary decodes badly -> fallback switches to cached secondary.
    backend.loadedUris = [];
    backend.failOnUri.add('https://cdn/n1.mp3');
    const onlineEngine = new AudioPlayerEngine({
      backend,
      fallbackResolver: new FallbackResolver({
        health,
        validator: new PlaybackValidator({ now: () => 10_000 }),
        now: () => 10_000,
        providerNames: { bilibili: 'B站音频' },
      }),
      now: () => 10_000,
    });
    await onlineEngine.playTrack(track);
    expect(backend.loadedUris).toEqual(['https://cdn/n1.mp3', 'https://cdn/b1.m4a']);
    const state = onlineEngine.getState();
    expect(state.currentTrack?.primaryBinding.providerId).toBe('bilibili');
    expect(state.sourceNotice?.message).toBe('已自动切换至 B站音频');
    expect(state.isPlaying).toBe(true);
    expect(health.getHealth('netease').failureCount).toBe(1);
  });

  it('manages queue navigation, repeat modes and shuffle deterministically', async () => {
    const backend = new FakeBackend();
    const tracks = ['A', 'B', 'C'].map((title) =>
      makeTrack({
        canonicalKey: `${title}|Artist`,
        meta: { title, artists: ['Artist'], durationMs: 20_000 },
        primaryBinding: {
          providerId: 'netease',
          sourceTrackId: title,
          quality: '128k',
          playUrl: `https://cdn/${title}.mp3`,
        },
        bindings: [
          {
            providerId: 'netease',
            sourceTrackId: title,
            quality: '128k',
            playUrl: `https://cdn/${title}.mp3`,
          },
        ],
      }),
    );
    const engine = new AudioPlayerEngine({
      backend,
      now: () => 10_000,
      random: () => 0.99,
    });
    engine.setQueue(tracks, 0, false);
    await engine.play();
    expect(engine.getState().currentTrack?.meta.title).toBe('A');
    await engine.next();
    expect(engine.getState().currentTrack?.meta.title).toBe('B');
    await engine.seek(12_000);
    await engine.previous();
    expect(engine.getState().currentTrack?.meta.title).toBe('B');
    expect(engine.getState().positionMs).toBe(0);
    await engine.seek(12_000);
    await engine.previous({ forcePreviousTrack: true });
    expect(engine.getState().currentTrack?.meta.title).toBe('A');

    engine.setRepeatMode('one');
    await engine.next({ auto: true });
    expect(engine.getState().currentTrack?.meta.title).toBe('A');
    expect(engine.getState().repeatMode).toBe('one');

    engine.setRepeatMode('off');
    await engine.playIndex(2);
    await engine.next({ auto: true });
    expect(engine.getState().isPlaying).toBe(false);
    expect(engine.getState().currentTrack?.meta.title).toBe('C');

    engine.setRepeatMode('all');
    engine.toggleShuffle();
    const plannedNextIndex = engine.getState().nextIndex;
    expect(typeof plannedNextIndex).toBe('number');
    expect(plannedNextIndex).not.toBe(engine.getState().currentIndex);
    await engine.next({ auto: true });
    expect(engine.getState().shuffle).toBe(true);
    expect(engine.getState().currentIndex).toBe(plannedNextIndex);
    expect(engine.getState().currentTrack?.meta.title).not.toBe('C');
    expect(engine.getState().nextIndex).not.toBe(engine.getState().currentIndex);
  });
});
