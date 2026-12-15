export type CoverSizeHint = 'thumb' | 'card' | 'full';

export function normalizeCoverUri(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  if (/^(https?:|data:|file:|blob:)/i.test(trimmed)) return trimmed;
  return undefined;
}

const METING_PIC_RE =
  /^https?:\/\/(?:(?:api\.injahow\.cn|api\.qijieya\.cn)\/meting\/\?|[^/]+\/(?:[^?]*\/)?meting\/\?(?=[^#]*\btype=pic\b))/i;

/**
 * Public Meting pic proxy endpoints frequently rate-limit, return 404 XML, or time out.
 * Direct CDN artwork URLs (e.g. p1.music.126.net, img1.kuwo.cn, y.gtimg.cn) should
 * always be preferred and used to replace these proxy URLs during cover enrichment.
 */
export function isMetingPicUrl(raw?: string | null): boolean {
  const normalized = normalizeCoverUri(raw);
  if (!normalized) return false;
  return METING_PIC_RE.test(normalized);
}

/**
 * Returns true for major direct artwork CDNs whose hosts should NOT be globally
 * cooled down just because one thumbnail waited in a busy list queue.
 */
export function isMajorDirectCoverHost(raw?: string | null): boolean {
  if (!raw) return false;
  try {
    const parsed = new URL(raw, 'http://127.0.0.1');
    const target =
      parsed.pathname === '/__proxy' && parsed.searchParams.get('url')
        ? new URL(parsed.searchParams.get('url')!)
        : parsed;
    const host = target.hostname.toLowerCase();
    return (
      host.endsWith('.music.126.net') ||
      host.endsWith('.kuwo.cn') ||
      host.endsWith('.gtimg.cn') ||
      host.endsWith('.qpic.cn') ||
      host.endsWith('.hdslb.com')
    );
  } catch {
    return false;
  }
}

/**
 * Resize direct CDN artwork URLs according to UI slot size so Android Fresco
 * never decodes dozens of 3000x3000 (36MB each) album bitmaps in a track list.
 */
export function applyCoverSizeHint(uri: string, sizeHint?: CoverSizeHint): string {
  if (!sizeHint || !/^https?:\/\//i.test(uri)) return uri;
  try {
    const parsed = new URL(uri);
    const host = parsed.hostname.toLowerCase();
    if (host.endsWith('.music.126.net') && !parsed.searchParams.has('param')) {
      const dim = sizeHint === 'thumb' ? '180y180' : sizeHint === 'card' ? '360y360' : '640y640';
      parsed.searchParams.set('param', dim);
      return parsed.toString();
    }
    if (host === 'y.gtimg.cn' && /\/T002R500x500M000/i.test(parsed.pathname)) {
      if (sizeHint === 'thumb') {
        parsed.pathname = parsed.pathname.replace(/\/T002R500x500M000/i, '/T002R150x150M000');
        return parsed.toString();
      }
      if (sizeHint === 'card') {
        parsed.pathname = parsed.pathname.replace(/\/T002R500x500M000/i, '/T002R300x300M000');
        return parsed.toString();
      }
    }
    if (
      host.endsWith('.kuwo.cn') &&
      !host.includes('.kwcdn.') &&
      /\/star\/albumcover\/500\//i.test(parsed.pathname) &&
      sizeHint === 'thumb'
    ) {
      parsed.pathname = parsed.pathname.replace(
        /\/star\/albumcover\/500\//i,
        '/star/albumcover/240/',
      );
      return parsed.toString();
    }
  } catch {
    // Keep original URI if unparseable.
  }
  return uri;
}

/**
 * Returns true when a cover URL is missing, a placeholder (`no_pic`), a truncated
 * directory URL, or a fragile public Meting `type=pic` proxy URL that should be
 * upgraded to a direct CDN artwork URL.
 */
export function isUnreliableCoverUrl(raw?: string | null): boolean {
  const normalized = normalizeCoverUri(raw);
  if (!normalized) return true;
  if (/^(data:|file:|blob:)/i.test(normalized)) return false;
  if (/no_pic/i.test(normalized)) return true;
  if (/\/$/.test(normalized)) return true;
  if (isMetingPicUrl(normalized)) return true;
  return false;
}

/**
 * Normalize Kuwo album artwork URLs to valid HTTPS `*.kuwo.cn` (avoiding invalid TLS
 * certs on `*.kwcdn.kuwo.cn`) and upgrade 120px/240px thumbnails to 500px.
 */
export function normalizeKuwoCoverUrl(raw?: string | null): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed || /no_pic/i.test(trimmed)) return undefined;
  let url: string;
  if (/^https?:\/\//i.test(trimmed)) {
    url = trimmed;
  } else if (trimmed.startsWith('//')) {
    url = `https:${trimmed}`;
  } else {
    const cleaned = trimmed.replace(/^\/+/, '').replace(/^(?:120|240)\//, '500/');
    if (!cleaned || /\/$/.test(cleaned)) return undefined;
    url = `https://img4.kuwo.cn/star/albumcover/${cleaned}`;
  }
  if (/\/$/.test(url)) return undefined;
  const kwcdnMatch = /^https?:\/\/([^/]+)\.kwcdn\.kuwo\.cn(\/.*)$/i.exec(url);
  if (kwcdnMatch) {
    url = `https://${kwcdnMatch[1]}.kuwo.cn${kwcdnMatch[2]}`;
  } else {
    url = url.replace(/^http:\/\//i, 'https://');
  }
  return url.replace(/\/star\/albumcover\/(?:120|240)\//i, '/star/albumcover/500/');
}
