import { AppState, NativeEventEmitter, NativeModules, Platform } from 'react-native';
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

const FOREGROUND_HEARTBEAT_MS = 15_000;
const BACKGROUND_HEARTBEAT_MS = 60_000;
const POSITION_JUMP_SYNC_MS = 3_000;
const MAX_VERIFIED_COVER_CACHE = 8;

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
  let lastPositionSec = -1;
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
        lastPositionSec = -1;
        lastProgressPushAt = 0;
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

    const isBackgrounded = AppState.currentState !== 'active';
    const resolveSignature = `${track.canonicalKey}::${candidates[0] ?? ''}`;
    if (candidates.length > 0 && !verifiedCover && activeResolveSignature !== resolveSignature) {
      activeResolveSignature = resolveSignature;
      const targetKey = track.canonicalKey;
      // Avoid allocating/bridging inline base64 cover strings while backgrounded
      // to keep background memory footprint low (especially under LiveContainer).
      void resolveVerifiedMediaCover(track, { wantInlineDataUri: !isBackgrounded }).then((resolved) => {
        const best = !isBackgrounded
          ? (resolved?.dataUri ?? resolved?.localUri ?? resolved?.url)
          : (resolved?.localUri ?? resolved?.url);
        if (!best) return;
        verifiedCoverByTrack.set(targetKey, best);
        if (verifiedCoverByTrack.size > MAX_VERIFIED_COVER_CACHE) {
          const oldestKey = verifiedCoverByTrack.keys().next().value;
          if (oldestKey !== undefined) {
            verifiedCoverByTrack.delete(oldestKey);
          }
        }
        if (usePlayerStore.getState().currentTrack?.canonicalKey === targetKey) {
          pushState(true);
        }
      });
    }

    const durationMs = state.durationMs > 0 ? state.durationMs : track.meta.durationMs;
    const durationSec = Math.max(0, Math.round(durationMs / 1000));
    const positionSec = Math.max(0, Math.floor(state.positionMs / 1000));
    const now = Date.now();
    const heartbeatMs = isBackgrounded
      ? BACKGROUND_HEARTBEAT_MS
      : FOREGROUND_HEARTBEAT_MS;

    const expectedPositionSec =
      lastPositionSec >= 0 && lastProgressPushAt > 0
        ? lastPlaying
          ? lastPositionSec + Math.max(0, (now - lastProgressPushAt) / 1000)
          : lastPositionSec
        : positionSec;
    const positionJumped =
      lastPositionSec >= 0 &&
      Math.abs(positionSec - expectedPositionSec) * 1000 >= POSITION_JUMP_SYNC_MS;

    const metaChanged =
      force ||
      track.canonicalKey !== lastTrackKey ||
      coverUrl !== lastCoverUrl ||
      state.isPlaying !== lastPlaying ||
      Math.abs(durationSec - lastDurationSec) >= 2 ||
      positionJumped;

    if (!metaChanged && now - lastProgressPushAt < heartbeatMs) {
      return;
    }

    lastTrackKey = track.canonicalKey;
    lastCoverUrl = coverUrl;
    lastPlaying = state.isPlaying;
    lastDurationSec = durationSec;
    lastPositionSec = positionSec;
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
