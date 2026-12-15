/**
 * WCAG 2.1 contrast utilities used by the Apple HIG contrast tests and by
 * theme tooling. Supports #rgb, #rgba, #rrggbb, #rrggbbaa, rgb() and rgba().
 */

export interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

function clampChannel(value: number): number {
  return Math.max(0, Math.min(255, value));
}

function parseHex(hex: string): RGBA {
  const clean = hex.replace(/^#/, '');
  if (clean.length === 3 || clean.length === 4) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    const a = clean.length === 4 ? parseInt(clean[3] + clean[3], 16) / 255 : 1;
    return { r, g, b, a };
  }
  if (clean.length === 6 || clean.length === 8) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const a = clean.length === 8 ? parseInt(clean.slice(6, 8), 16) / 255 : 1;
    return { r, g, b, a };
  }
  throw new Error(`Unsupported hex color: ${hex}`);
}

function parseFunctional(color: string): RGBA {
  const match = /^rgba?\(([^)]+)\)$/i.exec(color.trim());
  if (!match) throw new Error(`Unsupported color: ${color}`);
  const parts = match[1]
    .split(/[,\s/]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 3) throw new Error(`Unsupported color: ${color}`);
  const channel = (token: string): number => {
    if (token.endsWith('%')) return clampChannel((parseFloat(token) / 100) * 255);
    return clampChannel(parseFloat(token));
  };
  const r = channel(parts[0]);
  const g = channel(parts[1]);
  const b = channel(parts[2]);
  let a = 1;
  if (parts.length >= 4) {
    const alphaToken = parts[3];
    a = alphaToken.endsWith('%') ? parseFloat(alphaToken) / 100 : parseFloat(alphaToken);
  }
  return { r, g, b, a: Math.max(0, Math.min(1, a)) };
}

export function parseColor(color: string): RGBA {
  const trimmed = color.trim().toLowerCase();
  if (trimmed.startsWith('#')) return parseHex(trimmed);
  if (trimmed.startsWith('rgb')) return parseFunctional(trimmed);
  if (trimmed === 'white') return { r: 255, g: 255, b: 255, a: 1 };
  if (trimmed === 'black') return { r: 0, g: 0, b: 0, a: 1 };
  throw new Error(`Unsupported color: ${color}`);
}

/** Alpha-composite a foreground color over an opaque background. */
export function compositeOver(foreground: string | RGBA, background: string | RGBA): RGBA {
  const fg = typeof foreground === 'string' ? parseColor(foreground) : foreground;
  const bg = typeof background === 'string' ? parseColor(background) : background;
  const bgAlpha = bg.a;
  const outAlpha = fg.a + bgAlpha * (1 - fg.a);
  if (outAlpha <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  const blend = (f: number, b: number): number =>
    (f * fg.a + b * bgAlpha * (1 - fg.a)) / outAlpha;
  return {
    r: blend(fg.r, bg.r),
    g: blend(fg.g, bg.g),
    b: blend(fg.b, bg.b),
    a: outAlpha,
  };
}

function channelToLinear(channel255: number): number {
  const c = channel255 / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** WCAG relative luminance of an opaque color. */
export function relativeLuminance(color: string | RGBA): number {
  const rgba = typeof color === 'string' ? parseColor(color) : color;
  const opaque = rgba.a < 1 ? compositeOver(rgba, { r: 255, g: 255, b: 255, a: 1 }) : rgba;
  const r = channelToLinear(opaque.r);
  const g = channelToLinear(opaque.g);
  const b = channelToLinear(opaque.b);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.1 contrast ratio (1..21) with alpha compositing. */
export function contrastRatio(foreground: string | RGBA, background: string | RGBA): number {
  const bg = typeof background === 'string' ? parseColor(background) : background;
  const fg = typeof foreground === 'string' ? parseColor(foreground) : foreground;
  // Flatten translucent colors against an opaque backdrop.
  const opaqueBg = bg.a < 1 ? compositeOver(bg, { r: 255, g: 255, b: 255, a: 1 }) : bg;
  const opaqueFg = fg.a < 1 ? compositeOver(fg, opaqueBg) : fg;
  const l1 = relativeLuminance(opaqueFg);
  const l2 = relativeLuminance(opaqueBg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/** WCAG AA: >= 4.5:1 for normal text, >= 3:1 for large text (>= 18pt / 24px). */
export function meetsWcagAA(
  foreground: string | RGBA,
  background: string | RGBA,
  isLargeText = false,
): boolean {
  const required = isLargeText ? 3 : 4.5;
  return contrastRatio(foreground, background) >= required;
}

export function meetsWcagAAA(
  foreground: string | RGBA,
  background: string | RGBA,
  isLargeText = false,
): boolean {
  const required = isLargeText ? 4.5 : 7;
  return contrastRatio(foreground, background) >= required;
}
