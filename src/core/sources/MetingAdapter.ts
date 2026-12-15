import type { QualityLevel, SourceBinding, TrackMeta } from '../models';
import {
  MIN_FULL_TRACK_BYTES,
  parseTotalBytesFromHeaders,
} from '../fallback/PlaybackValidator';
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

export interface MetingAdapterOptions extends FetchAdapterOptions {
  /** Base URL of a GD Music Studio or Meting compatible aggregator API. */
  baseUrl?: string;
  /** Sub-sources queried concurrently, e.g. ['joox', 'netease']. */
  subSources?: string[];
  /** Path appended to baseUrl (defaults to none). */
  endpointPath?: string;
  name?: string;
}

const DEFAULT_METING_BASE = 'https://music-api.gdstudio.xyz/api.php';
const DEFAULT_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const GD_URL_TTL_MS = 20 * 60 * 1000;

/**
 * Adapter for GD Studio Music API (`types=search|url|lyric&source=...`) and
 * classic Meting compatible gateways (`server=...&type=search|url|lrc&id=...`).
 */
export class MetingAdapter implements SourceAdapter {
  readonly id: string;
  readonly name: string;
  readonly priority: number;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly baseUrl: string;
  private readonly endpointPath: string;
  private readonly subSources: string[];
  private readonly isGdStudio: boolean;
  private readonly coverCache = new Map<string, string>();

  constructor(options: MetingAdapterOptions = {}) {
    this.id = 'meting';
    this.name = options.name ?? 'GD 聚合音乐';
    this.priority = options.priority ?? 75;
    this.fetchImpl = resolveFetch(options.fetchImpl);
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.baseUrl = (options.baseUrl ?? DEFAULT_METING_BASE).replace(/\/+$/, '');
    this.endpointPath = options.endpointPath ?? '';
    this.isGdStudio = /gdstudio/i.test(this.baseUrl);
    this.subSources =
      options.subSources && options.subSources.length > 0
        ? options.subSources
        : this.isGdStudio
          ? ['joox', 'netease']
          : ['netease'];
  }

  private buildUrl(params: Record<string, string>): string {
    const query = new URLSearchParams(params).toString();
    return `${this.baseUrl}${this.endpointPath}?${query}`;
  }

  private requestHeaders(): Record<string, string> {
    return { 'User-Agent': DEFAULT_BROWSER_UA };
  }

  async search(query: string, options: SourceSearchOptions = {}): Promise<SourceSearchResult[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const limit = options.limit ?? 10;
    const settled = await Promise.allSettled(
      this.subSources.map(async (subSource) => {
        const url = this.isGdStudio
          ? this.buildUrl({
              types: 'search',
              source: subSource,
              name: trimmed,
              count: String(limit),
              pages: '1',
            })
          : this.buildUrl({
              server: subSource,
              type: 'search',
              id: trimmed,
              limit: String(limit),
            });
        const payload = await fetchJson<unknown>(
          this.fetchImpl,
          url,
          { signal: options.signal, headers: this.requestHeaders() },
          this.timeoutMs,
        );
        const data = Array.isArray(payload) ? payload : asArray(asRecord(payload).data);
        const results: Array<{ result: SourceSearchResult; picId?: string; subSource: string }> = [];
        for (const item of data.slice(0, limit)) {
          const parsed = this.parseItemWithPic(item, subSource);
          if (parsed) results.push(parsed);
        }
        if (this.isGdStudio) {
          const needCover = results
            .filter((entry) => !entry.result.meta.coverUrl && entry.picId)
            .slice(0, 10);
          if (needCover.length > 0) {
            await Promise.allSettled(
              needCover.map(async (entry) => {
                const cover = await this.fetchGdCoverUrl(
                  entry.subSource,
                  entry.picId!,
                  options.signal,
                );
                if (cover) entry.result.meta.coverUrl = cover;
              }),
            );
          }
        }
        return results.map((entry) => entry.result);
      }),
    );
    const out: SourceSearchResult[] = [];
    let lastError: unknown;
    for (const entry of settled) {
      if (entry.status === 'fulfilled') out.push(...entry.value);
      else lastError = entry.reason;
    }
    if (out.length === 0 && settled.length > 0 && settled.every((s) => s.status === 'rejected')) {
      throw lastError instanceof Error ? lastError : new Error('Meting search failed');
    }
    return out;
  }

  private async fetchGdCoverUrl(
    subSource: string,
    picId: string,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    const cacheKey = `${subSource}:${picId}`;
    const cached = this.coverCache.get(cacheKey);
    if (cached) return cached;
    try {
      const url = this.buildUrl({
        types: 'pic',
        source: subSource,
        id: picId,
        size: '500',
      });
      const payload = await fetchJson<unknown>(
        this.fetchImpl,
        url,
        { signal, headers: this.requestHeaders() },
        Math.min(2500, this.timeoutMs),
      );
      const rec = asRecord(payload);
      const rawUrl = str(rec.url).trim();
      if (/^https?:\/\//i.test(rawUrl)) {
        const httpsUrl = rawUrl.replace(/^http:\/\//i, 'https://');
        this.coverCache.set(cacheKey, httpsUrl);
        return httpsUrl;
      }
    } catch {
      // Ignore non-critical cover lookup failure.
    }
    return undefined;
  }

  private parseItemWithPic(
    item: unknown,
    subSource: string,
  ): { result: SourceSearchResult; picId?: string; subSource: string } | null {
    const rec = asRecord(item);
    const id = str(rec.url_id) || str(rec.id) || str(rec.songid) || str(rec.url);
    const title = stripHtml(str(rec.title) || str(rec.name));
    if (!id || !title) return null;
    const artists = splitArtists(rec.author ?? rec.artist ?? rec.singer);
    const resolvedSource = str(rec.source) || subSource;
    const picId = str(rec.pic_id).trim();
    let coverUrl = str(rec.pic) || str(rec.cover) || undefined;
    if (!coverUrl && this.isGdStudio && picId) {
      if (resolvedSource === 'joox') {
        coverUrl = `https://image.joox.com/JOOXcover/0/${encodeURIComponent(picId)}/500`;
      } else {
        coverUrl = this.coverCache.get(`${resolvedSource}:${picId}`);
      }
    }
    const meta: TrackMeta = {
      title,
      artists: artists.length > 0 ? artists : ['未知歌手'],
      album: str(rec.album) || undefined,
      durationMs: normalizeDurationMs(rec.duration ?? rec.dt ?? rec.time),
      coverUrl,
      lrcUrl: str(rec.lrc) || undefined,
    };
    const quality = this.inferQuality(rec);
    const binding: SourceBinding = {
      providerId: this.id,
      sourceTrackId: id,
      subSource: resolvedSource,
      quality: quality === 'unknown' && this.isGdStudio ? '320k' : quality,
      playUrl: str(rec.url) || undefined,
    };
    return { result: { meta, binding }, picId: picId || undefined, subSource: resolvedSource };
  }

  private inferQuality(rec: Record<string, unknown>): QualityLevel {
    const raw = str(rec.quality) || str(rec.br) || str(rec.level);
    if (/flac|lossless|sq|999/i.test(raw)) return 'flac';
    if (/320|hq|high/i.test(raw)) return '320k';
    if (/128|192|standard|std/i.test(raw)) return '128k';
    return 'unknown';
  }

  async resolvePlayUrl(
    binding: SourceBinding,
    options: { signal?: AbortSignal } = {},
  ): Promise<SourceBinding> {
    if (binding.playUrl && (binding.expiresAt === undefined || binding.expiresAt > Date.now())) {
      return binding;
    }
    const source = binding.subSource ?? this.subSources[0] ?? 'netease';
    const br = binding.quality === 'flac' ? '999' : binding.quality === '128k' ? '128' : '320';
    const url = this.isGdStudio
      ? this.buildUrl({
          types: 'url',
          source,
          id: binding.sourceTrackId,
          br,
        })
      : this.buildUrl({
          server: source,
          type: 'url',
          id: binding.sourceTrackId,
          br: binding.quality === 'flac' ? '2000' : binding.quality === '320k' ? '320' : '128',
        });
    const payload = await fetchJson<unknown>(
      this.fetchImpl,
      url,
      { signal: options.signal, headers: this.requestHeaders() },
      this.timeoutMs,
    );
    const rec = asRecord(payload);
    const data = Array.isArray(rec.data) ? asRecord(rec.data[0]) : asRecord(rec.data ?? payload);
    const rawUrl = str(data.url) || str(rec.url) || '';
    const reportedSize = Number(data.size ?? rec.size ?? 0);
    let playUrl =
      rawUrl.startsWith('http') &&
      !(Number.isFinite(reportedSize) && reportedSize > 0 && reportedSize < MIN_FULL_TRACK_BYTES)
        ? rawUrl
        : undefined;

    // If GD Studio returns an empty URL for a netease subSource, fall back to public Meting mirrors
    // (rejecting short 30s/45s VIP preview streams).
    if (!playUrl && this.isGdStudio && source === 'netease' && /^\d+$/.test(binding.sourceTrackId)) {
      const mirrors = [
        `https://api.injahow.cn/meting/?server=netease&type=url&id=${encodeURIComponent(binding.sourceTrackId)}`,
        `https://api.qijieya.cn/meting/?server=netease&type=url&id=${encodeURIComponent(binding.sourceTrackId)}`,
      ];
      for (const mirrorUrl of mirrors) {
        try {
          const probeRes = await this.fetchImpl(mirrorUrl, {
            method: 'GET',
            redirect: 'follow',
            signal: options.signal,
            headers: { ...this.requestHeaders(), Range: 'bytes=0-1024' },
          });
          const ct = (probeRes.headers.get('content-type') ?? '').toLowerCase();
          const totalBytes = parseTotalBytesFromHeaders(probeRes.status, probeRes.headers);
          if (
            (probeRes.status === 200 || probeRes.status === 206) &&
            (ct.includes('audio/') || ct.includes('octet-stream')) &&
            (totalBytes === null || totalBytes >= MIN_FULL_TRACK_BYTES)
          ) {
            playUrl = probeRes.url && probeRes.url.startsWith('http') ? probeRes.url : mirrorUrl;
            break;
          }
        } catch {
          // Try next mirror.
        }
      }
    }

    return {
      ...binding,
      playUrl,
      playHeaders: playUrl ? this.requestHeaders() : binding.playHeaders,
      expiresAt: playUrl && this.isGdStudio ? Date.now() + GD_URL_TTL_MS : binding.expiresAt,
    };
  }

  async getLyrics(
    binding: SourceBinding,
    options: { signal?: AbortSignal } = {},
  ): Promise<string | null> {
    const source = binding.subSource ?? this.subSources[0] ?? 'netease';
    const url = this.isGdStudio
      ? this.buildUrl({
          types: 'lyric',
          source,
          id: binding.sourceTrackId,
        })
      : this.buildUrl({
          server: source,
          type: 'lrc',
          id: binding.sourceTrackId,
        });
    const payload = await fetchJson<unknown>(
      this.fetchImpl,
      url,
      { signal: options.signal, headers: this.requestHeaders() },
      this.timeoutMs,
    );
    const rec = asRecord(payload);
    const lrc = str(rec.lyric) || str(rec.lrc) || str(asRecord(rec.data).lyric);
    return lrc || null;
  }
}
