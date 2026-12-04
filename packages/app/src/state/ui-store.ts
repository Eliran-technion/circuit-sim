import { create } from 'zustand';
import {
  applyTheme,
  readStoredTheme,
  resolveInitialTheme,
  storeTheme,
  type Theme,
} from '../theme.ts';

export const BOTTOM_TABS = [
  { id: 'problems', label: 'Problems' },
  { id: 'serial', label: 'Serial Monitor' },
  { id: 'code', label: 'Code' },
  { id: 'scope', label: 'Scope' },
] as const;

export type BottomTabId = (typeof BOTTOM_TABS)[number]['id'];

interface UiState {
  theme: Theme;
  bottomTab: BottomTabId;
  /** The user's explicit choice: applied and remembered. */
  toggleTheme: () => void;
  /** The operating system changed theme: followed only while the user has not chosen. */
  followSystemTheme: (theme: Theme) => void;
  selectBottomTab: (id: BottomTabId) => void;
}

/** Layout and appearance state of the shell. Never holds electrical values. */
export const useUiStore = create<UiState>()((set, get) => ({
  theme: resolveInitialTheme(),
  bottomTab: 'problems',

  toggleTheme: () => {
    const theme: Theme = get().theme === 'dark' ? 'light' : 'dark';
    storeTheme(theme);
    applyTheme(theme);
    set({ theme });
  },

  followSystemTheme: (theme) => {
    if (readStoredTheme() !== null) return;
    applyTheme(theme);
    set({ theme });
  },

  selectBottomTab: (id) => {
    set({ bottomTab: id });
  },
}));
