import type { QualityLevel, SourceBinding, TrackMeta } from '../models';
import {
  asArray,
  asRecord,
  fetchJson,
  normalizeDurationMs,
  resolveFetch,
  splitArtists,
  str,
  type FetchAdapterOptions,
  type SourceAdapter,
  type SourceSearchOptions,
  type SourceSearchResult,
} from './adapter';

export interface CustomAggregatorAdapterOptions extends FetchAdapterOptions {
  id?: string;
  name?: string;
  baseUrl: string;
  searchPath?: string;
  resolvePath?: string;
  /** Sent as Authorization: Bearer <apiKey> when provided. */
  apiKey?: string;
}

/**
 * User-provided self-hosted backend adapter (cdyUuu/music-api, go-music-api,
 * Meting gateways, etc.). Registered with the highest default priority.
 */
export class CustomAggregatorAdapter implements SourceAdapter {
  readonly id: string;
  readonly name: string;
  readonly priority: number;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly baseUrl: string;
  private readonly searchPath: string;
  private readonly resolvePath: string;
  private readonly apiKey?: string;

  constructor(options: CustomAggregatorAdapterOptions) {
    this.id = options.id ?? 'custom';
    this.name = options.name ?? '自定义后端';
    this.priority = options.priority ?? 100;
    this.fetchImpl = resolveFetch(options.fetchImpl);
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.searchPath = options.searchPath ?? '/search';
    this.resolvePath = options.resolvePath ?? '/url';
    this.apiKey = options.apiKey;
  }

  private headers(): Record<string, string> {
    return this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {};
  }

  async search(query: string, options: SourceSearchOptions = {}): Promise<SourceSearchResult[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const limit = options.limit ?? 10;
    const params = new URLSearchParams({ q: trimmed, keyword: trimmed, limit: String(limit) });
    const payload = await fetchJson<unknown>(
      this.fetchImpl,
      `${this.baseUrl}${this.searchPath}?${params.toString()}`,
      { signal: options.signal, headers: this.headers() },
      this.timeoutMs,
    );
    const rec = asRecord(payload);
    const dataRec = asRecord(rec.data);
    const list = asArray(
      Array.isArray(rec.data)
        ? rec.data
        : Array.isArray(rec.results)
          ? rec.results
          : dataRec.list ?? dataRec.items ?? dataRec.results ?? dataRec.songs,
    );
    const results: SourceSearchResult[] = [];
    for (const item of list.slice(0, limit)) {
      const parsed = this.parseItem(item);
      if (parsed) results.push(parsed);
    }
    return results;
  }

  private parseItem(item: unknown): SourceSearchResult | null {
    const rec = asRecord(item);
    const id = str(rec.id) || str(rec.songId) || str(rec.sourceTrackId);
    const title = str(rec.title) || str(rec.name);
    if (!id || !title) return null;
    const artists = splitArtists(rec.artists ?? rec.artist ?? rec.author ?? rec.singer);
    const meta: TrackMeta = {
      title,
      artists: artists.length > 0 ? artists : ['未知歌手'],
      album: str(rec.album) || undefined,
      durationMs: normalizeDurationMs(rec.durationMs ?? rec.duration),
      coverUrl: str(rec.coverUrl) || str(rec.cover) || str(rec.pic) || undefined,
      lrcUrl: str(rec.lrcUrl) || str(rec.lrc) || undefined,
    };
    const qualityRaw = (str(rec.quality) || str(rec.br)).toLowerCase();
    const quality: QualityLevel = /flac|lossless/.test(qualityRaw)
      ? 'flac'
      : /320|hq|high/.test(qualityRaw)
        ? '320k'
        : /128|std/.test(qualityRaw)
          ? '128k'
          : 'unknown';
    const binding: SourceBinding = {
      providerId: this.id,
      sourceTrackId: id,
      subSource: str(rec.source) || str(rec.subSource) || undefined,
      quality,
      playUrl: str(rec.playUrl) || str(rec.url) || undefined,
    };
    return { meta, binding };
  }

  async resolvePlayUrl(binding: SourceBinding): Promise<SourceBinding> {
    if (binding.playUrl) return binding;
    const params = new URLSearchParams({
      id: binding.sourceTrackId,
      quality: binding.quality === 'unknown' ? '320k' : binding.quality,
    });
    if (binding.subSource) params.set('source', binding.subSource);
    const payload = await fetchJson<unknown>(
      this.fetchImpl,
      `${this.baseUrl}${this.resolvePath}?${params.toString()}`,
      { headers: this.headers() },
      this.timeoutMs,
    );
    const rec = asRecord(payload);
    const data = asRecord(rec.data ?? payload);
    const playUrl = str(data.playUrl) || str(data.url) || str(rec.playUrl) || str(rec.url) || undefined;
    return { ...binding, playUrl };
  }

  async getLyrics(binding: SourceBinding): Promise<string | null> {
    const params = new URLSearchParams({ id: binding.sourceTrackId, type: 'lrc' });
    const payload = await fetchJson<unknown>(
      this.fetchImpl,
      `${this.baseUrl}${this.resolvePath}?${params.toString()}`,
      { headers: this.headers() },
      this.timeoutMs,
    );
    const rec = asRecord(payload);
    const data = asRecord(rec.data ?? payload);
    const lrc = str(data.lyric) || str(data.lrc) || str(rec.lyric);
    return lrc || null;
  }
}
