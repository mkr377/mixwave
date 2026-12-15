import { NativeEventEmitter, NativeModules, Platform } from 'react-native';
import { useLibraryStore } from '../store/libraryStore';
import { usePlayerStore } from '../store/playerStore';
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

interface NowPlayingPayload {
  trackKey: string;
  title: string;
  artist: string;
  album: string;
  coverUrl: string;
  isPlaying: boolean;
  positionSec: number;
  durationSec: number;
}

interface NativeLiveActivityModule {
  updateNowPlaying: (payload: NowPlayingPayload) => void;
  endActivity: () => void;
  addListener?: (eventName: string) => void;
  removeListeners?: (count: number) => void;
}

interface RemoteCommandEvent {
  command?: 'play' | 'pause' | 'togglePlayPause' | 'next' | 'previous' | 'seek';
  positionSec?: number;
}

const PROGRESS_THROTTLE_MS = 2000;
const INLINE_COVER_PROGRESS_THROTTLE_MS = 5000;

function getNativeModule(): NativeLiveActivityModule | null {
  if (Platform.OS !== 'ios') return null;
  const mod = NativeModules.MixWaveLiveActivity as NativeLiveActivityModule | undefined;
  if (!mod || typeof mod.updateNowPlaying !== 'function') return null;
  return mod;
}

/**
 * Starts iOS Now Playing (Lock Screen / Control Center / system Dynamic Island)
 * and ActivityKit Live Activity synchronization. No-op on non-iOS platforms.
 */
export function startIOSLiveActivityLifecycle(): () => void {
  const nativeModule = getNativeModule();
  if (!nativeModule) {
    return () => {};
  }

  let lastTrackKey = '';
  let lastCoverUrl = '';
  let lastPlaying: boolean | null = null;
  let lastDurationSec = -1;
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
        lastDurationSec = -1;
        activeResolveSignature = '';
        try {
          nativeModule.endActivity();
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
      void resolveVerifiedMediaCover(track, { wantInlineDataUri: true }).then((resolved) => {
        const best = resolved?.dataUri ?? resolved?.localUri ?? resolved?.url;
        if (!best) return;
        verifiedCoverByTrack.set(targetKey, best);
        if (usePlayerStore.getState().currentTrack?.canonicalKey === targetKey) {
          pushState(true);
        }
      });
    }

    const durationMs = state.durationMs > 0 ? state.durationMs : track.meta.durationMs;
    const durationSec = Math.max(0, Math.round(durationMs / 1000));
    const positionSec = Math.max(0, Math.floor(state.positionMs / 1000));
    const now = Date.now();
    const throttleMs = coverUrl.startsWith('data:image')
      ? INLINE_COVER_PROGRESS_THROTTLE_MS
      : PROGRESS_THROTTLE_MS;

    const metaChanged =
      force ||
      track.canonicalKey !== lastTrackKey ||
      coverUrl !== lastCoverUrl ||
      state.isPlaying !== lastPlaying ||
      Math.abs(durationSec - lastDurationSec) >= 2;

    if (!metaChanged && now - lastProgressPushAt < throttleMs) {
      return;
    }

    lastTrackKey = track.canonicalKey;
    lastCoverUrl = coverUrl;
    lastPlaying = state.isPlaying;
    lastDurationSec = durationSec;
    lastProgressPushAt = now;

    try {
      nativeModule.updateNowPlaying({
        trackKey: track.canonicalKey,
        title: track.meta.title || '未知歌曲',
        artist: track.meta.artists.join(' / ') || '未知歌手',
        album: track.meta.album ?? '',
        coverUrl,
        isPlaying: state.isPlaying,
        positionSec,
        durationSec,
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
    'onRemoteCommand',
    (event: RemoteCommandEvent) => {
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
          if (typeof event.positionSec === 'number' && Number.isFinite(event.positionSec)) {
            seekTo(Math.max(0, Math.round(event.positionSec * 1000)));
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
