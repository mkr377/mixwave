import React, { useEffect } from 'react';
import { Alert, Platform } from 'react-native';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider, useTheme } from '../src/theme';
import { setPlaybackFailureHandler } from '../src/services/playbackService';
import { startAutoSyncLifecycle } from '../src/services/syncService';
import { startAndroidMediaSessionLifecycle } from '../src/services/androidMediaSessionService';
import { startIOSLiveActivityLifecycle } from '../src/services/iosLiveActivityService';
import { startDesktopTaskbarLifecycle } from '../src/services/desktopTaskbarService';
import { initWebRuntime } from '../src/platform/webRuntime';

function AppShell({ children }: { children: React.ReactNode }): React.ReactElement {
  return <>{children}</>;
}

function RootNavigator(): React.ReactElement {
  const { colors } = useTheme();
  useEffect(() => {
    setPlaybackFailureHandler((track) => {
      Alert.alert(
        '暂无法播放',
        `未找到「${track.meta.title}」的可用音源，已保持当前播放状态。`,
      );
    });
    const stopSync = startAutoSyncLifecycle();
    const stopAndroidMedia = startAndroidMediaSessionLifecycle();
    const stopIOSLiveActivity = startIOSLiveActivityLifecycle();
    const stopDesktopTaskbar = startDesktopTaskbarLifecycle();
    return () => {
      stopSync();
      stopAndroidMedia();
      stopIOSLiveActivity();
      stopDesktopTaskbar();
      setPlaybackFailureHandler(null);
    };
  }, []);
  return (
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
          headerShown: false,
        }}
      />
      <Stack.Screen
        name="player"
        options={{
          presentation: 'fullScreenModal',
          animation: 'slide_from_bottom',
          headerShown: false,
        }}
      />
    </Stack>
  );
}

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
