import type { SourceBinding } from '../models';
import {
  MIN_FULL_TRACK_BYTES,
  parseTotalBytesFromHeaders,
} from '../fallback/PlaybackValidator';
import {
  asRecord,
  fetchWithTimeout,
  resolveFetch,
  str,
  type FetchAdapterOptions,
  type SourceAdapter,
  type SourceSearchResult,
} from './adapter';

export interface MetingMirrorAdapterOptions extends FetchAdapterOptions {
  /** Ordered list of Meting gateway endpoints used to resolve playable streams. */
  endpoints?: string[];
  /** Optional GD Studio endpoint for full-length 320k Netease stream resolution. */
  gdStudioUrl?: string;
  name?: string;
}

export const DEFAULT_METING_MIRRORS = [
  'https://api.injahow.cn/meting/',
  'https://api.qijieya.cn/meting/',
];
const DEFAULT_GD_STUDIO_URL = 'https://music-api.gdstudio.xyz/api.php';

const DEFAULT_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const MIRROR_URL_TTL_MS = 20 * 60 * 1000;

/**
 * Dual-mirror Meting playback & lyrics resolver (injahow + qijieya).
 * Primarily powers direct playback for imported Netease/QQ tracks and acts as
 * an independent stream fallback when another provider's URL is unavailable.
 */
export class MetingMirrorAdapter implements SourceAdapter {
  readonly id = 'meting_mirror';
  readonly name: string;
  readonly priority: number;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly endpoints: string[];
  private readonly gdStudioUrl: string;

  constructor(options: MetingMirrorAdapterOptions = {}) {
    this.name = options.name ?? '多节点镜像源';
    this.priority = options.priority ?? 70;
    this.fetchImpl = resolveFetch(options.fetchImpl);
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.endpoints =
      options.endpoints && options.endpoints.length > 0
        ? options.endpoints
        : DEFAULT_METING_MIRRORS;
    this.gdStudioUrl = options.gdStudioUrl ?? DEFAULT_GD_STUDIO_URL;
  }

  private headers(): Record<string, string> {
    return { 'User-Agent': DEFAULT_BROWSER_UA };
  }

  async search(): Promise<SourceSearchResult[]> {
    // Public Meting mirrors do not expose a search endpoint; they resolve
    // stream URLs and lyrics by track ID.
    return [];
  }

  private parseServerAndId(binding: SourceBinding): { server: string; id: string } {
    const raw = binding.sourceTrackId.trim();
    if (raw.includes(':')) {
      const [prefix, rest] = raw.split(':', 2);
      const server = prefix === 'qq' ? 'tencent' : prefix || 'netease';
      return { server, id: rest || raw };
    }
    const server =
      binding.subSource === 'qq'
        ? 'tencent'
        : binding.subSource || 'netease';
    return { server, id: raw };
  }

  private async probeMirrorAudioUrl(
    candidateUrl: string,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    try {
      const res = await fetchWithTimeout(
        this.fetchImpl,
        candidateUrl,
        {
          method: 'GET',
          redirect: 'follow',
          signal,
          headers: { ...this.headers(), Range: 'bytes=0-1024' },
        },
        Math.min(5000, this.timeoutMs),
      );
      if (res.status !== 200 && res.status !== 206) return undefined;
      const ct = (res.headers.get('content-type') ?? '').toLowerCase();
      if (!ct.includes('audio/') && !ct.includes('octet-stream') && !ct.includes('video/mp4')) {
        return undefined;
      }
      // Reject short 11s/30s/45s VIP preview clips (< ~1.05 MB).
      const totalBytes = parseTotalBytesFromHeaders(res.status, res.headers);
      if (totalBytes !== null && totalBytes < MIN_FULL_TRACK_BYTES) {
        return undefined;
      }
      return res.url && /^https?:\/\//i.test(res.url) ? res.url : candidateUrl;
    } catch {
      // Try next mirror.
    }
    return undefined;
  }

  private async resolveViaGdStudio(
    server: string,
    id: string,
    quality: SourceBinding['quality'],
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    if (server !== 'netease' || !/^\d+$/.test(id)) return undefined;
    try {
      const br = quality === 'flac' ? '999' : quality === '128k' ? '128' : '320';
      const url = `${this.gdStudioUrl}?types=url&source=netease&id=${encodeURIComponent(id)}&br=${br}`;
      const res = await fetchWithTimeout(
        this.fetchImpl,
        url,
        { signal, headers: this.headers() },
        Math.min(5000, this.timeoutMs),
      );
      if (!res.ok) return undefined;
      const json = asRecord(await res.json());
      const rawUrl = str(json.url).trim();
      const size = Number(json.size ?? 0);
      if (!/^https?:\/\//i.test(rawUrl)) return undefined;
      if (Number.isFinite(size) && size > 0 && size < MIN_FULL_TRACK_BYTES) {
        return undefined;
      }
      return this.probeMirrorAudioUrl(rawUrl, signal);
    } catch {
      return undefined;
    }
  }

  async resolvePlayUrl(
    binding: SourceBinding,
    options: { signal?: AbortSignal } = {},
  ): Promise<SourceBinding> {
    if (binding.playUrl && (binding.expiresAt === undefined || binding.expiresAt > Date.now())) {
      return binding;
    }
    const { server, id } = this.parseServerAndId(binding);
    if (!id) return binding;

    // Try GD Studio first for Netease IDs because it frequently delivers full 320k
    // tracks even when public Meting mirrors return 30s VIP previews.
    const gdUrl = await this.resolveViaGdStudio(server, id, binding.quality, options.signal);
    if (gdUrl) {
      return {
        ...binding,
        playUrl: gdUrl,
        playHeaders: this.headers(),
        expiresAt: Date.now() + MIRROR_URL_TTL_MS,
      };
    }

    for (const base of this.endpoints) {
      const separator = base.includes('?') ? '&' : '?';
      const candidate = `${base}${separator}server=${encodeURIComponent(server)}&type=url&id=${encodeURIComponent(id)}`;
      const verifiedUrl = await this.probeMirrorAudioUrl(candidate, options.signal);
      if (verifiedUrl) {
        return {
          ...binding,
          playUrl: verifiedUrl,
          playHeaders: this.headers(),
          expiresAt: Date.now() + MIRROR_URL_TTL_MS,
        };
      }
    }
    return { ...binding, playUrl: undefined };
  }

  async getLyrics(
    binding: SourceBinding,
    options: { signal?: AbortSignal } = {},
  ): Promise<string | null> {
    const { server, id } = this.parseServerAndId(binding);
    if (!id) return null;
    for (const base of this.endpoints) {
      try {
        const separator = base.includes('?') ? '&' : '?';
        const url = `${base}${separator}server=${encodeURIComponent(server)}&type=lrc&id=${encodeURIComponent(id)}`;
        const res = await fetchWithTimeout(
          this.fetchImpl,
          url,
          { signal: options.signal, headers: this.headers() },
          Math.min(4000, this.timeoutMs),
        );
        if (!res.ok) continue;
        const text = (await res.text()).trim();
        if (text && text.includes('[')) return text;
      } catch {
        // Try next mirror.
      }
    }
    return null;
  }
}
