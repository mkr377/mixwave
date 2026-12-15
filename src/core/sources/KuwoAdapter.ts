import type { QualityLevel, SourceBinding, TrackMeta } from '../models';
import {
  asArray,
  asRecord,
  fetchWithTimeout,
  normalizeDurationMs,
  num,
  resolveFetch,
  splitArtists,
  str,
  stripHtml,
  type FetchAdapterOptions,
  type SourceAdapter,
  type SourceSearchOptions,
  type SourceSearchResult,
} from './adapter';

export interface KuwoAdapterOptions extends FetchAdapterOptions {
  baseUrl?: string;
  name?: string;
}

const DEFAULT_SEARCH_BASE = 'https://search.kuwo.cn';
const DEFAULT_PLAY_BASE = 'https://mobi.kuwo.cn';
const FALLBACK_PLAY_BASE = 'https://antiserver.kuwo.cn';
const DEFAULT_LRC_BASE = 'https://m.kuwo.cn';
const DEFAULT_PIC_BASE = 'https://artistpicserver.kuwo.cn';
const KUWO_ALBUM_COVER_PREFIX = 'https://img4.kuwo.cn/star/albumcover/';
const KUWO_URL_TTL_MS = 25 * 60 * 1000;
const DEFAULT_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function parseKuwoPseudoJson(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    return asRecord(JSON.parse(trimmed));
  } catch {
    // Kuwo search API often returns single-quoted JSON keys/values.
  }
  const normalized = trimmed
    .replace(/([{,]\s*)'([^']+?)'\s*:/g, '$1"$2":')
    .replace(/:\s*'((?:\\'|[^'])*?)'(?=\s*[,}\]])/g, (_m, val: string) => {
      const safe = val.replace(/\\'/g, "'").replace(/"/g, '\\"').replace(/\r?\n/g, ' ');
      return `:"${safe}"`;
    });
  try {
    return asRecord(JSON.parse(normalized));
  } catch {
    try {
      return asRecord(JSON.parse(trimmed.replace(/'/g, '"')));
    } catch {
      return {};
    }
  }
}

function normalizeKuwoImageUrl(url: string): string {
  const trimmed = url.trim();
  // *.kwcdn.kuwo.cn fails HTTPS TLS verification, while *.kuwo.cn serves the exact same
  // artwork over valid HTTPS across Android, iOS (ATS/LiveContainer), and Desktop.
  const kwcdnMatch = /^https?:\/\/([^/]+)\.kwcdn\.kuwo\.cn(\/.*)$/i.exec(trimmed);
  const httpsUrl = kwcdnMatch
    ? `https://${kwcdnMatch[1]}.kuwo.cn${kwcdnMatch[2]}`
    : trimmed.replace(/^http:\/\//i, 'https://');
  return httpsUrl.replace(/\/star\/albumcover\/(?:120|240)\//i, '/star/albumcover/500/');
}

function buildKuwoCoverFromShort(shortPath: string): string | undefined {
  const cleaned = shortPath.trim();
  if (!cleaned) return undefined;
  if (/^https?:\/\//i.test(cleaned)) {
    return normalizeKuwoImageUrl(cleaned);
  }
  const normalized = cleaned.replace(/^\/+/, '').replace(/^120\//, '500/');
  return `${KUWO_ALBUM_COVER_PREFIX}${normalized}`;
}

function formatLrcTimestamp(seconds: number): string {
  const safe = Math.max(0, seconds);
  const mins = Math.floor(safe / 60);
  const secs = safe - mins * 60;
  const mm = String(mins).padStart(2, '0');
  const ss = secs.toFixed(2).padStart(5, '0');
  return `[${mm}:${ss}]`;
}

/**
 * Independent Kuwo Music source adapter.
 * Uses Kuwo search, high-res album cover lookup, dual playback endpoints
 * (mobi.kuwo.cn + antiserver fallback), and mobile LRC endpoint.
 */
export class KuwoAdapter implements SourceAdapter {
  readonly id = 'kuwo';
  readonly name: string;
  readonly priority: number;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly searchBase: string;
  private readonly coverCache = new Map<string, string>();

  constructor(options: KuwoAdapterOptions = {}) {
    this.name = options.name ?? '酷我音乐';
    this.priority = options.priority ?? 85;
    this.fetchImpl = resolveFetch(options.fetchImpl);
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.searchBase = (options.baseUrl ?? DEFAULT_SEARCH_BASE).replace(/\/+$/, '');
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      'User-Agent': DEFAULT_BROWSER_UA,
      ...extra,
    };
  }

  private async fetchRidCover(rid: string, signal?: AbortSignal): Promise<string | undefined> {
    const cached = this.coverCache.get(rid);
    if (cached) return cached;
    try {
      const url = `${DEFAULT_PIC_BASE}/pic.web?corp=kuwo&type=rid_pic&pictype=500&size=500&rid=${encodeURIComponent(rid)}`;
      const res = await fetchWithTimeout(
        this.fetchImpl,
        url,
        { signal, headers: this.headers() },
        Math.min(2500, this.timeoutMs),
      );
      if (!res.ok) return undefined;
      const text = (await res.text()).trim();
      if (/^https?:\/\//i.test(text) && !/no_pic/i.test(text)) {
        const normalizedUrl = normalizeKuwoImageUrl(text);
        this.coverCache.set(rid, normalizedUrl);
        return normalizedUrl;
      }
    } catch {
      // Non-critical cover lookup failure.
    }
    return undefined;
  }

  async search(query: string, options: SourceSearchOptions = {}): Promise<SourceSearchResult[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const limit = options.limit ?? 10;
    const params = new URLSearchParams({
      all: trimmed,
      ft: 'music',
      itemset: 'web_2013',
      client: 'kt',
      pn: '0',
      rn: String(Math.max(limit, 10)),
      rformat: 'json',
      encoding: 'utf8',
      vipver: 'MUSIC_8.0.3.1',
    });
    const url = `${this.searchBase}/r.s?${params.toString()}`;
    const res = await fetchWithTimeout(
      this.fetchImpl,
      url,
      { signal: options.signal, headers: this.headers() },
      this.timeoutMs,
    );
    if (!res.ok) {
      throw new Error(`Kuwo search failed with HTTP ${res.status}`);
    }
    const raw = await res.text();
    const payload = parseKuwoPseudoJson(raw);
    const list = asArray(payload.abslist);

    const parsedItems: Array<{ result: SourceSearchResult; rid: string; isAccompaniment: boolean }> = [];
    for (const item of list) {
      const rec = asRecord(item);
      const rawRid = str(rec.MUSICRID) || str(rec.DC_TARGETID);
      const rid = rawRid.replace(/^MUSIC_/i, '').trim();
      const title = stripHtml(str(rec.SONGNAME) || str(rec.NAME));
      if (!rid || !title) continue;
      const artistRaw = stripHtml(str(rec.ARTIST));
      const artists = splitArtists(artistRaw);
      const album = stripHtml(str(rec.ALBUM)) || undefined;
      const durationMs = normalizeDurationMs(rec.DURATION);
      const coverUrl =
        buildKuwoCoverFromShort(str(rec.web_albumpic_short)) ??
        buildKuwoCoverFromShort(str(rec.hts_MVPIC)) ??
        this.coverCache.get(rid);
      const meta: TrackMeta = {
        title,
        artists: artists.length > 0 ? artists : ['未知歌手'],
        album,
        durationMs,
        coverUrl,
      };
      const binding: SourceBinding = {
        providerId: this.id,
        sourceTrackId: rid,
        quality: '320k',
      };
      const isAccompaniment = /伴奏|ktv版|铃声/i.test(title) && !/伴奏|ktv|铃声/i.test(trimmed);
      parsedItems.push({ result: { meta, binding }, rid, isAccompaniment });
    }

    // Prefer vocal originals over KTV accompaniments.
    parsedItems.sort((a, b) => Number(a.isAccompaniment) - Number(b.isAccompaniment));
    const sliced = parsedItems.slice(0, limit);

    // Fill missing covers for top results via rid_pic concurrently.
    const missing = sliced.filter((entry) => !entry.result.meta.coverUrl).slice(0, 10);
    if (missing.length > 0) {
      await Promise.allSettled(
        missing.map(async (entry) => {
          const cover = await this.fetchRidCover(entry.rid, options.signal);
          if (cover) entry.result.meta.coverUrl = cover;
        }),
      );
    }

    return sliced.map((entry) => entry.result);
  }

  private qualityToBr(quality: QualityLevel): string {
    if (quality === '128k') return '128kmp3';
    return '320kmp3';
  }

  async resolvePlayUrl(
    binding: SourceBinding,
    options: { signal?: AbortSignal } = {},
  ): Promise<SourceBinding> {
    if (binding.playUrl && (binding.expiresAt === undefined || binding.expiresAt > Date.now())) {
      return binding;
    }
    const rid = binding.sourceTrackId.replace(/^MUSIC_/i, '').trim();
    const br = this.qualityToBr(binding.quality);
    let playUrl: string | undefined;

    // Primary endpoint: mobi.kuwo.cn (returns 320kbps MP3 JSON).
    try {
      const mobiUrl =
        `${DEFAULT_PLAY_BASE}/mobi.s?f=web&user=0&source=kwplayer_ar_5.1.0.0_B_jiakong_vh.apk` +
        `&type=convert_url_with_sign&rid=${encodeURIComponent(rid)}&br=${encodeURIComponent(br)}`;
      const res = await fetchWithTimeout(
        this.fetchImpl,
        mobiUrl,
        { signal: options.signal, headers: this.headers() },
        this.timeoutMs,
      );
      if (res.ok) {
        const json = asRecord(await res.json());
        const data = asRecord(json.data);
        const candidate = str(data.url).trim();
        if (/^https?:\/\//i.test(candidate)) {
          playUrl = candidate;
        }
      }
    } catch {
      // Fall through to antiserver fallback.
    }

    // Secondary endpoint: antiserver.kuwo.cn plain-text URL response.
    if (!playUrl) {
      try {
        const antiUrl =
          `${FALLBACK_PLAY_BASE}/anti.s?type=convert_url&rid=MUSIC_${encodeURIComponent(rid)}` +
          `&format=mp3&response=url`;
        const res = await fetchWithTimeout(
          this.fetchImpl,
          antiUrl,
          { signal: options.signal, headers: this.headers() },
          this.timeoutMs,
        );
        if (res.ok) {
          const text = (await res.text()).trim();
          if (/^https?:\/\//i.test(text)) {
            playUrl = text;
          }
        }
      } catch {
        // Leave playUrl undefined so FallbackResolver tries other providers.
      }
    }

    return {
      ...binding,
      playUrl,
      playHeaders: playUrl ? this.headers() : binding.playHeaders,
      expiresAt: playUrl ? Date.now() + KUWO_URL_TTL_MS : binding.expiresAt,
    };
  }

  async getLyrics(
    binding: SourceBinding,
    options: { signal?: AbortSignal } = {},
  ): Promise<string | null> {
    const rid = binding.sourceTrackId.replace(/^MUSIC_/i, '').trim();
    const url = `${DEFAULT_LRC_BASE}/newh5/singles/songinfoandlrc?musicId=${encodeURIComponent(rid)}&httpsStatus=1&reqId=mixwave`;
    const res = await fetchWithTimeout(
      this.fetchImpl,
      url,
      {
        signal: options.signal,
        headers: this.headers({ Referer: 'https://m.kuwo.cn/' }),
      },
      this.timeoutMs,
    );
    if (!res.ok) return null;
    const json = asRecord(await res.json());
    const data = asRecord(json.data);
    const list = asArray(data.lrclist);
    if (list.length === 0) return null;
    const lines: string[] = [];
    for (const entry of list) {
      const rec = asRecord(entry);
      const text = stripHtml(str(rec.lineLyric));
      const timeSec = num(rec.time, -1);
      if (timeSec < 0 || !text) continue;
      lines.push(`${formatLrcTimestamp(timeSec)}${text}`);
    }
    return lines.length > 0 ? lines.join('\n') : null;
  }
}
