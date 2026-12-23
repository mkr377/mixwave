import * as FileSystem from 'expo-file-system';
import type { QualityLevel, SourceBinding, UnifiedTrack } from '../core/models';
import {
  DownloadManager,
  type ResolvedDownloadSource,
} from '../core/download/DownloadManager';
import { ExpoFileStore } from '../core/download/ExpoFileStore';
import { FallbackResolver } from '../core/fallback/FallbackResolver';
import { PlaybackValidator } from '../core/fallback/PlaybackValidator';
import { webFileStore } from '../platform/webDownloadStore';
import { useDownloadStore } from '../store/downloadStore';
import { useSettingsStore } from '../store/settingsStore';
import {
  dynamicAggregator,
  getAggregator,
  getHealthTracker,
  getLyricsForTrack,
} from './musicService';

let manager: DownloadManager | null = null;
let fallbackResolver: FallbackResolver | null = null;

function isWebRuntime(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

export function getDownloadRootDir(): string {
  if (isWebRuntime()) {
    return '/web-downloads/mixwave';
  }
  const base = FileSystem.documentDirectory ?? 'file:///data/user/0/com.mixwave.app/files/';
  return `${base.replace(/\/+$/, '')}/mixwave`;
}

function getDownloadFallbackResolver(): FallbackResolver {
  if (!fallbackResolver) {
    fallbackResolver = new FallbackResolver({
      aggregator: dynamicAggregator,
      health: getHealthTracker(),
      validator: new PlaybackValidator({
        fetchImpl: typeof fetch === 'function' ? fetch.bind(globalThis) : undefined,
      }),
      isAutoFallbackEnabled: () => true,
    });
  }
  return fallbackResolver;
}

const RESOLVE_BINDING_TIMEOUT_MS = 5000;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(null);
      });
  });
}

async function resolveBindingForDownload(
  binding: SourceBinding,
  quality: QualityLevel,
): Promise<ResolvedDownloadSource | null> {
  // Fast path: reuse an existing unexpired HTTP(S) playUrl when quality matches
  // (e.g. downloading the currently playing track without an extra network roundtrip).
  const isUnexpired = !binding.expiresAt || binding.expiresAt > Date.now() + 60_000;
  if (
    binding.playUrl &&
    /^https?:\/\//i.test(binding.playUrl) &&
    isUnexpired &&
    (binding.quality === quality || binding.quality === 'unknown')
  ) {
    return {
      playUrl: binding.playUrl,
      quality: binding.quality !== 'unknown' ? binding.quality : quality,
      headers: binding.playHeaders,
    };
  }

  const aggregator = getAggregator();
  const adapter = aggregator.getAdapter(binding.providerId);
  if (!adapter) {
    return binding.playUrl
      ? { playUrl: binding.playUrl, quality: binding.quality !== 'unknown' ? binding.quality : quality }
      : null;
  }
  try {
    const request: SourceBinding = { ...binding, playUrl: undefined, quality };
    const resolved = adapter.resolvePlayUrl
      ? await withTimeout(adapter.resolvePlayUrl(request), RESOLVE_BINDING_TIMEOUT_MS)
      : request;
    if (!resolved?.playUrl) return null;
    return {
      playUrl: resolved.playUrl,
      quality: resolved.quality !== 'unknown' ? resolved.quality : quality,
      headers: resolved.playHeaders,
    };
  } catch {
    return null;
  }
}

async function resolveDownloadUrl(
  binding: SourceBinding,
  quality: QualityLevel,
  track: UnifiedTrack,
): Promise<ResolvedDownloadSource | null> {
  // 1. Try primary binding and all other existing bindings on the track.
  const seen = new Set<string>();
  const candidates: SourceBinding[] = [];
  for (const item of [binding, ...(track.bindings ?? [])]) {
    const id = `${item.providerId}:${item.sourceTrackId}`;
    if (seen.has(id)) continue;
    seen.add(id);
    candidates.push(item);
  }

  if (candidates.length === 1) {
    const resolved = await resolveBindingForDownload(candidates[0], quality);
    if (resolved?.playUrl) {
      return { ...resolved, coverUrl: track.meta.coverUrl };
    }
  } else if (candidates.length > 1) {
    // Race all candidate bindings for this quality tier in parallel so one slow
    // or blocked provider never stalls the download start for 5-15 seconds.
    const raced = await new Promise<ResolvedDownloadSource | null>((resolve) => {
      let remaining = candidates.length;
      let settled = false;
      for (const candidate of candidates) {
        void resolveBindingForDownload(candidate, quality).then((res) => {
          if (settled) return;
          if (res?.playUrl) {
            settled = true;
            resolve(res);
            return;
          }
          remaining -= 1;
          if (remaining === 0) resolve(null);
        });
      }
    });
    if (raced?.playUrl) {
      return { ...raced, coverUrl: track.meta.coverUrl };
    }
  }

  // 2. Only trigger full cross-provider fallback search on the final downgrade tier
  // ('128k') or when the track has no existing bindings. Otherwise let DownloadManager
  // quickly downgrade across existing bindings (flac -> 320k -> 128k) without wasting
  // 5-15s running cross-provider search+probing on every single quality step.
  if (candidates.length > 0 && quality !== '128k') {
    return null;
  }

  try {
    const fallback = await getDownloadFallbackResolver().resolvePlayback(track, {
      skipLocal: true,
      allowFallback: true,
    });
    if (fallback.ok && fallback.playUrl && /^https?:\/\//i.test(fallback.playUrl)) {
      return {
        playUrl: fallback.playUrl,
        quality:
          fallback.binding?.quality && fallback.binding.quality !== 'unknown'
            ? fallback.binding.quality
            : quality,
        coverUrl: fallback.track.meta.coverUrl ?? track.meta.coverUrl,
        headers: fallback.binding?.playHeaders,
      };
    }
  } catch {
    // Ignore fallback resolver errors; DownloadManager will report failure.
  }

  return null;
}

export function getDownloadManager(): DownloadManager {
  if (manager) return manager;
  manager = new DownloadManager({
    fileStore: isWebRuntime() ? webFileStore : new ExpoFileStore(),
    rootDir: getDownloadRootDir(),
    qualityPreference: useSettingsStore.getState().qualityPreference,
    concurrency: 3,
    maxRetries: 2,
    resolveUrl: resolveDownloadUrl,
    lrcLoader: (track) => getLyricsForTrack(track),
    onChange: (records) => {
      useDownloadStore.getState().setRecords(records);
    },
  });
  useDownloadStore.getState().setRecords(manager.listDownloads());
  void manager.hydrate();
  return manager;
}

export function hydrateDownloads(): Promise<void> {
  return getDownloadManager()
    .hydrate()
    .then(() => undefined);
}

export function syncDownloadQualityPreference(): void {
  if (manager) {
    manager.setQualityPreference(useSettingsStore.getState().qualityPreference);
  }
}
