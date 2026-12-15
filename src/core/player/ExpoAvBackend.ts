import {
  Audio,
  InterruptionModeAndroid,
  InterruptionModeIOS,
  type AVPlaybackStatus,
} from 'expo-av';
import { resolveWebDownloadUri } from '../../platform/webDownloadStore';
import type { AudioPlaybackBackend, BackendPlaybackStatus } from './AudioPlaybackEngineTypes';

function isBrowserEnvironment(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

function buildWebAudioSource(
  uri: string,
  headers?: Record<string, string>,
): { uri: string; headers?: Record<string, string> } {
  if (!isBrowserEnvironment()) {
    return headers ? { uri, headers } : { uri };
  }
  try {
    const resolved = new URL(uri, window.location.href);
    if (
      (resolved.protocol === 'http:' || resolved.protocol === 'https:') &&
      resolved.origin !== window.location.origin
    ) {
      const headersParam = encodeURIComponent(JSON.stringify(headers ?? {}));
      return {
        uri: `${window.location.origin}/__proxy?url=${encodeURIComponent(resolved.href)}&headers=${headersParam}`,
      };
    }
  } catch {
    // Relative or non-URL URIs fall through to local handling.
  }
  const mapped = resolveWebDownloadUri(uri);
  if (mapped !== uri) {
    return { uri: mapped };
  }
  return headers ? { uri, headers } : { uri };
}

/**
 * expo-av backed AudioPlaybackBackend. Imported only from app runtime code so
 * unit tests never pull native modules into Node.
 */
export class ExpoAvBackend implements AudioPlaybackBackend {
  private sound: Audio.Sound | null = null;
  private statusListener?: (status: BackendPlaybackStatus) => void;
  private errorListener?: (error: Error) => void;

  setStatusListener(listener: (status: BackendPlaybackStatus) => void): void {
    this.statusListener = listener;
  }

  setErrorListener(listener: (error: Error) => void): void {
    this.errorListener = listener;
  }

  private handleStatus = (status: AVPlaybackStatus): void => {
    if (!status.isLoaded) {
      if (status.error) {
        this.errorListener?.(new Error(status.error));
      }
      return;
    }
    this.statusListener?.({
      positionMs: status.positionMillis,
      durationMs: status.durationMillis ?? 0,
      isPlaying: status.isPlaying,
      didJustFinish: status.didJustFinish,
    });
  };

  async load(
    uri: string,
    meta?: { title?: string; artist?: string; headers?: Record<string, string> },
  ): Promise<void> {
    await this.unload();
    await Audio.setAudioModeAsync({
      staysActiveInBackground: true,
      playsInSilentModeIOS: true,
      interruptionModeIOS: InterruptionModeIOS.DoNotMix,
      interruptionModeAndroid: InterruptionModeAndroid.DoNotMix,
      shouldDuckAndroid: false,
      playThroughEarpieceAndroid: false,
    });
    const source = buildWebAudioSource(uri, meta?.headers);
    const { sound } = await Audio.Sound.createAsync(
      source,
      {
        shouldPlay: false,
        progressUpdateIntervalMillis: 250,
      },
      this.handleStatus,
    );
    this.sound = sound;
  }

  async play(): Promise<void> {
    if (!this.sound) throw new Error('Audio backend has no loaded sound');
    await this.sound.playAsync();
  }

  async pause(): Promise<void> {
    if (!this.sound) return;
    await this.sound.pauseAsync();
  }

  async seekTo(positionMs: number): Promise<void> {
    if (!this.sound) return;
    await this.sound.setPositionAsync(Math.max(0, Math.round(positionMs)));
  }

  async unload(): Promise<void> {
    if (!this.sound) return;
    const sound = this.sound;
    this.sound = null;
    try {
      sound.setOnPlaybackStatusUpdate(null);
      await sound.unloadAsync();
    } catch {
      // Ignore unload errors during teardown.
    }
  }
}
