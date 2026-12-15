import * as FileSystem from 'expo-file-system';
import type { SourceBinding } from '../core/models';
import { DownloadManager } from '../core/download/DownloadManager';
import { ExpoFileStore } from '../core/download/ExpoFileStore';
import { webFileStore } from '../platform/webDownloadStore';
import { useDownloadStore } from '../store/downloadStore';
import { useSettingsStore } from '../store/settingsStore';
import { getAggregator, getLyricsForTrack } from './musicService';

let manager: DownloadManager | null = null;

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

async function resolveDownloadUrl(
  binding: SourceBinding,
  quality: '128k' | '320k' | 'flac' | 'unknown',
) {
  const aggregator = getAggregator();
  const adapter = aggregator.getAdapter(binding.providerId);
  if (!adapter) return null;
  const request: SourceBinding = { ...binding, playUrl: undefined, quality };
  const resolved = adapter.resolvePlayUrl
    ? await adapter.resolvePlayUrl(request)
    : request;
  if (!resolved.playUrl) return null;
  return {
    playUrl: resolved.playUrl,
    quality: resolved.quality !== 'unknown' ? resolved.quality : quality,
  };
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
