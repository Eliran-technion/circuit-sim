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

/** The two ways of looking at the bench (decision D31). */
export type BenchView = '2d' | '3d';

/**
 * Whether the project is safe in the browser's storage: not yet written, written, or
 * impossible to write (storage blocked or missing).
 */
export type SaveState = 'pending' | 'saved' | 'unavailable';

interface UiState {
  theme: Theme;
  bottomTab: BottomTabId;
  view: BenchView;
  saveState: SaveState;
  /** The user's explicit choice: applied and remembered. */
  toggleTheme: () => void;
  /** The operating system changed theme: followed only while the user has not chosen. */
  followSystemTheme: (theme: Theme) => void;
  selectBottomTab: (id: BottomTabId) => void;
  setView: (view: BenchView) => void;
  setSaveState: (state: SaveState) => void;
}

/** Layout and appearance state of the shell. Never holds electrical values. */
export const useUiStore = create<UiState>()((set, get) => ({
  theme: resolveInitialTheme(),
  bottomTab: 'problems',
  view: '2d',
  saveState: 'pending',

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

  setView: (view) => {
    set({ view });
  },

  setSaveState: (saveState) => {
    if (saveState !== get().saveState) set({ saveState });
  },
}));
