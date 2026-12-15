import { create } from 'zustand';
import type {
  ProviderHealth,
  SourceHealthTracker,
} from '../core/fallback/SourceHealthTracker';
import type { AggregatorFailure } from '../core/sources/SourceAggregator';

export interface SourceState {
  health: Record<string, ProviderHealth>;
  lastFailures: AggregatorFailure[];
  lastSearchAt?: number;
  /** When non-null, only these provider ids are searched. */
  activeFilter: string[] | null;
  updateHealth: (health: ProviderHealth) => void;
  syncHealthFromTracker: (tracker: SourceHealthTracker, providerIds: string[]) => void;
  resetHealth: () => void;
  setSearchFailures: (failures: AggregatorFailure[]) => void;
  setActiveFilter: (providerIds: string[] | null) => void;
  toggleFilterProvider: (providerId: string) => void;
  clearFilter: () => void;
}

export const useSourceStore = create<SourceState>()((set) => ({
  health: {},
  lastFailures: [],
  lastSearchAt: undefined,
  activeFilter: null,

  updateHealth: (health) =>
    set((state) => ({
      health: { ...state.health, [health.providerId]: health },
    })),
  syncHealthFromTracker: (tracker, providerIds) =>
    set(() => {
      const health: Record<string, ProviderHealth> = {};
      for (const id of providerIds) {
        health[id] = tracker.getHealth(id);
      }
      return { health };
    }),
  resetHealth: () => set({ health: {}, lastFailures: [] }),
  setSearchFailures: (failures) =>
    set({ lastFailures: failures, lastSearchAt: Date.now() }),
  setActiveFilter: (activeFilter) => set({ activeFilter }),
  toggleFilterProvider: (providerId) =>
    set((state) => {
      if (!state.activeFilter) return { activeFilter: [providerId] };
      if (state.activeFilter.includes(providerId)) {
        const next = state.activeFilter.filter((id) => id !== providerId);
        return { activeFilter: next.length > 0 ? next : null };
      }
      return { activeFilter: [...state.activeFilter, providerId] };
    }),
  clearFilter: () => set({ activeFilter: null }),
}));
