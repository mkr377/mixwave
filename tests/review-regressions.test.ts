import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SourceBinding, UnifiedTrack } from '../src/core/models';
import type {
  AudioPlaybackBackend,
  BackendPlaybackStatus,
} from '../src/core/player/AudioPlaybackEngineTypes';
import { FallbackResolver } from '../src/core/fallback/FallbackResolver';
import { PlaybackValidator } from '../src/core/fallback/PlaybackValidator';
import { SourceHealthTracker } from '../src/core/fallback/SourceHealthTracker';
import {
  createAdaptersFromConfigs,
  createAggregator,
  defaultProviderConfigs,
  type ProviderConfig,
} from '../src/core/sources/factory';
import { MetingAdapter } from '../src/core/sources/MetingAdapter';
import { BilibiliAudioAdapter } from '../src/core/sources/BilibiliAudioAdapter';
import { SourceAggregator } from '../src/core/sources/SourceAggregator';
import { computeTabBarMetrics, layout, spacing } from '../src/theme/tokens';

const { mockAsyncStore, asyncStorageMock } = vi.hoisted(() => {
  const store = new Map<string, string>();
  const storage = {
    getItem: vi.fn(async (key: string) => store.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      store.delete(key);
    }),
  };
  return { mockAsyncStore: store, asyncStorageMock: storage };
});

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: asyncStorageMock,
}));

vi.mock('../src/core/player/ExpoAvBackend', () => ({
  ExpoAvBackend: class MockExpoAvBackend {
    async load() {}
    async play() {}
    async pause() {}
    async seekTo() {}
    async unload() {}
  },
}));

vi.mock('../src/services/downloadService', () => ({
  getDownloadManager: () => ({
    getPlayableLocalUri: () => null,
  }),
}));

import {
  LIBRARY_STORAGE_KEY,
  useLibraryStore,
} from '../src/store/libraryStore';
import {
  SETTINGS_STORAGE_KEY,
  useSettingsStore,
} from '../src/store/settingsStore';
import { useSyncStore } from '../src/store/syncStore';
import { usePlayerStore } from '../src/store/playerStore';
import {
  createPlayerEngine,
  resetPlayerEngine,
} from '../src/services/playbackService';
import { getHealthTracker } from '../src/services/musicService';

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

function createFakeBackend(): AudioPlaybackBackend & {
  loadedUris: string[];
  triggerError: (err: Error) => void;
} {
  let errorListener: ((err: Error) => void) | undefined;
  let statusListener: ((status: BackendPlaybackStatus) => void) | undefined;
  const loadedUris: string[] = [];
  return {
    loadedUris,
    setStatusListener(listener) {
      statusListener = listener;
    },
    setErrorListener(listener) {
      errorListener = listener;
    },
    async load(uri) {
      loadedUris.push(uri);
    },
    async play() {
      statusListener?.({
        positionMs: 0,
        durationMs: 269_000,
        isPlaying: true,
        didJustFinish: false,
      });
    },
    async pause() {},
    async seekTo() {},
    async unload() {},
    triggerError(err: Error) {
      errorListener?.(err);
    },
  };
}

describe('Regression 1: provider priority propagation in factory', () => {
  it('passes config.priority to every source adapter and sorts aggregator accordingly', () => {
    const configs: ProviderConfig[] = [
      { id: 'audius', name: 'Audius 音乐', enabled: true, priority: 99 },
      { id: 'gomusic', name: 'Go Music API', enabled: true, priority: 88, baseUrl: 'https://go.example.com' },
      { id: 'kuwo', name: '酷我音乐', enabled: true, priority: 44 },
      { id: 'meting', name: 'GD 聚合音乐', enabled: true, priority: 22 },
      { id: 'fivesing', name: '5sing 音乐', enabled: true, priority: 55 },
      { id: 'custom', name: '自定义后端', enabled: true, priority: 77, baseUrl: 'https://custom.example.com' },
    ];

    const adapters = createAdaptersFromConfigs(configs);
    const byId = new Map(adapters.map((a) => [a.id, a]));
    expect(byId.get('audius')?.priority).toBe(99);
    expect(byId.get('gomusic')?.priority).toBe(88);
    expect(byId.get('custom')?.priority).toBe(77);
    expect(byId.get('fivesing')?.priority).toBe(55);
    expect(byId.get('kuwo')?.priority).toBe(44);
    expect(byId.get('meting')?.priority).toBe(22);

    const aggregator = createAggregator(configs);
    expect(aggregator.getAdapters().map((a) => a.id)).toEqual([
      'audius',
      'gomusic',
      'custom',
      'fivesing',
      'kuwo',
      'meting',
    ]);
  });

  it('respects priority order changed via settingsStore.moveProvider', () => {
    useSettingsStore.getState().resetProviders();
    // Default enabled order: kuwo (85), meting (75), fivesing (55), audius (40)
    useSettingsStore.getState().moveProvider('meting', 'up');
    const aggregator = createAggregator(useSettingsStore.getState().providers);
    const enabledIds = aggregator.getAdapters().map((a) => a.id);
    expect(enabledIds.indexOf('meting')).toBeLessThan(enabledIds.indexOf('kuwo'));
  });
});

describe('Regression 2: Zustand persist + AsyncStorage for libraryStore and settingsStore', () => {
  beforeEach(() => {
    mockAsyncStore.clear();
    asyncStorageMock.getItem.mockClear();
    asyncStorageMock.setItem.mockClear();
    useLibraryStore.getState().reset();
    useSettingsStore.setState({
      themeMode: 'system',
      qualityPreference: '320k',
      autoFallback: true,
      webdav: {
        server: '',
        remotePath: '/MixWave/library.json',
        username: '',
        password: '',
      },
      providers: defaultProviderConfigs(),
      deviceId: 'device_initial',
    });
  });

  it('persists and rehydrates libraryStore favorites and playlists via AsyncStorage', async () => {
    const track = makeTrack();
    useLibraryStore.getState().addFavorite(track);
    const playlist = useLibraryStore.getState().createPlaylist('通勤歌单');
    useLibraryStore.getState().addTrackToPlaylist(playlist.id, track);

    // Wait a microtask for async persist write.
    await Promise.resolve();
    expect(asyncStorageMock.setItem).toHaveBeenCalledWith(
      LIBRARY_STORAGE_KEY,
      expect.any(String),
    );
    const raw = mockAsyncStore.get(LIBRARY_STORAGE_KEY);
    expect(raw).toBeTruthy();
    const savedPayload = raw!;
    const parsed = JSON.parse(savedPayload);
    expect(parsed.state.favorites).toHaveLength(1);
    expect(parsed.state.playlists).toHaveLength(1);
    expect(parsed.state.addFavorite).toBeUndefined();

    // Simulate cold restart by clearing in-memory state, restoring persisted snapshot, and rehydrating.
    useLibraryStore.setState({
      favorites: [],
      favoriteAddedAt: {},
      favoriteUpdatedAt: {},
      favoriteTombstones: [],
      playlists: [],
      playlistTombstones: [],
      recentTracks: [],
      pendingSyncKeys: [],
    });
    mockAsyncStore.set(LIBRARY_STORAGE_KEY, savedPayload);
    expect(useLibraryStore.getState().favorites).toHaveLength(0);

    await useLibraryStore.persist.rehydrate();
    expect(useLibraryStore.getState().favorites.map((t) => t.canonicalKey)).toEqual([
      track.canonicalKey,
    ]);
    expect(useLibraryStore.getState().playlists[0]?.name).toBe('通勤歌单');
    expect(useLibraryStore.getState().playlists[0]?.tracks).toHaveLength(1);
  });

  it('persists and rehydrates settingsStore webdav, autoFallback, providers and deviceId', async () => {
    useSettingsStore.getState().setThemeMode('dark');
    useSettingsStore.getState().setAutoFallback(false);
    useSettingsStore.getState().setDeviceId('device_persisted_1');
    useSettingsStore.getState().updateWebDav({
      server: 'https://dav.example.com',
      username: 'alice',
      password: 'secret',
    });
    useSettingsStore.getState().moveProvider('fivesing', 'up');

    await Promise.resolve();
    expect(asyncStorageMock.setItem).toHaveBeenCalledWith(
      SETTINGS_STORAGE_KEY,
      expect.any(String),
    );
    const raw = mockAsyncStore.get(SETTINGS_STORAGE_KEY);
    expect(raw).toBeTruthy();

    // Reset in-memory state without touching persisted payload, then rehydrate.
    const savedPayload = raw!;
    useSettingsStore.setState({
      themeMode: 'light',
      autoFallback: true,
      deviceId: 'device_temp',
      webdav: {
        server: '',
        remotePath: '/MixWave/library.json',
        username: '',
        password: '',
      },
      providers: defaultProviderConfigs(),
    });
    mockAsyncStore.set(SETTINGS_STORAGE_KEY, savedPayload);

    await useSettingsStore.persist.rehydrate();
    const hydrated = useSettingsStore.getState();
    expect(hydrated.themeMode).toBe('dark');
    expect(hydrated.autoFallback).toBe(false);
    expect(hydrated.deviceId).toBe('device_persisted_1');
    expect(hydrated.webdav.server).toBe('https://dav.example.com');
    expect(hydrated.webdav.username).toBe('alice');
    expect(hydrated.webdav.password).toBe('secret');
  });
});

describe('Regression 3 & 5: autoFallback toggle, callback deduplication, and syncStore.markDirty', () => {
  beforeEach(() => {
    resetPlayerEngine();
    getHealthTracker().reset();
    useLibraryStore.getState().reset();
    useSyncStore.getState().reset();
    usePlayerStore.getState().reset();
    useSettingsStore.setState({
      autoFallback: true,
      providers: defaultProviderConfigs(),
    });
  });

  it('disables cached-binding and cross-source fallback when autoFallback is false, while still allowing local playback', async () => {
    const searchSpy = vi.fn(async () => [
      makeTrack({
        primaryBinding: {
          providerId: 'bilibili',
          sourceTrackId: 'b99',
          quality: '128k',
          playUrl: 'https://cdn.example.com/b99.mp3',
        },
      }),
    ]);
    let autoFallback = false;
    const resolver = new FallbackResolver({
      health: new SourceHealthTracker(),
      validator: new PlaybackValidator({ now: () => 50_000 }),
      search: searchSpy,
      now: () => 50_000,
      isAutoFallbackEnabled: () => autoFallback,
    });

    const expiredPrimary: SourceBinding = {
      providerId: 'netease',
      sourceTrackId: 'n1',
      quality: '320k',
      playUrl: 'https://cdn.example.com/expired.mp3',
      expiresAt: 10_000,
    };
    const healthyBackup: SourceBinding = {
      providerId: 'meting',
      sourceTrackId: 'm1',
      quality: '320k',
      playUrl: 'https://cdn.example.com/m1.mp3',
      expiresAt: 999_000,
    };
    const track = makeTrack({
      primaryBinding: expiredPrimary,
      bindings: [expiredPrimary, healthyBackup],
    });

    const blocked = await resolver.resolvePlayback(track, { probe: false });
    expect(blocked.ok).toBe(false);
    expect(blocked.switched).toBe(false);
    expect(searchSpy).not.toHaveBeenCalled();

    const blockedOnDecodeFailure = await resolver.handlePlaybackFailure(
      track,
      expiredPrimary,
      'decode_error',
      { probe: false },
    );
    expect(blockedOnDecodeFailure.ok).toBe(false);
    expect(blockedOnDecodeFailure.switched).toBe(false);
    expect(searchSpy).not.toHaveBeenCalled();

    // Turning autoFallback back on immediately enables backup switching.
    autoFallback = true;
    const recovered = await resolver.resolvePlayback(track, { probe: false });
    expect(recovered.ok).toBe(true);
    expect(recovered.switched).toBe(true);
    expect(recovered.binding?.providerId).toBe('meting');

    // Local offline playback still works even when autoFallback is off.
    autoFallback = false;
    const localResolver = new FallbackResolver({
      health: new SourceHealthTracker(),
      validator: new PlaybackValidator({ now: () => 50_000 }),
      now: () => 50_000,
      isAutoFallbackEnabled: () => false,
      getLocalUri: () => 'file:///offline/sunny.mp3',
    });
    const localResult = await localResolver.resolvePlayback(track, { probe: false });
    expect(localResult.ok).toBe(true);
    expect(localResult.origin).toBe('local');
  });

  it('wires settingsStore.autoFallback in playbackService, triggers updateTrackBindings once, and marks syncStore dirty on switch', async () => {
    const expiredPrimary: SourceBinding = {
      providerId: 'netease',
      sourceTrackId: 'n1',
      quality: '320k',
      playUrl: 'https://cdn.example.com/expired.mp3',
      expiresAt: 1_000,
    };
    const healthyBackup: SourceBinding = {
      providerId: 'meting',
      sourceTrackId: 'm1',
      quality: '320k',
      playUrl: 'https://cdn.example.com/m1.mp3',
      expiresAt: Date.now() + 600_000,
    };
    const track = makeTrack({
      primaryBinding: expiredPrimary,
      bindings: [expiredPrimary, healthyBackup],
    });
    useLibraryStore.getState().addFavorite(track);
    useSyncStore.getState().clearDirty();

    const backend = createFakeBackend();
    const validator = new PlaybackValidator(); // no fetch -> synchronous URL/expiry check
    const engine = createPlayerEngine({
      backend,
      validator,
      getLocalUri: () => null,
    });

    const updateSpy = vi.spyOn(useLibraryStore.getState(), 'updateTrackBindings');
    const dirtySpy = vi.spyOn(useSyncStore.getState(), 'markDirty');

    // 1. With autoFallback disabled, expired primary fails without switching or marking dirty.
    useSettingsStore.getState().setAutoFallback(false);
    await engine.playTrack(track);
    expect(engine.getState().isPlaying).toBe(false);
    expect(engine.getState().error).toBeTruthy();
    expect(updateSpy).toHaveBeenCalledTimes(0);
    expect(dirtySpy).toHaveBeenCalledTimes(0);
    expect(useSyncStore.getState().dirty).toBe(false);

    // 2. Enable autoFallback -> switches to meting, fires updateTrackBindings once,
    // marks the switched track dirty once, and records recent history for sync.
    useSettingsStore.getState().setAutoFallback(true);
    await engine.playTrack(track);
    expect(engine.getState().isPlaying).toBe(true);
    expect(backend.loadedUris).toEqual(['https://cdn.example.com/m1.mp3']);
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(dirtySpy).toHaveBeenCalledWith(track.canonicalKey);
    expect(dirtySpy).toHaveBeenCalledWith(`recent:${track.canonicalKey}`);
    expect(
      dirtySpy.mock.calls.filter(([key]) => key === track.canonicalKey),
    ).toHaveLength(1);
    expect(useSyncStore.getState().dirty).toBe(true);
    expect(
      useLibraryStore.getState().favorites[0]?.primaryBinding.providerId,
    ).toBe('meting');

    // 3. Playing the already-switched healthy primary again should NOT re-trigger
    // track-binding switch or re-mark the track binding key dirty.
    const switchedTrack = useLibraryStore.getState().favorites[0]!;
    await engine.playTrack(switchedTrack);
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(
      dirtySpy.mock.calls.filter(([key]) => key === track.canonicalKey),
    ).toHaveLength(1);
  });
});

describe('Regression 4: dynamic bottom SafeArea metrics for TabBar and MiniPlayer', () => {
  it('scales TabBar height, bottom padding, and MiniPlayer offset with bottom insets', () => {
    const zero = computeTabBarMetrics(0);
    expect(zero.tabBarHeight).toBe(layout.tabBarHeight);
    expect(zero.tabBarPaddingBottom).toBe(spacing.sm);
    expect(zero.miniPlayerBottom).toBe(layout.tabBarHeight + spacing.sm);

    const androidGesture = computeTabBarMetrics(24);
    expect(androidGesture.tabBarHeight).toBe(layout.tabBarHeight + 24);
    expect(androidGesture.tabBarPaddingBottom).toBe(24);
    expect(androidGesture.miniPlayerBottom).toBe(androidGesture.tabBarHeight + spacing.sm);

    const iosHomeIndicator = computeTabBarMetrics(34);
    expect(iosHomeIndicator.tabBarHeight).toBe(layout.tabBarHeight + 34);
    expect(iosHomeIndicator.tabBarPaddingBottom).toBe(34);
    expect(iosHomeIndicator.miniPlayerBottom).toBeGreaterThan(iosHomeIndicator.tabBarHeight);

    // Guards invalid negative/NaN values.
    expect(computeTabBarMetrics(-10)).toEqual(zero);
    expect(computeTabBarMetrics(Number.NaN)).toEqual(zero);
  });

  it('uses useSafeAreaInsets in app/(tabs)/_layout.tsx instead of hardcoded bottom: 84', () => {
    const layoutSource = fs.readFileSync(
      path.resolve(__dirname, '../app/(tabs)/_layout.tsx'),
      'utf8',
    );
    expect(layoutSource).toContain('useSafeAreaInsets');
    expect(layoutSource).toContain('computeTabBarMetrics');
    expect(layoutSource).not.toMatch(/bottom:\s*84\b/);
  });
});

describe('Regression 6: live-source playback fixes (GD Studio, Bilibili cid/headers, all-open recovery)', () => {
  it('supports GD Studio array search & url resolution in MetingAdapter', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.searchParams.get('types') === 'search') {
        return new Response(
          JSON.stringify([
            {
              id: 'song-1',
              url_id: 'url-1',
              name: '晴天',
              artist: ['周杰伦'],
              album: '叶惠美',
              source: url.searchParams.get('source'),
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ url: 'https://cdn.example.com/qingtian.mp3', br: 320 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    const adapter = new MetingAdapter({
      fetchImpl: fetchMock as unknown as typeof fetch,
      subSources: ['joox'],
    });
    const results = await adapter.search('周杰伦 晴天', { limit: 3 });
    expect(results).toHaveLength(1);
    expect(results[0].binding.subSource).toBe('joox');
    expect(results[0].binding.sourceTrackId).toBe('url-1');
    const resolved = await adapter.resolvePlayUrl(results[0].binding);
    expect(resolved.playUrl).toBe('https://cdn.example.com/qingtian.mp3');
    expect(resolved.playHeaders?.['User-Agent']).toBeTruthy();
  });

  it('resolves missing Bilibili cid via pagelist, attaches playHeaders, and passes video/mp4 probe', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/x/player/pagelist')) {
        return new Response(JSON.stringify({ data: [{ cid: 556677 }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/x/player/playurl')) {
        expect(url).toContain('cid=556677');
        return new Response(
          JSON.stringify({
            data: { dash: { audio: [{ baseUrl: 'https://bili-cdn.test/a.m4s', bandwidth: 192000 }] } },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      // Simulate CDN rejecting HEAD with 403 but allowing GET Range with Referer
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (init?.method === 'HEAD') {
        return new Response('', { status: 403 });
      }
      expect(headers.Referer).toBe('https://www.bilibili.com/');
      expect(headers.Range).toBe('bytes=0-0');
      return new Response('ok', {
        status: 206,
        headers: { 'Content-Type': 'video/mp4' },
      });
    });

    const adapter = new BilibiliAudioAdapter({
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const resolved = await adapter.resolvePlayUrl({
      providerId: 'bilibili',
      sourceTrackId: 'BV1test',
      quality: '128k',
    });
    expect(resolved.subSource).toBe('cid:556677');
    expect(resolved.playUrl).toBe('https://bili-cdn.test/a.m4s');
    expect(resolved.playHeaders?.Referer).toBe('https://www.bilibili.com/');

    const validator = new PlaybackValidator({
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const check = await validator.probeBinding(resolved);
    expect(check.valid).toBe(true);
  });

  it('recovers search when every enabled provider circuit breaker is open', async () => {
    const health = new SourceHealthTracker({ now: () => 1_000 });
    health.recordFailure('only-source');
    health.recordFailure('only-source');
    health.recordFailure('only-source');
    expect(health.isAvailable('only-source')).toBe(false);

    const aggregator = new SourceAggregator(
      [
        {
          id: 'only-source',
          name: 'Only Source',
          search: async () => [
            {
              meta: { title: '晴天', artists: ['周杰伦'], durationMs: 269_000 },
              binding: {
                providerId: 'only-source',
                sourceTrackId: '1',
                quality: '320k',
                playUrl: 'https://cdn.test/1.mp3',
              },
            },
          ],
        },
      ],
      { healthTracker: health },
    );

    const tracks = await aggregator.search('晴天');
    expect(tracks).toHaveLength(1);
    expect(health.isAvailable('only-source')).toBe(true);
  });
});
