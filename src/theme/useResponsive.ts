import { useWindowDimensions } from 'react-native';

export const DESKTOP_BREAKPOINT = 860;
export const WIDE_DESKTOP_BREAKPOINT = 1240;
export const DESKTOP_PLAYER_BAR_HEIGHT = 84;

export interface ResponsiveMetrics {
  width: number;
  height: number;
  isDesktop: boolean;
  isWide: boolean;
  sidebarWidth: number;
  contentWidth: number;
  contentPadding: number;
  playlistColumns: number;
  chartColumns: number;
  libraryGridColumns: number;
  desktopPlayerBarHeight: number;
}

export function computeResponsiveMetrics(width: number, height: number): ResponsiveMetrics {
  const isDesktop = width >= DESKTOP_BREAKPOINT;
  const isWide = width >= WIDE_DESKTOP_BREAKPOINT;
  const sidebarWidth = isDesktop ? (isWide ? 248 : 220) : 0;
  const contentWidth = isDesktop ? Math.max(480, width - sidebarWidth) : width;
  const contentPadding = isDesktop ? (isWide ? 36 : 24) : 16;

  let playlistColumns = 2;
  if (isDesktop) {
    if (contentWidth >= 1320) playlistColumns = 6;
    else if (contentWidth >= 1060) playlistColumns = 5;
    else if (contentWidth >= 820) playlistColumns = 4;
    else playlistColumns = 3;
  }

  const chartColumns = isDesktop && contentWidth >= 760 ? 2 : 1;

  let libraryGridColumns = 1;
  if (isDesktop) {
    if (contentWidth >= 1220) libraryGridColumns = 5;
    else if (contentWidth >= 960) libraryGridColumns = 4;
    else if (contentWidth >= 700) libraryGridColumns = 3;
    else libraryGridColumns = 2;
  }

  return {
    width,
    height,
    isDesktop,
    isWide,
    sidebarWidth,
    contentWidth,
    contentPadding,
    playlistColumns,
    chartColumns,
    libraryGridColumns,
    desktopPlayerBarHeight: DESKTOP_PLAYER_BAR_HEIGHT,
  };
}

export function useResponsive(): ResponsiveMetrics {
  const { width, height } = useWindowDimensions();
  return computeResponsiveMetrics(width, height);
}
