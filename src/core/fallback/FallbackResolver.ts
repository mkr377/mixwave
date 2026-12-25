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
  /** Skip redundant HTTP HEAD probes for bindings verified within this window (ms). Defaults to 120_000. */
  recentVerifyTtlMs?: number;
  /** Cache confirmed-unplayable tracks briefly (ms) so repeated skips do not hammer upstream APIs into 429 rate limits. */
  unplayableCacheTtlMs?: number;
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
  private readonly recentVerifyTtlMs: number;
  private readonly unplayableCacheTtlMs: number;
  private readonly unplayableCache = new Map<
    string,
    { expiresAt: number; bindingsSig: string; message: string; failureReason: PlaybackFailureReason }
  >();
  private readonly verifiedBindingCache = new Map<
    string,
    { binding: SourceBinding; verifiedAt: number }
  >();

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
    this.recentVerifyTtlMs = options.recentVerifyTtlMs ?? 120_000;
    this.unplayableCacheTtlMs = options.unplayableCacheTtlMs ?? 0;
  }

  private bindingsSignature(track: UnifiedTrack): string {
    return [
      bindingIdentity(track.primaryBinding),
      ...track.bindings.map((b) => `${bindingIdentity(b)}:${b.playUrl ? '1' : '0'}`),
    ].join('|');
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

  private shouldPenalizeProvider(reason: PlaybackFailureReason): boolean {
    // Expired/missing URLs and VIP preview truncation are strictly per-track;
    // HTTP/network errors still record health (at most once per provider per resolve),
    // while the last-resort probe ensures a circuit-open provider never falsely skips
    // a genuinely playable track.
    return reason !== 'expired' && reason !== 'missing_url' && reason !== 'preview_truncated';
  }

  private async checkBinding(
    track: UnifiedTrack,
    binding: SourceBinding,
    options: ResolvePlaybackOptions,
    now: number,
    penalizedProviders?: Set<string>,
  ): Promise<{ ok: boolean; binding: SourceBinding; reason?: PlaybackFailureReason; detail?: string }> {
    let candidate = binding;
    const probe = options.probe ?? this.validator.hasFetch;
    let refreshedViaAdapter = false;
    const id = bindingIdentity(candidate);

    // Check in-memory recently verified binding cache first (survives setQueue resets).
    if (this.recentVerifyTtlMs > 0) {
      const cached = this.verifiedBindingCache.get(id);
      if (
        cached &&
        cached.binding.playUrl &&
        now >= cached.verifiedAt &&
        now - cached.verifiedAt < this.recentVerifyTtlMs &&
        !this.validator.isExpired(cached.binding, now) &&
        (!candidate.playUrl || candidate.playUrl === cached.binding.playUrl)
      ) {
        candidate = { ...candidate, ...cached.binding, verifiedAt: cached.verifiedAt };
      }
    }

    // Refresh missing or expired URLs through the adapter when possible.
    if ((!candidate.playUrl || this.validator.isExpired(candidate, now)) && this.aggregator) {
      try {
        candidate = await this.aggregator.resolvePlayUrl(candidate, { signal: options.signal });
        refreshedViaAdapter = true;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, binding: candidate, reason: 'network_error', detail: message };
      }
    }

    // Reuse recently verified, non-expired cached URLs without firing another HEAD probe
    // on every track switch (avoids CDN/gateway 429 rate-limit false negatives).
    const recentlyVerified =
      !refreshedViaAdapter &&
      Boolean(candidate.playUrl) &&
      !this.validator.isExpired(candidate, now) &&
      candidate.verifiedAt !== undefined &&
      now >= candidate.verifiedAt &&
      now - candidate.verifiedAt < this.recentVerifyTtlMs;

    const context = {
      now,
      expectedDurationMs: track.meta.durationMs,
      signal: options.signal,
    };
    let validation =
      probe && !recentlyVerified
        ? await this.validator.probeBinding(candidate, context)
        : this.validator.validateBinding(candidate, context);

    // If a cached (un-refreshed) playUrl failed probing (e.g. one-time CDN token or 403/429),
    // refresh the playUrl once through the adapter before giving up on this binding.
    if (!validation.valid && !refreshedViaAdapter && this.aggregator) {
      try {
        const refreshed = await this.aggregator.resolvePlayUrl(
          { ...candidate, playUrl: undefined, expiresAt: undefined, verifiedAt: undefined },
          { signal: options.signal },
        );
        if (refreshed.playUrl && refreshed.playUrl !== candidate.playUrl) {
          candidate = refreshed;
          refreshedViaAdapter = true;
          validation = probe
            ? await this.validator.probeBinding(candidate, context)
            : this.validator.validateBinding(candidate, context);
        }
      } catch {
        // Keep the original validation failure below.
      }
    }

    if (!validation.valid) {
      const reason = validation.reason ?? 'http_error';
      if (
        this.shouldPenalizeProvider(reason) &&
        (!penalizedProviders || !penalizedProviders.has(candidate.providerId))
      ) {
        penalizedProviders?.add(candidate.providerId);
        this.health.recordFailure(candidate.providerId);
      }
      return { ok: false, binding: candidate, reason, detail: validation.detail };
    }

    const verified: SourceBinding = {
      ...candidate,
      verifiedAt: recentlyVerified ? candidate.verifiedAt : now,
      latencyMs: candidate.latencyMs ?? binding.latencyMs,
    };
    if (this.recentVerifyTtlMs > 0 && verified.playUrl && verified.verifiedAt !== undefined) {
      this.verifiedBindingCache.set(bindingIdentity(verified), {
        binding: verified,
        verifiedAt: verified.verifiedAt,
      });
    }
    if (probe && !recentlyVerified) this.health.recordSuccess(verified.providerId);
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
          this.unplayableCache.delete(track.canonicalKey);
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

    const canUseUnplayableCache =
      this.unplayableCacheTtlMs > 0 &&
      allowFallback &&
      excluded.size === 0 &&
      !options.skipLocal;
    const currentBindingsSig = canUseUnplayableCache ? this.bindingsSignature(track) : '';
    if (canUseUnplayableCache) {
      const cachedFail = this.unplayableCache.get(track.canonicalKey);
      if (
        cachedFail &&
        cachedFail.expiresAt > now &&
        cachedFail.bindingsSig === currentBindingsSig
      ) {
        return {
          ok: false,
          origin: 'none',
          track,
          switched: false,
          failureReason: cachedFail.failureReason,
          message: cachedFail.message,
        };
      }
    }

    // Layer 2: cached bindings ordered by health (primary only when autoFallback is disabled).
    const isImportedPlaceholder =
      track.primaryBinding.providerId === 'imported' &&
      track.bindings.every((b) => b.providerId === 'imported');
    const ordered = allowFallback
      ? this.orderBindings(track.bindings, track.primaryBinding)
      : [track.primaryBinding];
    const penalizedProviders = new Set<string>();
    const skippedByCircuit: Array<{ original: SourceBinding; effective: SourceBinding }> = [];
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
        skippedByCircuit.push({ original: binding, effective: effectiveBinding });
        lastReason = lastReason ?? 'http_error';
        lastDetail = `Circuit open for ${effectiveBinding.providerId}`;
        continue;
      }
      const checked = await this.checkBinding(
        track,
        effectiveBinding,
        options,
        now,
        penalizedProviders,
      );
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
          const checked = await this.checkBinding(
            track,
            entry.binding,
            options,
            now,
            penalizedProviders,
          );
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

    // Last-resort probe: if all healthy sources failed, still give this track's own
    // circuit-skipped bindings one chance so a transient circuit trip from another
    // unplayable track never falsely skips a genuinely playable track.
    for (const { original, effective } of skippedByCircuit) {
      const checked = await this.checkBinding(
        track,
        effective,
        options,
        now,
        penalizedProviders,
      );
      if (!checked.ok) {
        lastReason = checked.reason ?? lastReason;
        lastDetail = checked.detail ?? lastDetail;
        continue;
      }
      const selected = checked.binding;
      const isPrimary =
        original.providerId !== 'imported' &&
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

    const failureReason = lastReason ?? 'missing_url';
    const failureMessage =
      lastDetail ??
      (allowFallback ? '所有音源均不可用' : '当前音源不可用（自动换源已关闭）');
    if (canUseUnplayableCache) {
      this.unplayableCache.set(track.canonicalKey, {
        expiresAt: now + this.unplayableCacheTtlMs,
        bindingsSig: currentBindingsSig,
        message: failureMessage,
        failureReason,
      });
    }

    return {
      ok: false,
      origin: 'none',
      track,
      switched: false,
      failureReason,
      message: failureMessage,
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
    this.verifiedBindingCache.delete(bindingIdentity(failedBinding));
    this.unplayableCache.delete(track.canonicalKey);
    this.health.recordFailure(failedBinding.providerId);
    const excluded = new Set(options.excludeBindingKeys ?? []);
    excluded.add(bindingIdentity(failedBinding));
    const cleanedBindings = track.bindings.map((b) =>
      bindingIdentity(b) === bindingIdentity(failedBinding)
        ? { ...b, expiresAt: options.now ?? this.now(), verifiedAt: undefined }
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
