import React from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { Tabs } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { BlurView } from 'expo-blur';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  DesktopPlayerBar,
  DesktopSidebar,
  MiniPlayer,
} from '../../src/components';
import { useResponsive, useTheme } from '../../src/theme';
import { computeTabBarMetrics } from '../../src/theme/tokens';

export default function TabsLayout(): React.ReactElement {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const { isDesktop, sidebarWidth } = useResponsive();
  const { tabBarHeight, tabBarPaddingBottom, miniPlayerBottom } =
    computeTabBarMetrics(insets.bottom);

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
        tabBarBackground: isDesktop
          ? undefined
          : () =>
              Platform.OS === 'ios' ? (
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
              ) : (
                <View
                  style={[
                    StyleSheet.absoluteFill,
                    {
                      backgroundColor: isDark
                        ? 'rgba(28,28,30,0.88)'
                        : 'rgba(255,255,255,0.86)',
                    },
                  ]}
                />
              ),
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
      <View
        pointerEvents="box-none"
        style={[styles.miniWrap, { bottom: miniPlayerBottom }]}
      >
        <MiniPlayer />
      </View>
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
