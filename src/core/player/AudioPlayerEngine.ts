import type {
  PlaybackSourceNotice,
  RepeatMode,
  UnifiedTrack,
} from '../models';
import {
  bindingIdentity,
  type FallbackResolver,
  type PlaybackOrigin,
  type ResolvedPlayback,
} from '../fallback/FallbackResolver';
import type { AudioPlaybackBackend, BackendPlaybackStatus } from './AudioPlaybackEngineTypes';

/** High-level playback loop mode exposed to the UI. */
export type LoopMode = 'list' | 'single' | 'shuffle';

export interface PlayerEngineState {
  queue: UnifiedTrack[];
  currentIndex: number;
  nextIndex?: number;
  currentTrack: UnifiedTrack | null;
  isPlaying: boolean;
  isLoading: boolean;
  positionMs: number;
  durationMs: number;
  repeatMode: RepeatMode;
  shuffle: boolean;
  volume: number;
  muted: boolean;
  currentOrigin?: PlaybackOrigin;
  currentLocalUri?: string;
  sourceNotice?: PlaybackSourceNotice;
  error?: string;
}

export interface AudioPlayerEngineOptions {
  backend: AudioPlaybackBackend;
  fallbackResolver?: FallbackResolver;
  now?: () => number;
  random?: () => number;
  maxFallbackAttempts?: number;
  onStateChange?: (state: PlayerEngineState) => void;
  onTrackUpdated?: (track: UnifiedTrack) => void;
  onPlaybackStarted?: (track: UnifiedTrack) => void;
  onPlaybackFailed?: (track: UnifiedTrack, message: string) => void;
}

/**
 * Player state machine wrapping an AudioPlaybackBackend. Integrates
 * FallbackResolver for local-first playback and silent source switching.
 */
export class AudioPlayerEngine {
  private readonly backend: AudioPlaybackBackend;
  private readonly resolver?: FallbackResolver;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly maxFallbackAttempts: number;
  private readonly onStateChange?: (state: PlayerEngineState) => void;
  private readonly onTrackUpdated?: (track: UnifiedTrack) => void;
  private readonly onPlaybackStarted?: (track: UnifiedTrack) => void;
  private readonly onPlaybackFailed?: (track: UnifiedTrack, message: string) => void;

  private state: PlayerEngineState = {
    queue: [],
    currentIndex: -1,
    currentTrack: null,
    isPlaying: false,
    isLoading: false,
    positionMs: 0,
    durationMs: 0,
    repeatMode: 'off',
    shuffle: false,
    volume: 1,
    muted: false,
  };
  private lastNonZeroVolume = 1;
  private loaded = false;
  private loadGeneration = 0;
  private upcomingShuffleIndex: number | null = null;
  private prefetchedTrackKey: string | null = null;
  private prefetchingTrackKey: string | null = null;

  constructor(options: AudioPlayerEngineOptions) {
    this.backend = options.backend;
    this.resolver = options.fallbackResolver;
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? Math.random;
    this.maxFallbackAttempts = options.maxFallbackAttempts ?? 3;
    this.onStateChange = options.onStateChange;
    this.onTrackUpdated = options.onTrackUpdated;
    this.onPlaybackStarted = options.onPlaybackStarted;
    this.onPlaybackFailed = options.onPlaybackFailed;

    this.backend.setStatusListener?.((status) => this.handleBackendStatus(status));
    this.backend.setErrorListener?.((error) => {
      void this.handleBackendError(error);
    });
  }

  getState(): PlayerEngineState {
    return {
      ...this.state,
      queue: [...this.state.queue],
    };
  }

  private computeRandomIndex(queueLength: number, currentIndex: number): number {
    let candidate = Math.floor(this.random() * queueLength);
    if (candidate === currentIndex) candidate = (candidate + 1) % queueLength;
    return candidate;
  }

  private peekNextIndex(auto: boolean): number | null {
    const { queue, currentIndex, shuffle, repeatMode } = this.state;
    if (queue.length === 0) return null;
    if (auto && repeatMode === 'one') return currentIndex;
    if (shuffle && queue.length > 1) {
      if (
        this.upcomingShuffleIndex !== null &&
        this.upcomingShuffleIndex >= 0 &&
        this.upcomingShuffleIndex < queue.length &&
        this.upcomingShuffleIndex !== currentIndex
      ) {
        return this.upcomingShuffleIndex;
      }
      return null;
    }
    const next = currentIndex + 1;
    if (next < queue.length) return next;
    if (repeatMode === 'all' || !auto) return 0;
    return null;
  }

  private setState(patch: Partial<PlayerEngineState>): void {
    const prevShuffle = this.state.shuffle;
    const prevIndex = this.state.currentIndex;
    const prevQueueLength = this.state.queue.length;
    this.state = { ...this.state, ...patch };
    const { queue, currentIndex, shuffle } = this.state;

    if (!shuffle || queue.length <= 1 || currentIndex < 0 || currentIndex >= queue.length) {
      this.upcomingShuffleIndex = null;
    } else if (
      !prevShuffle ||
      currentIndex !== prevIndex ||
      queue.length !== prevQueueLength ||
      this.upcomingShuffleIndex === null ||
      this.upcomingShuffleIndex < 0 ||
      this.upcomingShuffleIndex >= queue.length ||
      this.upcomingShuffleIndex === currentIndex
    ) {
      this.upcomingShuffleIndex = this.computeRandomIndex(queue.length, currentIndex);
    }

    const nextIndex = this.peekNextIndex(false);
    this.state = { ...this.state, nextIndex: nextIndex ?? undefined };
    this.onStateChange?.(this.getState());
  }

  private updateTrackInQueue(track: UnifiedTrack): void {
    const index = this.state.queue.findIndex((t) => t.canonicalKey === track.canonicalKey);
    if (index < 0) return;
    const queue = [...this.state.queue];
    queue[index] = track;
    this.state = { ...this.state, queue };
    this.onTrackUpdated?.(track);
  }

  /** Update a track already in the queue (e.g. after manual source switch). */
  updateTrack(track: UnifiedTrack): void {
    const index = this.state.queue.findIndex((t) => t.canonicalKey === track.canonicalKey);
    if (index < 0) return;
    const queue = [...this.state.queue];
    queue[index] = track;
    const patch: Partial<PlayerEngineState> = { queue };
    if (index === this.state.currentIndex) patch.currentTrack = track;
    this.setState(patch);
    this.onTrackUpdated?.(track);
  }

  private captureRollbackSnapshot(): { state: PlayerEngineState; loaded: boolean } {
    if (this.loaded && this.state.currentTrack) {
      return {
        state: { ...this.state, queue: [...this.state.queue] },
        loaded: true,
      };
    }
    return {
      state: {
        ...this.state,
        queue: [],
        currentIndex: -1,
        currentTrack: null,
        isPlaying: false,
        isLoading: false,
        positionMs: 0,
        durationMs: 0,
        currentOrigin: undefined,
        currentLocalUri: undefined,
        sourceNotice: undefined,
      },
      loaded: false,
    };
  }

  setQueue(tracks: UnifiedTrack[], startIndex = 0, autoPlay = false): void {
    const queue = [...tracks];
    if (queue.length === 0) {
      this.loaded = false;
      this.setState({
        queue: [],
        currentIndex: -1,
        currentTrack: null,
        isPlaying: false,
        isLoading: false,
        positionMs: 0,
        durationMs: 0,
      });
      return;
    }
    const clamped = Math.max(0, Math.min(queue.length - 1, startIndex));
    const targetTrack = queue[clamped];
    if (!autoPlay) {
      this.loaded = false;
      this.setState({
        queue,
        currentIndex: clamped,
        currentTrack: targetTrack,
        positionMs: 0,
        durationMs: targetTrack.meta.durationMs,
        error: undefined,
        currentOrigin: undefined,
        currentLocalUri: undefined,
        isPlaying: false,
      });
      return;
    }
    if (
      this.loaded &&
      !this.state.error &&
      this.state.currentTrack?.canonicalKey === targetTrack.canonicalKey
    ) {
      this.setState({ queue, currentIndex: clamped });
      if (!this.state.isPlaying) {
        void this.play();
      }
      return;
    }
    void this.playCandidate(targetTrack, queue, clamped);
  }

  async playTrack(track: UnifiedTrack): Promise<void> {
    if (
      this.loaded &&
      !this.state.error &&
      this.state.currentTrack?.canonicalKey === track.canonicalKey
    ) {
      if (!this.state.isPlaying) {
        await this.play();
      }
      return;
    }
    const existingIndex = this.state.queue.findIndex(
      (t) => t.canonicalKey === track.canonicalKey,
    );
    let nextQueue: UnifiedTrack[];
    let nextIndex: number;
    if (existingIndex >= 0) {
      nextQueue = [...this.state.queue];
      nextQueue[existingIndex] = track;
      nextIndex = existingIndex;
    } else {
      nextQueue = [track];
      nextIndex = 0;
    }
    await this.playCandidate(track, nextQueue, nextIndex);
  }

  async playIndex(index: number): Promise<void> {
    if (index < 0 || index >= this.state.queue.length) return;
    const targetTrack = this.state.queue[index];
    if (
      this.loaded &&
      !this.state.error &&
      this.state.currentTrack?.canonicalKey === targetTrack.canonicalKey
    ) {
      this.setState({ currentIndex: index });
      if (!this.state.isPlaying) {
        await this.play();
      }
      return;
    }
    await this.playCandidate(targetTrack, [...this.state.queue], index);
  }

  private noticeFromResult(result: ResolvedPlayback): PlaybackSourceNotice | undefined {
    if (!result.switched || !result.message) return undefined;
    const providerId = result.binding?.providerId ?? 'local';
    const providerName =
      result.providerName ?? (result.origin === 'local' ? '本地文件' : providerId);
    return {
      providerId,
      providerName,
      message: result.message,
      at: this.now(),
    };
  }

  private async playCurrent(): Promise<void> {
    const track = this.state.currentTrack;
    if (!track) return;
    await this.playCandidate(track, [...this.state.queue], this.state.currentIndex);
  }

  private async playCandidate(
    track: UnifiedTrack,
    targetQueue: UnifiedTrack[],
    targetIndex: number,
  ): Promise<void> {
    const generation = ++this.loadGeneration;
    const rollback = this.captureRollbackSnapshot();
    this.setState({ isLoading: true, error: undefined });
    void this.backend.beginTransitionKeepAlive?.().catch(() => undefined);

    const failAndRollback = (message: string) => {
      if (generation !== this.loadGeneration) return;
      void this.backend.endTransitionKeepAlive?.().catch(() => undefined);
      this.loaded = rollback.loaded;
      this.upcomingShuffleIndex = null;
      this.setState({
        ...rollback.state,
        isLoading: false,
        error: message,
      });
      this.onPlaybackFailed?.(track, message);
    };

    if (!this.resolver) {
      const uri = track.primaryBinding.playUrl;
      if (!uri) {
        failAndRollback('未找到可用播放链接');
        return;
      }
      try {
        await this.backend.load(uri, {
          title: track.meta.title,
          artist: track.meta.artists.join(' / '),
          headers: uri.startsWith('http') ? track.primaryBinding.playHeaders : undefined,
        });
        if (generation !== this.loadGeneration) return;
        await this.backend.play();
        if (generation !== this.loadGeneration) return;
        this.loaded = true;
        this.setState({
          queue: targetQueue,
          currentIndex: targetIndex,
          currentTrack: track,
          positionMs: 0,
          durationMs: track.meta.durationMs,
          currentOrigin: undefined,
          currentLocalUri: undefined,
          isPlaying: true,
          isLoading: false,
          error: undefined,
        });
        this.onPlaybackStarted?.(track);
      } catch (err) {
        failAndRollback(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    let skipLocal = false;
    let result = await this.resolver.resolvePlayback(track, { now: this.now(), skipLocal });
    let attempts = 0;

    while (result.ok && (result.localUri !== undefined || result.playUrl !== undefined)) {
      if (generation !== this.loadGeneration) return;
      const resolvedTrack = result.track;
      const updatedQueue = [...targetQueue];
      if (targetIndex >= 0 && targetIndex < updatedQueue.length) {
        updatedQueue[targetIndex] = resolvedTrack;
      }
      const notice = this.noticeFromResult(result);
      const uri = result.localUri ?? result.playUrl!;

      try {
        await this.backend.load(uri, {
          title: resolvedTrack.meta.title,
          artist: resolvedTrack.meta.artists.join(' / '),
          headers: result.origin === 'local' ? undefined : result.binding?.playHeaders,
        });
        if (generation !== this.loadGeneration) return;
        await this.backend.play();
        if (generation !== this.loadGeneration) return;
        this.loaded = true;
        this.setState({
          queue: updatedQueue,
          currentIndex: targetIndex,
          currentTrack: resolvedTrack,
          positionMs: 0,
          durationMs: resolvedTrack.meta.durationMs || track.meta.durationMs,
          currentOrigin: result.origin,
          currentLocalUri: result.localUri,
          sourceNotice: notice,
          isPlaying: true,
          isLoading: false,
          error: undefined,
        });
        this.onTrackUpdated?.(resolvedTrack);
        this.onPlaybackStarted?.(resolvedTrack);
        return;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (attempts >= this.maxFallbackAttempts) {
          failAndRollback(message);
          return;
        }
        attempts += 1;
        if (result.origin === 'local' || !result.binding) {
          skipLocal = true;
          result = await this.resolver.resolvePlayback(resolvedTrack, {
            now: this.now(),
            skipLocal,
          });
        } else {
          result = await this.resolver.handlePlaybackFailure(
            resolvedTrack,
            result.binding,
            'decode_error',
            { now: this.now(), skipLocal },
          );
        }
        if (generation !== this.loadGeneration) return;
      }
    }

    failAndRollback(result.message ?? '未找到可用播放资源');
  }

  async play(): Promise<void> {
    if (!this.state.currentTrack) return;
    if (!this.loaded) {
      await this.playCurrent();
      return;
    }
    await this.backend.play();
    this.setState({ isPlaying: true });
  }

  async pause(): Promise<void> {
    await this.backend.pause();
    this.setState({ isPlaying: false });
  }

  async togglePlayPause(): Promise<void> {
    if (this.state.isPlaying) await this.pause();
    else await this.play();
  }

  async seek(positionMs: number): Promise<void> {
    const duration = this.state.durationMs;
    const clamped = Math.max(0, duration > 0 ? Math.min(duration, positionMs) : positionMs);
    if (this.loaded) {
      await this.backend.seekTo(clamped);
    }
    this.setState({ positionMs: clamped });
  }

  private pickNextIndex(auto: boolean): number | null {
    const { queue, currentIndex, shuffle, repeatMode } = this.state;
    if (queue.length === 0) return null;
    if (auto && repeatMode === 'one') return currentIndex;
    if (shuffle && queue.length > 1) {
      const peeked = this.peekNextIndex(auto);
      if (peeked !== null) return peeked;
      const candidate = this.computeRandomIndex(queue.length, currentIndex);
      this.upcomingShuffleIndex = candidate;
      return candidate;
    }
    return this.peekNextIndex(auto);
  }

  async next(options: { auto?: boolean } = {}): Promise<void> {
    const auto = options.auto ?? false;
    const { queue, currentIndex, repeatMode } = this.state;
    if (queue.length === 0) return;
    if (auto && repeatMode === 'one') {
      await this.seek(0);
      await this.play();
      return;
    }
    const nextIndex = this.pickNextIndex(auto);
    if (nextIndex === null) {
      // End of queue with repeat off: stop playback.
      await this.backend.pause().catch(() => undefined);
      this.setState({ isPlaying: false, positionMs: 0 });
      return;
    }
    await this.playIndex(nextIndex);
  }

  async previous(options: { forcePreviousTrack?: boolean } = {}): Promise<void> {
    const { queue, currentIndex } = this.state;
    if (queue.length === 0) return;
    const forcePreviousTrack = options.forcePreviousTrack === true;
    if ((!forcePreviousTrack || queue.length <= 1) && this.state.positionMs > 3000) {
      await this.seek(0);
      return;
    }
    const prevIndex = currentIndex <= 0 ? queue.length - 1 : currentIndex - 1;
    await this.playIndex(prevIndex);
  }

  setRepeatMode(mode: RepeatMode): void {
    this.setState({ repeatMode: mode });
  }

  setShuffle(enabled: boolean): void {
    if (enabled) {
      this.setState({
        shuffle: true,
        repeatMode: this.state.repeatMode === 'one' ? 'all' : this.state.repeatMode,
      });
    } else {
      this.setState({ shuffle: false });
    }
  }

  toggleShuffle(): void {
    this.setShuffle(!this.state.shuffle);
  }

  /** Derive the user-facing loop mode from repeatMode + shuffle. */
  getLoopMode(): LoopMode {
    if (this.state.shuffle) return 'shuffle';
    if (this.state.repeatMode === 'one') return 'single';
    return 'list';
  }

  /**
   * Set loop mode using the simplified UI vocabulary:
   * - list: play through the queue and loop back to the start
   * - single: repeat the current track
   * - shuffle: random next track, still looping
   */
  setLoopMode(mode: LoopMode): void {
    if (mode === 'shuffle') {
      this.setState({ shuffle: true, repeatMode: 'all' });
    } else if (mode === 'single') {
      this.setState({ shuffle: false, repeatMode: 'one' });
    } else {
      this.setState({ shuffle: false, repeatMode: 'all' });
    }
  }

  cycleLoopMode(): LoopMode {
    const order: LoopMode[] = ['list', 'single', 'shuffle'];
    const next = order[(order.indexOf(this.getLoopMode()) + 1) % order.length];
    this.setLoopMode(next);
    return next;
  }

  addToQueue(track: UnifiedTrack): void {
    if (this.state.queue.some((t) => t.canonicalKey === track.canonicalKey)) return;
    const queue = [...this.state.queue, track];
    if (this.state.currentIndex < 0) {
      this.setState({
        queue,
        currentIndex: 0,
        currentTrack: queue[0],
        durationMs: queue[0].meta.durationMs,
      });
    } else {
      this.setState({ queue });
    }
  }

  removeFromQueue(index: number): void {
    if (index < 0 || index >= this.state.queue.length) return;
    const queue = this.state.queue.filter((_, i) => i !== index);
    if (queue.length === 0) {
      this.setState({
        queue: [],
        currentIndex: -1,
        currentTrack: null,
        isPlaying: false,
        isLoading: false,
      });
      return;
    }
    let currentIndex = this.state.currentIndex;
    if (index < currentIndex) currentIndex -= 1;
    else if (index === currentIndex) currentIndex = Math.min(currentIndex, queue.length - 1);
    this.setState({
      queue,
      currentIndex,
      currentTrack: queue[currentIndex],
    });
  }

  clearSourceNotice(): void {
    this.setState({ sourceNotice: undefined });
  }

  private handleBackendStatus(status: BackendPlaybackStatus): void {
    const patch: Partial<PlayerEngineState> = {
      positionMs: status.positionMs,
      isPlaying: status.isPlaying,
    };
    if (status.durationMs > 0) patch.durationMs = status.durationMs;
    this.setState(patch);
    if (status.didJustFinish) {
      void this.handleTrackEnded();
      return;
    }
    if (status.isPlaying && this.resolver && !this.state.isLoading) {
      const duration = status.durationMs > 0 ? status.durationMs : this.state.durationMs;
      const remaining = duration > 0 ? duration - status.positionMs : Number.POSITIVE_INFINITY;
      if (status.positionMs >= 5000 && remaining <= 30_000) {
        this.maybePrefetchNextTrack();
      }
    }
  }

  /**
   * Quietly pre-resolves the next sequential track's play URL shortly before the
   * current track ends so background track transitions (especially on iOS) have
   * near-zero resolution latency.
   */
  private maybePrefetchNextTrack(): void {
    if (!this.resolver) return;
    const { queue, currentIndex, shuffle, repeatMode } = this.state;
    if (queue.length <= 1 || shuffle || repeatMode === 'one') return;
    const nextIndex = currentIndex + 1 < queue.length
      ? currentIndex + 1
      : repeatMode === 'all'
        ? 0
        : -1;
    if (nextIndex < 0 || nextIndex === currentIndex) return;
    const candidate = queue[nextIndex];
    if (!candidate) return;
    if (
      this.prefetchedTrackKey === candidate.canonicalKey ||
      this.prefetchingTrackKey === candidate.canonicalKey
    ) {
      return;
    }
    const existingUrl = candidate.primaryBinding.playUrl;
    const expiresAt = candidate.primaryBinding.expiresAt;
    const now = this.now();
    if (existingUrl && (!expiresAt || expiresAt - now > 120_000)) {
      this.prefetchedTrackKey = candidate.canonicalKey;
      return;
    }

    const targetKey = candidate.canonicalKey;
    this.prefetchingTrackKey = targetKey;
    void this.resolver
      .resolvePlayback(candidate, { now, probe: false })
      .then((res) => {
        if (!res.ok) return;
        this.prefetchedTrackKey = targetKey;
        const idx = this.state.queue.findIndex((t) => t.canonicalKey === targetKey);
        if (idx >= 0) {
          const nextQueue = [...this.state.queue];
          nextQueue[idx] = res.track;
          this.state = { ...this.state, queue: nextQueue };
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (this.prefetchingTrackKey === targetKey) {
          this.prefetchingTrackKey = null;
        }
      });
  }

  private async handleTrackEnded(): Promise<void> {
    await this.next({ auto: true });
  }

  private async handleBackendError(error: Error): Promise<void> {
    const track = this.state.currentTrack;
    if (!track) {
      this.setState({ error: error.message, isPlaying: false });
      return;
    }
    if (!this.resolver) {
      this.setState({ error: error.message, isPlaying: false });
      return;
    }
    const currentBinding = track.primaryBinding;
    this.setState({ isLoading: true, isPlaying: false });
    const result = await this.resolver.handlePlaybackFailure(
      track,
      currentBinding,
      'decode_error',
      { now: this.now() },
    );
    if (!result.ok) {
      const msg = result.message ?? error.message;
      this.setState({
        isLoading: false,
        isPlaying: false,
        error: msg,
      });
      this.onPlaybackFailed?.(track, msg);
      return;
    }
    this.updateTrackInQueue(result.track);
    const uri = result.localUri ?? result.playUrl;
    if (!uri) {
      this.setState({ isLoading: false, error: error.message });
      this.onPlaybackFailed?.(track, error.message);
      return;
    }
    const generation = this.loadGeneration;
    const notice = this.noticeFromResult(result);
    this.setState({
      currentTrack: result.track,
      currentOrigin: result.origin,
      currentLocalUri: result.localUri,
      sourceNotice: notice ?? this.state.sourceNotice,
    });
    try {
      await this.backend.load(uri, {
        title: result.track.meta.title,
        artist: result.track.meta.artists.join(' / '),
        headers: result.origin === 'local' ? undefined : result.binding?.playHeaders,
      });
      if (generation !== this.loadGeneration) return;
      await this.backend.play();
      if (generation !== this.loadGeneration) return;
      this.loaded = true;
      this.setState({
        isPlaying: true,
        isLoading: false,
        sourceNotice: notice ?? this.state.sourceNotice,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setState({ isLoading: false, isPlaying: false, error: msg });
      this.onPlaybackFailed?.(result.track, msg);
    }
  }

  async setVolume(volume: number): Promise<void> {
    const clamped = Number.isFinite(volume)
      ? Math.max(0, Math.min(1, Math.round(volume * 100) / 100))
      : 1;
    const muted = clamped <= 0;
    if (clamped > 0) {
      this.lastNonZeroVolume = clamped;
    }
    this.setState({ volume: clamped, muted });
    await this.backend.setVolume?.(clamped);
  }

  async toggleMute(): Promise<void> {
    if (this.state.muted || this.state.volume <= 0) {
      const restored = this.lastNonZeroVolume > 0 ? this.lastNonZeroVolume : 0.5;
      this.setState({ volume: restored, muted: false });
      await this.backend.setVolume?.(restored);
      return;
    }
    this.lastNonZeroVolume = this.state.volume;
    this.setState({ muted: true });
    await this.backend.setVolume?.(0);
  }

  async dispose(): Promise<void> {
    this.loadGeneration += 1;
    await this.backend.unload().catch(() => undefined);
    this.loaded = false;
    this.setState({ isPlaying: false, isLoading: false });
  }
}

// Helper kept for consumers needing binding equality checks.
export { bindingIdentity };
