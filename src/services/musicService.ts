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

const LYRICS_CACHE_MAX = 120;
const lyricsCache = new Map<string, string>();
const inFlightLyrics = new Map<string, Promise<string | null>>();

function getLyricsCacheKey(track: UnifiedTrack): string {
  return [
    track.canonicalKey,
    track.primaryBinding.providerId,
    track.primaryBinding.sourceTrackId,
    track.meta.lrcUrl ?? '',
  ].join('::');
}

function cacheLyrics(key: string, text: string): void {
  const normalized = text.trim();
  if (!normalized) return;
  if (lyricsCache.has(key)) {
    lyricsCache.delete(key);
  }
  lyricsCache.set(key, text);
  if (lyricsCache.size > LYRICS_CACHE_MAX) {
    const oldestKey = lyricsCache.keys().next().value;
    if (oldestKey !== undefined) {
      lyricsCache.delete(oldestKey);
    }
  }
}

export function getCachedLyricsForTrack(track: UnifiedTrack | null | undefined): string | null {
  if (!track) return null;
  const key = getLyricsCacheKey(track);
  const hit = lyricsCache.get(key);
  if (!hit) return null;
  // Refresh LRU order.
  lyricsCache.delete(key);
  lyricsCache.set(key, hit);
  return hit;
}

export function primeLyricsCacheForTrack(
  track: UnifiedTrack | null | undefined,
  text: string | null | undefined,
): void {
  if (!track || !text) return;
  cacheLyrics(getLyricsCacheKey(track), text);
}

async function fetchLyricsUrlWithTimeout(url: string, timeoutMs = 6000): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    const text = await res.text();
    return text.trim() ? text : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function getLyricsForTrack(track: UnifiedTrack): Promise<string | null> {
  const key = getLyricsCacheKey(track);
  const cached = getCachedLyricsForTrack(track);
  if (cached) return cached;

  const existing = inFlightLyrics.get(key);
  if (existing) return existing;

  const task = (async (): Promise<string | null> => {
    const aggregator = getAggregator();
    const tryBinding = async (binding: SourceBinding): Promise<string | null> => {
      try {
        const text = await aggregator.getLyrics(binding);
        return text && text.trim() ? text : null;
      } catch {
        return null;
      }
    };

    const fromPrimary = await tryBinding(track.primaryBinding);
    if (fromPrimary) {
      cacheLyrics(key, fromPrimary);
      return fromPrimary;
    }

    if (track.meta.lrcUrl) {
      const fromUrl = await fetchLyricsUrlWithTimeout(track.meta.lrcUrl);
      if (fromUrl) {
        cacheLyrics(key, fromUrl);
        return fromUrl;
      }
    }

    const seen = new Set<string>([
      `${track.primaryBinding.providerId}::${track.primaryBinding.sourceTrackId}`,
    ]);
    for (const binding of track.bindings ?? []) {
      const bid = `${binding.providerId}::${binding.sourceTrackId}`;
      if (seen.has(bid)) continue;
      seen.add(bid);
      const fromFallback = await tryBinding(binding);
      if (fromFallback) {
        cacheLyrics(key, fromFallback);
        return fromFallback;
      }
    }

    return null;
  })();

  inFlightLyrics.set(key, task);
  try {
    return await task;
  } finally {
    if (inFlightLyrics.get(key) === task) {
      inFlightLyrics.delete(key);
    }
  }
}

export async function resolveBindingPlayUrl(binding: SourceBinding): Promise<SourceBinding> {
  const aggregator = getAggregator();
  return aggregator.resolvePlayUrl(binding);
}
