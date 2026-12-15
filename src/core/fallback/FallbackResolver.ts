import type { SourceBinding, UnifiedTrack } from '../models';
import type { SourceAggregator } from '../sources/SourceAggregator';
import type { SourceHealthTracker } from './SourceHealthTracker';
import { PlaybackValidator, type PlaybackFailureReason } from './PlaybackValidator';
import { TrackMatcher } from './TrackMatcher';

export type PlaybackOrigin = 'local' | 'cached-binding' | 'cross-source' | 'none';

export interface ResolvedPlayback {
  ok: boolean;
  origin: PlaybackOrigin;
  track: UnifiedTrack;
  binding?: SourceBinding;
  playUrl?: string;
  localUri?: string;
  switched: boolean;
  providerName?: string;
  message?: string;
  failureReason?: PlaybackFailureReason;
}

export interface ResolvePlaybackOptions {
  now?: number;
  excludeBindingKeys?: string[];
  /** Override whether to probe URLs over HTTP. Defaults to validator.hasFetch. */
  probe?: boolean;
  skipLocal?: boolean;
  /** Override whether automatic source fallback is allowed for this call. */
  allowFallback?: boolean;
  signal?: AbortSignal;
}

export interface FallbackResolverOptions {
  aggregator?: SourceAggregator;
  /** Alternative cross-source search provider (mainly for tests). */
  search?: (query: string) => Promise<UnifiedTrack[]>;
  health: SourceHealthTracker;
  validator?: PlaybackValidator;
  matcher?: TrackMatcher;
  now?: () => number;
  /** Dynamic toggle controlling whether fallback to backup/cross-source bindings is allowed. */
  isAutoFallbackEnabled?: () => boolean;
  /** Returns a local offline URI when the track has been downloaded. */
  getLocalUri?: (track: UnifiedTrack) => Promise<string | null> | string | null;
  onTrackUpdated?: (
    track: UnifiedTrack,
    change: { reason: 'auto-switch'; providerId: string },
  ) => void;
  providerNames?: Record<string, string>;
}

export function bindingIdentity(binding: SourceBinding): string {
  return `${binding.providerId}::${binding.sourceTrackId}::${binding.subSource ?? ''}`;
}

/**
 * Four-layer playback resilience:
 * 1. Local offline file first.
 * 2. Cached bindings of the same track, ordered by source health.
 * 3. Cross-source re-search with weighted similarity matching.
 * 4. Persist the new primary binding and notify listeners for sync.
 */
export class FallbackResolver {
  private readonly aggregator?: SourceAggregator;
  private readonly searchFn?: (query: string) => Promise<UnifiedTrack[]>;
  private readonly health: SourceHealthTracker;
  private readonly validator: PlaybackValidator;
  private readonly matcher: TrackMatcher;
  private readonly now: () => number;
  private readonly isAutoFallbackEnabled: () => boolean;
  private readonly getLocalUri?: (track: UnifiedTrack) => Promise<string | null> | string | null;
  private readonly onTrackUpdated?: FallbackResolverOptions['onTrackUpdated'];
  private readonly providerNames: Record<string, string>;

  constructor(options: FallbackResolverOptions) {
    this.aggregator = options.aggregator;
    this.searchFn = options.search;
    this.health = options.health;
    this.validator = options.validator ?? new PlaybackValidator({ now: options.now });
    this.matcher = options.matcher ?? new TrackMatcher();
    this.now = options.now ?? (() => Date.now());
    this.isAutoFallbackEnabled = options.isAutoFallbackEnabled ?? (() => true);
    this.getLocalUri = options.getLocalUri;
    this.onTrackUpdated = options.onTrackUpdated;
    this.providerNames = options.providerNames ?? {};
  }

  private isFallbackAllowed(options: ResolvePlaybackOptions): boolean {
    return options.allowFallback ?? this.isAutoFallbackEnabled();
  }

  getValidator(): PlaybackValidator {
    return this.validator;
  }

  getHealth(): SourceHealthTracker {
    return this.health;
  }

  private providerName(providerId: string): string {
    return (
      this.providerNames[providerId] ??
      this.aggregator?.getProviderName(providerId) ??
      providerId
    );
  }

  private orderBindings(bindings: SourceBinding[], primary: SourceBinding): SourceBinding[] {
    const providerIds = bindings.map((b) => b.providerId);
    const ranked = this.health.rankProviders([...new Set(providerIds)]);
    const rankIndex = new Map(ranked.map((id, idx) => [id, idx]));
    const primaryId = bindingIdentity(primary);
    return [...bindings].sort((a, b) => {
      const aPrimary = bindingIdentity(a) === primaryId ? 0 : 1;
      const bPrimary = bindingIdentity(b) === primaryId ? 0 : 1;
      if (aPrimary !== bPrimary) return aPrimary - bPrimary;
      const ra = rankIndex.get(a.providerId) ?? Number.MAX_SAFE_INTEGER;
      const rb = rankIndex.get(b.providerId) ?? Number.MAX_SAFE_INTEGER;
      if (ra !== rb) return ra - rb;
      return (a.latencyMs ?? Number.MAX_SAFE_INTEGER) - (b.latencyMs ?? Number.MAX_SAFE_INTEGER);
    });
  }

  private async checkBinding(
    track: UnifiedTrack,
    binding: SourceBinding,
    options: ResolvePlaybackOptions,
    now: number,
  ): Promise<{ ok: boolean; binding: SourceBinding; reason?: PlaybackFailureReason; detail?: string }> {
    let candidate = binding;
    const probe = options.probe ?? this.validator.hasFetch;

    // Refresh missing or expired URLs through the adapter when possible.
    if ((!candidate.playUrl || this.validator.isExpired(candidate, now)) && this.aggregator) {
      try {
        candidate = await this.aggregator.resolvePlayUrl(candidate, { signal: options.signal });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, binding: candidate, reason: 'network_error', detail: message };
      }
    }

    const context = {
      now,
      expectedDurationMs: track.meta.durationMs,
      signal: options.signal,
    };
    const validation = probe
      ? await this.validator.probeBinding(candidate, context)
      : this.validator.validateBinding(candidate, context);

    if (!validation.valid) {
      const reason = validation.reason ?? 'http_error';
      if (reason !== 'expired' && reason !== 'missing_url') {
        this.health.recordFailure(candidate.providerId);
      }
      return { ok: false, binding: candidate, reason, detail: validation.detail };
    }

    const verified: SourceBinding = {
      ...candidate,
      verifiedAt: now,
      latencyMs: candidate.latencyMs ?? binding.latencyMs,
    };
    if (probe) this.health.recordSuccess(verified.providerId);
    return { ok: true, binding: verified };
  }

  async resolvePlayback(
    track: UnifiedTrack,
    options: ResolvePlaybackOptions = {},
  ): Promise<ResolvedPlayback> {
    const now = options.now ?? this.now();
    const excluded = new Set(options.excludeBindingKeys ?? []);
    const allowFallback = this.isFallbackAllowed(options);

    // Layer 1: local offline file first.
    if (!options.skipLocal && this.getLocalUri) {
      try {
        const localUri = await this.getLocalUri(track);
        if (localUri) {
          return {
            ok: true,
            origin: 'local',
            track,
            localUri,
            switched: false,
            message: '正在播放本地离线文件',
          };
        }
      } catch {
        // Local lookup failures must never block online playback.
      }
    }

    // Layer 2: cached bindings ordered by health (primary only when autoFallback is disabled).
    const isImportedPlaceholder =
      track.primaryBinding.providerId === 'imported' &&
      track.bindings.every((b) => b.providerId === 'imported');
    const ordered = allowFallback
      ? this.orderBindings(track.bindings, track.primaryBinding)
      : [track.primaryBinding];
    let lastReason: PlaybackFailureReason | undefined;
    let lastDetail: string | undefined;

    for (const binding of ordered) {
      let effectiveBinding = binding;
      if (binding.providerId === 'imported') {
        // Legacy imported Netease tracks can be resolved directly via meting_mirror.
        if (
          /^netease:\d+$/.test(binding.sourceTrackId) &&
          this.aggregator?.getAdapter('meting_mirror')
        ) {
          effectiveBinding = {
            ...binding,
            providerId: 'meting_mirror',
            subSource: 'netease',
          };
        } else {
          continue;
        }
      }
      if (excluded.has(bindingIdentity(effectiveBinding))) continue;
      if (!this.health.isAvailable(effectiveBinding.providerId)) {
        lastReason = lastReason ?? 'http_error';
        lastDetail = `Circuit open for ${effectiveBinding.providerId}`;
        continue;
      }
      const checked = await this.checkBinding(track, effectiveBinding, options, now);
      if (!checked.ok) {
        lastReason = checked.reason ?? lastReason;
        lastDetail = checked.detail ?? lastDetail;
        continue;
      }
      const selected = checked.binding;
      const isPrimary =
        binding.providerId !== 'imported' &&
        bindingIdentity(selected) === bindingIdentity(track.primaryBinding);
      const providerName = this.providerName(selected.providerId);
      const updatedBindings = [
        selected,
        ...track.bindings.filter(
          (b) => b.providerId !== 'imported' && bindingIdentity(b) !== bindingIdentity(selected),
        ),
      ];
      const updatedTrack: UnifiedTrack = {
        ...track,
        primaryBinding: selected,
        bindings: updatedBindings,
      };
      if (!isPrimary) {
        this.onTrackUpdated?.(updatedTrack, {
          reason: 'auto-switch',
          providerId: selected.providerId,
        });
      }
      return {
        ok: true,
        origin: 'cached-binding',
        track: updatedTrack,
        binding: selected,
        playUrl: selected.playUrl,
        switched: !isPrimary,
        providerName,
        message: isPrimary ? undefined : `已自动切换至 ${providerName}`,
      };
    }

    // Layer 3: cross-source re-search with similarity matching.
    // Imported playlist tracks without concrete bindings always resolve on first play.
    const canSearchCrossSource = allowFallback || isImportedPlaceholder;
    const search = canSearchCrossSource
      ? (this.searchFn ?? (this.aggregator ? (q: string) => this.aggregator!.search(q) : null))
      : null;
    if (search) {
      const cleanTitle = track.meta.title
        .replace(/[（(\[【][^）)\]】]*[）)\]】]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim() || track.meta.title;
      const primaryArtist = (track.meta.artists[0] ?? '')
        .replace(/未知歌手|unknown artist/i, '')
        .trim();
      const queries = [
        [cleanTitle, primaryArtist].filter(Boolean).join(' '),
      ];
      if (primaryArtist && cleanTitle.length >= 2 && cleanTitle !== queries[0]) {
        queries.push(cleanTitle);
      }

      for (let round = 0; round < queries.length; round += 1) {
        const query = queries[round];
        let candidates: UnifiedTrack[] = [];
        try {
          candidates = await search(query);
        } catch {
          candidates = [];
        }

        const scored: Array<{
          result: UnifiedTrack;
          binding: SourceBinding;
          total: number;
        }> = [];
        for (const result of candidates) {
          const match = this.matcher.score(track.meta, result.meta);
          const acceptable =
            match.total >= this.matcher.threshold ||
            (round > 0 &&
              match.total >= 0.55 &&
              match.titleScore >= 0.85 &&
              match.penalty === 0);
          if (!acceptable) continue;
          for (const binding of result.bindings) {
            if (excluded.has(bindingIdentity(binding))) continue;
            if (!this.health.isAvailable(binding.providerId)) continue;
            scored.push({ result, binding, total: match.total });
          }
        }
        scored.sort((a, b) => b.total - a.total);

        for (const entry of scored) {
          const checked = await this.checkBinding(track, entry.binding, options, now);
          if (!checked.ok) {
            lastReason = checked.reason ?? lastReason;
            lastDetail = checked.detail ?? lastDetail;
            continue;
          }
          const newBinding = checked.binding;
          const providerName = this.providerName(newBinding.providerId);
          const mergedBindings: SourceBinding[] = [newBinding];
          const seen = new Set<string>([bindingIdentity(newBinding)]);
          for (const b of [...entry.result.bindings, ...track.bindings]) {
            if (b.providerId === 'imported') continue;
            const id = bindingIdentity(b);
            if (seen.has(id)) continue;
            seen.add(id);
            mergedBindings.push(b);
          }
          const mergedMeta = {
            ...track.meta,
            album: track.meta.album ?? entry.result.meta.album,
            coverUrl: track.meta.coverUrl ?? entry.result.meta.coverUrl,
            lrcUrl: track.meta.lrcUrl ?? entry.result.meta.lrcUrl,
            durationMs:
              track.meta.durationMs > 0 ? track.meta.durationMs : entry.result.meta.durationMs,
          };
          const updatedTrack: UnifiedTrack = {
            ...track,
            meta: mergedMeta,
            primaryBinding: newBinding,
            bindings: mergedBindings,
          };
          this.onTrackUpdated?.(updatedTrack, {
            reason: 'auto-switch',
            providerId: newBinding.providerId,
          });
          return {
            ok: true,
            origin: 'cross-source',
            track: updatedTrack,
            binding: newBinding,
            playUrl: newBinding.playUrl,
            switched: true,
            providerName,
            message: `已自动切换至 ${providerName}`,
          };
        }
      }
    }

    return {
      ok: false,
      origin: 'none',
      track,
      switched: false,
      failureReason: lastReason ?? 'missing_url',
      message:
        lastDetail ??
        (allowFallback ? '所有音源均不可用' : '当前音源不可用（自动换源已关闭）'),
    };
  }

  /**
   * Called by the player when the backend reports a decode/playback error.
   * Penalizes the source health and retries with that binding excluded.
   */
  async handlePlaybackFailure(
    track: UnifiedTrack,
    failedBinding: SourceBinding,
    reason: PlaybackFailureReason = 'decode_error',
    options: ResolvePlaybackOptions = {},
  ): Promise<ResolvedPlayback> {
    this.health.recordFailure(failedBinding.providerId);
    const excluded = new Set(options.excludeBindingKeys ?? []);
    excluded.add(bindingIdentity(failedBinding));
    const cleanedBindings = track.bindings.map((b) =>
      bindingIdentity(b) === bindingIdentity(failedBinding)
        ? { ...b, expiresAt: options.now ?? this.now() }
        : b,
    );
    const updated: UnifiedTrack = { ...track, bindings: cleanedBindings };
    if (!this.isFallbackAllowed(options)) {
      return {
        ok: false,
        origin: 'none',
        track: updated,
        switched: false,
        failureReason: reason,
        message: '当前音源播放失败（自动换源已关闭）',
      };
    }
    return this.resolvePlayback(updated, {
      ...options,
      excludeBindingKeys: [...excluded],
      skipLocal: options.skipLocal,
    });
  }
}
