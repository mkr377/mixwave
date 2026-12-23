import type { TrackMeta, UnifiedTrack } from '../models';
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
} from '../sources/adapter';
import { buildCanonicalKey } from '../sources/fingerprint';
import { importExternalPlaylist } from './PlaylistImporter';

export type DiscoverCollectionSource =
  | 'kuwo-playlist'
  | 'kuwo-chart'
  | 'netease-chart'
  | 'netease-daily';

export const NETEASE_DAILY_RECOMMEND_COLLECTION: DiscoverCollection = {
  id: 'ne-daily-recommend',
  source: 'netease-daily',
  sourceId: 'daily',
  title: '每日推荐',
  subtitle: '每日精选 30 首好歌',
  trackCount: 30,
};

export interface DiscoverCollection {
  id: string;
  source: DiscoverCollectionSource;
  sourceId: string;
  title: string;
  subtitle: string;
  coverUrl?: string;
  trackCount?: number;
}

export interface DiscoverCollectionDetail {
  collection: DiscoverCollection;
  tracks: UnifiedTrack[];
}

export interface DiscoverFeed {
  featuredPlaylists: DiscoverCollection[];
  hotCharts: DiscoverCollection[];
}

const DEFAULT_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function toHttps(url?: string): string | undefined {
  if (!url) return undefined;
  const trimmed = url.trim();
  if (!trimmed || /no_pic/i.test(trimmed)) return undefined;
  const withScheme = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
  if (!/^https?:\/\//i.test(withScheme)) return undefined;
  if (/\/$/.test(withScheme)) return undefined;
  // *.kwcdn.kuwo.cn fails HTTPS TLS cert checks, while *.kuwo.cn serves the exact same
  // artwork over valid HTTPS (essential for iOS ATS / LiveContainer).
  const kwcdnMatch = /^https?:\/\/([^/]+)\.kwcdn\.kuwo\.cn(\/.*)$/i.exec(withScheme);
  const httpsUrl = kwcdnMatch
    ? `https://${kwcdnMatch[1]}.kuwo.cn${kwcdnMatch[2]}`
    : withScheme.replace(/^http:\/\//i, 'https://');
  return httpsUrl.replace(/\/star\/albumcover\/(?:120|240)\//i, '/star/albumcover/500/');
}

function isValidImageUrl(url?: string): url is string {
  if (!url) return false;
  if (!/^https?:\/\//i.test(url)) return false;
  if (/\/$/.test(url)) return false;
  if (/no_pic/i.test(url)) return false;
  return /\.(jpg|jpeg|png|webp)(\?|$)/i.test(url) || /JOOXcover|photo_new|music\.126\.net/i.test(url);
}

export const BUILTIN_HOT_CHARTS: DiscoverCollection[] = [
  {
    id: 'chart-hot',
    source: 'netease-chart',
    sourceId: '3778678',
    title: '热歌榜',
    subtitle: '当下最受欢迎的热门单曲 · 实时更新',
    coverUrl: 'https://p1.music.126.net/0SUEG8yDACfx0Bw2MYFv4Q==/109951170048519512.jpg',
  },
  {
    id: 'chart-soar',
    source: 'netease-chart',
    sourceId: '19723756',
    title: '飙升榜',
    subtitle: '近期播放量上升最快的单曲',
    coverUrl: 'https://p1.music.126.net/rIi7Qzy2i2Y_1QD7cd0MYA==/109951170048506929.jpg',
  },
  {
    id: 'chart-new',
    source: 'netease-chart',
    sourceId: '3779629',
    title: '新歌榜',
    subtitle: '近期全新发行与热门新曲',
    coverUrl: 'https://p1.music.126.net/5guhqPBTcIrrhLBotgaT6w==/109951170048511751.jpg',
  },
  {
    id: 'chart-original',
    source: 'netease-chart',
    sourceId: '2884035',
    title: '原创榜',
    subtitle: '独立音乐人与宝藏原创作品',
    coverUrl: 'https://p1.music.126.net/BaP9nrocNTL3gGThysv4eQ==/109951170091896587.jpg',
  },
  {
    id: 'chart-kw-hot',
    source: 'kuwo-chart',
    sourceId: '16',
    title: '华语流行热榜',
    subtitle: '华语热门单曲精选 · 每日更新',
    coverUrl: 'https://img1.kuwo.cn/star/mboxAlbum/BangPic/small/au_16_30.jpg',
  },
  {
    id: 'chart-kw-soar',
    source: 'kuwo-chart',
    sourceId: '93',
    title: '人气飙升榜',
    subtitle: '全网热议人气飙升金曲',
  },
];

const FALLBACK_FEATURED_PLAYLISTS: DiscoverCollection[] = [
  {
    id: 'kw-pl-1082685104',
    source: 'kuwo-playlist',
    sourceId: '1082685104',
    title: '每日最新单曲推荐',
    subtitle: '官方精选每日好歌',
  },
  {
    id: 'kw-pl-3676640706',
    source: 'kuwo-playlist',
    sourceId: '3676640706',
    title: '开口即惊艳！好评如潮的神仙歌曲',
    subtitle: '精选华语人气合集',
  },
  {
    id: 'kw-pl-3678442295',
    source: 'kuwo-playlist',
    sourceId: '3678442295',
    title: '深夜情绪电台 · 治愈系歌单',
    subtitle: '温柔治愈的旋律合集',
  },
  {
    id: 'kw-pl-3704399205',
    source: 'kuwo-playlist',
    sourceId: '3704399205',
    title: '车载律动节拍 · 提神歌单',
    subtitle: '通勤与驾车节奏精选',
  },
];

let cachedFeed: { data: DiscoverFeed; fetchedAt: number } | null = null;
const FEED_CACHE_TTL_MS = 10 * 60 * 1000;
const collectionCache = new Map<string, { data: DiscoverCollectionDetail; fetchedAt: number }>();

/**
 * Fetch real recommended music playlists & official charts for the Discover tab.
 */
export async function fetchDiscoverFeed(
  options: { fetchImpl?: typeof fetch; forceRefresh?: boolean; timeoutMs?: number } = {},
): Promise<DiscoverFeed> {
  if (!options.forceRefresh && cachedFeed && Date.now() - cachedFeed.fetchedAt < FEED_CACHE_TTL_MS) {
    return cachedFeed.data;
  }
  const fetchImpl = resolveFetch(options.fetchImpl);
  const timeoutMs = options.timeoutMs ?? 8000;

  let featuredPlaylists: DiscoverCollection[] = [];
  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      'http://wapi.kuwo.cn/api/pc/classify/playlist/getRcmPlayList?loginUid=0&loginSid=0&appUid=76039576&pn=1&rn=12&order=hot',
      { headers: { 'User-Agent': DEFAULT_BROWSER_UA } },
      timeoutMs,
    );
    if (res.ok) {
      const json = asRecord(await res.json());
      const list = asArray(asRecord(json.data).data);
      for (const item of list) {
        const rec = asRecord(item);
        const id = str(rec.id).trim();
        const title = stripHtml(str(rec.name));
        if (!id || !title) continue;
        const total = num(rec.total, 0);
        const listenCnt = num(rec.listencnt, 0);
        const listenText =
          listenCnt >= 10000
            ? `${(listenCnt / 10000).toFixed(1)}万次播放`
            : total > 0
              ? `${total} 首精选`
              : '精选合集';
        const imgUrl = toHttps(str(rec.img));
        featuredPlaylists.push({
          id: `kw-pl-${id}`,
          source: 'kuwo-playlist',
          sourceId: id,
          title,
          subtitle: total > 0 ? `${total} 首 · ${listenText}` : listenText,
          coverUrl: isValidImageUrl(imgUrl) ? imgUrl : undefined,
          trackCount: total > 0 ? total : undefined,
        });
      }
    }
  } catch {
    // Fall back to curated real playlist IDs below.
  }

  // Prefer playlists that have valid cover artwork; enrich fallback ones if needed.
  const withCovers = featuredPlaylists.filter((item) => isValidImageUrl(item.coverUrl));
  if (withCovers.length >= 4) {
    featuredPlaylists = withCovers;
  } else if (featuredPlaylists.length === 0) {
    featuredPlaylists = [...FALLBACK_FEATURED_PLAYLISTS];
  }

  // Enrich live covers for any playlists or charts whose cover is missing or expired.
  const hotCharts: DiscoverCollection[] = BUILTIN_HOT_CHARTS.map((c) => ({ ...c }));
  await Promise.allSettled([
    ...hotCharts.map(async (chart) => {
      try {
        if (chart.source === 'netease-chart') {
          const res = await fetchWithTimeout(
            fetchImpl,
            `https://music.163.com/api/playlist/detail?id=${encodeURIComponent(chart.sourceId)}`,
            { headers: { 'User-Agent': DEFAULT_BROWSER_UA, Referer: 'https://music.163.com/' } },
            Math.min(4000, timeoutMs),
          );
          if (!res.ok) return;
          const json = asRecord(await res.json());
          const liveCover = toHttps(str(asRecord(json.result).coverImgUrl));
          if (isValidImageUrl(liveCover)) chart.coverUrl = liveCover;
        } else if (chart.source === 'kuwo-chart') {
          const res = await fetchWithTimeout(
            fetchImpl,
            `http://kbangserver.kuwo.cn/ksong.s?from=pc&fmt=json&pn=0&rn=1&type=bang&data=content&id=${encodeURIComponent(chart.sourceId)}&show_copyright_off=0&pcmp4=1&isbang=1`,
            { headers: { 'User-Agent': DEFAULT_BROWSER_UA } },
            Math.min(4000, timeoutMs),
          );
          if (!res.ok) return;
          const json = asRecord(await res.json());
          const rawPic = toHttps(str(json.pic));
          if (isValidImageUrl(rawPic)) {
            chart.coverUrl = rawPic;
            return;
          }
          const firstRid = str(asRecord(asArray(json.musiclist)[0]).id).replace(/^MUSIC_/i, '').trim();
          if (firstRid) {
            const picRes = await fetchWithTimeout(
              fetchImpl,
              `https://artistpicserver.kuwo.cn/pic.web?corp=kuwo&type=rid_pic&pictype=500&size=500&rid=${encodeURIComponent(firstRid)}`,
              { headers: { 'User-Agent': DEFAULT_BROWSER_UA } },
              2500,
            );
            if (picRes.ok) {
              const ridPic = toHttps((await picRes.text()).trim());
              if (isValidImageUrl(ridPic)) chart.coverUrl = ridPic;
            }
          }
        }
      } catch {
        // Keep existing coverUrl on transient network error.
      }
    }),
    ...featuredPlaylists
      .filter((item) => !isValidImageUrl(item.coverUrl))
      .slice(0, 6)
      .map(async (item) => {
        try {
          const res = await fetchWithTimeout(
            fetchImpl,
            `https://nplserver.kuwo.cn/pl.svc?op=getlistinfo&pid=${encodeURIComponent(item.sourceId)}&pn=0&rn=1&encode=utf8&keyset=pl2012&identity=kuwo&pcmp4=1&vipver=MUSIC_9.0.5.0_W1&newver=1`,
            { headers: { 'User-Agent': DEFAULT_BROWSER_UA } },
            Math.min(4000, timeoutMs),
          );
          if (!res.ok) return;
          const json = asRecord(await res.json());
          const pic = toHttps(str(json.pic));
          if (isValidImageUrl(pic)) item.coverUrl = pic;
        } catch {
          // Ignore non-critical fallback cover fetch.
        }
      }),
  ]);

  const data: DiscoverFeed = {
    featuredPlaylists,
    hotCharts,
  };
  cachedFeed = { data, fetchedAt: Date.now() };
  return data;
}

async function fetchKuwoChartDetail(
  collection: DiscoverCollection,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<DiscoverCollectionDetail> {
  const url =
    `http://kbangserver.kuwo.cn/ksong.s?from=pc&fmt=json&pn=0&rn=100` +
    `&type=bang&data=content&id=${encodeURIComponent(collection.sourceId)}` +
    `&show_copyright_off=0&pcmp4=1&isbang=1`;
  const res = await fetchWithTimeout(
    fetchImpl,
    url,
    { signal, headers: { 'User-Agent': DEFAULT_BROWSER_UA } },
    timeoutMs,
  );
  if (!res.ok) {
    throw new Error(`加载榜单失败 (HTTP ${res.status})`);
  }
  const json = asRecord(await res.json());
  const list = asArray(json.musiclist);
  const tracks: UnifiedTrack[] = [];
  const seen = new Set<string>();

  for (const item of list) {
    const rec = asRecord(item);
    const rid = str(rec.id).replace(/^MUSIC_/i, '').trim();
    const title = stripHtml(str(rec.name));
    if (!rid || !title || seen.has(rid)) continue;
    seen.add(rid);
    const artists = splitArtists(stripHtml(str(rec.artist)));
    const album = stripHtml(str(rec.album)) || undefined;
    const rawPic =
      str(rec.albumpic) ||
      str(rec.musicPic) ||
      str(rec.pic) ||
      str(rec.web_albumpic_short) ||
      str(rec.artistPic);
    const coverUrl = rawPic
      ? /^https?:\/\//i.test(rawPic) || rawPic.startsWith('//')
        ? toHttps(rawPic)
        : toHttps(
            `https://img4.kuwo.cn/star/albumcover/${rawPic.replace(/^\/+/, '').replace(/^(?:120|240)\//, '500/')}`,
          )
      : undefined;
    const meta: TrackMeta = {
      title,
      artists: artists.length > 0 ? artists : ['未知歌手'],
      album,
      durationMs: normalizeDurationMs(rec.duration),
      coverUrl,
    };
    const binding = {
      providerId: 'kuwo',
      sourceTrackId: rid,
      quality: '320k' as const,
    };
    tracks.push({
      canonicalKey: buildCanonicalKey(meta),
      meta,
      primaryBinding: binding,
      bindings: [binding],
    });
  }

  // Enrich covers for the first 30 tracks in batches when omitted.
  const needCover = tracks.filter((t) => !t.meta.coverUrl).slice(0, 30);
  if (needCover.length > 0) {
    const concurrency = 8;
    for (let i = 0; i < needCover.length; i += concurrency) {
      const batch = needCover.slice(i, i + concurrency);
      await Promise.allSettled(
        batch.map(async (track) => {
          try {
            const rid = track.primaryBinding.sourceTrackId;
            const picRes = await fetchWithTimeout(
              fetchImpl,
              `https://artistpicserver.kuwo.cn/pic.web?corp=kuwo&type=rid_pic&pictype=500&size=500&rid=${encodeURIComponent(rid)}`,
              { signal, headers: { 'User-Agent': DEFAULT_BROWSER_UA } },
              2500,
            );
            if (!picRes.ok) return;
            const pic = toHttps((await picRes.text()).trim());
            if (pic && !/no_pic/i.test(pic)) {
              track.meta.coverUrl = pic;
            }
          } catch {
            // Ignore non-critical cover lookup failures.
          }
        }),
      );
    }
  }

  const coverUrl =
    toHttps(str(json.pic)) ?? collection.coverUrl ?? tracks[0]?.meta.coverUrl;
  return {
    collection: {
      ...collection,
      title: stripHtml(str(json.name)) || collection.title,
      coverUrl,
      trackCount: tracks.length,
    },
    tracks,
  };
}

async function fetchNeteaseDailyDetail(
  collection: DiscoverCollection,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<DiscoverCollectionDetail> {
  const res = await fetchWithTimeout(
    fetchImpl,
    'https://music.163.com/api/v3/discovery/recommend/songs',
    {
      signal,
      headers: {
        'User-Agent': DEFAULT_BROWSER_UA,
        Referer: 'https://music.163.com/',
      },
    },
    timeoutMs,
  );
  if (!res.ok) {
    throw new Error(`加载每日推荐失败 (HTTP ${res.status})`);
  }
  const json = asRecord(await res.json());
  const data = asRecord(json.data);
  const list = asArray(data.dailySongs);
  const tracks: UnifiedTrack[] = [];
  const seen = new Set<string>();

  for (const item of list) {
    const rec = asRecord(item);
    const id = str(rec.id).trim();
    const title = stripHtml(str(rec.name));
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);

    const arList = asArray(rec.ar).length > 0 ? asArray(rec.ar) : asArray(rec.artists);
    const artists = arList
      .map((a) => stripHtml(str(asRecord(a).name)))
      .filter(Boolean);
    const al = asRecord(rec.al ?? rec.album);
    const album = stripHtml(str(al.name)) || undefined;
    const coverUrl = toHttps(str(al.picUrl) || str(rec.picUrl));

    const meta: TrackMeta = {
      title,
      artists: artists.length > 0 ? artists : ['未知歌手'],
      album,
      durationMs: normalizeDurationMs(rec.dt ?? rec.duration),
      coverUrl,
    };
    const binding = {
      providerId: 'netease',
      sourceTrackId: id,
      quality: '320k' as const,
    };
    tracks.push({
      canonicalKey: buildCanonicalKey(meta),
      meta,
      primaryBinding: binding,
      bindings: [binding],
    });
  }

  return {
    collection: {
      ...collection,
      title: collection.title || '每日推荐',
      subtitle: tracks.length > 0 ? `每日精选 ${tracks.length} 首好歌` : collection.subtitle,
      coverUrl: tracks[0]?.meta.coverUrl ?? collection.coverUrl,
      trackCount: tracks.length,
    },
    tracks,
  };
}

/**
 * Load full tracks for a real Discover collection (playlist or official chart).
 */
export async function fetchDiscoverCollectionDetail(
  collection: DiscoverCollection,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number; signal?: AbortSignal; forceRefresh?: boolean } = {},
): Promise<DiscoverCollectionDetail> {
  const cacheKey = `${collection.source}:${collection.sourceId}`;
  const cached = collectionCache.get(cacheKey);
  if (!options.forceRefresh && cached && Date.now() - cached.fetchedAt < FEED_CACHE_TTL_MS) {
    return cached.data;
  }

  const fetchImpl = resolveFetch(options.fetchImpl);
  const timeoutMs = options.timeoutMs ?? 12000;
  let detail: DiscoverCollectionDetail;

  if (collection.source === 'netease-daily') {
    detail = await fetchNeteaseDailyDetail(collection, fetchImpl, timeoutMs, options.signal);
  } else if (collection.source === 'kuwo-chart') {
    detail = await fetchKuwoChartDetail(collection, fetchImpl, timeoutMs, options.signal);
  } else if (collection.source === 'kuwo-playlist') {
    const imported = await importExternalPlaylist(collection.sourceId, {
      platform: 'kuwo',
      fetchImpl,
      timeoutMs,
      signal: options.signal,
      maxTracks: 300,
    });
    detail = {
      collection: {
        ...collection,
        title: imported.name || collection.title,
        coverUrl: collection.coverUrl ?? imported.coverUrl,
        trackCount: imported.tracks.length,
      },
      tracks: imported.tracks,
    };
  } else {
    const imported = await importExternalPlaylist(collection.sourceId, {
      platform: 'netease',
      fetchImpl,
      timeoutMs,
      signal: options.signal,
      maxTracks: 200,
    });
    detail = {
      collection: {
        ...collection,
        title: imported.name || collection.title,
        coverUrl: collection.coverUrl ?? imported.coverUrl,
        trackCount: imported.tracks.length,
      },
      tracks: imported.tracks,
    };
  }

  collectionCache.set(cacheKey, { data: detail, fetchedAt: Date.now() });
  return detail;
}

export function clearDiscoverCache(): void {
  cachedFeed = null;
  collectionCache.clear();
}
