import { describe, expect, it } from 'vitest';
import {
  findCurrentLineIndex,
  getCurrentLine,
  parseLrc,
  parseLrcDocument,
} from '../src/core/lyrics/lrcParser';
import type { LrcLine } from '../src/core/models';

describe('LRC parser', () => {
  it('parses metadata, standard timestamps and sorts lines', () => {
    const raw = [
      '[ti:晴天]',
      '[ar:周杰伦]',
      '[al:叶惠美]',
      '[by:someone]',
      '[00:04.50]故事的小黄花',
      '[00:00.00]晴天',
      '[00:09.123]从出生那年就飘着',
      '[01:02]无小数时间',
      '',
      '[00:15.00]',
    ].join('\n');

    const parsed = parseLrcDocument(raw);
    expect(parsed.meta).toEqual({
      ti: '晴天',
      ar: '周杰伦',
      al: '叶惠美',
      by: 'someone',
    });
    expect(parsed.offsetMs).toBe(0);
    expect(parsed.lines.map((l) => l.timeMs)).toEqual([0, 4500, 9123, 15000, 62000]);
    expect(parsed.lines.map((l) => l.text)).toEqual([
      '晴天',
      '故事的小黄花',
      '从出生那年就飘着',
      '',
      '无小数时间',
    ]);
    expect(parseLrc(raw)).toEqual(parsed.lines);
  });

  it('expands multiple timestamps per line and keeps order for duplicates', () => {
    const raw = [
      '[00:20.00][01:30.00]副歌重复',
      '[00:30.00][00:25.00]乱序多时间戳',
      '无时间戳的纯文本行',
    ].join('\n');
    const lines = parseLrc(raw);
    expect(lines.map((l) => l.timeMs)).toEqual([20000, 25000, 30000, 90000]);
    expect(lines.find((l) => l.timeMs === 20000)?.text).toBe('副歌重复');
    expect(lines.find((l) => l.timeMs === 90000)?.text).toBe('副歌重复');
    expect(lines.find((l) => l.timeMs === 25000)?.text).toBe('乱序多时间戳');
    expect(lines.find((l) => l.timeMs === 30000)?.text).toBe('乱序多时间戳');
    expect(lines.some((l) => l.text.includes('无时间戳'))).toBe(false);
  });

  it('supports millisecond fraction lengths and CRLF line endings', () => {
    const raw = '[00:01]A\r\n[00:02.3]B\r\n[00:03.45]C\r\n[00:04.678]D\r\n';
    const lines = parseLrc(raw);
    expect(lines).toEqual([
      { timeMs: 1000, text: 'A' },
      { timeMs: 2300, text: 'B' },
      { timeMs: 3450, text: 'C' },
      { timeMs: 4678, text: 'D' },
    ]);
  });

  it('applies positive and negative offset tags', () => {
    const positive = parseLrcDocument('[offset:500]\n[00:01.00]A\n[00:02.00]B');
    expect(positive.offsetMs).toBe(500);
    expect(positive.lines).toEqual([
      { timeMs: 1500, text: 'A' },
      { timeMs: 2500, text: 'B' },
    ]);

    const negative = parseLrcDocument('[offset:-2000]\n[00:01.00]A\n[00:03.00]B');
    expect(negative.offsetMs).toBe(-2000);
    expect(negative.lines).toEqual([
      { timeMs: 0, text: 'A' },
      { timeMs: 1000, text: 'B' },
    ]);
    expect(parseLrcDocument('').lines).toEqual([]);
  });
});

describe('current lyric line binary search', () => {
  const lines: LrcLine[] = [
    { timeMs: 1000, text: 'one' },
    { timeMs: 2000, text: 'two' },
    { timeMs: 5000, text: 'three' },
    { timeMs: 10_000, text: 'four' },
  ];

  it('finds the last line with timeMs <= position', () => {
    expect(findCurrentLineIndex(lines, 0)).toBe(-1);
    expect(findCurrentLineIndex(lines, 999)).toBe(-1);
    expect(findCurrentLineIndex(lines, 1000)).toBe(0);
    expect(findCurrentLineIndex(lines, 1999)).toBe(0);
    expect(findCurrentLineIndex(lines, 2000)).toBe(1);
    expect(findCurrentLineIndex(lines, 7000)).toBe(2);
    expect(findCurrentLineIndex(lines, 10_000)).toBe(3);
    expect(findCurrentLineIndex(lines, 999_999)).toBe(3);
    expect(findCurrentLineIndex([], 1000)).toBe(-1);
    expect(getCurrentLine(lines, 500)).toBeNull();
    expect(getCurrentLine(lines, 2500)).toEqual({ timeMs: 2000, text: 'two' });
  });

  it('matches linear scan on a large generated timeline', () => {
    const many: LrcLine[] = Array.from({ length: 1000 }, (_, i) => ({
      timeMs: i * 1000 + 123,
      text: `line-${i}`,
    }));
    const positions = [-10, 0, 123, 124, 1000, 123_456, 500_000, 999_123, 1_000_000];
    for (const position of positions) {
      let expected = -1;
      for (let i = 0; i < many.length; i += 1) {
        if (many[i].timeMs <= position) expected = i;
        else break;
      }
      expect(findCurrentLineIndex(many, position)).toBe(expected);
    }
  });
});
