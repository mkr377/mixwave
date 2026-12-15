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

export interface GoMusicApiAdapterOptions extends FetchAdapterOptions {
  baseUrl?: string;
  /** Search path (default: /music/search). */
  searchPath?: string;
  /** Resolve URL path (default: /music/url). */
  resolvePath?: string;
  name?: string;
}

const DEFAULT_GOMUSIC_BASE = 'https://music-api.example.com';

/**
 * Adapter for guohuiyuan/go-music-api style REST endpoints.
 * Search:  GET {baseUrl}{searchPath}?keyword=<q>&source=<sub>
 * Resolve: GET {baseUrl}{resolvePath}?id=<id>&source=<sub>&quality=<q>
 */
export class GoMusicApiAdapter implements SourceAdapter {
  readonly id = 'gomusic';
  readonly name: string;
  readonly priority: number;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly baseUrl: string;
  private readonly searchPath: string;
  private readonly resolvePath: string;

  constructor(options: GoMusicApiAdapterOptions = {}) {
    this.name = options.name ?? 'Go Music API';
    this.priority = options.priority ?? 50;
    this.fetchImpl = resolveFetch(options.fetchImpl);
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.baseUrl = (options.baseUrl ?? DEFAULT_GOMUSIC_BASE).replace(/\/+$/, '');
    this.searchPath = options.searchPath ?? '/music/search';
    this.resolvePath = options.resolvePath ?? '/music/url';
  }

  async search(query: string, options: SourceSearchOptions = {}): Promise<SourceSearchResult[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const limit = options.limit ?? 10;
    const params = new URLSearchParams({ keyword: trimmed, limit: String(limit) });
    const payload = await fetchJson<unknown>(
      this.fetchImpl,
      `${this.baseUrl}${this.searchPath}?${params.toString()}`,
      { signal: options.signal },
      this.timeoutMs,
    );
    const rec = asRecord(payload);
    const dataRec = asRecord(rec.data);
    const list = asArray(
      Array.isArray(rec.data)
        ? rec.data
        : dataRec.list ?? dataRec.songs ?? dataRec.items ?? rec.list ?? rec.result,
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
    const id = str(rec.id) || str(rec.songId) || str(rec.songmid);
    const title = str(rec.name) || str(rec.title) || str(rec.songName);
    if (!id || !title) return null;
    const subSource = str(rec.source) || str(rec.platform) || undefined;
    const artists = splitArtists(rec.artist ?? rec.singer ?? rec.artists ?? rec.author);
    const meta: TrackMeta = {
      title,
      artists: artists.length > 0 ? artists : ['未知歌手'],
      album: str(rec.albumName) || str(rec.album) || undefined,
      durationMs: normalizeDurationMs(rec.duration ?? rec.dt ?? rec.interval),
      coverUrl: str(rec.pic) || str(rec.cover) || str(rec.albumPic) || undefined,
      lrcUrl: str(rec.lrc) || str(rec.lyricUrl) || undefined,
    };
    const rawQuality = (str(rec.quality) || str(rec.br) || str(rec.level)).toLowerCase();
    const quality: QualityLevel = /flac|lossless|sq/.test(rawQuality)
      ? 'flac'
      : /320|high|hq/.test(rawQuality)
        ? '320k'
        : /128|standard|std/.test(rawQuality)
          ? '128k'
          : 'unknown';
    const binding: SourceBinding = {
      providerId: this.id,
      sourceTrackId: id,
      subSource,
      quality,
      playUrl: str(rec.url) || str(rec.playUrl) || undefined,
      expiresAt: typeof rec.expireAt === 'number' ? rec.expireAt : undefined,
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
      {},
      this.timeoutMs,
    );
    const rec = asRecord(payload);
    const data = asRecord(rec.data ?? payload);
    const playUrl = str(data.url) || str(data.playUrl) || str(rec.url) || undefined;
    return { ...binding, playUrl };
  }

  async getLyrics(binding: SourceBinding): Promise<string | null> {
    const params = new URLSearchParams({ id: binding.sourceTrackId, type: 'lrc' });
    if (binding.subSource) params.set('source', binding.subSource);
    const payload = await fetchJson<unknown>(
      this.fetchImpl,
      `${this.baseUrl}${this.resolvePath}?${params.toString()}`,
      {},
      this.timeoutMs,
    );
    const rec = asRecord(payload);
    const data = asRecord(rec.data ?? payload);
    const lrc = str(data.lyric) || str(data.lrc) || str(rec.lyric);
    return lrc || null;
  }
}
