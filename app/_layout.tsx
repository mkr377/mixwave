import '../src/platform/androidBackgroundFetch';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, NativeModules, Platform, StyleSheet, Text, View } from 'react-native';
import { Stack, usePathname } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { MiniPlayer } from '../src/components';
import { AuraPlayerHost } from '../src/components/AuraPlayerHost';
import { ThemeProvider, useResponsive, useTheme } from '../src/theme';
import { computeTabBarMetrics } from '../src/theme/tokens';
import { useSettingsStore } from '../src/store/settingsStore';
import { setPlaybackFailureHandler } from '../src/services/playbackService';
import { hydrateDownloads } from '../src/services/downloadService';
import { hydrateCoverColorCache } from '../src/utils/coverColorExtractor';
import { startAutoSyncLifecycle } from '../src/services/syncService';
import { startAndroidMediaSessionLifecycle } from '../src/services/androidMediaSessionService';
import { startIOSLiveActivityLifecycle } from '../src/services/iosLiveActivityService';
import { startDesktopTaskbarLifecycle } from '../src/services/desktopTaskbarService';
import { initWebRuntime } from '../src/platform/webRuntime';

function AppShell({ children }: { children: React.ReactNode }): React.ReactElement {
  return <>{children}</>;
}

const ANDROID_MINI_PLAYER_NATIVE_ID = 'mixwave-global-mini-player';

const AndroidMiniPlayerShell = React.memo(function AndroidMiniPlayerShell({
  bottom,
  hidden,
}: {
  bottom: number;
  hidden: boolean;
}): React.ReactElement {
  const staticStyle = useMemo(
    () => [styles.globalMiniWrap, { bottom }],
    [bottom],
  );

  return (
    <View
      nativeID={ANDROID_MINI_PLAYER_NATIVE_ID}
      collapsable={false}
      pointerEvents={hidden ? 'none' : 'box-none'}
      style={staticStyle}
    >
      <MiniPlayer blurActive={!hidden} hidden={hidden} />
    </View>
  );
});

const MiniPlayerAnimatedShell = React.memo(function MiniPlayerAnimatedShell({
  bottom,
  hidden,
  translateY,
  opacity,
}: {
  bottom: number;
  hidden: boolean;
  translateY: Animated.Value;
  opacity: Animated.Value;
}): React.ReactElement {
  const animatedStyle = useMemo(
    () => [
      styles.globalMiniWrap,
      {
        bottom,
        opacity,
        transform: [{ translateY }],
      },
    ],
    [bottom, opacity, translateY],
  );

  return (
    <Animated.View
      pointerEvents={hidden ? 'none' : 'box-none'}
      style={animatedStyle}
    >
      <MiniPlayer blurActive={!hidden} hidden={hidden} />
    </Animated.View>
  );
});

function GlobalMobileMiniPlayer(): React.ReactElement | null {
  const pathname = usePathname();
  const { isDesktop } = useResponsive();
  const insets = useSafeAreaInsets();
  const safeBottom = Math.round(insets.bottom);
  const { miniPlayerBottom } = computeTabBarMetrics(safeBottom);

  const isAndroid = Platform.OS === 'android';
  const isPlayerRoute = pathname === '/player' || pathname.startsWith('/player/');
  const isTabRoute =
    pathname === '/' ||
    pathname === '/discover' ||
    pathname === '/library' ||
    pathname === '/settings';
  const detailBottom = Math.max(12, safeBottom + 8);
  const detailOffsetDown = Math.max(0, miniPlayerBottom - detailBottom);
  // Keep CSS bottom anchored at miniPlayerBottom on mobile (Android & iOS) so Tab routes
  // (including Settings when toggling Card <-> Capsule or Aura <-> Classic) sit at
  // translationY = 0 on frame 0 and can never flash down onto the bottom tab bar.
  const androidTargetOffsetY = isTabRoute ? 0 : detailOffsetDown;
  const deltaY = isTabRoute ? 0 : detailOffsetDown;

  const translateY = useRef(new Animated.Value(deltaY)).current;
  const opacity = useRef(new Animated.Value(1)).current;
  const prevIsPlayerRef = useRef(isPlayerRoute);
  const lastTargetDeltaYRef = useRef(deltaY);
  const androidInitializedRef = useRef(false);
  const activeAnimRef = useRef<Animated.CompositeAnimation | null>(null);

  useLayoutEffect(() => {
    const wasPlayer = prevIsPlayerRef.current;
    prevIsPlayerRef.current = isPlayerRoute;

    if (isAndroid) {
      const immediate = !androidInitializedRef.current;
      androidInitializedRef.current = true;
      NativeModules.MixWaveMediaControl?.syncMiniPlayerPosition?.(
        androidTargetOffsetY,
        isPlayerRoute,
        wasPlayer && !isPlayerRoute,
        immediate,
      );
      return;
    }

    if (isPlayerRoute) {
      // Pre-stage off-screen while hidden so returning from /player animates
      // smoothly upward on frame 0 without flashing at the final position.
      activeAnimRef.current?.stop();
      activeAnimRef.current = null;
      translateY.stopAnimation();
      opacity.stopAnimation();
      translateY.setValue(deltaY + 96);
      opacity.setValue(0);
      lastTargetDeltaYRef.current = deltaY;
      return;
    }

    if (wasPlayer) {
      activeAnimRef.current?.stop();
      translateY.stopAnimation();
      opacity.stopAnimation();
      translateY.setValue(deltaY + 92);
      opacity.setValue(0);
      lastTargetDeltaYRef.current = deltaY;
      const anim = Animated.parallel([
        Animated.timing(translateY, {
          toValue: deltaY,
          duration: 280,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 1,
          duration: 220,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
      ]);
      activeAnimRef.current = anim;
      anim.start(() => {
        if (activeAnimRef.current === anim) {
          activeAnimRef.current = null;
        }
      });
      return;
    }

    if (deltaY === lastTargetDeltaYRef.current) {
      return;
    }

    lastTargetDeltaYRef.current = deltaY;
    activeAnimRef.current?.stop();
    opacity.setValue(1);
    const anim = Animated.timing(translateY, {
      toValue: deltaY,
      duration: 210,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    activeAnimRef.current = anim;
    anim.start(() => {
      if (activeAnimRef.current === anim) {
        activeAnimRef.current = null;
      }
    });
  }, [androidTargetOffsetY, deltaY, isAndroid, isPlayerRoute, opacity, translateY]);

  if (isDesktop) {
    return null;
  }

  if (isAndroid) {
    return (
      <AndroidMiniPlayerShell
        bottom={miniPlayerBottom}
        hidden={isPlayerRoute}
      />
    );
  }

  return (
    <MiniPlayerAnimatedShell
      bottom={isPlayerRoute ? -360 : miniPlayerBottom}
      hidden={isPlayerRoute}
      translateY={translateY}
      opacity={opacity}
    />
  );
}

function RootNavigator(): React.ReactElement {
  const { colors, isDark } = useTheme();
  const { isDesktop } = useResponsive();
  const insets = useSafeAreaInsets();
  const playerDismissAnimation = useSettingsStore((s) => s.playerDismissAnimation);
  const [playbackToast, setPlaybackToast] = useState<{ id: number; text: string } | null>(null);
  const toastOpacity = useRef(new Animated.Value(0)).current;
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastIdRef = useRef(0);
  const isMobileNative = Platform.OS === 'android' || Platform.OS === 'ios';
  const isIOS = Platform.OS === 'ios';
  const useAuraPlayerDismiss =
    isMobileNative && !isDesktop && playerDismissAnimation === 'aura';

  // On iOS, overlap AuraPlayerHost and GlobalMobileMiniPlayer for 3 frames (~50ms) across
  // mode toggles so the outgoing live UIVisualEffectView covers the 1-frame mount/prime window
  // of the incoming frosted glass surface with zero transparent flash.
  const [iosHandoffKeepAura, setIosHandoffKeepAura] = useState(false);
  const [iosHandoffKeepClassic, setIosHandoffKeepClassic] = useState(false);
  const prevUseAuraRef = useRef(useAuraPlayerDismiss);

  const modeJustSwitchedToAura =
    isIOS && !isDesktop && !prevUseAuraRef.current && useAuraPlayerDismiss;
  const modeJustSwitchedToClassic =
    isIOS && !isDesktop && prevUseAuraRef.current && !useAuraPlayerDismiss;

  const renderAura =
    useAuraPlayerDismiss || iosHandoffKeepAura || modeJustSwitchedToClassic;
  const renderClassic =
    !useAuraPlayerDismiss || iosHandoffKeepClassic || modeJustSwitchedToAura;
  // While the outgoing host stays at opacity 1, stage the incoming host at opacity 0.01
  // (invisible on 8-bit displays yet still triggers UIKit layout + UIVisualEffectView draw),
  // then atomically reveal the incoming host and unmount the outgoing one in a single commit.
  const iosAuraStaging =
    isIOS && !isDesktop && useAuraPlayerDismiss && renderClassic;
  const iosClassicStaging =
    isIOS && !isDesktop && !useAuraPlayerDismiss && renderAura;

  useLayoutEffect(() => {
    if (!isIOS || isDesktop) {
      prevUseAuraRef.current = useAuraPlayerDismiss;
      return;
    }
    const prev = prevUseAuraRef.current;
    prevUseAuraRef.current = useAuraPlayerDismiss;
    if (prev === useAuraPlayerDismiss) return;

    if (useAuraPlayerDismiss) {
      setIosHandoffKeepAura(false);
      setIosHandoffKeepClassic(true);
    } else {
      setIosHandoffKeepClassic(false);
      setIosHandoffKeepAura(true);
    }

    let raf1 = 0;
    let raf2 = 0;
    let raf3 = 0;
    let raf4 = 0;
    raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        raf3 = requestAnimationFrame(() => {
          raf4 = requestAnimationFrame(() => {
            setIosHandoffKeepAura(false);
            setIosHandoffKeepClassic(false);
          });
        });
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      cancelAnimationFrame(raf3);
      cancelAnimationFrame(raf4);
    };
  }, [isDesktop, isIOS, useAuraPlayerDismiss]);
  useEffect(() => {
    setPlaybackFailureHandler((track, _message, context) => {
      const title = track.meta.title || '当前歌曲';
      const text = context?.willSkipNext
        ? `「${title}」暂无可用音源，已自动切换下一曲`
        : `未找到「${title}」的可用音源`;
      toastIdRef.current += 1;
      setPlaybackToast({ id: toastIdRef.current, text });
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
      toastOpacity.stopAnimation();
      Animated.timing(toastOpacity, {
        toValue: 1,
        duration: 160,
        easing: Easing.out(Easing.quad),
        useNativeDriver: Platform.OS !== 'web',
      }).start();
      toastTimerRef.current = setTimeout(() => {
        Animated.timing(toastOpacity, {
          toValue: 0,
          duration: 220,
          easing: Easing.in(Easing.quad),
          useNativeDriver: Platform.OS !== 'web',
        }).start(({ finished }) => {
          if (finished) {
            setPlaybackToast(null);
          }
        });
      }, 2600);
    });
    void hydrateCoverColorCache();
    void hydrateDownloads();
    const stopSync = startAutoSyncLifecycle();
    const stopAndroidMedia = startAndroidMediaSessionLifecycle();
    const stopIOSLiveActivity = startIOSLiveActivityLifecycle();
    const stopDesktopTaskbar = startDesktopTaskbarLifecycle();
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      stopSync();
      stopAndroidMedia();
      stopIOSLiveActivity();
      stopDesktopTaskbar();
      setPlaybackFailureHandler(null);
    };
  }, [toastOpacity]);
  return (
    <View nativeID="mixwave-root-container" collapsable={false} style={styles.root}>
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.bgGrouped },
        }}
      >
        <Stack.Screen name="(tabs)" />
        <Stack.Screen
          name="search"
          options={{
            animation: 'fade_from_bottom',
            headerShown: false,
          }}
        />
        <Stack.Screen
          name="collection"
          options={{
            presentation: 'card',
            animation: 'ios_from_right',
            headerShown: false,
          }}
        />
        <Stack.Screen
          name="library-detail"
          options={{
            animation: 'ios_from_right',
            headerShown: false,
          }}
        />
        <Stack.Screen
          name="player"
          options={{
            presentation: isMobileNative && !isDesktop ? 'transparentModal' : 'fullScreenModal',
            animation: 'slide_from_bottom',
            gestureEnabled: !(isMobileNative && !isDesktop),
            contentStyle: {
              backgroundColor:
                isMobileNative && !isDesktop ? 'transparent' : colors.bgGrouped,
            },
            headerShown: false,
          }}
        />
      </Stack>
      {isIOS && !isDesktop ? (
        <>
          {renderClassic ? (
            <View
              key="classic-mini"
              pointerEvents={iosClassicStaging ? 'none' : 'box-none'}
              style={[
                styles.iosMiniSlot,
                styles.iosClassicSlotZ,
                iosClassicStaging ? styles.iosStagingOpacity : null,
              ]}
            >
              <GlobalMobileMiniPlayer />
            </View>
          ) : null}
          {renderAura ? (
            <View
              key="aura-host"
              pointerEvents={iosAuraStaging ? 'none' : 'box-none'}
              style={[
                styles.iosMiniSlot,
                styles.iosAuraSlotZ,
                iosAuraStaging ? styles.iosStagingOpacity : null,
              ]}
            >
              <AuraPlayerHost />
            </View>
          ) : null}
        </>
      ) : useAuraPlayerDismiss ? (
        <AuraPlayerHost />
      ) : (
        <GlobalMobileMiniPlayer />
      )}
      {playbackToast ? (
        <Animated.View
          key={playbackToast.id}
          pointerEvents="none"
          style={[
            styles.playbackToastWrap,
            {
              top: Math.max(16, insets.top + 12),
              opacity: toastOpacity,
            },
          ]}
        >
          <View
            style={[
              styles.playbackToastPill,
              {
                backgroundColor: isDark
                  ? 'rgba(36, 36, 40, 0.94)'
                  : 'rgba(24, 24, 28, 0.90)',
                borderColor: isDark
                  ? 'rgba(255, 255, 255, 0.14)'
                  : 'rgba(255, 255, 255, 0.10)',
              },
            ]}
          >
            <Text numberOfLines={2} style={styles.playbackToastText}>
              {playbackToast.text}
            </Text>
          </View>
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  globalMiniWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 50,
    elevation: 24,
  },
  iosMiniSlot: {
    ...StyleSheet.absoluteFillObject,
  },
  iosClassicSlotZ: {
    zIndex: 50,
  },
  iosAuraSlotZ: {
    zIndex: 60,
  },
  iosStagingOpacity: {
    opacity: 0.01,
  },
  playbackToastWrap: {
    position: 'absolute',
    left: 20,
    right: 20,
    alignItems: 'center',
    zIndex: 120,
    elevation: 40,
  },
  playbackToastPill: {
    maxWidth: 420,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  playbackToastText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
    lineHeight: 18,
  },
});

export default function RootLayout(): React.ReactElement {
  if (Platform.OS === 'web') {
    initWebRuntime();
  }
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <StatusBar style="auto" />
        <AppShell>
          <RootNavigator />
        </AppShell>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
