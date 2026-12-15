import AsyncStorage from '@react-native-async-storage/async-storage';
import { createJSONStorage, type StateStorage } from 'zustand/middleware';

const memoryStore = new Map<string, string>();

/**
 * Zustand StateStorage backed by @react-native-async-storage/async-storage,
 * falling back to an in-memory map when native storage / DOM localStorage is
 * unavailable (e.g. Node-based Vitest runs without a storage mock).
 */
export const appStateStorage: StateStorage = {
  async getItem(name: string): Promise<string | null> {
    try {
      return await AsyncStorage.getItem(name);
    } catch {
      return memoryStore.get(name) ?? null;
    }
  },
  async setItem(name: string, value: string): Promise<void> {
    try {
      await AsyncStorage.setItem(name, value);
    } catch {
      memoryStore.set(name, value);
    }
  },
  async removeItem(name: string): Promise<void> {
    try {
      await AsyncStorage.removeItem(name);
    } catch {
      memoryStore.delete(name);
    }
  },
};

export function createAppStorage<S>() {
  return createJSONStorage<S>(() => appStateStorage);
}

/** Clear the in-memory fallback map (used in unit tests). */
export function clearMemoryFallbackStorage(): void {
  memoryStore.clear();
}
