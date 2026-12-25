import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Platform,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { BlurView } from 'expo-blur';
import { usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { UnifiedTrack } from '../core/models';
import { useDownloadStore } from '../store/downloadStore';
import { useLibraryStore } from '../store/libraryStore';
import { usePlayerStore } from '../store/playerStore';
import { useSettingsStore } from '../store/settingsStore';
import {
  closeAuraPlayer,
  configureAuraPlayerHost,
  openAuraPlayer,
  useAuraPlayerRuntimeState,
} from '../services/auraPlayerController';
import { useTheme } from '../theme';
import { computeTabBarMetrics, radii, spacing, typeScale } from '../theme/tokens';
import { CoverImage } from './CoverImage';
import { getMobileMiniPlayerFloatingShadow, MiniPlayer } from './MiniPlayer';
import { PlayerScreenContent } from './PlayerScreenContent';

function findLibraryCover(
  track: UnifiedTrack | null | undefined,
  favorites: UnifiedTrack[],
  recentTracks: UnifiedTrack[],
  playlists: Array<{ tracks: UnifiedTrack[] }>,
): string | undefined {
  if (!track) return undefined;
  const key = track.canonicalKey;
  const fav = favorites.find((t) => t.canonicalKey === key && t.meta.coverUrl);
  if (fav?.meta.coverUrl) return fav.meta.coverUrl;
  const rec = recentTracks.find((t) => t.canonicalKey === key && t.meta.coverUrl);
  if (rec?.meta.coverUrl) return rec.meta.coverUrl;
  for (const pl of playlists) {
    const hit = pl.tracks.find((t) => t.canonicalKey === key && t.meta.coverUrl);
    if (hit?.meta.coverUrl) return hit.meta.coverUrl;
  }
  return undefined;
}

const AuraSurfaceGlassLayer = React.memo(function AuraSurfaceGlassLayer({
  isDark,
  blurActive,
}: {
  isDark: boolean;
  blurActive: boolean;
}): React.ReactElement {
  const isIOS = Platform.OS === 'ios';
  if (isIOS) {
    // On iOS, MixWaveAuraPlayerAnimator attaches a hardware UIVisualEffectView
    // directly inside this container (outside surfaceMaskLayer) for crisp,
    // unbroken 120Hz frosted glass.
    return (
      <View
        nativeID="mixwave-aura-surface-blur"
        collapsable={false}
        pointerEvents="none"
        style={styles.absoluteFill}
      />
    );
  }
  const tintBg = blurActive
    ? isDark
      ? 'rgba(28, 28, 30, 0.18)'
      : 'rgba(255, 255, 255, 0.14)'
    : isDark
      ? 'rgba(32, 32, 36, 0.88)'
      : 'rgba(246, 246, 248, 0.86)';
  return (
    <View
      nativeID="mixwave-aura-surface-blur"
      collapsable={false}
      pointerEvents="none"
      style={styles.androidBlurHiddenInit}
    >
      <View
        pointerEvents="none"
        style={[styles.absoluteFill, { backgroundColor: tintBg }]}
      >
        <BlurView
          intensity={blurActive ? 45 : 0}
          blurReductionFactor={2.5}
          tint={isDark ? 'dark' : 'light'}
          experimentalBlurMethod="dimezisBlurView"
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
        />
      </View>
    </View>
  );
});

const AuraBackdropLayer = React.memo(function AuraBackdropLayer({
  coverUrl,
  bgGrouped,
  isDark,
}: {
  coverUrl?: string;
  bgGrouped: string;
  isDark: boolean;
}): React.ReactElement {
  return (
    <View
      nativeID="mixwave-aura-full-bg"
      collapsable={false}
      pointerEvents="none"
      style={[styles.absoluteFill, { backgroundColor: bgGrouped }]}
    >
      {coverUrl ? (
        <Image
          source={{ uri: coverUrl }}
          style={[styles.absoluteFill, { opacity: isDark ? 0.85 : 0.56 }]}
          blurRadius={45}
        />
      ) : null}
      <View
        pointerEvents="none"
        style={[
          styles.absoluteFill,
          { backgroundColor: bgGrouped, opacity: 0.72 },
        ]}
      />
    </View>
  );
});

const AuraSharedFlightLayer = React.memo(function AuraSharedFlightLayer({
  track,
  coverUrl,
  fallbackCoverUris,
  coverSize,
  maxMetaWidth,
  miniMetaWidth,
  isCapsule,
  isPlaying,
  isLoading,
}: {
  track: UnifiedTrack;
  coverUrl?: string;
  fallbackCoverUris: Array<string | undefined>;
  coverSize: number;
  maxMetaWidth: number;
  miniMetaWidth: number;
  isCapsule: boolean;
  isPlaying: boolean;
  isLoading: boolean;
}): React.ReactElement {
  const { colors } = useTheme();
  const artistShort = track.meta.artists.join(' / ');
  const artistLine =
    artistShort + (track.meta.album ? ` · ${track.meta.album}` : '');
  const iconName = isPlaying ? 'pause' : 'play';

  return (
    <View
      nativeID="mixwave-aura-shared-layer"
      collapsable={false}
      pointerEvents="none"
      style={styles.absoluteFill}
    >
      <View
        nativeID="mixwave-aura-shared-title"
        collapsable={false}
        pointerEvents="none"
        style={[styles.sharedOrigin, { maxWidth: maxMetaWidth }]}
      >
        <Text
          allowFontScaling
          numberOfLines={1}
          style={[styles.sharedTitle, { color: colors.label }]}
        >
          {track.meta.title}
        </Text>
      </View>

      <View
        nativeID="mixwave-aura-shared-artist"
        collapsable={false}
        pointerEvents="none"
        style={[styles.sharedOrigin, { maxWidth: maxMetaWidth }]}
      >
        <Text
          allowFontScaling
          numberOfLines={1}
          style={[styles.sharedArtist, { color: colors.label2 }]}
        >
          {artistLine}
        </Text>
      </View>

      {isCapsule ? (
        <View
          nativeID="mixwave-aura-shared-mini-capsule"
          collapsable={false}
          pointerEvents="none"
          style={[styles.sharedOrigin, { width: miniMetaWidth }]}
        >
          <Text
            allowFontScaling
            numberOfLines={1}
            style={[styles.sharedMiniCapsuleTitle, { color: colors.label }]}
          >
            {track.meta.title}
            {artistShort ? (
              <Text
                style={[
                  styles.sharedMiniCapsuleArtist,
                  { color: colors.label2 },
                ]}
              >
                {` - ${artistShort}`}
              </Text>
            ) : null}
          </Text>
        </View>
      ) : (
        <>
          <View
            nativeID="mixwave-aura-shared-mini-title"
            collapsable={false}
            pointerEvents="none"
            style={[styles.sharedOrigin, { width: miniMetaWidth }]}
          >
            <Text
              allowFontScaling
              numberOfLines={1}
              style={[styles.sharedMiniCardTitle, { color: colors.label }]}
            >
              {track.meta.title}
            </Text>
          </View>
          <View
            nativeID="mixwave-aura-shared-mini-artist"
            collapsable={false}
            pointerEvents="none"
            style={[
              styles.sharedOrigin,
              styles.sharedMiniCardSubRow,
              { width: miniMetaWidth },
            ]}
          >
            <Text
              allowFontScaling
              numberOfLines={1}
              style={[styles.sharedMiniCardArtist, { color: colors.label2 }]}
            >
              {artistShort}
            </Text>
          </View>
        </>
      )}

      {/* Render shared cover AFTER all flying text layers so artwork ALWAYS occludes
          overlapping title/artist consistently across the entire [0, 1] morph, even when
          cover elevation/shadow drops to 0 near the collapsed end (e <= 0.14). */}
      <View
        nativeID="mixwave-aura-shared-cover"
        collapsable={false}
        pointerEvents="none"
        style={[
          styles.sharedOrigin,
          Platform.OS === 'ios'
            ? { width: coverSize, height: coverSize }
            : { width: coverSize, height: coverSize, overflow: 'hidden' },
        ]}
      >
        {Platform.OS === 'ios' ? (
          <View
            nativeID="mixwave-aura-shared-cover-clip"
            collapsable={false}
            pointerEvents="none"
            style={{ width: coverSize, height: coverSize, overflow: 'hidden' }}
          >
            <CoverImage
              uri={coverUrl}
              fallbackUris={fallbackCoverUris}
              sizeHint="full"
              style={{ width: coverSize, height: coverSize }}
              fallbackStyle={styles.coverFallback}
              fallbackIcon="musical-notes"
              fallbackIconSize={72}
              fallbackIconColor={colors.label2}
            />
          </View>
        ) : (
          <CoverImage
            uri={coverUrl}
            fallbackUris={fallbackCoverUris}
            sizeHint="full"
            style={{ width: coverSize, height: coverSize }}
            fallbackStyle={styles.coverFallback}
            fallbackIcon="musical-notes"
            fallbackIconSize={72}
            fallbackIconColor={colors.label2}
          />
        )}
      </View>

      <View
        nativeID="mixwave-aura-shared-play"
        collapsable={false}
        pointerEvents="none"
        style={[styles.sharedOrigin, styles.sharedPlayBox]}
      >
        <View
          nativeID="mixwave-aura-shared-play-bg"
          collapsable={false}
          style={[
            styles.absoluteFill,
            styles.sharedPlayCircle,
            { backgroundColor: colors.accentFill },
          ]}
        />
        <View
          nativeID="mixwave-aura-shared-play-icon-full"
          collapsable={false}
          style={styles.sharedPlayIconWrap}
        >
          {isLoading ? (
            <ActivityIndicator color={colors.onAccent} />
          ) : (
            <Ionicons name={iconName} size={34} color={colors.onAccent} />
          )}
        </View>
        <View
          nativeID="mixwave-aura-shared-play-icon-mini"
          collapsable={false}
          style={styles.sharedPlayIconWrap}
        >
          {isLoading ? (
            <ActivityIndicator color={colors.accentText} />
          ) : (
            <Ionicons
              name={iconName}
              size={34}
              color={colors.accentText}
            />
          )}
        </View>
      </View>
    </View>
  );
});

/**
 * Android unified Aura PlayerHost (ported from AuraPlayer PlayerHost.kt):
 * Renders the floating MiniPlayer and the full-screen lyrics/player screen inside
 * a single outer surface whose hardware round-rect boundary and shared elements
 * (artwork, title/artist, play button) continuously morph on the Android UI thread
 * with zero route transitions and zero Fabric shadow-tree flickering.
 */
export function AuraPlayerHost(): React.ReactElement | null {
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { colors, isDark } = useTheme();
  const runtimeState = useAuraPlayerRuntimeState();

  const track = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isLoading = usePlayerStore((s) => s.isLoading);
  const miniPlayerStyle = useSettingsStore((s) => s.miniPlayerStyle);
  const downloadRecords = useDownloadStore((s) => s.records);
  const favorites = useLibraryStore((s) => s.favorites);
  const recentTracks = useLibraryStore((s) => s.recentTracks);
  const playlists = useLibraryStore((s) => s.playlists);

  const [prewarmed, setPrewarmed] = useState(false);
  const [modalBlocked, setModalBlocked] = useState(false);
  const [pendingOpenPark, setPendingOpenPark] = useState(false);
  const [measuredMiniHeight, setMeasuredMiniHeight] = useState<number | null>(null);
  const [measuredMiniMetaWidth, setMeasuredMiniMetaWidth] = useState<number | null>(null);
  const [iosLayoutReadyTick, setIosLayoutReadyTick] = useState(0);
  const initializedRef = useRef(false);
  const pendingOpenAfterPrewarmRef = useRef(false);
  const pendingOpenParkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const iosLayoutNotifiedRef = useRef(false);
  const iosSurfaceLaidOutRef = useRef(false);
  const iosAnchoredOnTabRef = useRef<boolean | null>(null);

  const hasTrack = Boolean(track);
  const isCapsule = miniPlayerStyle === 'capsule';
  const resolvedMiniHeight =
    measuredMiniHeight ??
    (isCapsule
      ? 54 + StyleSheet.hairlineWidth * 2
      : 66 + StyleSheet.hairlineWidth * 2);
  const resolvedMiniRadius = isCapsule ? 27 : radii.lg;

  const handleMiniHeightChange = useCallback((nextHeight: number) => {
    setMeasuredMiniHeight((prev) =>
      prev !== null && Math.abs(prev - nextHeight) < 0.25 ? prev : nextHeight,
    );
  }, []);

  const handleMiniMetaWidthChange = useCallback((nextWidth: number) => {
    setMeasuredMiniMetaWidth((prev) =>
      prev !== null && Math.abs(prev - nextWidth) < 0.5 ? prev : nextWidth,
    );
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'ios') {
      setMeasuredMiniHeight(null);
    }
    setMeasuredMiniMetaWidth(null);
  }, [isCapsule]);
  const safeBottom = Math.round(insets.bottom);
  const { miniPlayerBottom } = computeTabBarMetrics(safeBottom);
  const isTabRoute =
    pathname === '/' ||
    pathname === '/discover' ||
    pathname === '/library' ||
    pathname === '/settings';
  const detailBottom = Math.max(12, safeBottom + 8);
  const detailOffsetDown = Math.max(0, miniPlayerBottom - detailBottom);

  // Anchor `miniLayer` (and Android floating shadow) CSS `bottom` to whichever route type
  // (Tab vs Detail) is active when a track first mounts so playback started inside detail pages
  // (e.g. Downloads) lands at the exact bottom offset on frame 0 with zero upward flash or snap-down.
  if (!hasTrack) {
    iosAnchoredOnTabRef.current = null;
    initializedRef.current = false;
  } else if (
    (Platform.OS === 'ios' || Platform.OS === 'android') &&
    iosAnchoredOnTabRef.current === null
  ) {
    iosAnchoredOnTabRef.current = isTabRoute;
  }

  const effectiveMiniBaseBottom =
    (Platform.OS === 'ios' || Platform.OS === 'android') &&
    iosAnchoredOnTabRef.current === false
      ? detailBottom
      : miniPlayerBottom;
  const miniOffsetYDp =
    (Platform.OS === 'ios' || Platform.OS === 'android') &&
    iosAnchoredOnTabRef.current === false
      ? isTabRoute
        ? -detailOffsetDown
        : 0
      : isTabRoute
        ? 0
        : detailOffsetDown;

  // Mount the full player & shared layers right after the initial host & mini-layer frame
  // so native OnHierarchyChangeListener hides them synchronously before their first draw.
  useEffect(() => {
    if (!hasTrack) {
      setPrewarmed(false);
      pendingOpenAfterPrewarmRef.current = false;
      iosLayoutNotifiedRef.current = false;
      iosSurfaceLaidOutRef.current = false;
      return;
    }
    let raf1 = 0;
    let raf2 = 0;
    raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        setPrewarmed(true);
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [hasTrack]);

  useEffect(() => {
    if (prewarmed && pendingOpenAfterPrewarmRef.current) {
      pendingOpenAfterPrewarmRef.current = false;
      const raf = requestAnimationFrame(() => {
        openAuraPlayer(true);
      });
      return () => cancelAnimationFrame(raf);
    }
    return undefined;
  }, [prewarmed]);

  const handleIOSSurfaceLayout = useCallback(() => {
    if (Platform.OS !== 'ios' || iosSurfaceLaidOutRef.current) return;
    iosSurfaceLaidOutRef.current = true;
    setIosLayoutReadyTick((n) => n + 1);
  }, []);

  const handleIOSPrewarmedLayout = useCallback(() => {
    if (Platform.OS !== 'ios' || iosLayoutNotifiedRef.current) return;
    iosLayoutNotifiedRef.current = true;
    setIosLayoutReadyTick((n) => n + 1);
  }, []);

  const isMobileNative = Platform.OS === 'android' || Platform.OS === 'ios';

  useLayoutEffect(() => {
    if (!isMobileNative) return;
    const immediateOffset = !initializedRef.current;
    initializedRef.current = true;
    configureAuraPlayerHost({
      enabled: true,
      hasTrack,
      isDark,
      isCapsule,
      modalBlocked,
      miniRadiusDp: isCapsule ? 27 : radii.lg,
      miniCoverRadiusDp: isCapsule ? 16 : radii.sm,
      fullCoverRadiusDp: radii.lg,
      miniOffsetYDp,
      immediateOffset,
    });
  }, [
    hasTrack,
    iosLayoutReadyTick,
    isCapsule,
    isDark,
    isMobileNative,
    miniOffsetYDp,
    modalBlocked,
    prewarmed,
    resolvedMiniHeight,
  ]);

  useEffect(() => {
    return () => {
      if (!isMobileNative) return;
      configureAuraPlayerHost({
        enabled: false,
        hasTrack: false,
        isDark: true,
        isCapsule: true,
        modalBlocked: false,
        miniRadiusDp: 27,
        miniCoverRadiusDp: 16,
        fullCoverRadiusDp: radii.lg,
        miniOffsetYDp: 0,
        immediateOffset: true,
      });
    };
  }, [isMobileNative]);

  useEffect(() => {
    if (runtimeState.open || runtimeState.interactive || !hasTrack) {
      if (pendingOpenParkTimerRef.current) {
        clearTimeout(pendingOpenParkTimerRef.current);
        pendingOpenParkTimerRef.current = null;
      }
      setPendingOpenPark(false);
    }
  }, [hasTrack, runtimeState.interactive, runtimeState.open]);

  useEffect(() => {
    return () => {
      if (pendingOpenParkTimerRef.current) {
        clearTimeout(pendingOpenParkTimerRef.current);
        pendingOpenParkTimerRef.current = null;
      }
    };
  }, []);

  const handleOpen = useCallback(() => {
    // Immediately begin parking the capsule vinyl disc at 0deg on tap rather than
    // waiting for the native -> JS state event round-trip.
    setPendingOpenPark(true);
    if (pendingOpenParkTimerRef.current) {
      clearTimeout(pendingOpenParkTimerRef.current);
    }
    pendingOpenParkTimerRef.current = setTimeout(() => {
      pendingOpenParkTimerRef.current = null;
      setPendingOpenPark(false);
    }, 500);
    if (!prewarmed) {
      pendingOpenAfterPrewarmRef.current = true;
      setPrewarmed(true);
      return;
    }
    openAuraPlayer(true);
  }, [prewarmed]);

  const handleClose = useCallback(() => {
    closeAuraPlayer(true);
  }, []);

  const downloadRecord = useMemo(
    () =>
      track
        ? downloadRecords.find((r) => r.canonicalKey === track.canonicalKey)
        : undefined,
    [downloadRecords, track],
  );
  const libraryCoverUrl = useMemo(
    () => findLibraryCover(track, favorites, recentTracks, playlists),
    [favorites, playlists, recentTracks, track],
  );
  const effectiveCoverUrl =
    track?.meta.coverUrl ??
    libraryCoverUrl ??
    downloadRecord?.coverUri ??
    downloadRecord?.coverUrl;
  const fallbackCoverUris = useMemo(
    () => [libraryCoverUrl, downloadRecord?.coverUri, downloadRecord?.coverUrl],
    [downloadRecord?.coverUri, downloadRecord?.coverUrl, libraryCoverUrl],
  );

  const coverSize = Math.min(width - 88, 300);
  // Match PlayerScreenContent scrollContent (paddingHorizontal: spacing.xl) so long titles/artists
  // never truncate or jump width the moment a pull gesture begins.
  const maxMetaWidth = Math.max(160, width - spacing.xl * 2);
  const fallbackMiniMetaWidth = Math.max(
    100,
    width - (isCapsule ? 149 : 156),
  );
  const resolvedMiniMetaWidth = measuredMiniMetaWidth ?? fallbackMiniMetaWidth;
  const miniLayerStaticStyle = useMemo(
    () => [styles.miniLayerWrap, { bottom: effectiveMiniBaseBottom }],
    [effectiveMiniBaseBottom],
  );
  const shadowStaticStyle = useMemo(
    () => [
      styles.floatingShadowLayer,
      {
        bottom: effectiveMiniBaseBottom,
        height: resolvedMiniHeight,
        borderRadius: resolvedMiniRadius,
        boxShadow: getMobileMiniPlayerFloatingShadow(isDark),
      },
    ],
    [effectiveMiniBaseBottom, isDark, resolvedMiniHeight, resolvedMiniRadius],
  );

  if (!isMobileNative || !track) {
    return null;
  }

  const isIOS = Platform.OS === 'ios';
  const fullContentPointerEvents = runtimeState.open ? 'auto' : 'none';
  const miniLayerPointerEvents = runtimeState.open ? 'none' : 'box-none';
  // Keep Android blur primed while collapsed AND throughout interactive drag/spring
  // transitions so landing on the MiniPlayer never flashes opaque -> transparent -> blur.
  // Only pause real-time blur while settled full-screen (when the MiniPlayer is invisible).
  const miniBlurActive = !runtimeState.open || runtimeState.interactive;
  // Park the capsule vinyl disc at 0deg while Aura is expanded or morphing so
  // the upright (0deg) flying cover lands back into the disc with zero angle flash,
  // then seamlessly resumes spinning from 0deg once settled collapsed.
  const parkVinylAtZero = runtimeState.open || runtimeState.interactive || pendingOpenPark;

  if (isIOS) {
    // On iOS Fabric, `RCTViewComponentView.invalidateLayer` resets `layer.opacity`
    // and clears `layer.mask` on non-clipping views whenever props/layout change.
    // We separate JS settled-visibility gates (outer wrappers) from zero-prop-churn
    // native animation views (inner `mixwave-aura-*`), keep `mixwave-aura-surface-blur`
    // outside `surfaceMaskLayer`, and render shadows via native CALayer even-odd masking.
    const showFullGate = runtimeState.open || runtimeState.interactive;
    const showMiniGate = !runtimeState.open || runtimeState.interactive;
    const showSharedGate = runtimeState.interactive;

    return (
      <View
        nativeID="mixwave-aura-host"
        collapsable={false}
        pointerEvents="box-none"
        style={styles.hostRoot}
      >
        {prewarmed ? (
          <View
            nativeID="mixwave-aura-scrim-gate"
            collapsable={false}
            pointerEvents="none"
            style={[styles.absoluteFill, { opacity: showFullGate ? 1 : 0 }]}
          >
            <View
              nativeID="mixwave-aura-scrim"
              collapsable={false}
              pointerEvents="none"
              style={styles.absoluteFill}
            />
          </View>
        ) : null}

        <View
          nativeID="mixwave-aura-shadow"
          collapsable={false}
          pointerEvents="none"
          style={styles.absoluteFill}
        />

        <AuraSurfaceGlassLayer isDark={isDark} blurActive={miniBlurActive} />

        <View
          nativeID="mixwave-aura-surface"
          collapsable={false}
          pointerEvents="box-none"
          style={styles.iosSurfaceClip}
          onLayout={handleIOSSurfaceLayout}
        >
          {prewarmed ? (
            <View
              nativeID="mixwave-aura-full-bg-gate"
              collapsable={false}
              pointerEvents="none"
              style={[styles.absoluteFill, { opacity: showFullGate ? 1 : 0 }]}
            >
              <AuraBackdropLayer
                coverUrl={effectiveCoverUrl}
                bgGrouped={colors.bgGrouped}
                isDark={isDark}
              />
            </View>
          ) : null}

          {prewarmed ? (
            <View
              nativeID="mixwave-aura-full-content-gate"
              collapsable={false}
              pointerEvents={fullContentPointerEvents}
              style={[styles.absoluteFill, { opacity: showFullGate ? 1 : 0 }]}
              onLayout={handleIOSPrewarmedLayout}
            >
              <View
                nativeID="mixwave-aura-full-content"
                collapsable={false}
                style={styles.absoluteFill}
              >
                <PlayerScreenContent
                  embeddedAura
                  auraOpen={runtimeState.open}
                  onAuraClose={handleClose}
                  onAuraModalBlockedChange={setModalBlocked}
                />
              </View>
            </View>
          ) : null}

          <View
            nativeID="mixwave-aura-mini-layer-gate"
            collapsable={false}
            pointerEvents={miniLayerPointerEvents}
            style={[styles.absoluteFill, { opacity: showMiniGate ? 1 : 0 }]}
          >
            <View
              nativeID="mixwave-aura-mini-layer"
              collapsable={false}
              pointerEvents="box-none"
              style={miniLayerStaticStyle}
            >
              <MiniPlayer
                auraHosted
                blurActive={miniBlurActive}
                hidden={false}
                parkVinylAtZero={parkVinylAtZero}
                onOpenPlayer={handleOpen}
                onSurfaceHeightChange={handleMiniHeightChange}
                onMetaWidthChange={handleMiniMetaWidthChange}
              />
            </View>
          </View>

          {prewarmed ? (
            <View
              nativeID="mixwave-aura-shared-layer-gate"
              collapsable={false}
              pointerEvents="none"
              style={[styles.absoluteFill, { opacity: showSharedGate ? 1 : 0 }]}
              onLayout={handleIOSPrewarmedLayout}
            >
              <AuraSharedFlightLayer
                track={track}
                coverUrl={effectiveCoverUrl}
                fallbackCoverUris={fallbackCoverUris}
                coverSize={coverSize}
                maxMetaWidth={maxMetaWidth}
                miniMetaWidth={resolvedMiniMetaWidth}
                isCapsule={isCapsule}
                isPlaying={isPlaying}
                isLoading={isLoading}
              />
            </View>
          ) : null}
        </View>
      </View>
    );
  }

  return (
    <View
      nativeID="mixwave-aura-host"
      collapsable={false}
      pointerEvents="box-none"
      style={styles.hostRoot}
    >
      {prewarmed ? (
        <View
          nativeID="mixwave-aura-scrim"
          collapsable={false}
          pointerEvents="none"
          style={styles.scrim}
        />
      ) : null}

      <View
        nativeID="mixwave-aura-shadow"
        collapsable={false}
        pointerEvents="none"
        style={shadowStaticStyle}
      />

      <View
        nativeID="mixwave-aura-surface"
        collapsable={false}
        pointerEvents="box-none"
        style={styles.absoluteFill}
      >
        <AuraSurfaceGlassLayer isDark={isDark} blurActive={miniBlurActive} />

        {prewarmed ? (
          <AuraBackdropLayer
            coverUrl={effectiveCoverUrl}
            bgGrouped={colors.bgGrouped}
            isDark={isDark}
          />
        ) : null}

        {prewarmed ? (
          <View
            nativeID="mixwave-aura-full-content"
            collapsable={false}
            pointerEvents={fullContentPointerEvents}
            style={styles.absoluteFill}
          >
            <PlayerScreenContent
              embeddedAura
              auraOpen={runtimeState.open}
              onAuraClose={handleClose}
              onAuraModalBlockedChange={setModalBlocked}
            />
          </View>
        ) : null}

        <View
          nativeID="mixwave-aura-mini-layer"
          collapsable={false}
          pointerEvents={miniLayerPointerEvents}
          style={miniLayerStaticStyle}
        >
          <MiniPlayer
            auraHosted
            blurActive={miniBlurActive}
            hidden={false}
            parkVinylAtZero={parkVinylAtZero}
            onOpenPlayer={handleOpen}
            onSurfaceHeightChange={handleMiniHeightChange}
            onMetaWidthChange={handleMiniMetaWidthChange}
          />
        </View>

        {prewarmed ? (
          <AuraSharedFlightLayer
            track={track}
            coverUrl={effectiveCoverUrl}
            fallbackCoverUris={fallbackCoverUris}
            coverSize={coverSize}
            maxMetaWidth={maxMetaWidth}
            miniMetaWidth={resolvedMiniMetaWidth}
            isCapsule={isCapsule}
            isPlaying={isPlaying}
            isLoading={isLoading}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  hostRoot: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 60,
    elevation: 30,
  },
  absoluteFill: {
    ...StyleSheet.absoluteFillObject,
  },
  androidBlurHiddenInit: {
    ...StyleSheet.absoluteFillObject,
    opacity: 0,
  },
  iosSurfaceClip: {
    ...StyleSheet.absoluteFillObject,
    overflow: 'hidden',
  },
  scrim: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#000000',
  },
  miniLayerWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
  },
  floatingShadowLayer: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
  },
  sharedOrigin: {
    position: 'absolute',
    left: 0,
    top: 0,
  },
  coverFallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  sharedTitle: {
    ...typeScale.title2,
    textAlign: 'center',
  },
  sharedArtist: {
    ...typeScale.subhead,
    textAlign: 'center',
  },
  sharedMiniCapsuleTitle: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  sharedMiniCapsuleArtist: {
    ...typeScale.footnote,
    fontWeight: '400',
  },
  sharedMiniCardTitle: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  sharedMiniCardSubRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  sharedMiniCardArtist: {
    ...typeScale.caption1,
    flex: 1,
  },
  sharedPlayBox: {
    width: 72,
    height: 72,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sharedPlayCircle: {
    borderRadius: 36,
  },
  sharedPlayIconWrap: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
