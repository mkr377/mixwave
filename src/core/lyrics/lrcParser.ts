import type { LrcLine, ParsedLyrics } from '../models';

const TIME_TAG_PATTERN = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const META_TAG_PATTERN = /^\[([a-zA-Z#]+):(.*)\]$/;

function parseTimestamp(minutes: number, seconds: number, fraction?: string): number {
  let ms = 0;
  if (fraction !== undefined) {
    if (fraction.length === 1) ms = Number(fraction) * 100;
    else if (fraction.length === 2) ms = Number(fraction) * 10;
    else ms = Number(fraction.slice(0, 3));
  }
  return minutes * 60_000 + seconds * 1000 + ms;
}

/**
 * Parse LRC text into sorted timed lines plus metadata tags.
 * Supports multiple timestamps per line (e.g. [00:12.00][01:20.50] chorus),
 * [mm:ss], [mm:ss.xx], [mm:ss.xxx], [offset:ms] and standard metadata.
 */
export function parseLrcDocument(raw: string): ParsedLyrics {
  const meta: Record<string, string> = {};
  const rawLines: Array<{ timeMs: number; text: string; order: number }> = [];
  const offsetMs = 0;
  let order = 0;

  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Pure metadata lines.
    const metaMatch = META_TAG_PATTERN.exec(trimmed);
    if (metaMatch && !/^\d+$/.test(metaMatch[1])) {
      const key = metaMatch[1].toLowerCase();
      const value = metaMatch[2].trim();
      if (key !== 'offset') meta[key] = value;
      continue;
    }

    // Extract all leading (or inline) timestamps.
    TIME_TAG_PATTERN.lastIndex = 0;
    const timestamps: number[] = [];
    let match: RegExpExecArray | null;
    let lastIndex = 0;
    let prefixOnly = true;
    while ((match = TIME_TAG_PATTERN.exec(trimmed)) !== null) {
      if (prefixOnly && match.index !== lastIndex) {
        // Non-timestamp text appeared before this tag; treat it as lyric text.
        prefixOnly = false;
      }
      if (prefixOnly) {
        timestamps.push(
          parseTimestamp(Number(match[1]), Number(match[2]), match[3]),
        );
        lastIndex = match.index + match[0].length;
      }
    }
    if (timestamps.length === 0) continue;
    const text = trimmed.slice(lastIndex).trim();
    for (const timeMs of timestamps) {
      rawLines.push({ timeMs, text, order: order++ });
    }
  }

  // Apply [offset:ms] (positive shifts lyrics later).
  const offsetMatch = /\[offset:([+-]?\d+)\]/i.exec(raw);
  const parsedOffset = offsetMatch ? Number(offsetMatch[1]) : offsetMs;

  const sorted = rawLines
    .map((line) => ({ timeMs: Math.max(0, line.timeMs + parsedOffset), text: line.text, order: line.order }))
    .sort((a, b) => a.timeMs - b.timeMs || a.order - b.order)
    .map(({ timeMs, text }): LrcLine => ({ timeMs, text }));

  return { lines: sorted, meta, offsetMs: parsedOffset };
}

/** Convenience helper returning just the sorted lyric lines. */
export function parseLrc(raw: string): LrcLine[] {
  return parseLrcDocument(raw).lines;
}

/**
 * Binary search for the last line whose timestamp <= positionMs.
 * Returns -1 when playback is before the first line.
 */
export function findCurrentLineIndex(lines: LrcLine[], positionMs: number): number {
  if (lines.length === 0) return -1;
  let lo = 0;
  let hi = lines.length - 1;
  let result = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].timeMs <= positionMs) {
      result = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return result;
}

export function getCurrentLine(lines: LrcLine[], positionMs: number): LrcLine | null {
  const index = findCurrentLineIndex(lines, positionMs);
  return index >= 0 ? lines[index] : null;
}
