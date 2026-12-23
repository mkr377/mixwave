import {
  NativeEventEmitter,
  NativeModules,
  PermissionsAndroid,
  Platform,
} from 'react-native';
import { installAndroidBackgroundFetch } from '../platform/androidBackgroundFetch';
import { useLibraryStore } from '../store/libraryStore';
import { usePlayerStore } from '../store/playerStore';
import { buildCoverCandidates } from '../utils/coverUrl';
import { enrichMissingTrackCovers } from './coverEnrichService';
import {
  collectTrackCoverCandidates,
  resolveVerifiedMediaCover,
} from './mediaCoverResolver';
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
  isLoading?: boolean;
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

const PROGRESS_THROTTLE_MS = 15000;
const POSITION_JUMP_SYNC_MS = 2500;
let notificationPermissionRequested = false;

export function normalizeMediaCoverUrl(raw?: string): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || /no_pic/i.test(trimmed)) return '';
  const candidates = buildCoverCandidates(trimmed);
  return candidates[0] ?? '';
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
  installAndroidBackgroundFetch();
  const nativeModule = getNativeModule();
  if (!nativeModule) {
    return () => {};
  }

  let lastTrackKey = '';
  let lastCoverUrl = '';
  let lastPlaying: boolean | null = null;
  let lastLoading: boolean | null = null;
  let lastDurationMs = -1;
  let lastPositionMs = -1;
  let lastProgressPushAt = 0;

  let activeResolveSignature = '';
  const verifiedCoverByTrack = new Map<string, string>();

  const pushState = (force = false) => {
    const state = usePlayerStore.getState();
    const track = state.currentTrack;

    if (!track) {
      if (lastTrackKey) {
        lastTrackKey = '';
        lastCoverUrl = '';
        lastPlaying = null;
        lastLoading = null;
        lastDurationMs = -1;
        lastPositionMs = -1;
        lastProgressPushAt = 0;
        activeResolveSignature = '';
        try {
          nativeModule.clearNowPlaying();
        } catch {
          // Ignore teardown errors.
        }
      }
      return;
    }

    const candidates = collectTrackCoverCandidates(track);
    if (candidates.length === 0) {
      void enrichMissingTrackCovers([track], 1);
    }

    const verifiedCover = verifiedCoverByTrack.get(track.canonicalKey);
    const coverUrl = verifiedCover ?? candidates[0] ?? '';

    const resolveSignature = `${track.canonicalKey}::${candidates[0] ?? ''}`;
    if (candidates.length > 0 && !verifiedCover && activeResolveSignature !== resolveSignature) {
      activeResolveSignature = resolveSignature;
      const targetKey = track.canonicalKey;
      void resolveVerifiedMediaCover(track, { wantInlineDataUri: false }).then((resolved) => {
        const best = resolved?.localUri ?? resolved?.url;
        if (!best) return;
        verifiedCoverByTrack.set(targetKey, best);
        if (usePlayerStore.getState().currentTrack?.canonicalKey === targetKey) {
          pushState(true);
        }
      });
    }

    const durationMs = Math.max(
      0,
      Math.round(state.durationMs > 0 ? state.durationMs : track.meta.durationMs),
    );
    const positionMs = Math.max(0, Math.round(state.positionMs));
    const now = Date.now();

    const expectedPositionMs =
      lastPositionMs >= 0 && lastProgressPushAt > 0
        ? lastPlaying
          ? lastPositionMs + Math.max(0, now - lastProgressPushAt)
          : lastPositionMs
        : positionMs;
    const positionJumped =
      lastPositionMs >= 0 && Math.abs(positionMs - expectedPositionMs) >= POSITION_JUMP_SYNC_MS;

    const metaChanged =
      force ||
      track.canonicalKey !== lastTrackKey ||
      coverUrl !== lastCoverUrl ||
      state.isPlaying !== lastPlaying ||
      state.isLoading !== lastLoading ||
      Math.abs(durationMs - lastDurationMs) >= 1500 ||
      positionJumped;

    if (!metaChanged && now - lastProgressPushAt < PROGRESS_THROTTLE_MS) {
      return;
    }

    if (state.isPlaying || state.isLoading) {
      void ensureAndroidNotificationPermissionOnce();
    }

    lastTrackKey = track.canonicalKey;
    lastCoverUrl = coverUrl;
    lastPlaying = state.isPlaying;
    lastLoading = state.isLoading;
    lastDurationMs = durationMs;
    lastPositionMs = positionMs;
    lastProgressPushAt = now;

    try {
      nativeModule.updateNowPlaying({
        trackKey: track.canonicalKey,
        title: track.meta.title || '未知歌曲',
        artist: track.meta.artists.join(' / ') || '未知歌手',
        album: track.meta.album ?? '',
        coverUrl,
        isPlaying: state.isPlaying,
        isLoading: state.isLoading,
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

  const unsubscribeLibrary = useLibraryStore.subscribe(() => {
    const current = usePlayerStore.getState().currentTrack;
    if (current && !verifiedCoverByTrack.has(current.canonicalKey)) {
      pushState(false);
    }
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
          playPrevious(true);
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
    unsubscribeLibrary();
    remoteSub.remove();
  };
}
