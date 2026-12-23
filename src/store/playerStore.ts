import { create } from 'zustand';
import type {
  PlaybackSourceNotice,
  RepeatMode,
  UnifiedTrack,
} from '../core/models';
import type { PlaybackOrigin } from '../core/fallback/FallbackResolver';
import type { PlayerEngineState } from '../core/player/AudioPlayerEngine';
import { isUnreliableCoverUrl } from '../utils/coverUrlCheck';

export interface PlayerState {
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
  showQueue: boolean;

  applyEngineState: (state: PlayerEngineState) => void;
  setQueue: (queue: UnifiedTrack[], currentIndex?: number) => void;
  setCurrentIndex: (index: number) => void;
  setPlaying: (isPlaying: boolean) => void;
  setPositionMs: (positionMs: number) => void;
  setDurationMs: (durationMs: number) => void;
  setRepeatMode: (mode: RepeatMode) => void;
  setShuffle: (shuffle: boolean) => void;
  setVolume: (volume: number) => void;
  setMuted: (muted: boolean) => void;
  setSourceNotice: (notice: PlaybackSourceNotice | undefined) => void;
  setShowQueue: (show: boolean) => void;
  updateTrack: (track: UnifiedTrack) => void;
  setTrackCover: (
    canonicalKey: string,
    coverUrl: string,
    options?: { force?: boolean },
  ) => void;
  setTrackCovers: (
    updates: Record<string, string>,
    options?: { force?: boolean },
  ) => void;
  reset: () => void;
}

const initialState = {
  queue: [] as UnifiedTrack[],
  currentIndex: -1,
  nextIndex: undefined as number | undefined,
  currentTrack: null as UnifiedTrack | null,
  isPlaying: false,
  isLoading: false,
  positionMs: 0,
  durationMs: 0,
  repeatMode: 'off' as RepeatMode,
  shuffle: false,
  volume: 1,
  muted: false,
  currentOrigin: undefined as PlaybackOrigin | undefined,
  currentLocalUri: undefined as string | undefined,
  sourceNotice: undefined as PlaybackSourceNotice | undefined,
  error: undefined as string | undefined,
  showQueue: false,
};

export const usePlayerStore = create<PlayerState>()((set) => ({
  ...initialState,

  applyEngineState: (state) =>
    set((prev) => {
      const sameQueue =
        prev.queue.length === state.queue.length &&
        prev.queue.every((item, idx) => item === state.queue[idx]);
      return {
        queue: sameQueue ? prev.queue : state.queue,
        currentIndex: state.currentIndex,
        nextIndex: state.nextIndex,
        currentTrack: state.currentTrack,
        isPlaying: state.isPlaying,
        isLoading: state.isLoading,
        positionMs: state.positionMs,
        durationMs: state.durationMs,
        repeatMode: state.repeatMode,
        shuffle: state.shuffle,
        volume: state.volume,
        muted: state.muted,
        currentOrigin: state.currentOrigin,
        currentLocalUri: state.currentLocalUri,
        sourceNotice: state.sourceNotice,
        error: state.error,
      };
    }),
  setQueue: (queue, currentIndex = 0) =>
    set({
      queue,
      currentIndex,
      currentTrack: queue[currentIndex] ?? null,
      durationMs: queue[currentIndex]?.meta.durationMs ?? 0,
      positionMs: 0,
    }),
  setCurrentIndex: (currentIndex) =>
    set((state) => ({
      currentIndex,
      currentTrack: state.queue[currentIndex] ?? null,
      positionMs: 0,
      durationMs: state.queue[currentIndex]?.meta.durationMs ?? 0,
    })),
  setPlaying: (isPlaying) => set({ isPlaying }),
  setPositionMs: (positionMs) => set({ positionMs }),
  setDurationMs: (durationMs) => set({ durationMs }),
  setRepeatMode: (repeatMode) => set({ repeatMode }),
  setShuffle: (shuffle) => set({ shuffle }),
  setVolume: (volume) => set({ volume }),
  setMuted: (muted) => set({ muted }),
  setSourceNotice: (sourceNotice) => set({ sourceNotice }),
  setShowQueue: (showQueue) => set({ showQueue }),
  updateTrack: (track) =>
    set((state) => ({
      queue: state.queue.map((t) =>
        t.canonicalKey === track.canonicalKey ? track : t,
      ),
      currentTrack:
        state.currentTrack?.canonicalKey === track.canonicalKey
          ? track
          : state.currentTrack,
    })),
  setTrackCover: (canonicalKey, coverUrl, options) => {
    const cleaned = coverUrl.trim();
    if (!cleaned) return;
    set((state) => {
      const force = Boolean(options?.force);
      const patch = (t: UnifiedTrack): UnifiedTrack =>
        t.canonicalKey === canonicalKey &&
        t.meta.coverUrl !== cleaned &&
        (force || isUnreliableCoverUrl(t.meta.coverUrl))
          ? { ...t, meta: { ...t.meta, coverUrl: cleaned } }
          : t;
      return {
        queue: state.queue.map(patch),
        currentTrack: state.currentTrack ? patch(state.currentTrack) : null,
      };
    });
  },
  setTrackCovers: (updates, options) =>
    set((state) => {
      const force = Boolean(options?.force);
      const patch = (t: UnifiedTrack): UnifiedTrack => {
        const next = updates[t.canonicalKey]?.trim();
        if (!next || t.meta.coverUrl === next) return t;
        if (!force && !isUnreliableCoverUrl(t.meta.coverUrl)) return t;
        return { ...t, meta: { ...t.meta, coverUrl: next } };
      };
      const queueChanged = state.queue.some((t) => patch(t) !== t);
      const currentChanged =
        state.currentTrack !== null && patch(state.currentTrack) !== state.currentTrack;
      if (!queueChanged && !currentChanged) return state;
      return {
        queue: queueChanged ? state.queue.map(patch) : state.queue,
        currentTrack: state.currentTrack ? patch(state.currentTrack) : null,
      };
    }),
  reset: () => set({ ...initialState }),
}));
