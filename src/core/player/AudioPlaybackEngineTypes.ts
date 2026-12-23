import type { UnifiedTrack } from '../models';

export interface BackendPlaybackStatus {
  positionMs: number;
  durationMs: number;
  isPlaying: boolean;
  didJustFinish?: boolean;
}

/** Thin audio backend abstraction (expo-av on device, fakes in tests). */
export interface AudioPlaybackBackend {
  load(
    uri: string,
    meta?: { title?: string; artist?: string; headers?: Record<string, string> },
  ): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seekTo(positionMs: number): Promise<void>;
  setVolume?(volume: number): Promise<void>;
  unload(): Promise<void>;
  /** Optional hook to keep background audio session alive during track-switch resolution (iOS). */
  beginTransitionKeepAlive?(): Promise<void>;
  /** Optional hook to release the transition keep-alive audio once playback starts or stops. */
  endTransitionKeepAlive?(): Promise<void>;
  setStatusListener?(listener: (status: BackendPlaybackStatus) => void): void;
  setErrorListener?(listener: (error: Error) => void): void;
}

export function trackQueueId(track: UnifiedTrack): string {
  return track.canonicalKey;
}
