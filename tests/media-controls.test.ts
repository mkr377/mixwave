import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { UnifiedTrack } from '../src/core/models';

const mockUpdateNowPlaying = vi.fn();
const mockClearNowPlaying = vi.fn();
const listeners = new Map<string, (event: Record<string, unknown>) => void>();

const mockPlayback = {
  togglePlayPause: vi.fn(),
  playNext: vi.fn(),
  playPrevious: vi.fn(),
  seekTo: vi.fn(),
};

const mockFsDownload = vi.fn();
const mockFsGetInfo = vi.fn();
const mockFsReadAsString = vi.fn();
const mockFsDelete = vi.fn();

vi.mock('react-native', () => ({
  Platform: { OS: 'android', Version: 34 },
  NativeModules: {
    MixWaveMediaControl: {
      updateNowPlaying: (...args: unknown[]) => mockUpdateNowPlaying(...args),
      clearNowPlaying: (...args: unknown[]) => mockClearNowPlaying(...args),
    },
  },
  PermissionsAndroid: {
    check: vi.fn().mockResolvedValue(true),
    request: vi.fn().mockResolvedValue('granted'),
  },
  NativeEventEmitter: class {
    addListener(eventName: string, cb: (event: Record<string, unknown>) => void) {
      listeners.set(eventName, cb);
      return {
        remove: () => {
          listeners.delete(eventName);
        },
      };
    }
  },
}));

vi.mock('expo-file-system', () => ({
  cacheDirectory: 'file:///mock-cache/',
  EncodingType: { Base64: 'base64' },
  downloadAsync: (...args: unknown[]) => mockFsDownload(...args),
  getInfoAsync: (...args: unknown[]) => mockFsGetInfo(...args),
  readAsStringAsync: (...args: unknown[]) => mockFsReadAsString(...args),
  deleteAsync: (...args: unknown[]) => mockFsDelete(...args),
}));

vi.mock('../src/services/playbackService', () => ({
  togglePlayPause: () => mockPlayback.togglePlayPause(),
  playNext: () => mockPlayback.playNext(),
  playPrevious: () => mockPlayback.playPrevious(),
  seekTo: (ms: number) => mockPlayback.seekTo(ms),
}));

vi.mock('../src/services/coverEnrichService', () => ({
  enrichMissingTrackCovers: vi.fn().mockResolvedValue(undefined),
}));

import { useLibraryStore } from '../src/store/libraryStore';
import { usePlayerStore } from '../src/store/playerStore';
import {
  normalizeMediaCoverUrl,
  startAndroidMediaSessionLifecycle,
} from '../src/services/androidMediaSessionService';
import {
  clearResolvedMediaCoverCache,
  collectTrackCoverCandidates,
  detectImageMimeFromBase64,
  resolveVerifiedMediaCover,
} from '../src/services/mediaCoverResolver';
import {
  buildCoverCandidates,
  markCoverHostFailed,
  markCoverHostSuccess,
  resetCoverHostHealth,
} from '../src/utils/coverUrl';

function makeTrack(overrides: Partial<UnifiedTrack['meta']> = {}): UnifiedTrack {
  return {
    canonicalKey: 'qingtian::zhoujielun',
    meta: {
      title: '晴天',
      artists: ['周杰伦'],
      album: '叶惠美',
      durationMs: 269000,
      coverUrl: 'http://img1.kwcdn.kuwo.cn/star/albumcover/500/12/34/56.jpg',
      ...overrides,
    },
    primaryBinding: {
      providerId: 'kuwo',
      sourceTrackId: '12345',
      quality: '320k',
    },
    bindings: [
      {
        providerId: 'kuwo',
        sourceTrackId: '12345',
        quality: '320k',
      },
    ],
  };
}

describe('media controls & dynamic island cover support', () => {
  beforeEach(() => {
    usePlayerStore.getState().reset();
    useLibraryStore.setState({ favorites: [], playlists: [], recentTracks: [] });
    clearResolvedMediaCoverCache();
    resetCoverHostHealth();
    mockUpdateNowPlaying.mockClear();
    mockClearNowPlaying.mockClear();
    mockPlayback.togglePlayPause.mockClear();
    mockPlayback.playNext.mockClear();
    mockPlayback.playPrevious.mockClear();
    mockPlayback.seekTo.mockClear();
    mockFsDownload.mockReset();
    mockFsGetInfo.mockReset();
    mockFsReadAsString.mockReset();
    mockFsDelete.mockReset();
    listeners.clear();
  });

  it('normalizes cover URLs and rewrites rate-limited Meting mirrors first', () => {
    expect(
      normalizeMediaCoverUrl('http://img1.kwcdn.kuwo.cn/star/albumcover/500/a.jpg'),
    ).toBe('https://img1.kuwo.cn/star/albumcover/500/a.jpg');
    expect(
      normalizeMediaCoverUrl('https://api.injahow.cn/meting/?server=netease&type=pic&id=123'),
    ).toBe('https://api.qijieya.cn/meting/?server=netease&type=pic&id=123');
    expect(normalizeMediaCoverUrl('//p1.music.126.net/abc.jpg')).toBe(
      'https://p1.music.126.net/abc.jpg',
    );
    expect(normalizeMediaCoverUrl('https://example.com/no_pic.png')).toBe('');
    expect(normalizeMediaCoverUrl('file:///data/cover.jpg')).toBe('file:///data/cover.jpg');
  });

  it('demotes failed/timed-out cover hosts during cooldown and restores on success', () => {
    const metingUrl = 'https://api.injahow.cn/meting/?server=netease&type=pic&id=777';
    expect(buildCoverCandidates(metingUrl)[0]).toContain('api.qijieya.cn');

    markCoverHostFailed('https://api.qijieya.cn/meting/?server=netease&type=pic&id=1');
    const afterFail = buildCoverCandidates(metingUrl);
    expect(afterFail[0]).toContain('api.injahow.cn');
    expect(afterFail[afterFail.length - 1]).toContain('api.qijieya.cn');

    markCoverHostSuccess('https://api.qijieya.cn/meting/?server=netease&type=pic&id=2');
    expect(buildCoverCandidates(metingUrl)[0]).toContain('api.qijieya.cn');
  });

  it('validates image magic bytes and falls back past rate-limit JSON responses', async () => {
    expect(detectImageMimeFromBase64('/9j/4AAQSkZJRgABAQAAAQABAAD')).toBe('image/jpeg');
    expect(detectImageMimeFromBase64('iVBORw0KGgoAAAANSUhEUgAAAAE')).toBe('image/png');
    expect(detectImageMimeFromBase64('UklGRh4AAABXRUJQVlA4TBEAAAA')).toBe('image/webp');
    // Base64 of {"message":"rate limit"} must be rejected
    expect(detectImageMimeFromBase64('eyJtZXNzYWdlIjoicmF0ZSBsaW1pdCJ9')).toBeNull();

    const track = makeTrack({
      coverUrl: 'https://api.injahow.cn/meting/?server=netease&type=pic&id=999',
    });

    mockFsDownload
      .mockResolvedValueOnce({ status: 200, uri: 'file:///mock-cache/c1.img' })
      .mockResolvedValueOnce({ status: 200, uri: 'file:///mock-cache/c2.img' });
    mockFsGetInfo.mockResolvedValue({ exists: true, size: 4096 });
    mockFsReadAsString
      // First candidate returns JSON error text
      .mockResolvedValueOnce('eyJtZXNzYWdlIjoi6K+35rGC5qyh5pWw5bey6L6+5LiK6ZmQIn0=')
      // Second candidate returns real JPEG with newlines that must be stripped
      .mockResolvedValueOnce('/9j/4AAQSkZJRgAB\nAQAAAQABAAD==');

    const resolved = await resolveVerifiedMediaCover(track, { wantInlineDataUri: true });
    expect(resolved).not.toBeNull();
    expect(resolved?.dataUri).toBe('data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD==');
    expect(mockFsDownload).toHaveBeenCalledTimes(2);
    expect(mockFsDelete).toHaveBeenCalledWith('file:///mock-cache/c1.img', { idempotent: true });
  });

  it('recovers missing track cover from libraryStore favorites', () => {
    const bareTrack = makeTrack({ coverUrl: undefined });
    const favTrack = makeTrack({
      coverUrl: 'https://api.injahow.cn/meting/?server=netease&type=pic&id=888',
    });
    useLibraryStore.setState({ favorites: [favTrack] });

    const candidates = collectTrackCoverCandidates(bareTrack);
    expect(candidates[0]).toBe('https://api.qijieya.cn/meting/?server=netease&type=pic&id=888');
  });

  it('pushes track updates and handles Android MediaSession remote commands', () => {
    mockFsDownload.mockRejectedValue(new Error('offline'));
    const stop = startAndroidMediaSessionLifecycle();
    const track = makeTrack();

    usePlayerStore.getState().setQueue([track], 0);
    usePlayerStore.getState().setPlaying(true);

    expect(mockUpdateNowPlaying).toHaveBeenCalled();
    const lastPayload = mockUpdateNowPlaying.mock.calls.at(-1)?.[0];
    expect(lastPayload).toMatchObject({
      trackKey: track.canonicalKey,
      title: '晴天',
      artist: '周杰伦',
      album: '叶惠美',
      coverUrl: 'https://img1.kuwo.cn/star/albumcover/500/12/34/56.jpg',
      isPlaying: true,
      durationMs: 269000,
    });

    const emit = listeners.get('onAndroidMediaCommand');
    expect(emit).toBeDefined();

    emit?.({ command: 'pause' });
    expect(mockPlayback.togglePlayPause).toHaveBeenCalledTimes(1);

    emit?.({ command: 'next' });
    expect(mockPlayback.playNext).toHaveBeenCalledTimes(1);

    emit?.({ command: 'previous' });
    expect(mockPlayback.playPrevious).toHaveBeenCalledTimes(1);

    emit?.({ command: 'seek', positionMs: 42000 });
    expect(mockPlayback.seekTo).toHaveBeenCalledWith(42000);

    usePlayerStore.getState().reset();
    expect(mockClearNowPlaying).toHaveBeenCalledTimes(1);

    stop();
  });

  it('keeps iOS Dynamic Island inline cover fallback and Android media service wired', () => {
    const root = path.resolve(__dirname, '..');
    const attrs = fs.readFileSync(
      path.join(root, 'plugins/ios-live-activity/shared/MixWaveActivityAttributes.swift'),
      'utf8',
    );
    const mod = fs.readFileSync(
      path.join(root, 'plugins/ios-live-activity/native/MixWaveLiveActivityModule.swift'),
      'utf8',
    );
    const widget = fs.readFileSync(
      path.join(root, 'plugins/ios-live-activity/widget/MixWaveLiveActivityWidget.swift'),
      'utf8',
    );

    expect(attrs).toContain('public var coverThumbData: Data?');
    expect(mod).toContain('makeInlineLiveCoverData');
    expect(mod).toContain('coverThumbData: cachedCoverThumbData');
    expect(widget).toContain('UIImage(data: data)');
    expect(widget).toContain('thumbData: context.state.coverThumbData');

    const manifestPath = path.join(root, 'android/app/src/main/AndroidManifest.xml');
    if (fs.existsSync(manifestPath)) {
      const manifest = fs.readFileSync(manifestPath, 'utf8');
      expect(manifest).toContain('android:name=".MixWaveMediaService"');
      expect(manifest).toContain('android:foregroundServiceType="mediaPlayback"');
    }
  });
});
