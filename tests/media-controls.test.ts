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

vi.mock('../src/services/playbackService', () => ({
  togglePlayPause: () => mockPlayback.togglePlayPause(),
  playNext: () => mockPlayback.playNext(),
  playPrevious: () => mockPlayback.playPrevious(),
  seekTo: (ms: number) => mockPlayback.seekTo(ms),
}));

vi.mock('../src/services/coverEnrichService', () => ({
  enrichMissingTrackCovers: vi.fn().mockResolvedValue(undefined),
}));

import { usePlayerStore } from '../src/store/playerStore';
import {
  normalizeMediaCoverUrl,
  startAndroidMediaSessionLifecycle,
} from '../src/services/androidMediaSessionService';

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
    mockUpdateNowPlaying.mockClear();
    mockClearNowPlaying.mockClear();
    mockPlayback.togglePlayPause.mockClear();
    mockPlayback.playNext.mockClear();
    mockPlayback.playPrevious.mockClear();
    mockPlayback.seekTo.mockClear();
    listeners.clear();
  });

  it('normalizes cover URLs for Android MediaSession and iOS Dynamic Island', () => {
    expect(
      normalizeMediaCoverUrl('http://img1.kwcdn.kuwo.cn/star/albumcover/500/a.jpg'),
    ).toBe('https://img1.kuwo.cn/star/albumcover/500/a.jpg');
    expect(normalizeMediaCoverUrl('//p1.music.126.net/abc.jpg')).toBe(
      'https://p1.music.126.net/abc.jpg',
    );
    expect(normalizeMediaCoverUrl('http://y.gtimg.cn/music/photo.jpg')).toBe(
      'https://y.gtimg.cn/music/photo.jpg',
    );
    expect(normalizeMediaCoverUrl('https://example.com/no_pic.png')).toBe('');
    expect(normalizeMediaCoverUrl('file:///data/cover.jpg')).toBe('file:///data/cover.jpg');
  });

  it('pushes track updates and handles Android MediaSession remote commands', () => {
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
