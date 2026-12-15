import { create } from 'zustand';
import type { SyncResult } from '../core/sync/SyncManager';

export type SyncStatus = 'idle' | 'syncing' | 'success' | 'error';

export interface SyncState {
  status: SyncStatus;
  lastSyncAt?: number;
  lastError?: string;
  etag?: string;
  dirty: boolean;
  pendingCount: number;
  startSync: () => void;
  syncSucceeded: (result: SyncResult, at?: number) => void;
  syncFailed: (error: string) => void;
  markDirty: (key?: string) => void;
  setPendingCount: (count: number) => void;
  clearDirty: () => void;
  reset: () => void;
}

export const useSyncStore = create<SyncState>()((set) => ({
  status: 'idle',
  lastSyncAt: undefined,
  lastError: undefined,
  etag: undefined,
  dirty: false,
  pendingCount: 0,

  startSync: () => set({ status: 'syncing', lastError: undefined }),
  syncSucceeded: (result, at = Date.now()) =>
    set({
      status: 'success',
      lastSyncAt: at,
      lastError: undefined,
      etag: result.etag,
      dirty: false,
      pendingCount: 0,
    }),
  syncFailed: (error) => set({ status: 'error', lastError: error }),
  markDirty: () =>
    set((state) => ({
      dirty: true,
      pendingCount: state.pendingCount + 1,
    })),
  setPendingCount: (pendingCount) => set({ pendingCount, dirty: pendingCount > 0 }),
  clearDirty: () => set({ dirty: false, pendingCount: 0 }),
  reset: () =>
    set({
      status: 'idle',
      lastSyncAt: undefined,
      lastError: undefined,
      etag: undefined,
      dirty: false,
      pendingCount: 0,
    }),
}));
