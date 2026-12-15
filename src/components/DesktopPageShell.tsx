import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useTheme, useResponsive } from '../theme';
import { DesktopSidebar, type SidebarActiveKey } from './DesktopSidebar';
import { DesktopPlayerBar } from './DesktopPlayerBar';

export interface DesktopPageShellProps {
  activeKey?: SidebarActiveKey;
  children: React.ReactNode;
}

/**
 * Wraps standalone stack routes (e.g. /search, /collection) with the desktop
 * sidebar and persistent bottom player bar on wide viewports. On mobile/narrow
 * screens this renders children directly with zero overhead.
 */
export function DesktopPageShell({
  activeKey,
  children,
}: DesktopPageShellProps): React.ReactElement {
  const { colors } = useTheme();
  const { isDesktop, sidebarWidth } = useResponsive();

  if (!isDesktop) {
    return <>{children}</>;
  }

  return (
    <View style={[styles.root, { backgroundColor: colors.bgGrouped }]}>
      <View style={styles.mainRow}>
        <DesktopSidebar width={sidebarWidth} activeKeyOverride={activeKey} />
        <View style={styles.content}>{children}</View>
      </View>
      <DesktopPlayerBar />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  mainRow: {
    flex: 1,
    flexDirection: 'row',
    minHeight: 0,
  },
  content: {
    flex: 1,
    minWidth: 0,
  },
});
