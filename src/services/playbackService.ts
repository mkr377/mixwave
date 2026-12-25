import type { RepeatMode, UnifiedTrack } from '../core/models';
import { FallbackResolver } from '../core/fallback/FallbackResolver';
import { PlaybackValidator } from '../core/fallback/PlaybackValidator';
import {
  AudioPlayerEngine,
  type PlaybackFailureContext,
} from '../core/player/AudioPlayerEngine';
import type { AudioPlaybackBackend } from '../core/player/AudioPlaybackEngineTypes';
import { ExpoAvBackend } from '../core/player/ExpoAvBackend';
import { useLibraryStore } from '../store/libraryStore';
import { usePlayerStore } from '../store/playerStore';
import { useSettingsStore } from '../store/settingsStore';
import { useSyncStore } from '../store/syncStore';
import { getDownloadManager } from './downloadService';
import {
  dynamicAggregator,
  getHealthTracker,
  getAggregator,
} from './musicService';

export interface CreatePlayerEngineOptions {
  backend?: AudioPlaybackBackend;
  validator?: PlaybackValidator;
  getLocalUri?: (track: UnifiedTrack) => Promise<string | null> | string | null;
}

export type PlaybackFailureHandler = (
  track: UnifiedTrack,
  message: string,
  context?: PlaybackFailureContext,
) => void;

let engine: AudioPlayerEngine | null = null;
let playbackFailureHandler: PlaybackFailureHandler | null = null;

export function setPlaybackFailureHandler(
  handler: PlaybackFailureHandler | null,
): void {
  playbackFailureHandler = handler;
}

function notifyPlaybackFailure(
  track: UnifiedTrack,
  message: string,
  context?: PlaybackFailureContext,
): void {
  playbackFailureHandler?.(track, message, context);
}

function handleAutoSwitchedTrack(track: UnifiedTrack): void {
  useLibraryStore.getState().updateTrackBindings(track);
  useSyncStore.getState().markDirty(track.canonicalKey);
}

export function createPlayerEngine(
  overrides: CreatePlayerEngineOptions = {},
): AudioPlayerEngine {
  const validator =
    overrides.validator ??
    new PlaybackValidator({
      fetchImpl: typeof fetch === 'function' ? fetch.bind(globalThis) : undefined,
    });
  const resolver = new FallbackResolver({
    aggregator: dynamicAggregator,
    health: getHealthTracker(),
    validator,
    isAutoFallbackEnabled: () => useSettingsStore.getState().autoFallback,
    getLocalUri:
      overrides.getLocalUri ??
      ((track) => getDownloadManager().getPlayableLocalUri(track.canonicalKey)),
    onTrackUpdated: (track) => handleAutoSwitchedTrack(track),
    recentVerifyTtlMs: 120_000,
    unplayableCacheTtlMs: 30_000,
    providerNames: {
      kuwo: '酷我音乐',
      meting: 'GD 聚合音乐',
      meting_mirror: '多节点镜像源',
      fivesing: '5sing 音乐',
      audius: 'Audius 音乐',
      gomusic: 'Go Music API',
      custom: '自定义后端',
    },
  });
  // Warm the aggregator so provider names resolve consistently.
  getAggregator();
  return new AudioPlayerEngine({
    backend: overrides.backend ?? new ExpoAvBackend(),
    fallbackResolver: resolver,
    onStateChange: (state) => {
      usePlayerStore.getState().applyEngineState(state);
    },
    onPlaybackStarted: (track) => {
      useLibraryStore.getState().recordRecent(track);
      useSyncStore.getState().markDirty(`recent:${track.canonicalKey}`);
    },
    onPlaybackFailed: (track, message, context) => {
      notifyPlaybackFailure(track, message, context);
    },
  });
}

export function getPlayerEngine(): AudioPlayerEngine {
  if (!engine) {
    engine = createPlayerEngine();
    const savedVolume = useSettingsStore.getState().volume;
    if (typeof savedVolume === 'number' && Number.isFinite(savedVolume) && savedVolume !== 1) {
      void engine.setVolume(savedVolume);
    }
  }
  return engine;
}

export function resetPlayerEngine(): void {
  engine = null;
}

export function playTrack(track: UnifiedTrack, queue?: UnifiedTrack[]): void {
  const player = getPlayerEngine();
  if (queue && queue.length > 0) {
    const index = Math.max(
      0,
      queue.findIndex((t) => t.canonicalKey === track.canonicalKey),
    );
    player.setQueue(queue, index, true);
  } else {
    void player.playTrack(track);
  }
}

export function playQueue(tracks: UnifiedTrack[], startIndex = 0): void {
  const player = getPlayerEngine();
  player.setQueue(tracks, startIndex, true);
}

export function togglePlayPause(): void {
  void getPlayerEngine().togglePlayPause();
}

export function playNext(): void {
  void getPlayerEngine().next();
}

export function playPrevious(forceOrEvent?: boolean | unknown): void {
  void getPlayerEngine().previous({ forcePreviousTrack: forceOrEvent === true });
}

export function seekTo(positionMs: number): void {
  void getPlayerEngine().seek(positionMs);
}

export function setRepeatMode(mode: RepeatMode): void {
  getPlayerEngine().setRepeatMode(mode);
}

export function setShuffle(enabled: boolean): void {
  getPlayerEngine().setShuffle(enabled);
}

export function toggleShuffle(): void {
  getPlayerEngine().toggleShuffle();
}

export function setVolume(volume: number): void {
  const clamped = Number.isFinite(volume)
    ? Math.max(0, Math.min(1, Math.round(volume * 100) / 100))
    : 1;
  useSettingsStore.getState().setVolume(clamped);
  void getPlayerEngine().setVolume(clamped);
}

export function adjustVolume(delta: number): void {
  const state = usePlayerStore.getState();
  const base = state.muted ? 0 : state.volume;
  setVolume(base + delta);
}

export function toggleMute(): void {
  void getPlayerEngine().toggleMute();
}

export function togglePlayForTrack(track: UnifiedTrack, queue?: UnifiedTrack[]): void {
  const state = usePlayerStore.getState();
  if (state.currentTrack?.canonicalKey === track.canonicalKey) {
    togglePlayPause();
    return;
  }
  playTrack(track, queue);
}

export async function playFromLocalOrOnline(track: UnifiedTrack): Promise<void> {
  await getPlayerEngine().playTrack(track);
}
