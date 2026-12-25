import { AppState, Platform, type AppStateStatus } from 'react-native';
import {
  Audio,
  InterruptionModeAndroid,
  InterruptionModeIOS,
  type AVPlaybackStatus,
} from 'expo-av';
import { resolveWebDownloadUri } from '../../platform/webDownloadStore';
import type { AudioPlaybackBackend, BackendPlaybackStatus } from './AudioPlaybackEngineTypes';
import { getSilentKeepAliveWavUri } from './silentKeepAliveWav';

const FOREGROUND_PROGRESS_INTERVAL_MS = 250;
const BACKGROUND_PROGRESS_INTERVAL_MS = 5000;
const KEEP_ALIVE_IDLE_UNLOAD_MS = 10_000;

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
 *
 * Background resilience:
 * - Dynamically lowers progress polling from 250ms -> 2000ms while backgrounded
 *   so iOS/Android background CPU budgets are not exhausted.
 * - On iOS, bridges track-switch gaps with a tiny 1s silent PCM WAV sound so
 *   AVAudioSession never goes idle long enough for iOS/LiveContainer to suspend
 *   or terminate the app between songs.
 * - Creates the next Sound before unloading the previous one to avoid dead air.
 */
export class ExpoAvBackend implements AudioPlaybackBackend {
  private sound: Audio.Sound | null = null;
  private loadSeq = 0;
  private keepAliveSound: Audio.Sound | null = null;
  private keepAliveActive = false;
  private keepAliveUnloadTimer: ReturnType<typeof setTimeout> | null = null;
  private audioModeConfigured = false;
  private volume = 1;
  private statusListener?: (status: BackendPlaybackStatus) => void;
  private errorListener?: (error: Error) => void;
  private appState: AppStateStatus = AppState.currentState ?? 'active';
  private appStateSub?: { remove: () => void };

  constructor() {
    if (Platform.OS === 'ios' || Platform.OS === 'android') {
      this.appStateSub = AppState.addEventListener('change', (nextState) => {
        if (nextState === this.appState) return;
        const wasBackground = this.appState !== 'active';
        this.appState = nextState;
        if (wasBackground && nextState === 'active') {
          this.audioModeConfigured = false;
        }
        void this.syncProgressInterval();
      });
    }
  }

  private getDesiredProgressIntervalMs(): number {
    if (Platform.OS === 'web') return FOREGROUND_PROGRESS_INTERVAL_MS;
    return this.appState === 'active'
      ? FOREGROUND_PROGRESS_INTERVAL_MS
      : BACKGROUND_PROGRESS_INTERVAL_MS;
  }

  private async syncProgressInterval(): Promise<void> {
    if (!this.sound) return;
    try {
      await this.sound.setProgressUpdateIntervalAsync(this.getDesiredProgressIntervalMs());
    } catch {
      // Ignore interval updates if sound is mid-unload.
    }
  }

  private async ensureAudioMode(force = false): Promise<void> {
    if (this.audioModeConfigured && !force) return;
    await Audio.setAudioModeAsync({
      staysActiveInBackground: true,
      playsInSilentModeIOS: true,
      interruptionModeIOS: InterruptionModeIOS.DoNotMix,
      interruptionModeAndroid: InterruptionModeAndroid.DoNotMix,
      shouldDuckAndroid: false,
      playThroughEarpieceAndroid: false,
    });
    this.audioModeConfigured = true;
  }

  async beginTransitionKeepAlive(): Promise<void> {
    if (Platform.OS !== 'ios') return;
    if (this.keepAliveUnloadTimer) {
      clearTimeout(this.keepAliveUnloadTimer);
      this.keepAliveUnloadTimer = null;
    }
    if (this.keepAliveActive) return;
    this.keepAliveActive = true;
    try {
      await this.ensureAudioMode();
      if (!this.keepAliveSound) {
        const uri = await getSilentKeepAliveWavUri();
        if (!uri || !this.keepAliveActive) return;
        const { sound } = await Audio.Sound.createAsync(
          { uri },
          {
            shouldPlay: true,
            isLooping: true,
            volume: 1.0,
            progressUpdateIntervalMillis: 60_000,
          },
        );
        if (!this.keepAliveActive) {
          await sound.unloadAsync().catch(() => undefined);
          return;
        }
        this.keepAliveSound = sound;
      } else {
        await this.keepAliveSound.playAsync();
      }
    } catch {
      // Never block real playback if silent keep-alive fails.
    }
  }

  async endTransitionKeepAlive(): Promise<void> {
    this.keepAliveActive = false;
    if (!this.keepAliveSound) return;
    try {
      await this.keepAliveSound.pauseAsync();
    } catch {
      // Ignore pause errors on teardown.
    }
    // Release the secondary AVPlayer after playback settles to save background RAM.
    if (this.keepAliveUnloadTimer) {
      clearTimeout(this.keepAliveUnloadTimer);
    }
    this.keepAliveUnloadTimer = setTimeout(() => {
      this.keepAliveUnloadTimer = null;
      if (this.keepAliveActive || !this.keepAliveSound) return;
      const toUnload = this.keepAliveSound;
      this.keepAliveSound = null;
      void toUnload.unloadAsync().catch(() => undefined);
    }, KEEP_ALIVE_IDLE_UNLOAD_MS);
  }

  setStatusListener(listener: (status: BackendPlaybackStatus) => void): void {
    this.statusListener = listener;
  }

  setErrorListener(listener: (error: Error) => void): void {
    this.errorListener = listener;
  }

  private handleStatusForSound(sourceSound: Audio.Sound, status: AVPlaybackStatus): void {
    // Ignore stale status/error callbacks from previously unloaded or superseded Sound instances.
    if (sourceSound !== this.sound) return;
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
  }

  async load(
    uri: string,
    meta?: { title?: string; artist?: string; headers?: Record<string, string> },
  ): Promise<void> {
    const seq = ++this.loadSeq;
    if (Platform.OS === 'ios') {
      await this.beginTransitionKeepAlive();
    }
    await this.ensureAudioMode();
    if (seq !== this.loadSeq) return;

    const previousSound = this.sound;
    const source = buildWebAudioSource(uri, meta?.headers);
    const { sound } = await Audio.Sound.createAsync(
      source,
      {
        shouldPlay: false,
        volume: this.volume,
        progressUpdateIntervalMillis: this.getDesiredProgressIntervalMs(),
      },
    );
    if (seq !== this.loadSeq) {
      sound.setOnPlaybackStatusUpdate(null);
      await sound.unloadAsync().catch(() => undefined);
      return;
    }
    sound.setOnPlaybackStatusUpdate((status) => this.handleStatusForSound(sound, status));
    this.sound = sound;

    if (previousSound && previousSound !== sound) {
      try {
        previousSound.setOnPlaybackStatusUpdate(null);
        await previousSound.unloadAsync();
      } catch {
        // Ignore unload errors during swap.
      }
    }
  }

  async setVolume(volume: number): Promise<void> {
    const clamped = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 1;
    this.volume = clamped;
    if (!this.sound) return;
    await this.sound.setVolumeAsync(clamped);
  }

  async play(): Promise<void> {
    if (!this.sound) throw new Error('Audio backend has no loaded sound');
    try {
      await this.ensureAudioMode();
      await this.sound.playAsync();
    } catch (err) {
      // Retry once after re-asserting AudioMode (handles iOS/Android audio focus interruption).
      await this.ensureAudioMode(true).catch(() => undefined);
      await this.sound.playAsync().catch(() => {
        throw err;
      });
    }
    await this.endTransitionKeepAlive();
  }

  async pause(): Promise<void> {
    await this.endTransitionKeepAlive();
    if (!this.sound) return;
    await this.sound.pauseAsync();
  }

  async seekTo(positionMs: number): Promise<void> {
    if (!this.sound) return;
    await this.sound.setPositionAsync(Math.max(0, Math.round(positionMs)));
  }

  async unload(): Promise<void> {
    this.loadSeq += 1;
    await this.endTransitionKeepAlive();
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
