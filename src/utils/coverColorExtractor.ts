import { NativeModules, Platform } from 'react-native';
import { appStateStorage } from '../store/storage';
import { buildCoverCandidates } from './coverUrl';

export type RgbColor = readonly [number, number, number];

const LIGHT_NEUTRAL_SURFACE: RgbColor = [245, 245, 247];
const DARK_NEUTRAL_SURFACE: RgbColor = [14, 14, 16];
const COVER_RGB_STORAGE_KEY = 'mixwave:cover-rgb-cache:v1';
const MAX_CACHE_ENTRIES = 240;
const PERSIST_DEBOUNCE_MS = 600;
const MAX_PREFETCH_CONCURRENCY = 2;

const coverRgbCache = new Map<string, RgbColor>();
const inFlightCache = new Map<string, Promise<RgbColor | null>>();
const hydrationListeners = new Set<() => void>();

let hydrated = false;
let hydratePromise: Promise<void> | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

interface PrefetchJob {
  key: string;
  uri?: string | null;
  fallbackUris?: Array<string | null | undefined>;
}

const prefetchQueue: PrefetchJob[] = [];
const queuedPrefetchKeys = new Set<string>();
let activePrefetchCount = 0;

function setCachedRgbEntry(key: string, rgb: RgbColor): boolean {
  if (!key) return false;
  const existing = coverRgbCache.get(key);
  const changed =
    !existing || existing[0] !== rgb[0] || existing[1] !== rgb[1] || existing[2] !== rgb[2];
  // Maintain LRU recency order.
  if (coverRgbCache.has(key)) {
    coverRgbCache.delete(key);
  }
  coverRgbCache.set(key, rgb);
  while (coverRgbCache.size > MAX_CACHE_ENTRIES) {
    const oldest = coverRgbCache.keys().next().value;
    if (oldest === undefined) break;
    coverRgbCache.delete(oldest);
  }
  return changed;
}

function schedulePersistCache(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    const entries: Array<[string, [number, number, number]]> = [];
    for (const [k, rgb] of coverRgbCache.entries()) {
      entries.push([k, [rgb[0], rgb[1], rgb[2]]]);
    }
    void Promise.resolve(
      appStateStorage.setItem(COVER_RGB_STORAGE_KEY, JSON.stringify(entries)),
    ).catch(() => {
      // Non-fatal persistence failure.
    });
  }, PERSIST_DEBOUNCE_MS);
}

function notifyHydrationListeners(): void {
  for (const listener of Array.from(hydrationListeners)) {
    try {
      listener();
    } catch {
      // Ignore listener errors.
    }
  }
}

export function subscribeCoverColorHydration(listener: () => void): () => void {
  hydrationListeners.add(listener);
  return () => {
    hydrationListeners.delete(listener);
  };
}

/**
 * Hydrate persisted cover dominant colors from AsyncStorage into memory so
 * playlist / download / collection screens render their final ambient surface
 * synchronously on frame 0 after cold start.
 */
export function hydrateCoverColorCache(): Promise<void> {
  if (hydrated) return Promise.resolve();
  if (hydratePromise) return hydratePromise;
  hydratePromise = (async () => {
    let added = false;
    try {
      const raw = await appStateStorage.getItem(COVER_RGB_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (!Array.isArray(item) || item.length !== 2) continue;
            const [key, val] = item;
            if (typeof key !== 'string' || !key || !Array.isArray(val) || val.length !== 3) {
              continue;
            }
            const r = Number(val[0]);
            const g = Number(val[1]);
            const b = Number(val[2]);
            if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) continue;
            if (!coverRgbCache.has(key)) {
              setCachedRgbEntry(key, [clampByte(r), clampByte(g), clampByte(b)]);
              added = true;
            }
          }
        }
      }
    } catch {
      // Ignore corrupt or unavailable storage.
    } finally {
      hydrated = true;
      hydratePromise = null;
      if (added) {
        notifyHydrationListeners();
      }
    }
  })();
  return hydratePromise;
}

/** Test-only reset for cover RGB memory & hydration state. */
export function resetCoverColorCacheForTests(): void {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  coverRgbCache.clear();
  inFlightCache.clear();
  prefetchQueue.length = 0;
  queuedPrefetchKeys.clear();
  activePrefetchCount = 0;
  hydrated = false;
  hydratePromise = null;
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function srgbToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function srgbToOklab(r8: number, g8: number, b8: number): [number, number, number] {
  const r = srgbToLinear(r8);
  const g = srgbToLinear(g8);
  const b = srgbToLinear(b8);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ];
}

function oklabToLinearRgb(lVal: number, aVal: number, bVal: number): [number, number, number] {
  const l = lVal + 0.3963377774 * aVal + 0.2158037573 * bVal;
  const m = lVal - 0.1055613458 * aVal - 0.0638541728 * bVal;
  const s = lVal - 0.0894841775 * aVal - 1.2914855480 * bVal;
  const l3 = l * l * l;
  const m3 = m * m * m;
  const s3 = s * s * s;
  return [
    +4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3,
    -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3,
    -0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3,
  ];
}

function oklabToSrgbSafe(targetL: number, targetA: number, targetB: number): RgbColor {
  let scale = 1;
  const [r0, g0, b0] = oklabToLinearRgb(targetL, targetA, targetB);
  if (r0 < 0 || r0 > 1 || g0 < 0 || g0 > 1 || b0 < 0 || b0 > 1) {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 8; i++) {
      const mid = (lo + hi) * 0.5;
      const [rm, gm, bm] = oklabToLinearRgb(targetL, targetA * mid, targetB * mid);
      if (rm >= 0 && rm <= 1 && gm >= 0 && gm <= 1 && bm >= 0 && bm <= 1) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    scale = lo;
  }
  const [rLin, gLin, bLin] = oklabToLinearRgb(targetL, targetA * scale, targetB * scale);
  const toByte = (lin: number) => {
    const c = Math.max(0, Math.min(1, lin));
    const gamma = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
    return clampByte(gamma * 255);
  };
  return [toByte(rLin), toByte(gLin), toByte(bLin)];
}

function softCapChroma(rawC: number, limit: number): number {
  if (rawC <= 1e-5 || limit <= 0) return 0;
  return Math.max(0, Math.min(limit, limit * (rawC / (rawC + limit * 0.65))));
}

/**
 * Derive a distinct, refined AuraPlayer-style Oklab playlist surface canvas color
 * from an artwork's dominant RGB. Both the scrollable track list canvas and Plan A's
 * top progressive-fade status-bar veil share this exact RGB for 0% hue mismatch.
 */
export function derivePlaylistSurfaceRgb(
  coverRgb: RgbColor | null | undefined,
  isDark: boolean,
): RgbColor {
  if (!coverRgb) {
    return isDark ? DARK_NEUTRAL_SURFACE : LIGHT_NEUTRAL_SURFACE;
  }
  const [, a, b] = srgbToOklab(coverRgb[0], coverRgb[1], coverRgb[2]);
  const chroma = Math.hypot(a, b);
  if (chroma <= 1e-4) {
    return isDark ? DARK_NEUTRAL_SURFACE : LIGHT_NEUTRAL_SURFACE;
  }
  const unitA = a / chroma;
  const unitB = b / chroma;

  if (isDark) {
    // Rich dark tinted charcoal (AuraPlayer-matched Oklab L=0.175, maxC=0.032).
    const c = softCapChroma(chroma, 0.032);
    return oklabToSrgbSafe(0.175, unitA * c, unitB * c);
  }

  // Clearly visible yet refined soft pastel surface (e.g. #F7E8DB warm peach,
  // #ECE6F9 soft lavender, #E4F0E8 sage mist), matching reference #F7EAE2 feel.
  const c = softCapChroma(chroma, 0.028);
  return oklabToSrgbSafe(0.940, unitA * c, unitB * c);
}

export function formatRgb(rgb: RgbColor): string {
  return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
}

export function formatRgba(rgb: RgbColor, alpha: number): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

/** Downsize remote artwork URL to a compact thumbnail (~1KB-10KB) for fast color sampling. */
export function buildTinyColorSampleUri(uri: string): string {
  if (!/^https?:\/\//i.test(uri)) return uri;
  try {
    const parsed = new URL(uri);
    const host = parsed.hostname.toLowerCase();
    if (host.endsWith('.music.126.net')) {
      // Force Netease NOS CDN to transcode PNG/WebP originals into a ~600B Baseline JPEG
      // so pure-JS Oklab DC extraction on iOS works for 100% of Netease artwork & charts.
      parsed.searchParams.delete('param');
      parsed.searchParams.set('imageView', '1');
      parsed.searchParams.set('thumbnail', '48y48');
      parsed.searchParams.set('type', 'jpg');
      return parsed.toString();
    }
    if (host === 'y.gtimg.cn' && /\/T002R\d+x\d+M000/i.test(parsed.pathname)) {
      parsed.pathname = parsed.pathname.replace(/\/T002R\d+x\d+M000/i, '/T002R150x150M000');
      return parsed.toString();
    }
    if (
      host.endsWith('.kuwo.cn') &&
      !host.includes('.kwcdn.') &&
      /\/star\/albumcover\/(?:240|500)\//i.test(parsed.pathname)
    ) {
      parsed.pathname = parsed.pathname.replace(/\/star\/albumcover\/(?:240|500)\//i, '/star/albumcover/120/');
      return parsed.toString();
    }
  } catch {
    // Keep original URI.
  }
  return uri;
}

/**
 * Pure TypeScript Baseline JPEG (SOF0) DC-only Oklab 24-bin dominant RGB extractor.
 * Each 8x8 MCU block's DC coefficient encodes its exact mean Y/Cb/Cr, then Oklab
 * hue clustering isolates the winning color family (+/- 28 deg) so opposing colors
 * never cancel into gray (used on iOS / Web with zero native dependencies).
 */
export function extractJpegDcRgb(bytes: Uint8Array): RgbColor | null {
  if (bytes.length < 16 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;

  const quantDc: Record<number, number> = {};
  const dcTables: Record<number, { counts: number[]; symbols: number[] }> = {};
  const acTables: Record<number, { counts: number[]; symbols: number[] }> = {};

  interface CompInfo {
    id: number;
    h: number;
    v: number;
    qId: number;
    dcTable: number;
    acTable: number;
    pred: number;
  }

  let width = 0;
  let height = 0;
  let components: CompInfo[] = [];
  let maxH = 1;
  let maxV = 1;
  let restartInterval = 0;
  let scanOffset = -1;

  let pos = 2;
  while (pos + 3 < bytes.length) {
    if (bytes[pos] !== 0xff) {
      pos += 1;
      continue;
    }
    while (pos < bytes.length && bytes[pos] === 0xff) pos += 1;
    if (pos >= bytes.length) break;
    const marker = bytes[pos++];
    if (marker === 0xd9 || marker === 0x00) break;
    if (marker >= 0xd0 && marker <= 0xd7) continue;
    if (pos + 1 >= bytes.length) break;
    const segLen = (bytes[pos] << 8) | bytes[pos + 1];
    if (segLen < 2 || pos + segLen > bytes.length) break;
    const segStart = pos + 2;
    const segEnd = pos + segLen;

    if (marker === 0xdb) {
      let p = segStart;
      while (p < segEnd) {
        const info = bytes[p++];
        const precision = (info >> 4) & 0x0f;
        const tableId = info & 0x0f;
        if (precision === 0) {
          if (p + 64 > segEnd) break;
          quantDc[tableId] = bytes[p];
          p += 64;
        } else {
          if (p + 128 > segEnd) break;
          quantDc[tableId] = (bytes[p] << 8) | bytes[p + 1];
          p += 128;
        }
      }
    } else if (marker === 0xc4) {
      let p = segStart;
      while (p + 16 <= segEnd) {
        const info = bytes[p++];
        const tc = (info >> 4) & 0x0f;
        const th = info & 0x0f;
        const counts: number[] = [];
        let total = 0;
        for (let i = 0; i < 16; i++) {
          const c = bytes[p++];
          counts.push(c);
          total += c;
        }
        if (p + total > segEnd) break;
        const symbols: number[] = [];
        for (let i = 0; i < total; i++) symbols.push(bytes[p++]);
        if (tc === 0) dcTables[th] = { counts, symbols };
        else acTables[th] = { counts, symbols };
      }
    } else if (marker === 0xdd) {
      if (segStart + 2 <= segEnd) {
        restartInterval = (bytes[segStart] << 8) | bytes[segStart + 1];
      }
    } else if (marker === 0xc0) {
      if (segStart + 6 > segEnd) return null;
      height = (bytes[segStart + 1] << 8) | bytes[segStart + 2];
      width = (bytes[segStart + 3] << 8) | bytes[segStart + 4];
      const numComp = bytes[segStart + 5];
      if (numComp !== 3 && numComp !== 1) return null;
      components = [];
      maxH = 1;
      maxV = 1;
      let p = segStart + 6;
      for (let i = 0; i < numComp && p + 2 < segEnd; i++) {
        const id = bytes[p++];
        const sampling = bytes[p++];
        const h = (sampling >> 4) & 0x0f;
        const v = sampling & 0x0f;
        const qId = bytes[p++];
        if (h > maxH) maxH = h;
        if (v > maxV) maxV = v;
        components.push({ id, h, v, qId, dcTable: 0, acTable: 0, pred: 0 });
      }
    } else if (marker === 0xc2) {
      return null;
    } else if (marker === 0xda) {
      if (components.length === 0 || width <= 0 || height <= 0) return null;
      const ns = bytes[segStart];
      let p = segStart + 1;
      for (let i = 0; i < ns && p + 1 < segEnd; i++) {
        const cs = bytes[p++];
        const tdTa = bytes[p++];
        const comp = components.find((c) => c.id === cs);
        if (comp) {
          comp.dcTable = (tdTa >> 4) & 0x0f;
          comp.acTable = tdTa & 0x0f;
        }
      }
      scanOffset = segEnd;
      break;
    }

    pos = segEnd;
  }

  if (scanOffset < 0 || components.length === 0) return null;

  interface HuffLut {
    minCode: number[];
    maxCode: number[];
    valPtr: number[];
    symbols: number[];
  }
  const buildHuff = (spec?: { counts: number[]; symbols: number[] }): HuffLut | null => {
    if (!spec) return null;
    const minCode = new Array<number>(17).fill(0);
    const maxCode = new Array<number>(17).fill(-1);
    const valPtr = new Array<number>(17).fill(0);
    let code = 0;
    let idx = 0;
    for (let bits = 1; bits <= 16; bits++) {
      const count = spec.counts[bits - 1];
      if (count > 0) {
        valPtr[bits] = idx;
        minCode[bits] = code;
        idx += count;
        code += count;
        maxCode[bits] = code - 1;
      }
      code <<= 1;
    }
    return { minCode, maxCode, valPtr, symbols: spec.symbols };
  };

  const dcLuts: Record<number, HuffLut | null> = {};
  const acLuts: Record<number, HuffLut | null> = {};
  for (const c of components) {
    if (!(c.dcTable in dcLuts)) dcLuts[c.dcTable] = buildHuff(dcTables[c.dcTable]);
    if (!(c.acTable in acLuts)) acLuts[c.acTable] = buildHuff(acTables[c.acTable]);
    if (!dcLuts[c.dcTable] || !acLuts[c.acTable]) return null;
  }

  let bytePos = scanOffset;
  let bitBuf = 0;
  let bitCount = 0;
  let eof = false;

  const readBit = (): number => {
    if (bitCount === 0) {
      if (bytePos >= bytes.length) {
        eof = true;
        return 0;
      }
      const b = bytes[bytePos++];
      if (b === 0xff) {
        const next = bytePos < bytes.length ? bytes[bytePos] : 0;
        if (next === 0x00) {
          bytePos += 1;
        } else if (next >= 0xd0 && next <= 0xd7) {
          bytePos += 1;
          return readBit();
        } else {
          eof = true;
          return 0;
        }
      }
      bitBuf = b;
      bitCount = 8;
    }
    bitCount -= 1;
    return (bitBuf >> bitCount) & 1;
  };

  const readBits = (n: number): number => {
    let val = 0;
    for (let i = 0; i < n; i++) val = (val << 1) | readBit();
    return val;
  };

  const extendSign = (val: number, bits: number): number => {
    if (bits === 0) return 0;
    const vt = 1 << (bits - 1);
    return val < vt ? val + ((-1 << bits) + 1) : val;
  };

  const decodeHuff = (lut: HuffLut): number => {
    let code = 0;
    for (let bits = 1; bits <= 16; bits++) {
      code = (code << 1) | readBit();
      if (eof) return -1;
      if (code <= lut.maxCode[bits]) {
        const idx = lut.valPtr[bits] + (code - lut.minCode[bits]);
        return lut.symbols[idx] ?? -1;
      }
    }
    return -1;
  };

  const mcuCols = Math.ceil(width / (maxH * 8));
  const mcuRows = Math.ceil(height / (maxV * 8));
  const totalMcus = Math.min(mcuCols * mcuRows, 4096);

  const binCount = 24;
  const binWeight = new Array<number>(binCount).fill(0);
  const twoPi = Math.PI * 2;
  const samples: Array<{ l: number; a: number; b: number; w: number; hue: number }> = [];
  let totalChromaticWeight = 0;
  let totalWeight = 0;
  let neutralSumW = 0;
  let neutralSumL = 0;
  let neutralSumA = 0;
  let neutralSumB = 0;

  for (let mcu = 0; mcu < totalMcus && !eof; mcu++) {
    if (restartInterval > 0 && mcu > 0 && mcu % restartInterval === 0) {
      bitCount = 0;
      if (
        bytePos + 1 < bytes.length &&
        bytes[bytePos] === 0xff &&
        bytes[bytePos + 1] >= 0xd0 &&
        bytes[bytePos + 1] <= 0xd7
      ) {
        bytePos += 2;
      }
      for (const c of components) c.pred = 0;
    }

    const compMeans: number[] = [];
    for (let ci = 0; ci < components.length; ci++) {
      const comp = components[ci];
      const dcLut = dcLuts[comp.dcTable]!;
      const acLut = acLuts[comp.acTable]!;
      const qDc = quantDc[comp.qId] ?? 16;
      const blocks = comp.h * comp.v;
      let blockSum = 0;

      for (let bi = 0; bi < blocks; bi++) {
        const s = decodeHuff(dcLut);
        if (s < 0 || eof) {
          eof = true;
          break;
        }
        const diff = s > 0 ? extendSign(readBits(s), s) : 0;
        comp.pred += diff;
        blockSum += 128 + (comp.pred * qDc) / 8;

        let k = 1;
        while (k < 64 && !eof) {
          const rs = decodeHuff(acLut);
          if (rs < 0) {
            eof = true;
            break;
          }
          if (rs === 0x00) break;
          if (rs === 0xf0) {
            k += 16;
            continue;
          }
          const run = (rs >> 4) & 0x0f;
          const size = rs & 0x0f;
          k += run;
          if (size > 0) readBits(size);
          k += 1;
        }
      }
      compMeans.push(blockSum / Math.max(1, blocks));
    }
    if (eof) break;

    const Y = compMeans[0] ?? 128;
    const Cb = components.length >= 3 ? compMeans[1] : 128;
    const Cr = components.length >= 3 ? compMeans[2] : 128;
    const r = clampByte(Y + 1.402 * (Cr - 128));
    const g = clampByte(Y - 0.344136 * (Cb - 128) - 0.714136 * (Cr - 128));
    const b = clampByte(Y + 1.772 * (Cb - 128));

    const [labL, labA, labB] = srgbToOklab(r, g, b);
    const chroma = Math.hypot(labA, labB);
    const lumaGate =
      labL < 0.13 || labL > 0.94 ? 0.32 : labL < 0.22 || labL > 0.86 ? 0.72 : 1;
    totalWeight += lumaGate;

    if (chroma >= 0.028) {
      let angle = Math.atan2(labB, labA);
      if (angle < 0) angle += twoPi;
      const bin = Math.min(binCount - 1, Math.max(0, Math.floor((angle / twoPi) * binCount)));
      const weight = lumaGate * (1 + 3.0 * Math.min(chroma, 0.16));
      binWeight[bin] += weight;
      totalChromaticWeight += weight;
      samples.push({ l: labL, a: labA, b: labB, w: weight, hue: angle });
    } else {
      neutralSumW += lumaGate;
      neutralSumL += labL * lumaGate;
      neutralSumA += labA * lumaGate;
      neutralSumB += labB * lumaGate;
    }
  }

  if (totalWeight <= 0) return null;

  let bestBin = 0;
  let bestWeight = -1;
  for (let i = 0; i < binCount; i++) {
    const smoothed =
      0.22 * binWeight[(i + binCount - 1) % binCount] +
      0.56 * binWeight[i] +
      0.22 * binWeight[(i + 1) % binCount];
    if (smoothed > bestWeight) {
      bestWeight = smoothed;
      bestBin = i;
    }
  }

  if (bestWeight <= 0 || totalChromaticWeight < totalWeight * 0.12) {
    const nw = Math.max(neutralSumW, 1e-4);
    const avgL = Math.max(0.3, Math.min(0.8, neutralSumL / nw));
    return oklabToSrgbSafe(avgL, neutralSumA / nw, neutralSumB / nw);
  }

  const centerHue = ((bestBin + 0.5) / binCount) * twoPi;
  const maxDelta = (28 * Math.PI) / 180;
  let sumW = 0;
  let sumL = 0;
  let sumA = 0;
  let sumB = 0;
  for (const s of samples) {
    let delta = Math.abs(s.hue - centerHue) % twoPi;
    if (delta > Math.PI) delta = twoPi - delta;
    if (delta <= maxDelta) {
      const falloff = 1 - 0.5 * (delta / maxDelta);
      const w = s.w * falloff;
      sumW += w;
      sumL += s.l * w;
      sumA += s.a * w;
      sumB += s.b * w;
    }
  }

  if (sumW <= 1e-4) {
    return oklabToSrgbSafe(0.55, Math.cos(centerHue) * 0.06, Math.sin(centerHue) * 0.06);
  }
  const meanL = Math.max(0.28, Math.min(0.78, sumL / sumW));
  return oklabToSrgbSafe(meanL, sumA / sumW, sumB / sumW);
}

function parseRgbString(raw: unknown): RgbColor | null {
  if (typeof raw !== 'string') return null;
  const parts = raw.split(',').map((s) => Number(s.trim()));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  return [clampByte(parts[0]), clampByte(parts[1]), clampByte(parts[2])];
}

async function extractRgbViaNativeAndroid(sampleUri: string): Promise<RgbColor | null> {
  if (Platform.OS !== 'android') return null;
  const mod = NativeModules.MixWaveMediaControl as
    | { extractCoverColor?: (uri: string) => Promise<string | null> }
    | undefined;
  if (!mod?.extractCoverColor) return null;
  try {
    const raw = await mod.extractCoverColor(sampleUri);
    return parseRgbString(raw);
  } catch {
    return null;
  }
}

const BASE64_LUT = new Int8Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i += 1) {
    BASE64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

function decodeBase64ToBytes(base64: string): Uint8Array | null {
  const len = base64.length;
  if (len === 0) return null;
  // Fast upper-bound allocation without regex string copy (important for local file:// covers on iOS).
  const maxOutLen = Math.ceil((len * 3) / 4);
  const out = new Uint8Array(maxOutLen);
  let outIdx = 0;
  let quartets = 0;
  let accum = 0;
  let padCount = 0;

  for (let i = 0; i < len; i += 1) {
    const code = base64.charCodeAt(i);
    if (code === 61) {
      // '=' padding
      padCount += 1;
      accum <<= 6;
      quartets += 1;
    } else if (code < 128) {
      const val = BASE64_LUT[code];
      if (val < 0) continue; // skip whitespace/newlines
      accum = (accum << 6) | val;
      quartets += 1;
    } else {
      continue;
    }

    if (quartets === 4) {
      out[outIdx++] = (accum >> 16) & 0xff;
      if (padCount < 2) out[outIdx++] = (accum >> 8) & 0xff;
      if (padCount < 1) out[outIdx++] = accum & 0xff;
      quartets = 0;
      accum = 0;
      padCount = 0;
    }
  }
  return outIdx > 0 ? out.subarray(0, outIdx) : null;
}

function fetchArrayBufferViaXhr(url: string, timeoutMs = 4500): Promise<Uint8Array | null> {
  return new Promise((resolve) => {
    try {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.responseType = 'arraybuffer';
      xhr.timeout = timeoutMs;
      let settled = false;
      const done = (val: Uint8Array | null) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300 && xhr.response instanceof ArrayBuffer) {
          done(new Uint8Array(xhr.response));
        } else {
          done(null);
        }
      };
      xhr.onerror = () => done(null);
      xhr.ontimeout = () => done(null);
      xhr.onabort = () => done(null);
      xhr.send();
    } catch {
      resolve(null);
    }
  });
}

async function extractRgbViaJsFetch(sampleUri: string): Promise<RgbColor | null> {
  if (sampleUri.startsWith('data:')) {
    const comma = sampleUri.indexOf(',');
    if (comma < 0) return null;
    const bytes = decodeBase64ToBytes(sampleUri.slice(comma + 1));
    return bytes ? extractJpegDcRgb(bytes) : null;
  }
  if (sampleUri.startsWith('file://') && Platform.OS !== 'web') {
    try {
      // Lazy require keeps pure-Node Vitest suites free of expo-modules-core initialization.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const FileSystem = require('expo-file-system') as typeof import('expo-file-system');
      const b64 = await FileSystem.readAsStringAsync(sampleUri, {
        encoding: FileSystem.EncodingType.Base64,
      });
      const bytes = decodeBase64ToBytes(b64);
      return bytes ? extractJpegDcRgb(bytes) : null;
    } catch {
      return null;
    }
  }
  if (!/^https?:\/\//i.test(sampleUri)) return null;

  // Prefer XMLHttpRequest('arraybuffer') on React Native (iOS/Android) because whatwg-fetch's
  // response.arrayBuffer() delegates to FileReader.readAsArrayBuffer which throws on RN iOS.
  if (typeof XMLHttpRequest !== 'undefined') {
    const bytes = await fetchArrayBufferViaXhr(sampleUri, 4500);
    if (bytes && bytes.byteLength >= 16) {
      return extractJpegDcRgb(bytes);
    }
    return null;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(sampleUri, { signal: controller.signal });
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    if (!buf || buf.byteLength < 16) return null;
    return extractJpegDcRgb(new Uint8Array(buf));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function getCachedCoverRgb(
  uri?: string | null,
  fallbackUris?: Array<string | null | undefined>,
): RgbColor | null {
  if (uri) {
    const direct = coverRgbCache.get(uri);
    if (direct) return direct;
  }
  const candidates = buildCoverCandidates(uri, fallbackUris, 'thumb');
  for (const c of candidates) {
    const hit = coverRgbCache.get(c);
    if (hit) return hit;
    const tiny = buildTinyColorSampleUri(c);
    if (tiny !== c) {
      const tinyHit = coverRgbCache.get(tiny);
      if (tinyHit) return tinyHit;
    }
  }
  if (fallbackUris) {
    for (const fb of fallbackUris) {
      if (!fb) continue;
      const hit = coverRgbCache.get(fb);
      if (hit) return hit;
    }
  }
  return null;
}

export async function extractCoverRgb(
  uri?: string | null,
  fallbackUris?: Array<string | null | undefined>,
): Promise<RgbColor | null> {
  const candidates = buildCoverCandidates(uri, fallbackUris, 'thumb');
  const primary = candidates[0];
  if (!primary) return null;

  const cachedSync = getCachedCoverRgb(uri, fallbackUris);
  if (cachedSync) {
    let dirty = false;
    if (setCachedRgbEntry(primary, cachedSync)) dirty = true;
    if (uri && setCachedRgbEntry(uri, cachedSync)) dirty = true;
    if (dirty) schedulePersistCache();
    return cachedSync;
  }

  const existing = inFlightCache.get(primary);
  if (existing) return existing;

  const task = (async (): Promise<RgbColor | null> => {
    // Wait for any pending cold-start hydration before doing file I/O or network fetches.
    if (!hydrated) {
      await hydrateCoverColorCache();
      const hydratedHit = getCachedCoverRgb(uri, fallbackUris);
      if (hydratedHit) return hydratedHit;
    }

    const tried = new Set<string>();
    const toTry: Array<{ target: string; sourceCandidate: string }> = [];
    for (const c of candidates.slice(0, 3)) {
      const tiny = buildTinyColorSampleUri(c);
      if (!tried.has(tiny)) {
        tried.add(tiny);
        toTry.push({ target: tiny, sourceCandidate: c });
      }
      if (!tried.has(c)) {
        tried.add(c);
        toTry.push({ target: c, sourceCandidate: c });
      }
    }

    let rgb: RgbColor | null = null;
    let matchedSource: string | null = null;
    for (const item of toTry) {
      rgb =
        (await extractRgbViaNativeAndroid(item.target)) ??
        (await extractRgbViaJsFetch(item.target));
      if (rgb) {
        matchedSource = item.sourceCandidate;
        break;
      }
    }

    if (rgb) {
      let dirty = false;
      if (setCachedRgbEntry(primary, rgb)) dirty = true;
      if (uri && setCachedRgbEntry(uri, rgb)) dirty = true;
      if (matchedSource && setCachedRgbEntry(matchedSource, rgb)) dirty = true;
      if (dirty) {
        schedulePersistCache();
      }
    }
    return rgb;
  })();

  inFlightCache.set(primary, task);
  try {
    return await task;
  } finally {
    inFlightCache.delete(primary);
  }
}

function pumpPrefetchQueue(): void {
  while (activePrefetchCount < MAX_PREFETCH_CONCURRENCY && prefetchQueue.length > 0) {
    const job = prefetchQueue.shift();
    if (!job) break;
    activePrefetchCount += 1;
    void extractCoverRgb(job.uri, job.fallbackUris)
      .catch(() => null)
      .finally(() => {
        queuedPrefetchKeys.delete(job.key);
        activePrefetchCount = Math.max(0, activePrefetchCount - 1);
        pumpPrefetchQueue();
      });
  }
}

/**
 * Silently warm cover color extraction in a low-concurrency background queue so
 * navigating to detail pages hits `getCachedCoverRgb` synchronously on frame 0.
 */
export function prefetchCoverRgb(
  uri?: string | null,
  fallbackUris?: Array<string | null | undefined>,
): void {
  if (!uri && (!fallbackUris || fallbackUris.length === 0)) return;
  const candidates = buildCoverCandidates(uri, fallbackUris, 'thumb');
  const primary = candidates[0];
  if (!primary) return;
  const cachedSync = getCachedCoverRgb(uri, fallbackUris);
  if (cachedSync) {
    let dirty = false;
    if (setCachedRgbEntry(primary, cachedSync)) dirty = true;
    if (uri && setCachedRgbEntry(uri, cachedSync)) dirty = true;
    if (dirty) schedulePersistCache();
    return;
  }
  if (inFlightCache.has(primary) || queuedPrefetchKeys.has(primary)) return;
  queuedPrefetchKeys.add(primary);
  prefetchQueue.push({ key: primary, uri, fallbackUris });
  pumpPrefetchQueue();
}
