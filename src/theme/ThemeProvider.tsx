import React, { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useColorScheme } from 'react-native';
import { useSettingsStore } from '../store/settingsStore';
import {
  darkColors,
  lightColors,
  tokens,
  type SemanticColors,
} from './tokens';

export interface ThemeValue {
  colors: SemanticColors;
  isDark: boolean;
  tokens: typeof tokens;
}

const defaultValue: ThemeValue = {
  colors: lightColors,
  isDark: false,
  tokens,
};

const ThemeContext = createContext<ThemeValue>(defaultValue);

export function ThemeProvider({ children }: { children: ReactNode }): React.ReactElement {
  const systemScheme = useColorScheme();
  const themeMode = useSettingsStore((state) => state.themeMode);
  const isDark =
    themeMode === 'dark' || (themeMode === 'system' && systemScheme === 'dark');
  const value = useMemo<ThemeValue>(
    () => ({
      colors: isDark ? darkColors : lightColors,
      isDark,
      tokens,
    }),
    [isDark],
  );
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeValue {
  return useContext(ThemeContext);
}

export { tokens, lightColors, darkColors } from './tokens';
export type { SemanticColors } from './tokens';
export * from './contrast';
