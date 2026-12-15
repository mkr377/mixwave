import type { TrackMeta } from '../models';
import {
  detectVersionTags,
  normalizeArtists,
  normalizeText,
  type VersionTag,
} from '../sources/fingerprint';

export interface TrackMatchScore {
  total: number;
  titleScore: number;
  artistScore: number;
  durationScore: number;
  penalty: number;
  versionMismatch: boolean;
  mismatchedTags: VersionTag[];
}

export interface TrackMatcherOptions {
  threshold?: number;
  titleWeight?: number;
  artistWeight?: number;
  durationWeight?: number;
  durationFullScoreMs?: number;
  durationZeroScoreMs?: number;
}

type MetaLike = Pick<TrackMeta, 'title' | 'artists' | 'durationMs'>;

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = new Array<number>(b.length + 1);
    cur[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[b.length];
}

function editSimilarity(a: string, b: string): number {
  if (!a && !b) return 1;
  if (!a || !b) return 0;
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  return Math.max(0, 1 - levenshtein(a, b) / maxLen);
}

const VERSION_WORD_PATTERN =
  /(live|现场|演唱会|音乐会|伴奏|instrumental|karaoke|ktv|消音|纯音乐|off\s*vocal|\bdj\b|dj版|串烧|舞曲|remix|混音|电音版|加速版|降调版|翻唱|cover|翻自|acoustic|不插电|吉他版|钢琴版)/gi;

const NOISE_PATTERN =
  /(remaster(ed)?|deluxe|explicit|clean|album version|single version|正式版|完整版|高清|无损|高音质|原版|官方版)/gi;

function stripBrackets(input: string): string {
  return input.replace(/[（(\[【][^）)\]】]*[）)\]】]/g, ' ');
}

function baseTitle(title: string): string {
  const half = title.replace(/[\uFF01-\uFF5E]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0),
  );
  const cleaned = stripBrackets(half)
    .replace(VERSION_WORD_PATTERN, ' ')
    .replace(NOISE_PATTERN, ' ')
    .replace(/\s*-\s*$/, ' ');
  return normalizeText(cleaned) || normalizeText(title);
}

function titleSimilarity(targetTitle: string, candidateTitle: string): number {
  const a = baseTitle(targetTitle);
  const b = baseTitle(candidateTitle);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const edit = editSimilarity(a, b);
  if (a.includes(b) || b.includes(a)) {
    const ratio = Math.min(a.length, b.length) / Math.max(a.length, b.length);
    return Math.max(edit, Math.min(0.95, 0.8 + 0.15 * ratio));
  }
  return edit;
}

function artistSimilarity(targetArtists: string[], candidateArtists: string[]): number {
  const target = normalizeArtists(targetArtists);
  const candidate = normalizeArtists(candidateArtists);
  if (target.length === 0) return 0.5;
  if (candidate.length === 0) return 0.2;
  let sum = 0;
  for (const t of target) {
    let best = 0;
    for (const c of candidate) {
      if (t === c) best = Math.max(best, 1);
      else if (t.includes(c) || c.includes(t)) {
        best = Math.max(best, 0.85);
      } else {
        best = Math.max(best, editSimilarity(t, c));
      }
    }
    sum += best;
  }
  return sum / target.length;
}

function durationSimilarity(
  targetMs: number,
  candidateMs: number,
  fullScoreMs: number,
  zeroScoreMs: number,
): number {
  if (!Number.isFinite(targetMs) || !Number.isFinite(candidateMs)) return 0.5;
  if (targetMs <= 0 || candidateMs <= 0) return 0.5;
  const diff = Math.abs(targetMs - candidateMs);
  if (diff <= fullScoreMs) return 1;
  if (diff >= zeroScoreMs) return 0;
  return 1 - (diff - fullScoreMs) / (zeroScoreMs - fullScoreMs);
}

/**
 * Weighted track similarity scorer:
 * title 45% + artist 35% + duration 20%, minus penalties for mismatched
 * versions (instrumental / DJ / cover / live / remix / acoustic).
 */
export class TrackMatcher {
  readonly threshold: number;
  private readonly titleWeight: number;
  private readonly artistWeight: number;
  private readonly durationWeight: number;
  private readonly durationFullScoreMs: number;
  private readonly durationZeroScoreMs: number;

  constructor(options: TrackMatcherOptions = {}) {
    this.threshold = options.threshold ?? 0.68;
    this.titleWeight = options.titleWeight ?? 0.45;
    this.artistWeight = options.artistWeight ?? 0.35;
    this.durationWeight = options.durationWeight ?? 0.2;
    this.durationFullScoreMs = options.durationFullScoreMs ?? 2000;
    this.durationZeroScoreMs = options.durationZeroScoreMs ?? 15_000;
  }

  score(target: MetaLike, candidate: MetaLike): TrackMatchScore {
    const titleScore = titleSimilarity(target.title, candidate.title);
    const artistScore = artistSimilarity(target.artists, candidate.artists);
    const durationScore = durationSimilarity(
      target.durationMs,
      candidate.durationMs,
      this.durationFullScoreMs,
      this.durationZeroScoreMs,
    );

    const targetTags = new Set<VersionTag>(detectVersionTags(target.title));
    const candidateTags = new Set<VersionTag>(detectVersionTags(candidate.title));
    const mismatchedTags: VersionTag[] = [];
    for (const tag of candidateTags) {
      if (!targetTags.has(tag)) mismatchedTags.push(tag);
    }
    for (const tag of targetTags) {
      if (!candidateTags.has(tag)) mismatchedTags.push(tag);
    }

    let penalty = 0;
    for (const tag of mismatchedTags) {
      if (tag === 'instrumental' || tag === 'dj' || tag === 'cover') {
        penalty += 0.5;
      } else {
        penalty += 0.35;
      }
    }

    const base =
      titleScore * this.titleWeight +
      artistScore * this.artistWeight +
      durationScore * this.durationWeight;
    const total = Math.max(0, Math.min(1, base - penalty));

    return {
      total,
      titleScore,
      artistScore,
      durationScore,
      penalty,
      versionMismatch: mismatchedTags.length > 0,
      mismatchedTags,
    };
  }

  isAcceptable(target: MetaLike, candidate: MetaLike): boolean {
    return this.score(target, candidate).total >= this.threshold;
  }

  findBest<T extends { meta: TrackMeta }>(
    target: MetaLike,
    candidates: T[],
  ): { candidate: T; score: TrackMatchScore } | null {
    let best: { candidate: T; score: TrackMatchScore } | null = null;
    for (const candidate of candidates) {
      const score = this.score(target, candidate.meta);
      if (score.total < this.threshold) continue;
      if (!best || score.total > best.score.total) {
        best = { candidate, score };
      }
    }
    return best;
  }
}
