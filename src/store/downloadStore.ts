import { create } from 'zustand';
import type { DownloadRecord, DownloadStatus } from '../core/models';

export interface DownloadState {
  records: DownloadRecord[];
  setRecords: (records: DownloadRecord[]) => void;
  upsertRecord: (record: DownloadRecord) => void;
  removeRecord: (canonicalKey: string) => void;
  clear: () => void;
  getByKey: (canonicalKey: string) => DownloadRecord | undefined;
  getByStatus: (status: DownloadStatus) => DownloadRecord[];
}

export const useDownloadStore = create<DownloadState>()((set, get) => ({
  records: [],
  setRecords: (records) => set({ records }),
  upsertRecord: (record) =>
    set((state) => {
      const index = state.records.findIndex(
        (r) => r.canonicalKey === record.canonicalKey,
      );
      if (index < 0) return { records: [...state.records, record] };
      const next = [...state.records];
      next[index] = record;
      return { records: next };
    }),
  removeRecord: (canonicalKey) =>
    set((state) => ({
      records: state.records.filter((r) => r.canonicalKey !== canonicalKey),
    })),
  clear: () => set({ records: [] }),
  getByKey: (canonicalKey) =>
    get().records.find((r) => r.canonicalKey === canonicalKey),
  getByStatus: (status) => get().records.filter((r) => r.status === status),
}));
