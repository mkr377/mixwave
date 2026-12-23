import type { SourceBinding, TrackMeta, UnifiedTrack } from '../models';
import type { SourceHealthTracker } from '../fallback/SourceHealthTracker';
import {
  registerSignalTimeout,
  type SourceAdapter,
  type SourceSearchResult,
} from './adapter';
import { buildCanonicalKey } from './fingerprint';

export interface SourceAggregatorOptions {
  timeoutMs?: number;
  defaultLimit?: number;
  healthTracker?: SourceHealthTracker;
  /** Duration tolerance for merging same-fingerprint results across sources. */
  durationToleranceMs?: number;
}

export interface AggregatedSearchOptions {
  limit?: number;
  /** Restrict to these provider ids (still respects enabled adapters). */
  providers?: string[];
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface AggregatorFailure {
  providerId: string;
  message: string;
  timedOut: boolean;
}

export interface AggregatedSearchResponse {
  tracks: UnifiedTrack[];
  failures: AggregatorFailure[];
  providerCounts: Record<string, number>;
}

function bindingKey(b: SourceBinding): string {
  return `${b.providerId}::${b.sourceTrackId}::${b.subSource ?? ''}`;
}

function mergeBinding(existing: SourceBinding, incoming: SourceBinding): SourceBinding {
  return {
    ...existing,
    ...Object.fromEntries(Object.entries(incoming).filter(([, v]) => v !== undefined)),
    // Keep better-known quality or URL if incoming lacks them.
    quality: incoming.quality !== 'unknown' ? incoming.quality : existing.quality,
    playUrl: incoming.playUrl ?? existing.playUrl,
  };
}

function mergeMeta(base: TrackMeta, incoming: TrackMeta): TrackMeta {
  return {
    title: base.title || incoming.title,
    artists: base.artists.length > 0 ? base.artists : incoming.artists,
    album: base.album ?? incoming.album,
    durationMs: base.durationMs > 0 ? base.durationMs : incoming.durationMs,
    coverUrl: base.coverUrl ?? incoming.coverUrl,
    lrcUrl: base.lrcUrl ?? incoming.lrcUrl,
  };
}

export class SourceAggregator {
  private readonly adapters: SourceAdapter[];
  private readonly timeoutMs: number;
  private readonly defaultLimit: number;
  private readonly health?: SourceHealthTracker;
  private readonly durationToleranceMs: number;

  constructor(adapters: SourceAdapter[], options: SourceAggregatorOptions = {}) {
    this.adapters = [...adapters].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
    this.timeoutMs = options.timeoutMs ?? 4000;
    this.defaultLimit = options.defaultLimit ?? 10;
    this.health = options.healthTracker;
    this.durationToleranceMs = options.durationToleranceMs ?? 5000;
  }

  getAdapters(): SourceAdapter[] {
    return [...this.adapters];
  }

  getAdapter(providerId: string): SourceAdapter | undefined {
    return this.adapters.find((a) => a.id === providerId);
  }

  getProviderName(providerId: string): string {
    return this.getAdapter(providerId)?.name ?? providerId;
  }

  private runSearch(
    adapter: SourceAdapter,
    query: string,
    limit: number,
    timeoutMs: number,
    externalSignal?: AbortSignal,
  ): Promise<SourceSearchResult[]> {
    const controller = new AbortController();
    registerSignalTimeout(controller.signal, timeoutMs);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    };
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    return new Promise<SourceSearchResult[]>((resolve, reject) => {
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        controller.abort();
        cleanup();
        const error = new Error(`Source ${adapter.id} timed out after ${timeoutMs}ms`);
        error.name = 'TimeoutError';
        reject(error);
      }, timeoutMs);
      adapter
        .search(query, { limit, signal: controller.signal })
        .then((results) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(results);
        })
        .catch((err) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err instanceof Error ? err : new Error(String(err)));
        });
    });
  }

  async searchDetailed(
    query: string,
    options: AggregatedSearchOptions = {},
  ): Promise<AggregatedSearchResponse> {
    const trimmed = query.trim();
    if (!trimmed) return { tracks: [], failures: [], providerCounts: {} };
    const limit = options.limit ?? this.defaultLimit;
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    const allowedProviders = options.providers ? new Set(options.providers) : null;

    const candidateAdapters = this.adapters.filter((adapter) => {
      if (allowedProviders && !allowedProviders.has(adapter.id)) return false;
      return true;
    });
    const healthyAdapters = candidateAdapters.filter(
      (adapter) => !this.health || this.health.isAvailable(adapter.id),
    );
    const activeAdapters =
      healthyAdapters.length > 0 ? healthyAdapters : candidateAdapters;

    const settled = await Promise.allSettled(
      activeAdapters.map(async (adapter) => {
        const startedAt = Date.now();
        try {
          const results = await this.runSearch(adapter, trimmed, limit, timeoutMs, options.signal);
          const latencyMs = Date.now() - startedAt;
          this.health?.recordSuccess(adapter.id, latencyMs);
          return { adapter, results, latencyMs };
        } catch (err) {
          const latencyMs = Date.now() - startedAt;
          this.health?.recordFailure(adapter.id, latencyMs);
          throw err;
        }
      }),
    );

    const failures: AggregatorFailure[] = [];
    const providerCounts: Record<string, number> = {};
    const orderedResults: Array<{ adapter: SourceAdapter; results: SourceSearchResult[]; latencyMs: number }> = [];

    settled.forEach((entry, index) => {
      const adapter = activeAdapters[index];
      if (entry.status === 'fulfilled') {
        orderedResults.push(entry.value);
        providerCounts[adapter.id] = entry.value.results.length;
      } else {
        const err = entry.reason instanceof Error ? entry.reason : new Error(String(entry.reason));
        failures.push({
          providerId: adapter.id,
          message: err.message,
          timedOut: err.name === 'TimeoutError',
        });
        providerCounts[adapter.id] = 0;
      }
    });

    // Sort successful sources by adapter priority (highest first) so primary
    // bindings prefer user-configured / high-priority sources.
    orderedResults.sort((a, b) => (b.adapter.priority ?? 0) - (a.adapter.priority ?? 0));

    const tracks: UnifiedTrack[] = [];
    for (const { adapter, results, latencyMs } of orderedResults) {
      for (const result of results) {
        const meta: TrackMeta = {
          ...result.meta,
          title: result.meta.title.trim(),
          artists: result.meta.artists.length > 0 ? result.meta.artists : ['未知歌手'],
        };
        const canonicalKey = buildCanonicalKey(meta);
        const binding: SourceBinding = {
          ...result.binding,
          providerId: result.binding.providerId || adapter.id,
          latencyMs: result.binding.latencyMs ?? latencyMs,
        };
        const existing = tracks.find(
          (t) =>
            t.canonicalKey === canonicalKey &&
            (t.meta.durationMs <= 0 ||
              meta.durationMs <= 0 ||
              Math.abs(t.meta.durationMs - meta.durationMs) <= this.durationToleranceMs),
        );
        if (!existing) {
          tracks.push({
            canonicalKey,
            meta,
            primaryBinding: binding,
            bindings: [binding],
          });
          continue;
        }
        existing.meta = mergeMeta(existing.meta, meta);
        const idx = existing.bindings.findIndex((b) => bindingKey(b) === bindingKey(binding));
        if (idx >= 0) {
          existing.bindings[idx] = mergeBinding(existing.bindings[idx], binding);
        } else {
          existing.bindings.push(binding);
        }
      }
    }

    // Primary binding always mirrors the first (highest priority) binding.
    for (const track of tracks) {
      if (track.bindings.length > 0) {
        track.primaryBinding = track.bindings[0];
      }
    }

    return { tracks, failures, providerCounts };
  }

  async search(query: string, options: AggregatedSearchOptions = {}): Promise<UnifiedTrack[]> {
    const response = await this.searchDetailed(query, options);
    return response.tracks;
  }

  async resolvePlayUrl(
    binding: SourceBinding,
    options: { signal?: AbortSignal } = {},
  ): Promise<SourceBinding> {
    const adapter = this.getAdapter(binding.providerId);
    if (!adapter?.resolvePlayUrl) return binding;
    const startedAt = Date.now();
    try {
      const resolved = await adapter.resolvePlayUrl(binding, options);
      this.health?.recordSuccess(adapter.id, Date.now() - startedAt);
      return {
        ...binding,
        ...resolved,
        verifiedAt: resolved.verifiedAt ?? Date.now(),
      };
    } catch (err) {
      this.health?.recordFailure(adapter.id, Date.now() - startedAt);
      throw err;
    }
  }

  async getLyrics(binding: SourceBinding): Promise<string | null> {
    const adapter = this.getAdapter(binding.providerId);
    if (!adapter?.getLyrics) return null;
    try {
      return await adapter.getLyrics(binding);
    } catch {
      return null;
    }
  }
}
