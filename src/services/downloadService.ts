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

async function resolveBindingForDownload(
  binding: SourceBinding,
  quality: QualityLevel,
): Promise<ResolvedDownloadSource | null> {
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
      ? await adapter.resolvePlayUrl(request)
      : request;
    if (!resolved.playUrl) return null;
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

  for (const candidate of candidates) {
    const resolved = await resolveBindingForDownload(candidate, quality);
    if (resolved?.playUrl) {
      return { ...resolved, coverUrl: track.meta.coverUrl };
    }
  }

  // 2. Fallback across all music providers using the same FallbackResolver as playback.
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
    // Ignore fallback resolver errors; DownloadManager will try lower quality or report failure.
  }

  return null;
}

export function getDownloadManager(): DownloadManager {
  if (manager) return manager;
  manager = new DownloadManager({
    fileStore: isWebRuntime() ? webFileStore : new ExpoFileStore(),
    rootDir: getDownloadRootDir(),
    qualityPreference: useSettingsStore.getState().qualityPreference,
    concurrency: 2,
    maxRetries: 2,
    resolveUrl: resolveDownloadUrl,
    lrcLoader: (track) => getLyricsForTrack(track),
    onChange: (records) => {
      useDownloadStore.getState().setRecords(records);
    },
  });
  useDownloadStore.getState().setRecords(manager.listDownloads());
  return manager;
}

export function syncDownloadQualityPreference(): void {
  if (manager) {
    manager.setQualityPreference(useSettingsStore.getState().qualityPreference);
  }
}
