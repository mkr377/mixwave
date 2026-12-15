import type { SourceBinding, TrackMeta } from '../models';
import {
  asArray,
  asRecord,
  fetchJson,
  num,
  resolveFetch,
  splitArtists,
  str,
  type FetchAdapterOptions,
  type SourceAdapter,
  type SourceSearchOptions,
  type SourceSearchResult,
} from './adapter';

export interface NeteasePublicAdapterOptions extends FetchAdapterOptions {
  /** API base (default https://music.163.com). */
  baseUrl?: string;
  name?: string;
}

/**
 * Adapter around Netease Cloud Music public search / lyric / outer-url endpoints.
 * Keeps a stable public metadata source without requiring login cookies.
 */
export class NeteasePublicAdapter implements SourceAdapter {
  readonly id = 'netease';
  readonly name: string;
  readonly priority: number;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly baseUrl: string;

  constructor(options: NeteasePublicAdapterOptions = {}) {
    this.name = options.name ?? '网易云音乐';
    this.priority = options.priority ?? 55;
    this.fetchImpl = resolveFetch(options.fetchImpl);
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.baseUrl = (options.baseUrl ?? 'https://music.163.com').replace(/\/+$/, '');
  }

  async search(query: string, options: SourceSearchOptions = {}): Promise<SourceSearchResult[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const limit = options.limit ?? 10;
    const params = new URLSearchParams({
      s: trimmed,
      type: '1',
      limit: String(limit),
      offset: '0',
    });
    const payload = await fetchJson<unknown>(
      this.fetchImpl,
      `${this.baseUrl}/api/search/get/web?${params.toString()}`,
      {
        signal: options.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Referer: 'https://music.163.com/',
        },
      },
      this.timeoutMs,
    );
    const root = asRecord(payload);
    if (typeof root.code === 'number' && root.code !== 200) {
      throw new Error(`Netease API error code ${root.code}`);
    }
    const result = asRecord(root.result);
    const songs = asArray(result.songs);
    const results: SourceSearchResult[] = [];
    for (const song of songs.slice(0, limit)) {
      const rec = asRecord(song);
      const id = str(rec.id);
      const title = str(rec.name);
      if (!id || !title) continue;
      const artistRecs = asArray(rec.artists ?? rec.ar);
      const artists = artistRecs
        .map((a) => str(asRecord(a).name))
        .filter(Boolean);
      const albumRec = asRecord(rec.album ?? rec.al);
      const duration = num(rec.duration ?? rec.dt, 0);
      const meta: TrackMeta = {
        title,
        artists: artists.length > 0 ? artists : ['未知歌手'],
        album: str(albumRec.name) || undefined,
        durationMs: duration,
        coverUrl: str(albumRec.picUrl) || str(albumRec.picUrl) || undefined,
      };
      const binding: SourceBinding = {
        providerId: this.id,
        sourceTrackId: id,
        subSource: 'netease',
        quality: '128k',
        playUrl: `${this.baseUrl}/song/media/outer/url?id=${encodeURIComponent(id)}.mp3`,
      };
      results.push({ meta, binding });
    }
    return results;
  }

  async resolvePlayUrl(binding: SourceBinding): Promise<SourceBinding> {
    if (binding.playUrl) return binding;
    return {
      ...binding,
      playUrl: `${this.baseUrl}/song/media/outer/url?id=${encodeURIComponent(binding.sourceTrackId)}.mp3`,
    };
  }

  async getLyrics(binding: SourceBinding): Promise<string | null> {
    const params = new URLSearchParams({ id: binding.sourceTrackId, lv: '1', kv: '1', tv: '-1' });
    const payload = await fetchJson<unknown>(
      this.fetchImpl,
      `${this.baseUrl}/api/song/lyric?${params.toString()}`,
      {},
      this.timeoutMs,
    );
    const rec = asRecord(payload);
    const lrc = str(asRecord(rec.lrc).lyric);
    return lrc || null;
  }
}

// Keep helper import used for potential artist normalization parity.
export const neteaseSplitArtists = splitArtists;
