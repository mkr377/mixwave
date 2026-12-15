import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { appStateStorage } from './storage';
import {
  defaultProviderConfigs,
  normalizeProviderConfigs,
  type ProviderConfig,
} from '../core/sources/factory';
import type { QualityPreference } from '../core/download/DownloadManager';
import { DEFAULT_REMOTE_PATH } from '../core/sync/SyncManager';

export type ThemeMode = 'system' | 'light' | 'dark';

export interface WebDavSettings {
  server: string;
  remotePath: string;
  username: string;
  password: string;
  connected?: boolean;
}

function createDeviceId(): string {
  const random = Math.random().toString(36).slice(2, 10);
  return `device_${Date.now().toString(36)}_${random}`;
}

export interface SettingsState {
  themeMode: ThemeMode;
  qualityPreference: QualityPreference;
  autoFallback: boolean;
  webdav: WebDavSettings;
  providers: ProviderConfig[];
  deviceId: string;
  setThemeMode: (mode: ThemeMode) => void;
  setQualityPreference: (quality: QualityPreference) => void;
  setAutoFallback: (enabled: boolean) => void;
  updateWebDav: (patch: Partial<WebDavSettings>) => void;
  disconnectWebDav: () => void;
  updateProvider: (id: string, patch: Partial<ProviderConfig>) => void;
  moveProvider: (id: string, direction: 'up' | 'down') => void;
  resetProviders: () => void;
  setDeviceId: (id: string) => void;
}

export const SETTINGS_STORAGE_KEY = 'mixwave-settings-v1';

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      themeMode: 'system',
  qualityPreference: '320k',
  autoFallback: true,
  webdav: {
    server: '',
    remotePath: DEFAULT_REMOTE_PATH,
    username: '',
    password: '',
    connected: false,
  },
  providers: defaultProviderConfigs(),
  deviceId: createDeviceId(),

  setThemeMode: (themeMode) => set({ themeMode }),
  setQualityPreference: (qualityPreference) => set({ qualityPreference }),
  setAutoFallback: (autoFallback) => set({ autoFallback }),
  updateWebDav: (patch) =>
    set((state) => ({ webdav: { ...state.webdav, ...patch } })),
  disconnectWebDav: () =>
    set(() => ({
      webdav: {
        server: '',
        remotePath: DEFAULT_REMOTE_PATH,
        username: '',
        password: '',
        connected: false,
      },
    })),
  updateProvider: (id, patch) =>
    set((state) => ({
      providers: state.providers.map((provider) =>
        provider.id === id ? { ...provider, ...patch } : provider,
      ),
    })),
  moveProvider: (id, direction) =>
    set((state) => {
      const ordered = [...state.providers].sort((a, b) => b.priority - a.priority);
      const index = ordered.findIndex((p) => p.id === id);
      if (index < 0) return state;
      const swapWith = direction === 'up' ? index - 1 : index + 1;
      if (swapWith < 0 || swapWith >= ordered.length) return state;
      const tmp = ordered[index];
      ordered[index] = ordered[swapWith];
      ordered[swapWith] = tmp;
      // Reassign descending priorities so ordering persists.
      const maxPriority = 100;
      const updated = ordered.map((provider, idx) => ({
        ...provider,
        priority: maxPriority - idx * 5,
      }));
      return { providers: updated };
    }),
      resetProviders: () => set({ providers: defaultProviderConfigs() }),
      setDeviceId: (deviceId) => set({ deviceId }),
    }),
    {
      name: SETTINGS_STORAGE_KEY,
      version: 2,
      storage: createJSONStorage(() => appStateStorage),
      migrate: (persistedState) => {
        const state = (persistedState ?? {}) as Partial<SettingsState>;
        return {
          ...state,
          providers: normalizeProviderConfigs(state.providers),
        };
      },
      partialize: (state) => ({
        themeMode: state.themeMode,
        qualityPreference: state.qualityPreference,
        autoFallback: state.autoFallback,
        webdav: state.webdav,
        providers: state.providers,
        deviceId: state.deviceId,
      }),
      merge: (persistedState, currentState) => {
        const persisted = (persistedState ?? {}) as Partial<SettingsState>;
        return {
          ...currentState,
          ...persisted,
          webdav: {
            ...currentState.webdav,
            ...(persisted.webdav ?? {}),
          },
          providers: normalizeProviderConfigs(persisted.providers),
        };
      },
    },
  ),
);
