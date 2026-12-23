import React, { useCallback } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { Tabs } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { BlurView } from 'expo-blur';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DesktopPlayerBar, DesktopSidebar } from '../../src/components';
import { useResponsive, useTheme } from '../../src/theme';
import { computeTabBarMetrics } from '../../src/theme/tokens';

const AndroidTabBarBackground = React.memo(function AndroidTabBarBackground({
  isDark,
}: {
  isDark: boolean;
}): React.ReactElement {
  return (
    <View
      style={[
        StyleSheet.absoluteFill,
        {
          overflow: 'hidden',
          backgroundColor: isDark
            ? 'rgba(28, 28, 30, 0.18)'
            : 'rgba(255, 255, 255, 0.14)',
        },
      ]}
    >
      <BlurView
        intensity={45}
        blurReductionFactor={2.5}
        tint={isDark ? 'dark' : 'light'}
        experimentalBlurMethod="dimezisBlurView"
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
      />
    </View>
  );
});

export default function TabsLayout(): React.ReactElement {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const { isDesktop, sidebarWidth } = useResponsive();
  const { tabBarHeight, tabBarPaddingBottom } =
    computeTabBarMetrics(insets.bottom);

  const renderTabBarBackground = useCallback(() => {
    if (Platform.OS === 'ios') {
      return (
        <BlurView
          intensity={38}
          tint={isDark ? 'dark' : 'light'}
          style={[
            StyleSheet.absoluteFill,
            {
              backgroundColor: isDark
                ? 'rgba(28,28,30,0.28)'
                : 'rgba(255,255,255,0.24)',
            },
          ]}
        />
      );
    }
    if (Platform.OS === 'android') {
      return <AndroidTabBarBackground isDark={isDark} />;
    }
    return (
      <View
        style={[
          StyleSheet.absoluteFill,
          {
            backgroundColor: isDark
              ? 'rgba(28,28,30,0.95)'
              : 'rgba(255,255,255,0.95)',
          },
        ]}
      />
    );
  }, [isDark]);

  const tabsNode = (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.accentText,
        tabBarInactiveTintColor: colors.label2,
        tabBarLabelStyle: { fontSize: 11, fontWeight: '500' },
        tabBarStyle: isDesktop
          ? { display: 'none' }
          : {
              position: 'absolute',
              backgroundColor: 'transparent',
              borderTopColor: colors.separator,
              height: tabBarHeight,
              paddingTop: 6,
              paddingBottom: tabBarPaddingBottom,
              elevation: 0,
            },
        tabBarBackground: isDesktop ? undefined : renderTabBarBackground,
      }}
    >
      <Tabs.Screen
        name="discover"
        options={{
          title: '发现',
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="compass-outline" size={size} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="library"
        options={{
          title: '音乐库',
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="library-outline" size={size} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: '设置',
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="settings-outline" size={size} color={color} />
          ),
        }}
      />
    </Tabs>
  );

  if (isDesktop) {
    return (
      <View style={[styles.root, { backgroundColor: colors.bgGrouped }]}>
        <View style={styles.desktopMainRow}>
          <DesktopSidebar width={sidebarWidth} />
          <View style={styles.desktopContent}>{tabsNode}</View>
        </View>
        <DesktopPlayerBar />
      </View>
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: colors.bgGrouped }]}>
      {tabsNode}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  desktopMainRow: {
    flex: 1,
    flexDirection: 'row',
    minHeight: 0,
  },
  desktopContent: {
    flex: 1,
    minWidth: 0,
  },
  miniWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
  },
});
