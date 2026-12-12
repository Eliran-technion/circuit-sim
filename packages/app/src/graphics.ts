import type { RenderQuality } from './three/part-model.ts';

/**
 * The look of the 3D view the user picked (decision D129). Kept in localStorage, like the
 * theme: the 3D view needs it synchronously when it starts, and it belongs to this
 * browser on this computer rather than to any project.
 */
export const GRAPHICS_STORAGE_KEY = 'circuit-sim:graphics';

/** The quality the user picked, or null when they never did: the view then chooses. */
export function readStoredGraphics(): RenderQuality | null {
  try {
    const value = window.localStorage.getItem(GRAPHICS_STORAGE_KEY);
    return value === 'high' || value === 'fast' ? value : null;
  } catch {
    // Storage can be blocked (private mode, policy): the view chooses.
    return null;
  }
}

export function storeGraphics(quality: RenderQuality): void {
  try {
    window.localStorage.setItem(GRAPHICS_STORAGE_KEY, quality);
  } catch {
    // Not being able to remember the choice is not worth interrupting the user for.
  }
}
