import type { SourceBinding } from '../models';
import { registerSignalTimeout } from '../sources/adapter';

export type PlaybackFailureReason =
  | 'missing_url'
  | 'expired'
  | 'http_403'
  | 'http_404'
  | 'http_410'
  | 'http_error'
  | 'non_audio_content_type'
  | 'preview_truncated'
  | 'decode_error'
  | 'network_error';

export interface PlaybackValidationResult {
  valid: boolean;
  reason?: PlaybackFailureReason;
  detail?: string;
}

export interface ProbeResult {
  status: number;
  contentType?: string | null;
  contentLength?: number | null;
  error?: string;
}

export interface PlaybackValidationContext {
  now?: number;
  expectedDurationMs?: number;
  actualDurationMs?: number;
  httpStatus?: number;
  contentType?: string | null;
  playerError?: string | Error | null;
  signal?: AbortSignal;
}

export interface PlaybackValidatorOptions {
  now?: () => number;
  fetchImpl?: typeof fetch;
  /** Treat missing Content-Type as valid when true (default true). */
  allowMissingContentType?: boolean;
}

const AUDIO_CONTENT_TYPE_PATTERN = /^(audio\/|video\/mp4|application\/ogg|application\/octet-stream)/i;
/**
 * Streams smaller than ~1.05 MB are almost certainly 11s/30s/45s VIP previews
 * (128kbps MP3 = 16 KB/s -> 30s ≈ 480 KB, 45s ≈ 720 KB, 60s ≈ 960 KB).
 */
export const MIN_FULL_TRACK_BYTES = 1_100_000;

export function parseTotalBytesFromHeaders(
  status: number,
  headers?: Headers | null,
): number | null {
  if (!headers || typeof headers.get !== 'function') return null;
  const contentRange = headers.get('content-range');
  if (contentRange) {
    const match = contentRange.match(/\/(\d+)\s*$/);
    if (match) {
      const total = Number(match[1]);
      if (Number.isFinite(total) && total > 0) return total;
    }
  }
  // For 206 Partial Content without Content-Range, Content-Length is only the
  // slice size (e.g. 1 byte for bytes=0-0), not the full audio size.
  if (status === 206) return null;
  const contentLengthHeader = headers.get('content-length');
  if (contentLengthHeader) {
    const len = Number(contentLengthHeader);
    if (Number.isFinite(len) && len > 0) return len;
  }
  return null;
}

export function isAudioContentType(contentType: string | null | undefined): boolean {
  if (!contentType) return false;
  const normalized = contentType.split(';')[0]?.trim() ?? '';
  return AUDIO_CONTENT_TYPE_PATTERN.test(normalized);
}

/**
 * Determines whether a playback URL/binding is still usable.
 * Covers expiry, 403/404/410, non-audio Content-Type, preview truncation and
 * decoder errors.
 */
export class PlaybackValidator {
  private readonly now: () => number;
  private readonly fetchImpl?: typeof fetch;
  private readonly allowMissingContentType: boolean;

  constructor(options: PlaybackValidatorOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.fetchImpl = options.fetchImpl;
    this.allowMissingContentType = options.allowMissingContentType ?? true;
  }

  get hasFetch(): boolean {
    return typeof this.fetchImpl === 'function';
  }

  isExpired(binding: Pick<SourceBinding, 'expiresAt'>, now = this.now()): boolean {
    return binding.expiresAt !== undefined && binding.expiresAt <= now;
  }

  /**
   * Preview truncation based on total HTTP file size: rejects 11s/30s/45s VIP
   * preview clips (< 1.05 MB) unless the track itself is genuinely short (< 75s).
   */
  isPreviewByByteSize(totalBytes: number | null | undefined, expectedDurationMs?: number): boolean {
    if (!totalBytes || !Number.isFinite(totalBytes) || totalBytes <= 0) return false;
    if (expectedDurationMs !== undefined && expectedDurationMs > 0 && expectedDurationMs <= 75_000) {
      return false;
    }
    return totalBytes < MIN_FULL_TRACK_BYTES;
  }
  /**
   * Preview truncation: actual duration < 50% of nominal duration while the
   * nominal track is longer than 90 seconds.
   */
  isPreviewTruncated(actualDurationMs: number, expectedDurationMs: number): boolean {
    if (!Number.isFinite(actualDurationMs) || !Number.isFinite(expectedDurationMs)) return false;
    if (expectedDurationMs <= 90_000) return false;
    if (actualDurationMs <= 0) return false;
    return actualDurationMs < expectedDurationMs * 0.5;
  }

  classifyHttpStatus(status: number): PlaybackValidationResult {
    if (status >= 200 && status < 300) return { valid: true };
    if (status === 403) return { valid: false, reason: 'http_403', detail: 'HTTP 403 Forbidden' };
    if (status === 404) return { valid: false, reason: 'http_404', detail: 'HTTP 404 Not Found' };
    if (status === 410) return { valid: false, reason: 'http_410', detail: 'HTTP 410 Gone' };
    return { valid: false, reason: 'http_error', detail: `HTTP ${status}` };
  }

  validateContentType(contentType: string | null | undefined): PlaybackValidationResult {
    if (!contentType) {
      return this.allowMissingContentType
        ? { valid: true }
        : { valid: false, reason: 'non_audio_content_type', detail: 'Missing Content-Type' };
    }
    if (isAudioContentType(contentType)) return { valid: true };
    return {
      valid: false,
      reason: 'non_audio_content_type',
      detail: `Unexpected Content-Type: ${contentType}`,
    };
  }

  validateBinding(
    binding: SourceBinding,
    context: PlaybackValidationContext = {},
  ): PlaybackValidationResult {
    const now = context.now ?? this.now();
    if (!binding.playUrl) {
      return { valid: false, reason: 'missing_url', detail: 'Binding has no playUrl' };
    }
    if (this.isExpired(binding, now)) {
      return { valid: false, reason: 'expired', detail: 'Play URL has expired' };
    }
    if (context.playerError) {
      const message =
        context.playerError instanceof Error ? context.playerError.message : String(context.playerError);
      return { valid: false, reason: 'decode_error', detail: message };
    }
    if (context.httpStatus !== undefined) {
      const statusResult = this.classifyHttpStatus(context.httpStatus);
      if (!statusResult.valid) return statusResult;
    }
    if (context.contentType !== undefined) {
      const contentTypeResult = this.validateContentType(context.contentType);
      if (!contentTypeResult.valid) return contentTypeResult;
    }
    if (
      context.actualDurationMs !== undefined &&
      context.expectedDurationMs !== undefined &&
      this.isPreviewTruncated(context.actualDurationMs, context.expectedDurationMs)
    ) {
      return {
        valid: false,
        reason: 'preview_truncated',
        detail: `Preview truncated: ${context.actualDurationMs}ms of ${context.expectedDurationMs}ms`,
      };
    }
    return { valid: true };
  }

  async probeUrl(
    url: string,
    signal?: AbortSignal,
    headers?: Record<string, string>,
  ): Promise<ProbeResult> {
    if (!this.fetchImpl) {
      return { status: 0, error: 'No fetch implementation configured' };
    }
    const doFetch = async (method: 'HEAD' | 'GET'): Promise<Response> => {
      const mergedHeaders: Record<string, string> = { ...(headers ?? {}) };
      if (method === 'GET') mergedHeaders.Range = 'bytes=0-0';
      let effectiveSignal = signal;
      if (!effectiveSignal && typeof AbortController === 'function') {
        effectiveSignal = new AbortController().signal;
      }
      registerSignalTimeout(effectiveSignal, 6000);
      const init: RequestInit = { method, signal: effectiveSignal };
      if (Object.keys(mergedHeaders).length > 0) {
        init.headers = mergedHeaders;
      }
      return this.fetchImpl!(url, init);
    };
    try {
      let res = await doFetch('HEAD');
      if (res.status === 429) {
        // Brief backoff on transient rate limiting before falling back to GET/failure.
        await new Promise((resolve) => setTimeout(resolve, 350));
        res = await doFetch('HEAD');
      }
      const hasCustomHeaders = Boolean(headers && Object.keys(headers).length > 0);
      if (
        res.status === 405 ||
        res.status === 501 ||
        res.status === 429 ||
        (res.status === 403 && hasCustomHeaders)
      ) {
        const rangeRes = await doFetch('GET');
        if (rangeRes.status >= 200 && rangeRes.status < 300) {
          res = rangeRes;
        } else if (res.status === 405 || res.status === 501) {
          res = rangeRes;
        }
      }
      const contentType = res.headers?.get?.('content-type') ?? null;
      const contentLength = parseTotalBytesFromHeaders(res.status, res.headers);
      return {
        status: res.status,
        contentType,
        contentLength,
      };
    } catch (err) {
      return { status: 0, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Validate a binding including a network probe when a fetch is available. */
  async probeBinding(
    binding: SourceBinding,
    context: PlaybackValidationContext = {},
  ): Promise<PlaybackValidationResult> {
    const base = this.validateBinding(binding, context);
    if (!base.valid) return base;
    if (!this.fetchImpl || !binding.playUrl) return base;
    const probe = await this.probeUrl(binding.playUrl, context.signal, binding.playHeaders);
    if (probe.status === 0) {
      return {
        valid: false,
        reason: 'network_error',
        detail: probe.error ?? 'Network error while probing playback URL',
      };
    }
    if (this.isPreviewByByteSize(probe.contentLength, context.expectedDurationMs)) {
      return {
        valid: false,
        reason: 'preview_truncated',
        detail: `Preview clip rejected (${Math.round((probe.contentLength ?? 0) / 1024)} KB)`,
      };
    }
    return this.validateBinding(binding, {
      ...context,
      httpStatus: probe.status,
      contentType: probe.contentType,
    });
  }
}
