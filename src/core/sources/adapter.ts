import type { SourceBinding, TrackMeta } from '../models';

export interface SourceSearchOptions {
  limit?: number;
  signal?: AbortSignal;
}

export interface SourceSearchResult {
  meta: TrackMeta;
  binding: SourceBinding;
}

export interface SourceAdapter {
  readonly id: string;
  readonly name: string;
  /** Optional priority hint (higher wins when merging duplicates). */
  readonly priority?: number;
  search(query: string, options?: SourceSearchOptions): Promise<SourceSearchResult[]>;
  /** Refresh / resolve a fresh playable URL for a binding. */
  resolvePlayUrl?(binding: SourceBinding, options?: { signal?: AbortSignal }): Promise<SourceBinding>;
  /** Fetch raw LRC text for a binding. */
  getLyrics?(binding: SourceBinding, options?: { signal?: AbortSignal }): Promise<string | null>;
}

export interface FetchAdapterOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  priority?: number;
}

export type FetchLike = typeof fetch;

export class SourceRequestError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'SourceRequestError';
  }
}

export function resolveFetch(impl?: typeof fetch): typeof fetch {
  if (impl) return impl;
  if (typeof fetch !== 'function') {
    throw new Error('No fetch implementation available');
  }
  return fetch.bind(globalThis);
}

const signalTimeouts = new WeakMap<AbortSignal, number>();

export function registerSignalTimeout(signal: AbortSignal | null | undefined, timeoutMs: number): void {
  if (!signal || !Number.isFinite(timeoutMs) || timeoutMs <= 0) return;
  const existing = signalTimeouts.get(signal);
  signalTimeouts.set(signal, existing !== undefined ? Math.min(existing, timeoutMs) : timeoutMs);
}

export function getSignalTimeout(signal: AbortSignal | null | undefined): number | undefined {
  if (!signal) return undefined;
  return signalTimeouts.get(signal);
}

/**
 * Fetch with an internal timeout that also respects an external AbortSignal.
 * Registers the effective timeout on the signal so Android's background-safe
 * XHR fetch enforces it natively in OkHttp even when React Native's JS timer
 * queue is paused in background / lock screen.
 */
export async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  input: string,
  init: RequestInit = {},
  timeoutMs = 8000,
): Promise<Response> {
  const controller = new AbortController();
  const external = init.signal;
  const externalTimeout = getSignalTimeout(external);
  const effectiveTimeoutMs =
    externalTimeout !== undefined ? Math.min(timeoutMs, externalTimeout) : timeoutMs;
  registerSignalTimeout(controller.signal, effectiveTimeoutMs);
  const timer = setTimeout(() => controller.abort(), effectiveTimeoutMs);
  const onExternalAbort = () => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener('abort', onExternalAbort, { once: true });
  }
  try {
    return await fetchImpl(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    if (external) external.removeEventListener('abort', onExternalAbort);
  }
}

export async function fetchJson<T>(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit = {},
  timeoutMs = 8000,
): Promise<T> {
  const res = await fetchWithTimeout(fetchImpl, url, init, timeoutMs);
  if (!res.ok) {
    throw new SourceRequestError(`HTTP ${res.status} for ${url}`, res.status);
  }
  return (await res.json()) as T;
}

export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function str(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return fallback;
}

export function num(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

export function splitArtists(value: unknown): string[] {
  const raw = Array.isArray(value) ? value.map((v) => str(v)).join(' / ') : str(value);
  return raw
    .split(/\s*(?:\/|、|&|,|，|;|\bfeat\.?\b|\bft\.?\b)\s*/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function normalizeDurationMs(value: unknown): number {
  const n = num(value, 0);
  if (n <= 0) return 0;
  // Values below 10000 are almost certainly seconds (e.g. 245 -> 245000).
  return n < 10000 ? Math.round(n * 1000) : Math.round(n);
}

export function stripHtml(input: string): string {
  return input
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}
