import { describe, expect, it } from 'vitest';
import {
  computeAuraChromeAlpha,
  computeAuraMiniAlpha,
  computeAuraMorphCornerRadius,
  computeAuraMorphProgress,
  computeAuraSwipeRange,
  interpolateMorphRect,
  normalizePlayerDismissAnimation,
  shouldDismissAuraPull,
} from '../src/core/player/playerPullMotion';

describe('AuraPlayer pull-down dismiss & shared morph motion', () => {
  it('dismisses by distance threshold capped at 112dp or 16% of viewport height', () => {
    expect(shouldDismissAuraPull(111, 0, 900)).toBe(false);
    expect(shouldDismissAuraPull(112, 0, 900)).toBe(true);
    expect(shouldDismissAuraPull(95, 0, 600)).toBe(false);
    expect(shouldDismissAuraPull(96, 0, 600)).toBe(true);
  });

  it('dismisses on fast downward fling only after passing 16dp travel', () => {
    expect(shouldDismissAuraPull(15, 1400, 900)).toBe(false);
    expect(shouldDismissAuraPull(16, 999, 900)).toBe(false);
    expect(shouldDismissAuraPull(16, 1000, 900)).toBe(true);
  });

  it('maps swipe distance to reversible expansion progress in [0, 1]', () => {
    expect(computeAuraMorphProgress(0, 600)).toBe(1);
    expect(computeAuraMorphProgress(300, 600)).toBe(0.5);
    expect(computeAuraMorphProgress(750, 600)).toBe(0);
    expect(computeAuraMorphProgress(-20, 600)).toBe(1);
  });

  it('interpolates corner radius and outer/shared rects between mini player and full screen', () => {
    expect(computeAuraMorphCornerRadius(0, 27, 28)).toBe(27);
    expect(computeAuraMorphCornerRadius(1, 27, 28)).toBe(28);
    expect(computeAuraMorphCornerRadius(0.5, 20, 32)).toBe(26);

    const mini = { left: 16, top: 740, width: 360, height: 54 };
    const full = { left: 0, top: 0, width: 392, height: 852 };
    expect(interpolateMorphRect(mini, full, 0)).toEqual(mini);
    expect(interpolateMorphRect(mini, full, 1)).toEqual(full);
    expect(interpolateMorphRect(mini, full, 0.5)).toEqual({
      left: 8,
      top: 370,
      width: 376,
      height: 453,
    });
  });

  it('matches AuraPlayer chrome reveal (0.12..1) and mini controls fade (0..0.34) curves', () => {
    expect(computeAuraChromeAlpha(0)).toBe(0);
    expect(computeAuraChromeAlpha(0.12)).toBe(0);
    expect(computeAuraChromeAlpha(1)).toBe(1);
    expect(computeAuraChromeAlpha(0.56)).toBeCloseTo(0.5, 5);

    expect(computeAuraMiniAlpha(0)).toBe(1);
    expect(computeAuraMiniAlpha(0.17)).toBeCloseTo(0.5, 5);
    expect(computeAuraMiniAlpha(0.34)).toBe(0);
    expect(computeAuraMiniAlpha(0.8)).toBe(0);
  });

  it('computes safe swipe range and normalizes persisted animation mode', () => {
    expect(computeAuraSwipeRange(850, 96, 54)).toBe(700);
    expect(computeAuraSwipeRange(200, 120, 54)).toBe(120);
    expect(normalizePlayerDismissAnimation('classic')).toBe('classic');
    expect(normalizePlayerDismissAnimation('aura')).toBe('aura');
    expect(normalizePlayerDismissAnimation('unknown')).toBe('aura');
    expect(normalizePlayerDismissAnimation(undefined)).toBe('aura');
  });
});
