import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import appJson from '../../app.json';
import { AppSwitch } from '../../src/components';
import { useResponsive, useTheme } from '../../src/theme';
import { radii, spacing, typeScale, touchTarget } from '../../src/theme/tokens';
import {
  useSettingsStore,
  type MiniPlayerStyle,
  type PlayerDismissAnimation,
  type ThemeMode,
} from '../../src/store/settingsStore';
import { useSyncStore } from '../../src/store/syncStore';
import { useSourceStore } from '../../src/store/sourceStore';
import { useDownloadStore } from '../../src/store/downloadStore';
import { DEFAULT_REMOTE_PATH } from '../../src/core/sync/SyncManager';
import {
  isWebDavLoggedIn,
  runWebDavSync,
  testWebDavConnection,
} from '../../src/services/syncService';
import {
  getDownloadManager,
  syncDownloadQualityPreference,
} from '../../src/services/downloadService';
import { providerLabel } from '../../src/components/SourceBadge';
import { formatBytes } from '../../src/utils/format';
import type { QualityLevel } from '../../src/core/models';

function SectionCard({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}): React.ReactElement {
  const { colors } = useTheme();
  return (
    <View style={styles.section}>
      <Text allowFontScaling style={[styles.sectionTitle, { color: colors.label2 }]}>
        {title}
      </Text>
      <View
        style={[
          styles.card,
          {
            backgroundColor: colors.bgCell,
            borderColor: colors.separator,
          },
        ]}
      >
        {children}
      </View>
    </View>
  );
}

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string }> = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
];

const MINI_PLAYER_STYLE_OPTIONS: Array<{ value: MiniPlayerStyle; label: string }> = [
  { value: 'card', label: '经典卡片' },
  { value: 'capsule', label: '黑胶胶囊' },
];

const PLAYER_DISMISS_ANIMATION_OPTIONS: Array<{
  value: PlayerDismissAnimation;
  label: string;
}> = [
  { value: 'aura', label: '灵动缩放' },
  { value: 'classic', label: '经典下拉' },
];

const QUALITY_OPTIONS: Array<{ value: QualityLevel; label: string }> = [
  { value: '128k', label: '标准 128k' },
  { value: '320k', label: '高品质 320k' },
  { value: 'flac', label: '无损 FLAC' },
];

const PROVIDER_URL_PLACEHOLDER: Record<string, string> = {
  kuwo: 'https://search.kuwo.cn',
  meting: 'https://music-api.gdstudio.xyz/api.php',
  meting_mirror: 'https://api.injahow.cn/meting/',
  fivesing: 'http://search.5sing.kugou.com',
  audius: 'https://discoveryprovider.audius.co/v1',
  gomusic: 'https://music-api.example.com',
  custom: 'https://your-music-api.example.com',
};

export default function SettingsScreen(): React.ReactElement {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const { isDesktop, contentWidth, contentPadding } = useResponsive();
  const useTwoColumns = isDesktop && contentWidth >= 860;
  const themeMode = useSettingsStore((s) => s.themeMode);
  const setThemeMode = useSettingsStore((s) => s.setThemeMode);
  const miniPlayerStyle = useSettingsStore((s) => s.miniPlayerStyle);
  const setMiniPlayerStyle = useSettingsStore((s) => s.setMiniPlayerStyle);
  const playerDismissAnimation = useSettingsStore((s) => s.playerDismissAnimation);
  const setPlayerDismissAnimation = useSettingsStore((s) => s.setPlayerDismissAnimation);
  const qualityPreference = useSettingsStore((s) => s.qualityPreference);
  const setQualityPreference = useSettingsStore((s) => s.setQualityPreference);
  const autoFallback = useSettingsStore((s) => s.autoFallback);
  const setAutoFallback = useSettingsStore((s) => s.setAutoFallback);
  const webdav = useSettingsStore((s) => s.webdav);
  const updateWebDav = useSettingsStore((s) => s.updateWebDav);
  const disconnectWebDav = useSettingsStore((s) => s.disconnectWebDav);
  const providers = useSettingsStore((s) => s.providers);
  const updateProvider = useSettingsStore((s) => s.updateProvider);
  const moveProvider = useSettingsStore((s) => s.moveProvider);
  const deviceId = useSettingsStore((s) => s.deviceId);

  const syncStatus = useSyncStore((s) => s.status);
  const lastError = useSyncStore((s) => s.lastError);
  const health = useSourceStore((s) => s.health);
  const downloadRecords = useDownloadStore((s) => s.records);

  const [testStatus, setTestStatus] = useState<'idle' | 'testing' | 'ok' | 'fail'>('idle');
  const [editingWebDav, setEditingWebDav] = useState(false);
  const [storageBytes, setStorageBytes] = useState(0);

  useEffect(() => {
    getDownloadManager();
  }, []);

  useEffect(() => {
    let cancelled = false;
    void getDownloadManager()
      .getStorageUsage()
      .then((bytes) => {
        if (!cancelled) setStorageBytes(bytes);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [downloadRecords]);

  const sortedProviders = useMemo(
    () => [...providers].sort((a, b) => b.priority - a.priority),
    [providers],
  );

  const completedCount = downloadRecords.filter((r) => r.status === 'completed').length;
  const activeCount = downloadRecords.filter(
    (r) => r.status === 'downloading' || r.status === 'queued',
  ).length;

  const webdavLoggedIn = isWebDavLoggedIn(webdav);

  const handleTestConnection = async () => {
    if (!webdav.server.trim()) {
      setTestStatus('fail');
      return;
    }
    setTestStatus('testing');
    try {
      const ok = await testWebDavConnection();
      setTestStatus(ok ? 'ok' : 'fail');
    } catch {
      setTestStatus('fail');
    }
  };

  const handleSyncNow = async () => {
    const result = await runWebDavSync({ reason: 'manual' });
    if (result) {
      setEditingWebDav(false);
    }
  };

  const handleDisconnectWebDav = () => {
    Alert.alert('退出 WebDAV 同步', '确定断开当前 WebDAV 账号并清除本地保存的登录信息吗？', [
      { text: '取消', style: 'cancel' },
      {
        text: '退出',
        style: 'destructive',
        onPress: () => {
          disconnectWebDav();
          useSyncStore.getState().reset();
          setTestStatus('idle');
          setEditingWebDav(false);
        },
      },
    ]);
  };

  const syncedTintBg = isDark ? 'rgba(224, 36, 60, 0.18)' : 'rgba(215, 0, 34, 0.09)';

  const syncBadge = {
    label: '已开启',
    color: colors.accentText,
    pillBg: syncedTintBg,
    icon: 'cloud-done-outline' as const,
  };

  const syncStatusText =
    syncStatus === 'error' && lastError
      ? `上次同步异常：${lastError}`
      : '打开/关闭 App 自动同步，期间低频不定时同步防风控';

  const testStatusText =
    testStatus === 'testing'
      ? '正在测试连接…'
      : testStatus === 'ok'
        ? '连接成功'
        : testStatus === 'fail'
          ? '连接失败，请检查地址与账号密码'
          : '';

  const appearanceCard = (
    <SectionCard title="外观">
      <View style={styles.segmentRow}>
        {THEME_OPTIONS.map((option) => {
          const active = themeMode === option.value;
          return (
            <Pressable
              key={option.value}
              accessibilityRole="button"
              accessibilityLabel={option.label}
              onPress={() => setThemeMode(option.value)}
              style={[
                styles.segment,
                {
                  backgroundColor: active ? colors.accentFill : colors.fillSecondary,
                },
              ]}
            >
              <Text
                allowFontScaling
                style={[
                  styles.segmentText,
                  { color: active ? colors.onAccent : colors.label },
                ]}
              >
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {!isDesktop ? (
        <View style={[styles.subSettingBlock, { borderTopColor: colors.separator }]}>
          <Text allowFontScaling style={[styles.subSettingLabel, { color: colors.label }]}>
            悬浮播放条样式
          </Text>
          <View style={styles.segmentRow}>
            {MINI_PLAYER_STYLE_OPTIONS.map((option) => {
              const active = miniPlayerStyle === option.value;
              return (
                <Pressable
                  key={option.value}
                  accessibilityRole="button"
                  accessibilityLabel={`悬浮播放条样式：${option.label}`}
                  onPress={() => setMiniPlayerStyle(option.value)}
                  style={[
                    styles.segment,
                    {
                      backgroundColor: active ? colors.accentFill : colors.fillSecondary,
                    },
                  ]}
                >
                  <Text
                    allowFontScaling
                    style={[
                      styles.segmentText,
                      { color: active ? colors.onAccent : colors.label },
                    ]}
                  >
                    {option.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}
      {!isDesktop ? (
        <View style={[styles.subSettingBlock, { borderTopColor: colors.separator }]}>
          <Text allowFontScaling style={[styles.subSettingLabel, { color: colors.label }]}>
            歌词页下拉动效
          </Text>
          <View style={styles.segmentRow}>
            {PLAYER_DISMISS_ANIMATION_OPTIONS.map((option) => {
              const active = playerDismissAnimation === option.value;
              return (
                <Pressable
                  key={option.value}
                  accessibilityRole="button"
                  accessibilityLabel={`歌词页下拉动效：${option.label}`}
                  onPress={() => setPlayerDismissAnimation(option.value)}
                  style={[
                    styles.segment,
                    {
                      backgroundColor: active ? colors.accentFill : colors.fillSecondary,
                    },
                  ]}
                >
                  <Text
                    allowFontScaling
                    style={[
                      styles.segmentText,
                      { color: active ? colors.onAccent : colors.label },
                    ]}
                  >
                    {option.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}
    </SectionCard>
  );

  const webdavCard = (
    <SectionCard title="云同步">
      {webdavLoggedIn && !editingWebDav ? (
        <View style={styles.webdavCompactWrap}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="立即执行 WebDAV 同步"
            onPress={() => void handleSyncNow()}
            disabled={syncStatus === 'syncing'}
            style={styles.webdavSummaryRow}
          >
            <View
              style={[
                styles.webdavIconBadge,
                { backgroundColor: syncBadge.pillBg },
              ]}
            >
              <Ionicons name={syncBadge.icon} size={22} color={syncBadge.color} />
            </View>
            <View style={styles.webdavSummaryText}>
              <View style={styles.webdavTitleRow}>
                <Text allowFontScaling style={[styles.webdavTitle, { color: colors.label }]}>
                  WebDAV 同步
                </Text>
                <View
                  style={[
                    styles.webdavStatusPill,
                    { backgroundColor: syncBadge.pillBg },
                  ]}
                >
                  <View
                    style={[
                      styles.webdavStatusDot,
                      { backgroundColor: syncBadge.color },
                    ]}
                  />
                  <Text
                    allowFontScaling
                    style={[styles.webdavStatusPillText, { color: syncBadge.color }]}
                  >
                    {syncBadge.label}
                  </Text>
                </View>
              </View>
              <Text
                allowFontScaling
                numberOfLines={2}
                style={[
                  styles.webdavSubText,
                  { color: syncStatus === 'error' ? colors.danger : colors.label2 },
                ]}
              >
                {syncStatusText}
              </Text>
            </View>
          </Pressable>
          <View style={[styles.webdavCompactActions, { borderTopColor: colors.separator }]}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="立即同步"
              onPress={() => void handleSyncNow()}
              disabled={syncStatus === 'syncing'}
              style={[styles.webdavMiniBtn, { backgroundColor: colors.fillSecondary }]}
            >
              <Ionicons name="refresh-outline" size={15} color={colors.label} />
              <Text allowFontScaling style={[styles.webdavMiniBtnText, { color: colors.label }]}>
                {syncStatus === 'syncing' ? '同步中…' : '立即同步'}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="修改 WebDAV 配置"
              onPress={() => {
                setTestStatus('idle');
                setEditingWebDav(true);
              }}
              style={[styles.webdavMiniBtn, { backgroundColor: colors.fillSecondary }]}
            >
              <Ionicons name="settings-outline" size={15} color={colors.label} />
              <Text allowFontScaling style={[styles.webdavMiniBtnText, { color: colors.label }]}>
                修改配置
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="退出 WebDAV 登录"
              onPress={handleDisconnectWebDav}
              style={[styles.webdavMiniBtn, { backgroundColor: colors.fillSecondary }]}
            >
              <Ionicons name="log-out-outline" size={15} color={colors.danger} />
              <Text allowFontScaling style={[styles.webdavMiniBtnText, { color: colors.danger }]}>
                退出
              </Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <View style={styles.form}>
          <Text allowFontScaling style={[styles.fieldLabel, { color: colors.label2 }]}>
            服务器地址
          </Text>
          <TextInput
            accessibilityLabel="WebDAV 服务器地址"
            value={webdav.server}
            onChangeText={(server) => updateWebDav({ server })}
            placeholder="https://dav.jianguoyun.com/dav/"
            placeholderTextColor={colors.label2}
            autoCapitalize="none"
            autoCorrect={false}
            style={[styles.input, { color: colors.label, backgroundColor: colors.fillSecondary }]}
            allowFontScaling
          />
          <Text allowFontScaling style={[styles.fieldLabel, { color: colors.label2 }]}>
            远端路径
          </Text>
          <TextInput
            accessibilityLabel="远端路径"
            value={webdav.remotePath}
            onChangeText={(remotePath) => updateWebDav({ remotePath })}
            placeholder={DEFAULT_REMOTE_PATH}
            placeholderTextColor={colors.label2}
            autoCapitalize="none"
            autoCorrect={false}
            style={[styles.input, { color: colors.label, backgroundColor: colors.fillSecondary }]}
            allowFontScaling
          />
          <Text allowFontScaling style={[styles.fieldLabel, { color: colors.label2 }]}>
            账号
          </Text>
          <TextInput
            accessibilityLabel="WebDAV 账号"
            value={webdav.username}
            onChangeText={(username) => updateWebDav({ username })}
            placeholder="用户名 / 邮箱"
            placeholderTextColor={colors.label2}
            autoCapitalize="none"
            autoCorrect={false}
            style={[styles.input, { color: colors.label, backgroundColor: colors.fillSecondary }]}
            allowFontScaling
          />
          <Text allowFontScaling style={[styles.fieldLabel, { color: colors.label2 }]}>
            密码 / 应用密码
          </Text>
          <TextInput
            accessibilityLabel="WebDAV 密码"
            value={webdav.password}
            onChangeText={(password) => updateWebDav({ password })}
            placeholder="应用密码"
            placeholderTextColor={colors.label2}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            style={[styles.input, { color: colors.label, backgroundColor: colors.fillSecondary }]}
            allowFontScaling
          />
          <Text allowFontScaling style={[styles.helperText, { color: colors.label2 }]}>
            登录成功后将自动隐藏账号信息；打开/关闭 App 自动同步，期间低频不定时同步防风控。
          </Text>
          <View style={styles.buttonRow}>
            {webdavLoggedIn ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="取消修改"
                onPress={() => setEditingWebDav(false)}
                style={[styles.secondaryButton, { backgroundColor: colors.fillSecondary }]}
              >
                <Text allowFontScaling style={[styles.buttonText, { color: colors.label }]}>
                  取消
                </Text>
              </Pressable>
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="测试 WebDAV 连接"
                onPress={() => void handleTestConnection()}
                disabled={testStatus === 'testing'}
                style={[styles.secondaryButton, { backgroundColor: colors.fillSecondary }]}
              >
                <Text allowFontScaling style={[styles.buttonText, { color: colors.label }]}>
                  测试连接
                </Text>
              </Pressable>
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="登录并同步"
              onPress={() => void handleSyncNow()}
              disabled={syncStatus === 'syncing'}
              style={[styles.primaryButton, { backgroundColor: colors.accentFill }]}
            >
              <Text allowFontScaling style={[styles.buttonText, { color: colors.onAccent }]}>
                {syncStatus === 'syncing' ? '同步中…' : '登录并同步'}
              </Text>
            </Pressable>
          </View>
          {testStatusText ? (
            <Text
              allowFontScaling
              style={[
                styles.statusText,
                { color: testStatus === 'ok' ? colors.accentText : testStatus === 'fail' ? colors.danger : colors.label2 },
              ]}
            >
              {testStatusText}
            </Text>
          ) : null}
          <Text
            allowFontScaling
            style={[
              styles.statusText,
              { color: syncStatus === 'error' ? colors.danger : colors.label2 },
            ]}
          >
            {syncStatusText}
          </Text>
        </View>
      )}
    </SectionCard>
  );

  const providersCard = (
    <SectionCard title="音源管理与优先级">
      {sortedProviders.map((provider, index) => {
        const state = health[provider.id];
        const circuitText =
          state?.circuitState === 'open'
            ? '熔断冷却中'
            : state?.circuitState === 'half-open'
              ? '半开探测'
              : state && state.successCount + state.failureCount > 0
                ? `成功率 ${Math.round((state.successCount / (state.successCount + state.failureCount)) * 100)}%`
                : '待检测';
        return (
          <View
            key={provider.id}
            style={[
              styles.providerBlock,
              index < sortedProviders.length - 1 && {
                borderBottomWidth: StyleSheet.hairlineWidth,
                borderBottomColor: colors.separator,
              },
            ]}
          >
            <View style={styles.providerHeader}>
              <View style={styles.providerTitleBlock}>
                <Text allowFontScaling style={[styles.providerName, { color: colors.label }]}>
                  {providerLabel(provider.id)}
                </Text>
                <Text allowFontScaling style={[styles.providerMeta, { color: colors.label2 }]}>
                  优先级 {provider.priority} · {circuitText}
                </Text>
              </View>
              <View style={styles.providerControls}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="提高优先级"
                  onPress={() => moveProvider(provider.id, 'up')}
                  disabled={index === 0}
                  style={styles.priorityButton}
                >
                  <Ionicons
                    name="chevron-up"
                    size={20}
                    color={index === 0 ? colors.label3 : colors.label2}
                  />
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="降低优先级"
                  onPress={() => moveProvider(provider.id, 'down')}
                  disabled={index === sortedProviders.length - 1}
                  style={styles.priorityButton}
                >
                  <Ionicons
                    name="chevron-down"
                    size={20}
                    color={
                      index === sortedProviders.length - 1
                        ? colors.label3
                        : colors.label2
                    }
                  />
                </Pressable>
                <AppSwitch
                  accessibilityLabel={`启用 ${provider.name}`}
                  value={provider.enabled}
                  onValueChange={(enabled) => updateProvider(provider.id, { enabled })}
                />
              </View>
            </View>
            <TextInput
              accessibilityLabel={`${provider.name} 后端地址`}
              value={provider.baseUrl ?? ''}
              onChangeText={(baseUrl) => updateProvider(provider.id, { baseUrl })}
              placeholder={PROVIDER_URL_PLACEHOLDER[provider.id] ?? '自定义后端 URL'}
              placeholderTextColor={colors.label2}
              autoCapitalize="none"
              autoCorrect={false}
              style={[styles.inputSmall, { color: colors.label, backgroundColor: colors.fillSecondary }]}
              allowFontScaling
            />
            {provider.id === 'custom' ? (
              <Text allowFontScaling style={[styles.helperText, { color: colors.label2 }]}>
                自定义后端优先级最高，需填写地址后启用。
              </Text>
            ) : null}
          </View>
        );
      })}
    </SectionCard>
  );

  const audioStorageCard = (
    <SectionCard title="音质与下载存储">
      <View style={styles.form}>
        <Text allowFontScaling style={[styles.fieldLabel, { color: colors.label2 }]}>
          音质偏好（高音质不可用时自动降级）
        </Text>
        <View style={styles.qualityRow}>
          {QUALITY_OPTIONS.map((option) => {
            const active = qualityPreference === option.value;
            return (
              <Pressable
                key={option.value}
                accessibilityRole="button"
                accessibilityLabel={option.label}
                onPress={() => {
                  setQualityPreference(option.value as '128k' | '320k' | 'flac');
                  syncDownloadQualityPreference();
                }}
                style={[
                  styles.qualityChip,
                  {
                    backgroundColor: active ? colors.accentFill : colors.fillSecondary,
                  },
                ]}
              >
                <Text
                  allowFontScaling
                  style={[
                    styles.qualityText,
                    { color: active ? colors.onAccent : colors.label },
                  ]}
                >
                  {option.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <View style={styles.switchRow}>
          <View style={styles.switchText}>
            <Text allowFontScaling style={[styles.rowTitle, { color: colors.label }]}>
              自动失效换源
            </Text>
            <Text allowFontScaling style={[styles.helperText, { color: colors.label2 }]}>
              链接过期或被拒绝时自动切换备用音源，优先播放本地离线文件
            </Text>
          </View>
          <AppSwitch
            accessibilityLabel="自动失效换源"
            value={autoFallback}
            onValueChange={setAutoFallback}
          />
        </View>
        <View style={[styles.storageSummary, { backgroundColor: colors.fillSecondary }]}>
          <View style={styles.storageItem}>
            <Text allowFontScaling style={[styles.storageValue, { color: colors.label }]}>
              {completedCount}
            </Text>
            <Text allowFontScaling style={[styles.storageLabel, { color: colors.label2 }]}>
              已完成
            </Text>
          </View>
          <View style={styles.storageItem}>
            <Text allowFontScaling style={[styles.storageValue, { color: colors.label }]}>
              {activeCount}
            </Text>
            <Text allowFontScaling style={[styles.storageLabel, { color: colors.label2 }]}>
              进行中
            </Text>
          </View>
          <View style={styles.storageItem}>
            <Text allowFontScaling style={[styles.storageValue, { color: colors.label }]}>
              {formatBytes(storageBytes)}
            </Text>
            <Text allowFontScaling style={[styles.storageLabel, { color: colors.label2 }]}>
              占用空间
            </Text>
          </View>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="清理已完成下载"
          onPress={() => void getDownloadManager().clearCompleted()}
          disabled={completedCount === 0}
          style={[
            styles.secondaryButton,
            { backgroundColor: colors.fillSecondary, opacity: completedCount === 0 ? 0.5 : 1 },
          ]}
        >
          <Text allowFontScaling style={[styles.buttonText, { color: colors.label }]}>
            清理已完成下载缓存
          </Text>
        </Pressable>
      </View>
    </SectionCard>
  );

  const innerMaxWidth = Math.min(1160, Math.max(480, contentWidth - contentPadding * 2));

  return (
    <View style={[styles.safe, { backgroundColor: colors.bgGrouped, paddingTop: insets.top }]}>
      <ScrollView
        contentContainerStyle={[
          styles.content,
          isDesktop && {
            paddingHorizontal: contentPadding,
            paddingTop: spacing.xl,
            paddingBottom: spacing.xxxl,
            alignItems: 'center',
          },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={[styles.pageWrap, isDesktop && { width: innerMaxWidth }]}>
          <Text
            allowFontScaling
            accessibilityRole="header"
            style={[styles.largeTitle, isDesktop && styles.largeTitleDesktop, { color: colors.label }]}
          >
            设置
          </Text>

          {useTwoColumns ? (
            <View style={styles.twoColumns}>
              <View style={styles.column}>
                {appearanceCard}
                {webdavCard}
                {audioStorageCard}
              </View>
              <View style={styles.column}>{providersCard}</View>
            </View>
          ) : (
            <>
              {appearanceCard}
              {webdavCard}
              {providersCard}
              {audioStorageCard}
            </>
          )}

          <Text allowFontScaling style={[styles.about, { color: colors.label2 }]}>
            MixWave {appJson.expo.version} ({appJson.expo.ios.buildNumber}) · 多源聚合音乐客户端
            {'\n'}设备 ID：{deviceId}
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  content: {
    paddingHorizontal: spacing.lg,
    paddingBottom: 180,
    gap: spacing.md,
  },
  pageWrap: {
    width: '100%',
    gap: spacing.md,
  },
  twoColumns: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.xl,
  },
  column: {
    flex: 1,
    gap: spacing.lg,
    minWidth: 0,
  },
  largeTitle: {
    ...typeScale.largeTitle,
    paddingTop: spacing.sm,
  },
  largeTitleDesktop: {
    paddingTop: 0,
    marginBottom: spacing.xs,
  },
  section: {
    gap: spacing.sm,
  },
  sectionTitle: {
    ...typeScale.footnote,
    fontWeight: '600',
    marginLeft: spacing.xs,
  },
  card: {
    padding: spacing.lg,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  segmentRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  segment: {
    flex: 1,
    minHeight: touchTarget.minHeight,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentText: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  subSettingBlock: {
    marginTop: spacing.md,
    paddingTop: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: spacing.sm,
  },
  subSettingLabel: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  form: {
    gap: spacing.sm,
  },
  webdavCompactWrap: {
    gap: spacing.md,
  },
  webdavSummaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  webdavIconBadge: {
    width: 44,
    height: 44,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  webdavSummaryText: {
    flex: 1,
    gap: 4,
  },
  webdavTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flexWrap: 'wrap',
  },
  webdavTitle: {
    ...typeScale.body,
    fontWeight: '600',
  },
  webdavStatusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  webdavStatusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  webdavStatusPillText: {
    ...typeScale.caption1,
    fontWeight: '600',
  },
  webdavSubText: {
    ...typeScale.caption1,
  },
  webdavCompactActions: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  webdavMiniBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    minHeight: 36,
    borderRadius: radii.sm,
    paddingHorizontal: spacing.sm,
  },
  webdavMiniBtnText: {
    ...typeScale.footnote,
    fontWeight: '600',
  },
  fieldLabel: {
    ...typeScale.footnote,
    fontWeight: '600',
  },
  input: {
    minHeight: touchTarget.minHeight,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    ...typeScale.body,
  },
  inputSmall: {
    minHeight: 44,
    borderRadius: radii.sm,
    paddingHorizontal: spacing.md,
    ...typeScale.subhead,
  },
  helperText: {
    ...typeScale.caption1,
  },
  buttonRow: {
    flexDirection: 'row',
    gap: spacing.md,
    marginTop: spacing.xs,
  },
  secondaryButton: {
    flex: 1,
    minHeight: touchTarget.minHeight,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
  },
  primaryButton: {
    flex: 1,
    minHeight: touchTarget.minHeight,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
  },
  buttonText: {
    ...typeScale.body,
    fontWeight: '600',
  },
  statusText: {
    ...typeScale.footnote,
  },
  providerBlock: {
    gap: spacing.sm,
    paddingVertical: spacing.md,
  },
  providerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  providerTitleBlock: {
    flex: 1,
    gap: 2,
  },
  providerName: {
    ...typeScale.body,
    fontWeight: '600',
  },
  providerMeta: {
    ...typeScale.caption1,
  },
  providerControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  priorityButton: {
    width: touchTarget.minWidth,
    height: touchTarget.minHeight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qualityRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  qualityChip: {
    flex: 1,
    minHeight: 44,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xs,
  },
  qualityText: {
    ...typeScale.footnote,
    fontWeight: '600',
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.sm,
  },
  switchText: {
    flex: 1,
    gap: 2,
  },
  rowTitle: {
    ...typeScale.subhead,
    fontWeight: '600',
  },
  storageSummary: {
    flexDirection: 'row',
    borderRadius: radii.md,
    paddingVertical: spacing.md,
  },
  storageItem: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
  },
  storageValue: {
    ...typeScale.headline,
  },
  storageLabel: {
    ...typeScale.caption1,
  },
  about: {
    ...typeScale.caption1,
    textAlign: 'center',
    marginTop: spacing.md,
    lineHeight: 18,
  },
});
