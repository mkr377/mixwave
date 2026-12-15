import type { SourceBinding, TrackMeta } from '../models';
import {
  asArray,
  asRecord,
  fetchJson,
  resolveFetch,
  splitArtists,
  str,
  stripHtml,
  type FetchAdapterOptions,
  type SourceAdapter,
  type SourceSearchOptions,
  type SourceSearchResult,
} from './adapter';

export interface FiveSingAdapterOptions extends FetchAdapterOptions {
  baseUrl?: string;
  name?: string;
}

const DEFAULT_SEARCH_BASE = 'http://search.5sing.kugou.com';
const DEFAULT_MOBILE_BASE = 'http://mobileapi.5sing.kugou.com';
const FIVESING_URL_TTL_MS = 20 * 60 * 1000;
const DEFAULT_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

interface FiveSingDetailCache {
  coverUrl?: string;
  lrc?: string;
}

/**
 * Independent 5sing (Kugou original/cover) music source adapter.
 * Provides free direct MP3 audio streams, artwork, and synced lyrics without login.
 */
export class FiveSingAdapter implements SourceAdapter {
  readonly id = 'fivesing';
  readonly name: string;
  readonly priority: number;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly searchBase: string;
  private readonly mobileBase: string;
  private readonly detailCache = new Map<string, FiveSingDetailCache>();

  constructor(options: FiveSingAdapterOptions = {}) {
    this.name = options.name ?? '5sing 音乐';
    this.priority = options.priority ?? 55;
    this.fetchImpl = resolveFetch(options.fetchImpl);
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.searchBase = (options.baseUrl ?? DEFAULT_SEARCH_BASE).replace(/\/+$/, '');
    this.mobileBase = DEFAULT_MOBILE_BASE;
  }

  private headers(): Record<string, string> {
    return { 'User-Agent': DEFAULT_BROWSER_UA };
  }

  private parseTrackKey(binding: SourceBinding): { songId: string; songType: string } {
    if (binding.subSource) {
      return { songId: binding.sourceTrackId, songType: binding.subSource };
    }
    const [songType, songId] = binding.sourceTrackId.includes(':')
      ? binding.sourceTrackId.split(':')
      : ['fc', binding.sourceTrackId];
    return { songId: songId || binding.sourceTrackId, songType: songType || 'fc' };
  }

  private async fetchDetail(
    songId: string,
    songType: string,
    signal?: AbortSignal,
  ): Promise<FiveSingDetailCache> {
    const cacheKey = `${songType}:${songId}`;
    const cached = this.detailCache.get(cacheKey);
    if (cached) return cached;
    try {
      const url = `${this.mobileBase}/song/newget?songid=${encodeURIComponent(songId)}&songtype=${encodeURIComponent(songType)}`;
      const payload = await fetchJson<unknown>(
        this.fetchImpl,
        url,
        { signal, headers: this.headers() },
        Math.min(3000, this.timeoutMs),
      );
      const data = asRecord(asRecord(payload).data);
      const user = asRecord(data.user);
      const rawCover = str(user.I).trim();
      const coverUrl = /^https?:\/\//i.test(rawCover) ? rawCover : undefined;
      const rawLrc = str(data.dynamicWords).trim();
      const lrc = rawLrc.includes('[') ? rawLrc : undefined;
      const detail: FiveSingDetailCache = { coverUrl, lrc };
      this.detailCache.set(cacheKey, detail);
      return detail;
    } catch {
      return {};
    }
  }

  async search(query: string, options: SourceSearchOptions = {}): Promise<SourceSearchResult[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const limit = options.limit ?? 8;
    const params = new URLSearchParams({
      keyword: trimmed,
      sort: '1',
      page: '1',
      filter: '0',
      type: '0',
    });
    const url = `${this.searchBase}/home/json?${params.toString()}`;
    const payload = await fetchJson<unknown>(
      this.fetchImpl,
      url,
      { signal: options.signal, headers: this.headers() },
      this.timeoutMs,
    );
    const list = asArray(asRecord(payload).list);
    const items: Array<{ result: SourceSearchResult; songId: string; songType: string }> = [];

    for (const raw of list.slice(0, limit)) {
      const rec = asRecord(raw);
      const songId = str(rec.songId).trim();
      const songType = str(rec.typeEname).trim() || 'fc';
      // Skip pure accompaniment tracks unless explicitly requested.
      if (songType === 'bz' && !/伴奏/i.test(trimmed)) continue;
      const title = stripHtml(str(rec.songName));
      if (!songId || !title) continue;
      const singer = stripHtml(str(rec.singer) || str(rec.originSinger));
      const artists = splitArtists(singer);
      const meta: TrackMeta = {
        title,
        artists: artists.length > 0 ? artists : ['未知歌手'],
        album: stripHtml(str(rec.originSinger))
          ? `原唱：${stripHtml(str(rec.originSinger))}`
          : undefined,
        durationMs: 0,
      };
      const binding: SourceBinding = {
        providerId: this.id,
        sourceTrackId: songId,
        subSource: songType,
        quality: '320k',
      };
      items.push({ result: { meta, binding }, songId, songType });
    }

    // Concurrently enrich covers for the top items.
    await Promise.allSettled(
      items.slice(0, 5).map(async (entry) => {
        const detail = await this.fetchDetail(entry.songId, entry.songType, options.signal);
        if (detail.coverUrl) entry.result.meta.coverUrl = detail.coverUrl;
      }),
    );

    return items.map((entry) => entry.result);
  }

  async resolvePlayUrl(
    binding: SourceBinding,
    options: { signal?: AbortSignal } = {},
  ): Promise<SourceBinding> {
    if (binding.playUrl && (binding.expiresAt === undefined || binding.expiresAt > Date.now())) {
      return binding;
    }
    const { songId, songType } = this.parseTrackKey(binding);
    const url = `${this.mobileBase}/song/getSongUrl?songid=${encodeURIComponent(songId)}&songtype=${encodeURIComponent(songType)}`;
    const payload = await fetchJson<unknown>(
      this.fetchImpl,
      url,
      { signal: options.signal, headers: this.headers() },
      this.timeoutMs,
    );
    const data = asRecord(asRecord(payload).data);
    const candidates =
      binding.quality === '128k'
        ? [data.lqurl, data.lqurl_backup, data.hqurl, data.squrl]
        : [data.squrl, data.hqurl, data.squrl_backup, data.hqurl_backup, data.lqurl];
    const playUrl = candidates
      .map((v) => str(v).trim())
      .find((u) => /^https?:\/\//i.test(u));
    return {
      ...binding,
      playUrl,
      playHeaders: playUrl ? this.headers() : binding.playHeaders,
      expiresAt: playUrl ? Date.now() + FIVESING_URL_TTL_MS : binding.expiresAt,
    };
  }

  async getLyrics(
    binding: SourceBinding,
    options: { signal?: AbortSignal } = {},
  ): Promise<string | null> {
    const { songId, songType } = this.parseTrackKey(binding);
    const detail = await this.fetchDetail(songId, songType, options.signal);
    return detail.lrc ?? null;
  }
}
