import type { TrackMeta } from '../models';

/** Version tags that materially change a track (must not be merged silently). */
export type VersionTag = 'live' | 'instrumental' | 'dj' | 'remix' | 'cover' | 'acoustic';

const VERSION_PATTERNS: Array<{ tag: VersionTag; pattern: RegExp }> = [
  { tag: 'live', pattern: /(live|现场|演唱会|音乐会)/i },
  { tag: 'instrumental', pattern: /(伴奏|instrumental|karaoke|ktv|消音|纯音乐|off\s*vocal)/i },
  { tag: 'dj', pattern: /(\bdj\b|dj版|串烧|舞曲)/i },
  { tag: 'remix', pattern: /(remix|混音|电音版|加速版|降调版)/i },
  { tag: 'cover', pattern: /(翻唱|cover|翻自)/i },
  { tag: 'acoustic', pattern: /(acoustic|不插电|吉他版|钢琴版)/i },
];

/** Non-essential release annotations stripped before fingerprinting. */
const NOISE_PATTERN =
  /(remaster(ed)?|deluxe|explicit|clean|album version|single version|正式版|完整版|高清|无损|高音质|原版|官方版)/gi;

function toHalfWidth(input: string): string {
  return input.replace(/[\uFF01-\uFF5E]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0),
  ).replace(/\u3000/g, ' ');
}

export function normalizeText(input: string): string {
  return toHalfWidth(input)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['’`"]/g, '')
    .replace(/[.,!?;:，。！？；：、~～\-_/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectVersionTags(text: string): VersionTag[] {
  const normalized = toHalfWidth(text);
  const tags = new Set<VersionTag>();
  for (const { tag, pattern } of VERSION_PATTERNS) {
    if (pattern.test(normalized)) tags.add(tag);
  }
  return [...tags].sort();
}

/** Extract bracketed segments such as "(Live)" or "【伴奏】". */
function extractBrackets(text: string): { outside: string; inside: string[] } {
  const inside: string[] = [];
  const outside = text
    .replace(/[（(\[【]([^）)\]】]*)[）)\]】]/g, (_match, inner: string) => {
      inside.push(inner);
      return ' ';
    })
    .replace(/\s+/g, ' ')
    .trim();
  return { outside, inside };
}

export function normalizeTitle(title: string): string {
  const half = toHalfWidth(title);
  const { outside, inside } = extractBrackets(half);
  let base = outside.replace(/\s*-\s*.*$/, (m) => m); // keep dash suffix, it may carry version info
  base = base.replace(NOISE_PATTERN, ' ');
  base = normalizeText(base);
  // Remove trailing artist suffix like "title - artist" only if title part exists.
  return base || normalizeText(half);
}

export function normalizeArtist(artist: string): string {
  return normalizeText(artist).replace(/\s+/g, ' ');
}

export function normalizeArtists(artists: string[]): string[] {
  return artists.map(normalizeArtist).filter(Boolean).sort();
}

/**
 * Build a canonical fingerprint: normalized title + primary artist + version tag.
 * Duration is intentionally excluded so tracks within ±5s can be merged later.
 */
export function buildCanonicalKey(meta: Pick<TrackMeta, 'title' | 'artists'>): string {
  const { outside, inside } = extractBrackets(toHalfWidth(meta.title));
  const tags = new Set<VersionTag>(detectVersionTags(meta.title));
  for (const inner of inside) {
    for (const tag of detectVersionTags(inner)) tags.add(tag);
  }
  let title = outside.replace(NOISE_PATTERN, ' ');
  // Strip trailing " - something" if it is only a version annotation.
  const dashIndex = title.lastIndexOf(' - ');
  if (dashIndex > 0) {
    const suffix = title.slice(dashIndex + 3);
    if (detectVersionTags(suffix).length > 0) {
      title = title.slice(0, dashIndex);
    }
  }
  title = normalizeText(title) || normalizeText(meta.title);
  const primaryArtist = normalizeArtist(meta.artists[0] ?? '');
  const tagSuffix = [...tags].sort().join(',');
  return `${title}|${primaryArtist}${tagSuffix ? `|${tagSuffix}` : ''}`;
}

export function isSameFingerprint(
  a: Pick<TrackMeta, 'title' | 'artists' | 'durationMs'>,
  b: Pick<TrackMeta, 'title' | 'artists' | 'durationMs'>,
  durationToleranceMs = 5000,
): boolean {
  if (buildCanonicalKey(a) !== buildCanonicalKey(b)) return false;
  if (a.durationMs > 0 && b.durationMs > 0) {
    return Math.abs(a.durationMs - b.durationMs) <= durationToleranceMs;
  }
  return true;
}
