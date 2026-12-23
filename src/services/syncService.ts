import { AppState, Platform, type AppStateStatus } from 'react-native';
import { DEFAULT_REMOTE_PATH, SyncManager, type SyncResult } from '../core/sync/SyncManager';
import { WebDavClient, WebDavError } from '../core/sync/WebDavClient';
import { useLibraryStore } from '../store/libraryStore';
import { useSettingsStore, type WebDavSettings } from '../store/settingsStore';
import { useSyncStore } from '../store/syncStore';

export type SyncTriggerReason =
  | 'manual'
  | 'startup'
  | 'foreground'
  | 'background'
  | 'shutdown'
  | 'periodic'
  | 'mutation';

export interface RunSyncOptions {
  reason: SyncTriggerReason;
  /** Keepalive fetch flag for web pagehide / unload best-effort flush. */
  keepalive?: boolean;
}

const STARTUP_DELAY_MS = 1800;
const DIRTY_DEBOUNCE_MS = 3500;
const MIN_MANUAL_INTERVAL_MS = 8 * 1000;
const MIN_MUTATION_INTERVAL_MS = 10 * 1000;
const MIN_AUTO_INTERVAL_MS = 2 * 60 * 1000;
const MIN_EXIT_INTERVAL_MS = 15 * 1000;
const FOREGROUND_MIN_INTERVAL_MS = 30 * 1000;
const PERIODIC_MIN_MS = 8 * 60 * 1000;
const PERIODIC_MAX_MS = 15 * 60 * 1000;
const PERIODIC_IDLE_PULL_MS = 6 * 60 * 1000;
const BASE_BACKOFF_MS = 5 * 60 * 1000;
const MAX_BACKOFF_MS = 30 * 60 * 1000;

let inFlightSync: Promise<SyncResult | null> | null = null;
let lastAttemptAt = 0;
let consecutiveFailures = 0;
let backoffUntil = 0;
let applyingRemote = false;

export function isWebDavConfigured(webdav: WebDavSettings): boolean {
  return Boolean(webdav.server.trim());
}

export function isWebDavLoggedIn(webdav: WebDavSettings): boolean {
  if (!webdav.server.trim()) return false;
  if (webdav.connected === true) return true;
  // Backward compatibility: existing saved credentials with username/password or previous sync.
  return Boolean(webdav.username.trim() && webdav.password.trim());
}

function buildClient(webdav: WebDavSettings, keepalive = false): WebDavClient {
  const baseFetch = typeof fetch === 'function' ? fetch.bind(globalThis) : undefined;
  const fetchImpl: typeof fetch | undefined =
    baseFetch && keepalive
      ? (input, init) => baseFetch(input, { ...init, keepalive: true })
      : baseFetch;

  return new WebDavClient({
    baseUrl: webdav.server.trim(),
    username: webdav.username,
    password: webdav.password,
    fetchImpl,
  });
}

export async function testWebDavConnection(): Promise<boolean> {
  const { webdav } = useSettingsStore.getState();
  if (!isWebDavConfigured(webdav)) return false;
  const ok = await buildClient(webdav).testConnection();
  if (ok) {
    useSettingsStore.getState().updateWebDav({ connected: true });
  }
  return ok;
}

function shouldSkipByThrottle(reason: SyncTriggerReason, now: number): boolean {
  const syncState = useSyncStore.getState();

  if (reason !== 'manual' && now < backoffUntil) {
    return true;
  }

  const elapsed = now - lastAttemptAt;
  if (reason === 'manual') {
    return elapsed < MIN_MANUAL_INTERVAL_MS;
  }

  if (reason === 'startup') {
    return elapsed < MIN_EXIT_INTERVAL_MS;
  }

  if (reason === 'mutation') {
    return !syncState.dirty || elapsed < MIN_MUTATION_INTERVAL_MS;
  }

  if (reason === 'background' || reason === 'shutdown') {
    if (syncState.dirty) {
      return false;
    }
    if (syncState.lastSyncAt && now - syncState.lastSyncAt < MIN_AUTO_INTERVAL_MS) {
      return true;
    }
    return elapsed < MIN_EXIT_INTERVAL_MS;
  }

  if (reason === 'foreground') {
    if (syncState.dirty) return elapsed < MIN_AUTO_INTERVAL_MS;
    const sinceLastSuccess = syncState.lastSyncAt ? now - syncState.lastSyncAt : Number.MAX_SAFE_INTEGER;
    return sinceLastSuccess < FOREGROUND_MIN_INTERVAL_MS;
  }

  // Periodic jittered sync: push if dirty, otherwise only pull infrequently.
  if (syncState.dirty) {
    return elapsed < MIN_AUTO_INTERVAL_MS;
  }
  const sinceLastSuccess = syncState.lastSyncAt ? now - syncState.lastSyncAt : Number.MAX_SAFE_INTEGER;
  return sinceLastSuccess < PERIODIC_IDLE_PULL_MS;
}

function computeBackoffMs(err: unknown): number {
  const isRateLimited =
    err instanceof WebDavError && (err.status === 429 || err.status === 503);
  const exponent = Math.min(4, isRateLimited ? consecutiveFailures + 1 : consecutiveFailures);
  return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, Math.max(0, exponent - 1)));
}

/**
 * Execute a single-flight, rate-limit-safe WebDAV sync.
 */
export async function runWebDavSync(options: RunSyncOptions): Promise<SyncResult | null> {
  const { reason, keepalive = false } = options;
  const { webdav, deviceId } = useSettingsStore.getState();

  if (!isWebDavConfigured(webdav)) {
    if (reason === 'manual') {
      useSyncStore.getState().syncFailed('请先填写 WebDAV 服务器地址');
    }
    return null;
  }

  if (inFlightSync) {
    return inFlightSync;
  }

  const now = Date.now();
  if (shouldSkipByThrottle(reason, now)) {
    return null;
  }

  lastAttemptAt = now;
  useSyncStore.getState().startSync();

  const task = (async (): Promise<SyncResult | null> => {
    try {
      const client = buildClient(webdav, keepalive);
      const manager = new SyncManager({
        client,
        deviceId,
        remotePath: webdav.remotePath.trim() || DEFAULT_REMOTE_PATH,
      });
      const localDoc = useLibraryStore.getState().exportSyncDocument(deviceId);
      const result = await manager.sync(localDoc);

      applyingRemote = true;
      try {
        useLibraryStore.getState().applySyncDocument(result.document);
        useLibraryStore.getState().markSynced();
      } finally {
        applyingRemote = false;
      }

      if (!webdav.connected) {
        useSettingsStore.getState().updateWebDav({ connected: true });
      }
      consecutiveFailures = 0;
      backoffUntil = 0;
      useSyncStore.getState().syncSucceeded(result);
      return result;
    } catch (err) {
      consecutiveFailures += 1;
      backoffUntil = Date.now() + computeBackoffMs(err);
      useSyncStore.getState().syncFailed(
        err instanceof Error ? err.message : '同步失败',
      );
      return null;
    } finally {
      inFlightSync = null;
    }
  })();

  inFlightSync = task;
  return task;
}

function nextJitterDelayMs(): number {
  return Math.round(PERIODIC_MIN_MS + Math.random() * (PERIODIC_MAX_MS - PERIODIC_MIN_MS));
}

/**
 * Start app-wide WebDAV sync lifecycle:
 * - Startup sync (short delay after hydration)
 * - Random jittered background interval (8-15 min) to avoid rate-limiting
 * - Foreground resume & background/close flush (AppState on mobile, visibility/pagehide on web)
 */
export function startAutoSyncLifecycle(): () => void {
  let disposed = false;
  let periodicTimer: ReturnType<typeof setTimeout> | null = null;
  let startupTimer: ReturnType<typeof setTimeout> | null = null;
  let dirtyTimer: ReturnType<typeof setTimeout> | null = null;

  const scheduleDirtyPush = (delayMs = DIRTY_DEBOUNCE_MS) => {
    if (disposed) return;
    if (dirtyTimer !== null) clearTimeout(dirtyTimer);
    dirtyTimer = setTimeout(() => {
      dirtyTimer = null;
      if (disposed || !isWebDavLoggedIn(useSettingsStore.getState().webdav)) return;
      void runWebDavSync({ reason: 'mutation' }).finally(() => {
        if (
          !disposed &&
          useSyncStore.getState().dirty &&
          Date.now() >= backoffUntil &&
          dirtyTimer === null
        ) {
          scheduleDirtyPush(MIN_MUTATION_INTERVAL_MS);
        }
      });
    }, delayMs);
  };

  const scheduleNextPeriodic = () => {
    if (disposed) return;
    if (periodicTimer !== null) clearTimeout(periodicTimer);
    periodicTimer = setTimeout(() => {
      periodicTimer = null;
      if (disposed) return;
      void runWebDavSync({ reason: 'periodic' }).finally(() => {
        scheduleNextPeriodic();
      });
    }, nextJitterDelayMs());
  };

  // Mark sync dirty whenever user mutates local library state (never triggers immediate HTTP).
  let prevFav = useLibraryStore.getState().favorites;
  let prevPlaylists = useLibraryStore.getState().playlists;
  let prevRecent = useLibraryStore.getState().recentTracks;
  let prevFavCover = useLibraryStore.getState().favoritesCoverUrl;

  const unsubLibrary = useLibraryStore.subscribe((state) => {
    const mutated =
      state.favorites !== prevFav ||
      state.playlists !== prevPlaylists ||
      state.recentTracks !== prevRecent ||
      state.favoritesCoverUrl !== prevFavCover;
    prevFav = state.favorites;
    prevPlaylists = state.playlists;
    prevRecent = state.recentTracks;
    prevFavCover = state.favoritesCoverUrl;

    if (mutated && !applyingRemote && isWebDavLoggedIn(useSettingsStore.getState().webdav)) {
      useSyncStore.getState().markDirty('library');
      scheduleDirtyPush();
    }
  });

  // Startup sync after persisted stores rehydrate.
  let startupSynced = false;
  const triggerStartupSync = () => {
    if (disposed || startupSynced) return;
    if (isWebDavLoggedIn(useSettingsStore.getState().webdav)) {
      startupSynced = true;
      void runWebDavSync({ reason: 'startup' });
    }
  };
  const unsubHydration = useSettingsStore.persist?.onFinishHydration?.(() => {
    if (disposed || startupSynced) return;
    setTimeout(triggerStartupSync, 300);
  });
  startupTimer = setTimeout(() => {
    startupTimer = null;
    if (disposed) return;
    triggerStartupSync();
    scheduleNextPeriodic();
  }, STARTUP_DELAY_MS);

  // Mobile lifecycle (AppState).
  let prevAppState: AppStateStatus = AppState.currentState;
  const appStateSub = AppState.addEventListener('change', (nextState) => {
    if (disposed) return;
    const wasActive = prevAppState === 'active';
    prevAppState = nextState;

    if (!isWebDavLoggedIn(useSettingsStore.getState().webdav)) return;

    if (wasActive && (nextState === 'background' || nextState === 'inactive')) {
      void runWebDavSync({ reason: 'background' });
    } else if (!wasActive && nextState === 'active') {
      void runWebDavSync({ reason: 'foreground' });
    }
  });

  // Web / Desktop lifecycle (visibilitychange + pagehide/beforeunload).
  let cleanupWeb: (() => void) | undefined;
  if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof document !== 'undefined') {
    const onVisibilityChange = () => {
      if (disposed || !isWebDavLoggedIn(useSettingsStore.getState().webdav)) return;
      if (document.visibilityState === 'hidden') {
        void runWebDavSync({ reason: 'background', keepalive: true });
      } else if (document.visibilityState === 'visible') {
        void runWebDavSync({ reason: 'foreground' });
      }
    };

    const onPageHide = () => {
      if (disposed || !isWebDavLoggedIn(useSettingsStore.getState().webdav)) return;
      void runWebDavSync({ reason: 'shutdown', keepalive: true });
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onPageHide);

    cleanupWeb = () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onPageHide);
    };
  }

  return () => {
    disposed = true;
    if (startupTimer !== null) clearTimeout(startupTimer);
    if (periodicTimer !== null) clearTimeout(periodicTimer);
    if (dirtyTimer !== null) clearTimeout(dirtyTimer);
    unsubLibrary();
    unsubHydration?.();
    appStateSub.remove();
    cleanupWeb?.();
  };
}
