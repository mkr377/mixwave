import type { SourceBinding, TrackMeta } from '../models';
import {
  asArray,
  asRecord,
  fetchJson,
  normalizeDurationMs,
  resolveFetch,
  splitArtists,
  str,
  stripHtml,
  type FetchAdapterOptions,
  type SourceAdapter,
  type SourceSearchOptions,
  type SourceSearchResult,
} from './adapter';

export interface AudiusAdapterOptions extends FetchAdapterOptions {
  baseUrl?: string;
  appName?: string;
  name?: string;
}

const DEFAULT_AUDIUS_BASE = 'https://discoveryprovider.audius.co/v1';
const DEFAULT_APP_NAME = 'mixwave';

/**
 * Independent global Audius music adapter (open streaming API, no auth required).
 * Strong backup for English/electronic/lo-fi/instrumental tracks with 480x480 artwork.
 */
export class AudiusAdapter implements SourceAdapter {
  readonly id = 'audius';
  readonly name: string;
  readonly priority: number;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly baseUrl: string;
  private readonly appName: string;

  constructor(options: AudiusAdapterOptions = {}) {
    this.name = options.name ?? 'Audius 音乐';
    this.priority = options.priority ?? 40;
    this.fetchImpl = resolveFetch(options.fetchImpl);
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.baseUrl = (options.baseUrl ?? DEFAULT_AUDIUS_BASE).replace(/\/+$/, '');
    this.appName = options.appName ?? DEFAULT_APP_NAME;
  }

  private streamUrlFor(trackId: string): string {
    return `${this.baseUrl}/tracks/${encodeURIComponent(trackId)}/stream?app_name=${encodeURIComponent(this.appName)}`;
  }

  async search(query: string, options: SourceSearchOptions = {}): Promise<SourceSearchResult[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const limit = options.limit ?? 8;
    const params = new URLSearchParams({
      query: trimmed,
      app_name: this.appName,
    });
    const url = `${this.baseUrl}/tracks/search?${params.toString()}`;
    const payload = await fetchJson<unknown>(
      this.fetchImpl,
      url,
      { signal: options.signal },
      this.timeoutMs,
    );
    const list = asArray(asRecord(payload).data);
    const results: SourceSearchResult[] = [];
    for (const raw of list.slice(0, limit)) {
      const rec = asRecord(raw);
      const id = str(rec.id).trim();
      const title = stripHtml(str(rec.title));
      if (!id || !title) continue;
      if (rec.is_streamable === false) continue;
      const user = asRecord(rec.user);
      const artists = splitArtists(str(user.name) || str(user.handle));
      const artwork = asRecord(rec.artwork);
      const coverUrl =
        str(artwork['480x480']) ||
        str(artwork['1000x1000']) ||
        str(artwork['150x150']) ||
        undefined;
      const meta: TrackMeta = {
        title,
        artists: artists.length > 0 ? artists : ['Unknown Artist'],
        album: str(rec.genre) || undefined,
        durationMs: normalizeDurationMs(rec.duration),
        coverUrl: coverUrl && /^https?:\/\//i.test(coverUrl) ? coverUrl : undefined,
      };
      const binding: SourceBinding = {
        providerId: this.id,
        sourceTrackId: id,
        quality: '320k',
        playUrl: this.streamUrlFor(id),
      };
      results.push({ meta, binding });
    }
    return results;
  }

  async resolvePlayUrl(binding: SourceBinding): Promise<SourceBinding> {
    return {
      ...binding,
      playUrl: this.streamUrlFor(binding.sourceTrackId),
    };
  }
}
