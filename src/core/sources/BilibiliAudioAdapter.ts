import type { SourceBinding, TrackMeta } from '../models';
import {
  asArray,
  asRecord,
  fetchJson,
  resolveFetch,
  str,
  stripHtml,
  type FetchAdapterOptions,
  type SourceAdapter,
  type SourceSearchOptions,
  type SourceSearchResult,
} from './adapter';

export interface BilibiliAudioAdapterOptions extends FetchAdapterOptions {
  baseUrl?: string;
  name?: string;
}

const DEFAULT_BILI_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const DEFAULT_BILI_REFERER = 'https://www.bilibili.com/';
const FALLBACK_BUVID3 = '00000000-0000-0000-0000-000000000000infoc';
const BILI_URL_TTL_MS = 60 * 60 * 1000;

function parseBilibiliDuration(input: string): number {
  const parts = input.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
  if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
  return 0;
}

/**
 * Bilibili audio / video-audio extraction adapter, used as a high-availability
 * fallback source inspired by UnblockNeteaseMusic.
 */
export class BilibiliAudioAdapter implements SourceAdapter {
  readonly id = 'bilibili';
  readonly name: string;
  readonly priority: number;
  private readonly fetchImpl: typeof fetch;
  private readonly hasCustomFetch: boolean;
  private readonly timeoutMs: number;
  private readonly baseUrl: string;
  private cachedBuvid3: string | null = null;

  constructor(options: BilibiliAudioAdapterOptions = {}) {
    this.name = options.name ?? 'Bilibili 音频';
    this.priority = options.priority ?? 30;
    this.hasCustomFetch = Boolean(options.fetchImpl);
    this.fetchImpl = resolveFetch(options.fetchImpl);
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.baseUrl = (options.baseUrl ?? 'https://api.bilibili.com').replace(/\/+$/, '');
  }

  private async ensureBuvid3(signal?: AbortSignal): Promise<string> {
    if (this.cachedBuvid3) return this.cachedBuvid3;
    if (this.hasCustomFetch) {
      this.cachedBuvid3 = FALLBACK_BUVID3;
      return this.cachedBuvid3;
    }
    try {
      const spi = await fetchJson<unknown>(
        this.fetchImpl,
        `${this.baseUrl}/x/frontend/finger/spi`,
        {
          signal,
          headers: { 'User-Agent': DEFAULT_BILI_UA, Referer: DEFAULT_BILI_REFERER },
        },
        Math.min(this.timeoutMs, 4000),
      );
      const b3 = str(asRecord(asRecord(spi).data).b_3);
      this.cachedBuvid3 = b3 || FALLBACK_BUVID3;
    } catch {
      this.cachedBuvid3 = FALLBACK_BUVID3;
    }
    return this.cachedBuvid3;
  }

  private async apiHeaders(signal?: AbortSignal): Promise<Record<string, string>> {
    const buvid3 = await this.ensureBuvid3(signal);
    return {
      'User-Agent': DEFAULT_BILI_UA,
      Referer: DEFAULT_BILI_REFERER,
      Cookie: `buvid3=${buvid3}`,
    };
  }

  private streamHeaders(): Record<string, string> {
    return {
      'User-Agent': DEFAULT_BILI_UA,
      Referer: DEFAULT_BILI_REFERER,
    };
  }

  async search(query: string, options: SourceSearchOptions = {}): Promise<SourceSearchResult[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const limit = options.limit ?? 10;
    const params = new URLSearchParams({
      search_type: 'video',
      keyword: trimmed,
      page: '1',
      page_size: String(limit),
    });
    const headers = await this.apiHeaders(options.signal);
    const payload = await fetchJson<unknown>(
      this.fetchImpl,
      `${this.baseUrl}/x/web-interface/search/type?${params.toString()}`,
      { signal: options.signal, headers },
      this.timeoutMs,
    );
    const data = asRecord(asRecord(payload).data);
    const list = asArray(data.result);
    const results: SourceSearchResult[] = [];
    for (const item of list.slice(0, limit)) {
      const rec = asRecord(item);
      const bvid = str(rec.bvid);
      if (!bvid) continue;
      const title = stripHtml(str(rec.title));
      if (!title) continue;
      const author = str(rec.author);
      const durationStr = str(rec.duration);
      const cid = str(rec.cid) || undefined;
      const meta: TrackMeta = {
        title,
        artists: author ? [author] : ['未知歌手'],
        durationMs: parseBilibiliDuration(durationStr),
        coverUrl: str(rec.pic).startsWith('//') ? `https:${str(rec.pic)}` : str(rec.pic) || undefined,
      };
      const binding: SourceBinding = {
        providerId: this.id,
        sourceTrackId: bvid,
        subSource: cid ? `cid:${cid}` : undefined,
        quality: '128k',
      };
      results.push({ meta, binding });
    }
    return results;
  }

  private async resolveCid(
    bvid: string,
    headers: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    const payload = await fetchJson<unknown>(
      this.fetchImpl,
      `${this.baseUrl}/x/player/pagelist?bvid=${encodeURIComponent(bvid)}`,
      { signal, headers },
      this.timeoutMs,
    );
    const pages = asArray(asRecord(payload).data);
    return str(asRecord(pages[0]).cid) || undefined;
  }

  async resolvePlayUrl(
    binding: SourceBinding,
    options: { signal?: AbortSignal } = {},
  ): Promise<SourceBinding> {
    if (
      binding.playUrl &&
      binding.playHeaders &&
      (binding.expiresAt === undefined || binding.expiresAt > Date.now())
    ) {
      return binding;
    }
    const headers = await this.apiHeaders(options.signal);
    let cid = binding.subSource?.startsWith('cid:') ? binding.subSource.slice(4) : undefined;
    if (!cid) {
      cid = await this.resolveCid(binding.sourceTrackId, headers, options.signal);
    }
    const params = new URLSearchParams({ bvid: binding.sourceTrackId, fnval: '16' });
    if (cid) params.set('cid', cid);
    const payload = await fetchJson<unknown>(
      this.fetchImpl,
      `${this.baseUrl}/x/player/playurl?${params.toString()}`,
      { signal: options.signal, headers },
      this.timeoutMs,
    );
    const data = asRecord(asRecord(payload).data);
    const dash = asRecord(data.dash);
    const audios = asArray(dash.audio);
    let playUrl: string | undefined;
    if (audios.length > 0) {
      const sorted = audios
        .map((a) => asRecord(a))
        .sort((a, b) => Number(b.bandwidth ?? 0) - Number(a.bandwidth ?? 0));
      playUrl = str(sorted[0]?.baseUrl) || str(sorted[0]?.base_url) || undefined;
    }
    if (!playUrl) {
      const durl = asArray(data.durl);
      playUrl = str(asRecord(durl[0]).url) || undefined;
    }
    return {
      ...binding,
      subSource: cid ? `cid:${cid}` : binding.subSource,
      playUrl,
      playHeaders: playUrl ? this.streamHeaders() : binding.playHeaders,
      expiresAt: playUrl ? Date.now() + BILI_URL_TTL_MS : binding.expiresAt,
    };
  }
}
