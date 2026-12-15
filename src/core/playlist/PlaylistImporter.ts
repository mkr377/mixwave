import type { SourceBinding, TrackMeta, UnifiedTrack } from '../models';
import {
  asArray,
  asRecord,
  fetchWithTimeout,
  normalizeDurationMs,
  resolveFetch,
  splitArtists,
  str,
  stripHtml,
} from '../sources/adapter';
import { buildCanonicalKey } from '../sources/fingerprint';

export type PlaylistPlatform = 'netease' | 'qq' | 'kuwo';
export type PlaylistPlatformInput = 'auto' | PlaylistPlatform;

export interface ParsedPlaylistInput {
  platform: PlaylistPlatform;
  playlistId: string;
}

export interface ImportedPlaylistResult {
  platform: PlaylistPlatform;
  playlistId: string;
  name: string;
  coverUrl?: string;
  tracks: UnifiedTrack[];
}

export interface ImportPlaylistOptions {
  platform?: PlaylistPlatformInput;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxTracks?: number;
}

const DEFAULT_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function normalizeImageUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const trimmed = url.trim();
  if (!trimmed || /no_pic/i.test(trimmed)) return undefined;
  const withScheme = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
  if (!/^https?:\/\//i.test(withScheme)) return undefined;
  if (/\/$/.test(withScheme)) return undefined;
  const kuwoMatch = /^https?:\/\/([^/]+)\.kwcdn\.kuwo\.cn(\/.*)$/i.exec(withScheme);
  const httpsUrl = kuwoMatch
    ? `https://${kuwoMatch[1]}.kuwo.cn${kuwoMatch[2]}`
    : withScheme.replace(/^http:\/\//i, 'https://');
  return httpsUrl.replace(/\/star\/albumcover\/(?:120|240)\//i, '/star/albumcover/500/');
}

function isMetingProxyCover(url: string | undefined): boolean {
  if (!url) return true;
  return /^https?:\/\/(?:api\.injahow\.cn|api\.qijieya\.cn)\/meting\/\?/i.test(url.trim());
}

let neteaseDetailBlockedUntil = 0;
const NETEASE_DETAIL_COOLDOWN_MS = 5 * 60 * 1000;

export function resetNeteaseSongDetailCircuit(): void {
  neteaseDetailBlockedUntil = 0;
}

/**
 * Batch-resolve official high-res Netease CDN album artwork (`p1.music.126.net`)
 * using `/api/song/detail?ids=[...]`. Automatically trips a cooldown circuit when
 * Netease responds with anti-abuse code 405 / -462 so callers fall back immediately.
 */
export async function fetchNeteaseSongDetailCovers(
  songIds: string[],
  options: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    signal?: AbortSignal;
    batchSize?: number;
    maxBatches?: number;
  } = {},
): Promise<Map<string, string>> {
  const uniqueIds = Array.from(
    new Set(songIds.map((id) => id.trim()).filter((id) => /^\d+$/.test(id))),
  );
  const map = new Map<string, string>();
  if (uniqueIds.length === 0) return map;
  if (Date.now() < neteaseDetailBlockedUntil) return map;

  const fetchImpl = resolveFetch(options.fetchImpl);
  const timeoutMs = Math.min(options.timeoutMs ?? 6000, 8000);
  const batchSize = Math.max(1, Math.min(options.batchSize ?? 100, 150));
  const maxBatches = options.maxBatches ?? 6;
  const batches: string[][] = [];
  for (let i = 0; i < uniqueIds.length && batches.length < maxBatches; i += batchSize) {
    batches.push(uniqueIds.slice(i, i + batchSize));
  }

  // Serial batches reduce Netease 405 rate-limit hits; abort immediately on 405/-462.
  for (const batch of batches) {
    if (options.signal?.aborted || Date.now() < neteaseDetailBlockedUntil) break;
    try {
      const payload = await fetchJsonSafe(
        fetchImpl,
        `https://music.163.com/api/song/detail?ids=[${batch.join(',')}]`,
        { Referer: 'https://music.163.com/' },
        timeoutMs,
        options.signal,
      );
      const root = asRecord(payload);
      const code = Number(root.code ?? 200);
      if (code === 405 || code === -462 || code === 406) {
        neteaseDetailBlockedUntil = Date.now() + NETEASE_DETAIL_COOLDOWN_MS;
        break;
      }
      const songs = asArray(root.songs);
      for (const item of songs) {
        const rec = asRecord(item);
        const id = str(rec.id).trim();
        const album = asRecord(rec.album ?? rec.al);
        const pic = normalizeImageUrl(str(album.picUrl) || str(album.blurPicUrl));
        if (id && pic) {
          map.set(id, pic);
        }
      }
    } catch {
      // Ignore single batch failure and allow downstream QQ batch fallback to cover it.
    }
  }
  return map;
}

function toHttps(url: string | undefined): string | undefined {
  return normalizeImageUrl(url);
}

function extractUrlFromText(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s"'<>]+/i);
  return match ? match[0].replace(/[),.;!?，。；！？】》」]+$/g, '') : null;
}

function extractDirectPlatformAndId(input: string): ParsedPlaylistInput | null {
  const text = input.trim();
  if (!text) return null;

  // Netease URLs:
  // https://music.163.com/#/playlist?id=3778678
  // https://y.music.163.com/m/playlist?id=3778678&userid=...
  // https://music.163.com/playlist/3778678/...
  if (/163\.com/i.test(text)) {
    const m =
      text.match(/[?&#]id=(\d{5,})/i) ??
      text.match(/\/playlist\/(\d{5,})/i) ??
      text.match(/\/toplist\?id=(\d{5,})/i);
    if (m) return { platform: 'netease', playlistId: m[1] };
  }

  // QQ Music URLs:
  // https://y.qq.com/n/ryqq/playlist/2646688496
  // https://i.y.qq.com/n2/m/share/details/taoge.html?id=2646688496
  // https://y.qq.com/n/yqq/playsquare/2646688496.html
  if (/qq\.com/i.test(text)) {
    const m =
      text.match(/\/(?:playlist|playsquare)\/(\d{5,})/i) ??
      text.match(/[?&#](?:id|tid|disstid)=(\d{5,})/i);
    if (m) return { platform: 'qq', playlistId: m[1] };
  }

  // Kuwo URLs:
  // https://www.kuwo.cn/playlist_detail/1082685104
  // https://m.kuwo.cn/h5app/playlist/1082685104
  if (/kuwo\.cn/i.test(text)) {
    const m =
      text.match(/\/playlist(?:_detail)?\/(\d{5,})/i) ??
      text.match(/[?&#](?:pid|id)=(\d{5,})/i);
    if (m) return { platform: 'kuwo', playlistId: m[1] };
  }

  return null;
}

function isShortShareUrl(url: string): boolean {
  return /(?:163cn\.tv|163cn\.link|c6\.y\.qq\.com|c\.y\.qq\.com\/base|t\.cn|dwz\.cn)/i.test(url);
}

/**
 * Parse a pasted playlist link, share text, or numeric playlist ID.
 * Expands short share links when necessary.
 */
export async function parsePlaylistInput(
  rawInput: string,
  options: {
    platform?: PlaylistPlatformInput;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<ParsedPlaylistInput | null> {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  const direct = extractDirectPlatformAndId(trimmed);
  if (direct) return direct;

  const extractedUrl = extractUrlFromText(trimmed);
  if (extractedUrl) {
    const fromUrl = extractDirectPlatformAndId(extractedUrl);
    if (fromUrl) return fromUrl;

    // Expand short share URLs (e.g. 163cn.tv / c6.y.qq.com).
    if (isShortShareUrl(extractedUrl)) {
      try {
        const fetchImpl = resolveFetch(options.fetchImpl);
        const res = await fetchWithTimeout(
          fetchImpl,
          extractedUrl,
          {
            method: 'GET',
            redirect: 'follow',
            signal: options.signal,
            headers: { 'User-Agent': DEFAULT_BROWSER_UA },
          },
          options.timeoutMs ?? 8000,
        );
        const finalUrl = res.url || '';
        const fromFinal = extractDirectPlatformAndId(finalUrl);
        if (fromFinal) return fromFinal;
        const body = await res.text();
        const fromBody = extractDirectPlatformAndId(body);
        if (fromBody) return fromBody;
      } catch {
        // Fall through to numeric extraction.
      }
    }
  }

  // Plain numeric ID (either pure digits or mixed share snippet containing digits).
  const pureDigits = trimmed.match(/^(\d{5,})$/) ?? trimmed.match(/\b(\d{6,})\b/);
  if (pureDigits) {
    const hint = options.platform && options.platform !== 'auto' ? options.platform : null;
    if (hint) return { platform: hint, playlistId: pureDigits[1] };
    // Infer platform from share text keywords if present.
    if (/qq音乐|qq\s*music|绿钻/i.test(trimmed)) {
      return { platform: 'qq', playlistId: pureDigits[1] };
    }
    if (/酷我|kuwo/i.test(trimmed)) {
      return { platform: 'kuwo', playlistId: pureDigits[1] };
    }
    return { platform: 'netease', playlistId: pureDigits[1] };
  }

  return null;
}

function buildImportedTrack(
  meta: TrackMeta,
  binding: SourceBinding,
): UnifiedTrack {
  const cleanMeta: TrackMeta = {
    title: meta.title.trim(),
    artists: meta.artists.length > 0 ? meta.artists : ['未知歌手'],
    album: meta.album?.trim() || undefined,
    durationMs: meta.durationMs > 0 ? meta.durationMs : 0,
    coverUrl: toHttps(meta.coverUrl),
    lrcUrl: toHttps(meta.lrcUrl),
  };
  return {
    canonicalKey: buildCanonicalKey(cleanMeta),
    meta: cleanMeta,
    primaryBinding: binding,
    bindings: [binding],
  };
}

function extractTitleFromShareText(rawInput: string): string | undefined {
  const withoutUrl = rawInput.replace(/https?:\/\/\S+/gi, ' ').trim();
  if (!withoutUrl) return undefined;
  const quoted = withoutUrl.match(/[《「【“"]([^》」】”"]{2,40})[》」】”"]/);
  if (quoted?.[1]) return quoted[1].trim();
  const neteasePrefix = withoutUrl.match(/分享歌单[:：]\s*(.+)$/);
  if (neteasePrefix?.[1]) {
    // Strip trailing creator handle if repeated (e.g. "sat_46喜欢的音乐 sat_46").
    const cleaned = neteasePrefix[1].replace(/\s+[^\s]+$/, (tail, offset, whole) => {
      const token = tail.trim();
      const head = whole.slice(0, offset).trim();
      return token.length >= 2 && head.includes(token) ? '' : tail;
    });
    const finalName = cleaned.trim();
    if (finalName.length >= 2 && finalName.length <= 50) return finalName;
  }
  return undefined;
}

function dedupeTracks(tracks: UnifiedTrack[], maxTracks: number): UnifiedTrack[] {
  const out: UnifiedTrack[] = [];
  const seen = new Set<string>();
  for (const track of tracks) {
    if (!track.meta.title) continue;
    const uniqueId = `${track.primaryBinding.providerId}:${track.primaryBinding.sourceTrackId}`;
    if (seen.has(uniqueId)) continue;
    seen.add(uniqueId);
    out.push(track);
    if (out.length >= maxTracks) break;
  }
  return out;
}

async function fetchJsonSafe(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<unknown> {
  const res = await fetchWithTimeout(
    fetchImpl,
    url,
    {
      signal,
      headers: { 'User-Agent': DEFAULT_BROWSER_UA, ...headers },
    },
    timeoutMs,
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function parseMetingPlaylistItems(
  payload: unknown,
  platform: 'netease' | 'qq',
  maxTracks: number,
): UnifiedTrack[] {
  const list = Array.isArray(payload) ? payload : asArray(asRecord(payload).data);
  const tracks: UnifiedTrack[] = [];
  for (let i = 0; i < list.length && tracks.length < maxTracks; i += 1) {
    const rec = asRecord(list[i]);
    const title = stripHtml(str(rec.name) || str(rec.title));
    if (!title) continue;
    const artists = splitArtists(rec.artist ?? rec.author);
    const coverUrl = toHttps(str(rec.pic) || str(rec.cover));
    const lrcUrl = toHttps(str(rec.lrc));
    const rawUrl = str(rec.url);
    const idMatch = rawUrl.match(/[?&]id=([^&]+)/);
    const songId = idMatch?.[1] ?? `${platform}_${i}`;
    const binding: SourceBinding =
      platform === 'netease' && /^\d+$/.test(songId)
        ? {
            providerId: 'meting_mirror',
            sourceTrackId: `netease:${songId}`,
            subSource: 'netease',
            quality: '320k',
          }
        : {
            providerId: 'imported',
            sourceTrackId: `${platform}:${songId}`,
            subSource: platform,
            quality: '320k',
          };
    tracks.push(
      buildImportedTrack(
        {
          title,
          artists,
          durationMs: normalizeDurationMs(rec.duration ?? rec.dt),
          coverUrl,
          lrcUrl,
        },
        binding,
      ),
    );
  }
  return dedupeTracks(tracks, maxTracks);
}

async function fetchNeteasePlaylist(
  playlistId: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  maxTracks: number,
  signal?: AbortSignal,
  hintName?: string,
): Promise<ImportedPlaylistResult> {
  const errors: string[] = [];
  let primaryResult: ImportedPlaylistResult | null = null;
  let expectedCount = 0;

  // Primary: Netease public playlist detail API (returns name, cover, album covers).
  try {
    const payload = await fetchJsonSafe(
      fetchImpl,
      `https://music.163.com/api/playlist/detail?id=${encodeURIComponent(playlistId)}`,
      { Referer: 'https://music.163.com/' },
      timeoutMs,
      signal,
    );
    const root = asRecord(payload);
    const result = asRecord(root.result ?? root.playlist);
    const rawTracks = asArray(result.tracks);
    expectedCount = Number(result.trackCount ?? rawTracks.length) || 0;
    if (rawTracks.length > 0) {
      const tracks: UnifiedTrack[] = [];
      for (const item of rawTracks) {
        const rec = asRecord(item);
        const title = stripHtml(str(rec.name));
        if (!title) continue;
        const artistObjs = asArray(rec.artists ?? rec.ar);
        const artists = artistObjs
          .map((a) => stripHtml(str(asRecord(a).name)))
          .filter(Boolean);
        const album = asRecord(rec.album ?? rec.al);
        const albumName = stripHtml(str(album.name)) || undefined;
        const coverUrl = toHttps(str(album.picUrl) || str(album.blurPicUrl));
        const songId = str(rec.id) || title;
        const binding: SourceBinding = /^\d+$/.test(songId)
          ? {
              providerId: 'meting_mirror',
              sourceTrackId: `netease:${songId}`,
              subSource: 'netease',
              quality: '320k',
            }
          : {
              providerId: 'imported',
              sourceTrackId: `netease:${songId}`,
              subSource: 'netease',
              quality: '320k',
            };
        tracks.push(
          buildImportedTrack(
            {
              title,
              artists,
              album: albumName,
              durationMs: normalizeDurationMs(rec.duration ?? rec.dt),
              coverUrl,
            },
            binding,
          ),
        );
      }
      const deduped = dedupeTracks(tracks, maxTracks);
      if (deduped.length > 0) {
        primaryResult = {
          platform: 'netease',
          playlistId,
          name: stripHtml(str(result.name)) || hintName || `网易云歌单 ${playlistId}`,
          coverUrl: toHttps(str(result.coverImgUrl)) ?? deduped[0]?.meta.coverUrl,
          tracks: deduped,
        };
        if (expectedCount <= deduped.length || deduped.length >= maxTracks) {
          return primaryResult;
        }
      }
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  // Backup nodes: injahow & qijieya Meting gateways (often return full >200 track playlists).
  const backupUrls = [
    `https://api.qijieya.cn/meting/?server=netease&type=playlist&id=${encodeURIComponent(playlistId)}`,
    `https://api.injahow.cn/meting/?server=netease&type=playlist&id=${encodeURIComponent(playlistId)}`,
  ];
  for (const url of backupUrls) {
    try {
      const payload = await fetchJsonSafe(fetchImpl, url, {}, timeoutMs, signal);
      const tracks = parseMetingPlaylistItems(payload, 'netease', maxTracks);
      if (tracks.length > 0) {
        if (primaryResult && primaryResult.tracks.length >= tracks.length) {
          return primaryResult;
        }
        // Preserve reliable direct CDN artwork/metadata already returned by Netease primary API.
        if (primaryResult) {
          const bySourceId = new Map<string, UnifiedTrack>();
          const byCanonical = new Map<string, UnifiedTrack>();
          for (const t of primaryResult.tracks) {
            bySourceId.set(t.primaryBinding.sourceTrackId, t);
            if (!byCanonical.has(t.canonicalKey)) byCanonical.set(t.canonicalKey, t);
          }
          for (const track of tracks) {
            const matched =
              bySourceId.get(track.primaryBinding.sourceTrackId) ??
              byCanonical.get(track.canonicalKey);
            if (!matched) continue;
            if (matched.meta.coverUrl && !isMetingProxyCover(matched.meta.coverUrl)) {
              track.meta.coverUrl = matched.meta.coverUrl;
            }
            if (!track.meta.album && matched.meta.album) {
              track.meta.album = matched.meta.album;
            }
            if (track.meta.durationMs <= 0 && matched.meta.durationMs > 0) {
              track.meta.durationMs = matched.meta.durationMs;
            }
          }
        }
        // Upgrade remaining fragile Meting `type=pic` or missing covers to direct Netease CDN URLs.
        const idsToEnrich: string[] = [];
        for (const track of tracks) {
          if (!track.meta.coverUrl || isMetingProxyCover(track.meta.coverUrl)) {
            const m = /^netease:(\d+)$/.exec(track.primaryBinding.sourceTrackId);
            if (m) idsToEnrich.push(m[1]);
          }
        }
        if (idsToEnrich.length > 0) {
          const directCovers = await fetchNeteaseSongDetailCovers(idsToEnrich, {
            fetchImpl,
            timeoutMs,
            signal,
            batchSize: 50,
            maxBatches: 6,
          });
          for (const track of tracks) {
            const m = /^netease:(\d+)$/.exec(track.primaryBinding.sourceTrackId);
            const direct = m ? directCovers.get(m[1]) : undefined;
            if (direct) {
              track.meta.coverUrl = direct;
            }
          }
        }
        const firstGoodCover = tracks.find(
          (t) => t.meta.coverUrl && !isMetingProxyCover(t.meta.coverUrl),
        )?.meta.coverUrl;
        return {
          platform: 'netease',
          playlistId,
          name: primaryResult?.name || hintName || `网易云歌单 ${playlistId}`,
          coverUrl:
            (primaryResult?.coverUrl && !isMetingProxyCover(primaryResult.coverUrl)
              ? primaryResult.coverUrl
              : undefined) ??
            firstGoodCover ??
            tracks[0]?.meta.coverUrl,
          tracks,
        };
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  if (primaryResult) return primaryResult;

  throw new Error(
    `未能解析网易云歌单（请确认歌单为公开状态，ID: ${playlistId}${errors[0] ? `，${errors[0]}` : ''}）`,
  );
}

async function fetchQQPlaylist(
  playlistId: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  maxTracks: number,
  signal?: AbortSignal,
): Promise<ImportedPlaylistResult> {
  const errors: string[] = [];
  const qqEndpoints = [
    `https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&disstid=${encodeURIComponent(playlistId)}&format=json`,
    `https://i.y.qq.com/qzone-music/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&disstid=${encodeURIComponent(playlistId)}&format=json`,
  ];

  for (const url of qqEndpoints) {
    try {
      const payload = await fetchJsonSafe(
        fetchImpl,
        url,
        { Referer: 'https://y.qq.com/' },
        timeoutMs,
        signal,
      );
      const cdlist = asArray(asRecord(payload).cdlist);
      const cd = asRecord(cdlist[0]);
      const songlist = asArray(cd.songlist);
      if (songlist.length > 0) {
        const tracks: UnifiedTrack[] = [];
        for (const item of songlist) {
          const rec = asRecord(item);
          const title = stripHtml(str(rec.songname) || str(rec.name));
          if (!title) continue;
          const singers = asArray(rec.singer)
            .map((s) => stripHtml(str(asRecord(s).name)))
            .filter(Boolean);
          const albumName = stripHtml(str(rec.albumname) || str(asRecord(rec.album).name)) || undefined;
          const albumMid = str(rec.albummid) || str(asRecord(rec.album).mid);
          const coverUrl = albumMid
            ? `https://y.gtimg.cn/music/photo_new/T002R500x500M000${encodeURIComponent(albumMid)}.jpg`
            : undefined;
          const songMid = str(rec.songmid) || str(rec.mid) || str(rec.songid) || title;
          tracks.push(
            buildImportedTrack(
              {
                title,
                artists: singers,
                album: albumName,
                durationMs: normalizeDurationMs(rec.interval),
                coverUrl,
              },
              {
                providerId: 'imported',
                sourceTrackId: `qq:${songMid}`,
                subSource: 'qq',
                quality: '320k',
              },
            ),
          );
        }
        const deduped = dedupeTracks(tracks, maxTracks);
        if (deduped.length > 0) {
          return {
            platform: 'qq',
            playlistId,
            name: stripHtml(str(cd.dissname)) || `QQ音乐歌单 ${playlistId}`,
            coverUrl: toHttps(str(cd.logo)) ?? deduped[0]?.meta.coverUrl,
            tracks: deduped,
          };
        }
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  // Backup node: injahow Meting gateway for Tencent playlists.
  try {
    const payload = await fetchJsonSafe(
      fetchImpl,
      `https://api.injahow.cn/meting/?server=tencent&type=playlist&id=${encodeURIComponent(playlistId)}`,
      {},
      timeoutMs,
      signal,
    );
    const tracks = parseMetingPlaylistItems(payload, 'qq', maxTracks);
    if (tracks.length > 0) {
      return {
        platform: 'qq',
        playlistId,
        name: `QQ音乐歌单 ${playlistId}`,
        coverUrl: tracks[0]?.meta.coverUrl,
        tracks,
      };
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  throw new Error(
    `未能解析QQ音乐歌单（请确认歌单为公开状态，ID: ${playlistId}${errors[0] ? `，${errors[0]}` : ''}）`,
  );
}

async function fetchKuwoPlaylist(
  playlistId: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  maxTracks: number,
  signal?: AbortSignal,
): Promise<ImportedPlaylistResult> {
  const url =
    `https://nplserver.kuwo.cn/pl.svc?op=getlistinfo&pid=${encodeURIComponent(playlistId)}` +
    `&pn=0&rn=${Math.min(maxTracks, 500)}&encode=utf8&keyset=pl2012&identity=kuwo&pcmp4=1&vipver=MUSIC_9.0.5.0_W1&newver=1`;
  const payload = await fetchJsonSafe(fetchImpl, url, {}, timeoutMs, signal);
  const root = asRecord(payload);
  const list = asArray(root.musiclist);
  const tracks: UnifiedTrack[] = [];
  for (const item of list) {
    const rec = asRecord(item);
    const rid = str(rec.id).replace(/^MUSIC_/i, '').trim();
    const title = stripHtml(str(rec.name) || str(rec.FSONGNAME));
    if (!rid || !title) continue;
    const artists = splitArtists(stripHtml(str(rec.artist) || str(rec.FARTIST)));
    const album = stripHtml(str(rec.album) || str(rec.FALBUM)) || undefined;
    const rawPic =
      str(rec.albumpic) ||
      str(rec.musicPic) ||
      str(rec.pic) ||
      str(rec.web_albumpic_short) ||
      str(rec.artistPic);
    const coverUrl = rawPic
      ? /^https?:\/\//i.test(rawPic) || rawPic.startsWith('//')
        ? normalizeImageUrl(rawPic)
        : normalizeImageUrl(
            `https://img4.kuwo.cn/star/albumcover/${rawPic.replace(/^\/+/, '').replace(/^(?:120|240)\//, '500/')}`,
          )
      : undefined;
    tracks.push(
      buildImportedTrack(
        {
          title,
          artists,
          album,
          durationMs: normalizeDurationMs(rec.duration),
          coverUrl,
        },
        {
          providerId: 'kuwo',
          sourceTrackId: rid,
          quality: '320k',
        },
      ),
    );
  }
  const deduped = dedupeTracks(tracks, maxTracks);
  if (deduped.length === 0) {
    throw new Error(`未能解析酷我歌单（ID: ${playlistId}）`);
  }
  // Enrich covers for the first 30 tracks when Kuwo playlist API omits per-track pics.
  const missingCovers = deduped.filter((t) => !t.meta.coverUrl).slice(0, 30);
  if (missingCovers.length > 0) {
    const concurrency = 8;
    for (let i = 0; i < missingCovers.length; i += concurrency) {
      const batch = missingCovers.slice(i, i + concurrency);
      await Promise.allSettled(
        batch.map(async (track) => {
          try {
            const rid = track.primaryBinding.sourceTrackId;
            const res = await fetchWithTimeout(
              fetchImpl,
              `https://artistpicserver.kuwo.cn/pic.web?corp=kuwo&type=rid_pic&pictype=500&size=500&rid=${encodeURIComponent(rid)}`,
              { signal, headers: { 'User-Agent': DEFAULT_BROWSER_UA } },
              2500,
            );
            if (!res.ok) return;
            const pic = normalizeImageUrl((await res.text()).trim());
            if (pic && !/no_pic/i.test(pic)) {
              track.meta.coverUrl = pic;
            }
          } catch {
            // Ignore non-critical cover enrichment failures.
          }
        }),
      );
    }
  }
  return {
    platform: 'kuwo',
    playlistId,
    name: stripHtml(str(root.title)) || `酷我歌单 ${playlistId}`,
    coverUrl: toHttps(str(root.pic)) ?? deduped[0]?.meta.coverUrl,
    tracks: deduped,
  };
}

/**
 * Import an external playlist from Netease Cloud Music, QQ Music, or Kuwo
 * using a pasted share text, URL (including short links), or numeric ID.
 */
export async function importExternalPlaylist(
  input: string,
  options: ImportPlaylistOptions = {},
): Promise<ImportedPlaylistResult> {
  const fetchImpl = resolveFetch(options.fetchImpl);
  const timeoutMs = options.timeoutMs ?? 12000;
  const maxTracks = options.maxTracks ?? 2000;
  const hintName = extractTitleFromShareText(input);

  const parsed = await parsePlaylistInput(input, {
    platform: options.platform,
    fetchImpl,
    timeoutMs,
    signal: options.signal,
  });

  if (!parsed) {
    throw new Error('未识别到有效的歌单链接或歌单 ID，请粘贴网易云、QQ音乐或酷我歌单链接');
  }

  // When user entered a bare numeric ID with platform="auto", try the inferred platform
  // first and fall back to the other major platform if it fails.
  const isBareNumeric = /^\d{5,}$/.test(input.trim());
  const tryOrder: PlaylistPlatform[] =
    isBareNumeric && (!options.platform || options.platform === 'auto')
      ? [parsed.platform, parsed.platform === 'netease' ? 'qq' : 'netease', 'kuwo']
      : [parsed.platform];

  let lastError: Error | null = null;
  for (const platform of tryOrder) {
    try {
      if (platform === 'netease') {
        return await fetchNeteasePlaylist(
          parsed.playlistId,
          fetchImpl,
          timeoutMs,
          maxTracks,
          options.signal,
          hintName,
        );
      }
      if (platform === 'qq') {
        return await fetchQQPlaylist(parsed.playlistId, fetchImpl, timeoutMs, maxTracks, options.signal);
      }
      return await fetchKuwoPlaylist(parsed.playlistId, fetchImpl, timeoutMs, maxTracks, options.signal);
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw lastError ?? new Error('歌单导入失败，请稍后重试');
}
