import {
  NativeEventEmitter,
  NativeModules,
  PermissionsAndroid,
  Platform,
} from 'react-native';
import { usePlayerStore } from '../store/playerStore';
import { enrichMissingTrackCovers } from './coverEnrichService';
import {
  playNext,
  playPrevious,
  seekTo,
  togglePlayPause,
} from './playbackService';

export interface AndroidNowPlayingPayload {
  trackKey: string;
  title: string;
  artist: string;
  album: string;
  coverUrl: string;
  isPlaying: boolean;
  positionMs: number;
  durationMs: number;
}

interface NativeAndroidMediaModule {
  updateNowPlaying: (payload: AndroidNowPlayingPayload) => void;
  clearNowPlaying: () => void;
  addListener?: (eventName: string) => void;
  removeListeners?: (count: number) => void;
}

interface AndroidMediaCommandEvent {
  command?: 'play' | 'pause' | 'togglePlayPause' | 'next' | 'previous' | 'seek';
  positionMs?: number;
}

const PROGRESS_THROTTLE_MS = 2000;
let notificationPermissionRequested = false;

export function normalizeMediaCoverUrl(raw?: string): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || /no_pic/i.test(trimmed)) return '';
  if (trimmed.startsWith('file://') || trimmed.startsWith('data:image')) {
    return trimmed;
  }
  const withProto = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
  if (!/^https?:\/\//i.test(withProto)) return '';
  const kuwoMatch = /^https?:\/\/([^/]+)\.kwcdn\.kuwo\.cn(\/.*)$/i.exec(withProto);
  if (kuwoMatch) {
    return `https://${kuwoMatch[1]}.kuwo.cn${kuwoMatch[2]}`;
  }
  return withProto.replace(/^http:\/\//i, 'https://');
}

function getNativeModule(): NativeAndroidMediaModule | null {
  if (Platform.OS !== 'android') return null;
  const mod = NativeModules.MixWaveMediaControl as NativeAndroidMediaModule | undefined;
  if (!mod || typeof mod.updateNowPlaying !== 'function') return null;
  return mod;
}

async function ensureAndroidNotificationPermissionOnce(): Promise<void> {
  if (notificationPermissionRequested || Platform.OS !== 'android') return;
  const apiLevel = typeof Platform.Version === 'number' ? Platform.Version : Number(Platform.Version);
  if (!Number.isFinite(apiLevel) || apiLevel < 33) return;
  notificationPermissionRequested = true;
  try {
    const permission = 'android.permission.POST_NOTIFICATIONS' as Parameters<
      typeof PermissionsAndroid.check
    >[0];
    const granted = await PermissionsAndroid.check(permission);
    if (!granted) {
      await PermissionsAndroid.request(permission);
    }
  } catch {
    // Ignore permission prompt failures; MediaSession still functions.
  }
}

/**
 * Starts Android MediaSession + MediaStyle foreground notification lifecycle
 * so playback appears in the Android system media center, lock screen, and
 * supports headset/Bluetooth controls. No-op on non-Android platforms.
 */
export function startAndroidMediaSessionLifecycle(): () => void {
  const nativeModule = getNativeModule();
  if (!nativeModule) {
    return () => {};
  }

  let lastTrackKey = '';
  let lastCoverUrl = '';
  let lastPlaying: boolean | null = null;
  let lastDurationMs = -1;
  let lastProgressPushAt = 0;

  const pushState = (force = false) => {
    const state = usePlayerStore.getState();
    const track = state.currentTrack;

    if (!track) {
      if (lastTrackKey) {
        lastTrackKey = '';
        lastCoverUrl = '';
        lastPlaying = null;
        lastDurationMs = -1;
        try {
          nativeModule.clearNowPlaying();
        } catch {
          // Ignore teardown errors.
        }
      }
      return;
    }

    const coverUrl = normalizeMediaCoverUrl(track.meta.coverUrl);
    if (!coverUrl) {
      void enrichMissingTrackCovers([track], 1);
    }

    const durationMs = Math.max(
      0,
      Math.round(state.durationMs > 0 ? state.durationMs : track.meta.durationMs),
    );
    const positionMs = Math.max(0, Math.round(state.positionMs));
    const now = Date.now();

    const metaChanged =
      force ||
      track.canonicalKey !== lastTrackKey ||
      coverUrl !== lastCoverUrl ||
      state.isPlaying !== lastPlaying ||
      Math.abs(durationMs - lastDurationMs) >= 1500;

    if (!metaChanged && now - lastProgressPushAt < PROGRESS_THROTTLE_MS) {
      return;
    }

    if (state.isPlaying) {
      void ensureAndroidNotificationPermissionOnce();
    }

    lastTrackKey = track.canonicalKey;
    lastCoverUrl = coverUrl;
    lastPlaying = state.isPlaying;
    lastDurationMs = durationMs;
    lastProgressPushAt = now;

    try {
      nativeModule.updateNowPlaying({
        trackKey: track.canonicalKey,
        title: track.meta.title || '未知歌曲',
        artist: track.meta.artists.join(' / ') || '未知歌手',
        album: track.meta.album ?? '',
        coverUrl,
        isPlaying: state.isPlaying,
        positionMs,
        durationMs,
      });
    } catch {
      // Ignore native bridge errors so playback is never disrupted.
    }
  };

  const unsubscribeStore = usePlayerStore.subscribe(() => {
    pushState(false);
  });

  const emitter = new NativeEventEmitter(nativeModule as never);
  const remoteSub = emitter.addListener(
    'onAndroidMediaCommand',
    (event: AndroidMediaCommandEvent) => {
      const cmd = event?.command;
      if (!cmd) return;
      const isCurrentlyPlaying = usePlayerStore.getState().isPlaying;
      switch (cmd) {
        case 'play':
          if (!isCurrentlyPlaying) togglePlayPause();
          break;
        case 'pause':
          if (isCurrentlyPlaying) togglePlayPause();
          break;
        case 'togglePlayPause':
          togglePlayPause();
          break;
        case 'next':
          playNext();
          break;
        case 'previous':
          playPrevious();
          break;
        case 'seek':
          if (typeof event.positionMs === 'number' && Number.isFinite(event.positionMs)) {
            seekTo(Math.max(0, Math.round(event.positionMs)));
            pushState(true);
          }
          break;
        default:
          break;
      }
    },
  );

  // Initial sync if a track is already loaded.
  pushState(true);

  return () => {
    unsubscribeStore();
    remoteSub.remove();
  };
}
