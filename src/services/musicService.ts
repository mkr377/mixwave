import type { SourceBinding, UnifiedTrack } from '../core/models';
import { SourceHealthTracker } from '../core/fallback/SourceHealthTracker';
import {
  createAggregator,
  type ProviderConfig,
} from '../core/sources/factory';
import {
  SourceAggregator,
  type AggregatedSearchOptions,
  type AggregatedSearchResponse,
} from '../core/sources/SourceAggregator';
import { useSettingsStore } from '../store/settingsStore';
import { useSourceStore } from '../store/sourceStore';

const healthTracker = new SourceHealthTracker();
let cachedConfigKey = '';
let cachedAggregator: SourceAggregator | null = null;

export function getHealthTracker(): SourceHealthTracker {
  return healthTracker;
}

export function getAggregator(): SourceAggregator {
  const configs: ProviderConfig[] = useSettingsStore.getState().providers;
  const key = JSON.stringify(configs);
  if (!cachedAggregator || cachedConfigKey !== key) {
    cachedConfigKey = key;
    cachedAggregator = createAggregator(configs, {
      healthTracker,
      timeoutMs: 8000,
    });
  }
  return cachedAggregator;
}

/**
 * Proxy that always delegates to the current settings-driven aggregator so
 * long-lived services (FallbackResolver, DownloadManager) pick up changes.
 */
export const dynamicAggregator: SourceAggregator = new Proxy({} as SourceAggregator, {
  get(_target, prop) {
    const aggregator = getAggregator();
    const value = (aggregator as unknown as Record<PropertyKey, unknown>)[prop];
    if (typeof value === 'function') {
      return (value as (...args: unknown[]) => unknown).bind(aggregator);
    }
    return value;
  },
});

export async function searchTracks(
  query: string,
  options: AggregatedSearchOptions = {},
): Promise<AggregatedSearchResponse> {
  const aggregator = getAggregator();
  const response = await aggregator.searchDetailed(query, options);
  const providerIds = useSettingsStore
    .getState()
    .providers.filter((p) => p.enabled)
    .map((p) => p.id);
  const sourceStore = useSourceStore.getState();
  sourceStore.syncHealthFromTracker(healthTracker, providerIds);
  sourceStore.setSearchFailures(response.failures);
  return response;
}

export async function getLyricsForTrack(track: UnifiedTrack): Promise<string | null> {
  try {
    const aggregator = getAggregator();
    const fromAdapter = await aggregator.getLyrics(track.primaryBinding);
    if (fromAdapter) return fromAdapter;
  } catch {
    // Fall through to direct lrcUrl fetch.
  }
  if (track.meta.lrcUrl) {
    try {
      const res = await fetch(track.meta.lrcUrl);
      if (res.ok) return await res.text();
    } catch {
      // Ignore lyric fetch errors.
    }
  }
  return null;
}

export async function resolveBindingPlayUrl(binding: SourceBinding): Promise<SourceBinding> {
  const aggregator = getAggregator();
  return aggregator.resolvePlayUrl(binding);
}
