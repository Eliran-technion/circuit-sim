import type { Bounds } from '@circuit-sim/sim';
import { create } from 'zustand';
import { readStoredGraphics, storeGraphics } from '../graphics.ts';
import type { RenderQuality } from '../three/part-model.ts';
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
  /** The look of the 3D view the user picked; null: the view picks by what the computer can do. */
  graphics: RenderQuality | null;
  saveState: SaveState;
  /**
   * A piece of the bench the active view is asked to bring into sight. Each request is
   * a new object, so asking for the same piece twice works twice.
   */
  lookAt: { readonly box: Bounds } | null;
  /** The problem the Problems panel is asked to point out, by issue id. */
  pointedIssue: string | null;
  /** The Projects dialog, open at one of its tabs, or null when it is closed. */
  projectsDialog: 'examples' | 'mine' | null;
  /** The user's explicit choice: applied and remembered. */
  toggleTheme: () => void;
  /** The operating system changed theme: followed only while the user has not chosen. */
  followSystemTheme: (theme: Theme) => void;
  selectBottomTab: (id: BottomTabId) => void;
  setView: (view: BenchView) => void;
  /** The user's explicit choice: applied and remembered. */
  setGraphics: (quality: RenderQuality) => void;
  setSaveState: (state: SaveState) => void;
  showOnBench: (box: Bounds) => void;
  /** Opens the Problems panel at one problem; null stops pointing. */
  pointAtIssue: (issueId: string | null) => void;
  setProjectsDialog: (tab: 'examples' | 'mine' | null) => void;
}

/** Layout and appearance state of the shell. Never holds electrical values. */
export const useUiStore = create<UiState>()((set, get) => ({
  theme: resolveInitialTheme(),
  bottomTab: 'problems',
  view: '2d',
  graphics: readStoredGraphics(),
  saveState: 'pending',
  lookAt: null,
  pointedIssue: null,
  projectsDialog: null,

  setProjectsDialog: (projectsDialog) => {
    set({ projectsDialog });
  },

  showOnBench: (box) => {
    set({ lookAt: { box } });
  },

  pointAtIssue: (issueId) => {
    set(
      issueId === null ? { pointedIssue: null } : { pointedIssue: issueId, bottomTab: 'problems' },
    );
  },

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

  setGraphics: (graphics) => {
    storeGraphics(graphics);
    set({ graphics });
  },

  setSaveState: (saveState) => {
    if (saveState !== get().saveState) set({ saveState });
  },
}));
