/**
 * Pull-down dismiss & shared-element morph motion math ported from AuraPlayer
 * (PlayerDismissGesture.kt, PlayerHost.kt, PlayerLayoutGeometry.kt).
 */

export type PlayerDismissAnimation = 'aura' | 'classic';

export const AURA_DISMISS_MAX_DISTANCE_DP = 112;
export const AURA_DISMISS_HEIGHT_RATIO = 0.16;
export const AURA_DISMISS_MIN_FLING_DISTANCE_DP = 16;
export const AURA_DISMISS_FLING_VELOCITY_DP_PER_SEC = 1000;

export const AURA_CHROME_REVEAL_START = 0.12;
export const AURA_MINI_CONTROLS_FADE_END = 0.34;
export const AURA_OPEN_SPRING_DAMPING_RATIO = 0.88;
export const AURA_OPEN_SPRING_STIFFNESS = 300;
export const AURA_SETTLE_SPRING_STIFFNESS = 320;

export const AURA_OPEN_SPRING_CONFIG = {
  damping: 27,
  stiffness: AURA_OPEN_SPRING_STIFFNESS,
  mass: 0.9,
} as const;

export const AURA_SETTLE_SPRING_CONFIG = {
  damping: 28,
  stiffness: AURA_SETTLE_SPRING_STIFFNESS,
  mass: 0.9,
} as const;

export interface MorphRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function lerp(start: number, end: number, progress: number): number {
  return start + (end - start) * progress;
}

export function normalizePlayerDismissAnimation(
  value: unknown,
): PlayerDismissAnimation {
  return value === 'classic' ? 'classic' : 'aura';
}

/**
 * Distance and velocity are expressed in dp and dp/s so dismissal feels
 * consistent across Android display densities.
 */
export function shouldDismissAuraPull(
  distanceDp: number,
  velocityDpPerSec: number,
  screenHeightDp: number,
): boolean {
  const safeHeight = Math.max(1, screenHeightDp);
  const distanceThreshold = Math.min(
    AURA_DISMISS_MAX_DISTANCE_DP,
    safeHeight * AURA_DISMISS_HEIGHT_RATIO,
  );
  return (
    distanceDp >= distanceThreshold ||
    (distanceDp >= AURA_DISMISS_MIN_FLING_DISTANCE_DP &&
      velocityDpPerSec >= AURA_DISMISS_FLING_VELOCITY_DP_PER_SEC)
  );
}

/**
 * Maps pull-down distance to AuraPlayer's reversible morph progress:
 * 1 = settled full-screen player, 0 = collapsed into the floating mini player.
 */
export function computeAuraMorphProgress(
  swipeDistanceDp: number,
  swipeRangeDp: number,
): number {
  const safeRange = Math.max(1, swipeRangeDp);
  return clamp01(1 - Math.max(0, swipeDistanceDp) / safeRange);
}

/**
 * Interpolates corner radius between the mini-player pill/card radius (e = 0)
 * and the active pull/screen corner radius (e = 1).
 */
export function computeAuraMorphCornerRadius(
  expansion: number,
  miniRadiusDp: number,
  screenCornerDp: number,
): number {
  const p = clamp01(expansion);
  return miniRadiusDp * (1 - p) + screenCornerDp * p;
}

/**
 * Distance from top of screen to the floating mini player's top edge.
 */
export function computeAuraSwipeRange(
  screenHeightDp: number,
  miniPlayerBottomDp: number,
  miniPlayerHeightDp: number,
): number {
  return Math.max(120, screenHeightDp - miniPlayerBottomDp - miniPlayerHeightDp);
}

/**
 * Interpolates a shared element or outer container boundary rect between
 * collapsed mini-player geometry (e = 0) and full-screen player geometry (e = 1).
 */
export function interpolateMorphRect(
  miniRect: MorphRect,
  fullRect: MorphRect,
  expansion: number,
): MorphRect {
  const p = clamp01(expansion);
  return {
    left: lerp(miniRect.left, fullRect.left, p),
    top: lerp(miniRect.top, fullRect.top, p),
    width: lerp(miniRect.width, fullRect.width, p),
    height: lerp(miniRect.height, fullRect.height, p),
  };
}

/**
 * Full-screen chrome alpha curve matching AuraPlayer PlayerHost.kt:
 * stays invisible below PlayerChromeRevealStart (0.12) and reaches 1 at e = 1.
 */
export function computeAuraChromeAlpha(expansion: number): number {
  const p = clamp01(expansion);
  return clamp01((p - AURA_CHROME_REVEAL_START) / (1 - AURA_CHROME_REVEAL_START));
}

/**
 * Mini-player controls alpha curve matching AuraPlayer PlayerHost.kt:
 * visible below 0.34 expansion and fades out smoothly as the sheet expands.
 */
export function computeAuraMiniAlpha(expansion: number): number {
  const p = clamp01(expansion);
  return clamp01(1 - p / AURA_MINI_CONTROLS_FADE_END);
}
