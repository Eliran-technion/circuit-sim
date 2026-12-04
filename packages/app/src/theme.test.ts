import { describe, expect, it } from 'vitest';
import indexHtml from '../index.html?raw';
import { useUiStore } from './state/ui-store.ts';
import {
  THEME_STORAGE_KEY,
  applyTheme,
  readStoredTheme,
  resolveInitialTheme,
  storeTheme,
} from './theme.ts';

describe('theme persistence', () => {
  it('returns null when the user never chose a theme', () => {
    expect(readStoredTheme()).toBeNull();
  });

  it('round-trips an explicit choice', () => {
    storeTheme('dark');
    expect(readStoredTheme()).toBe('dark');
    expect(resolveInitialTheme()).toBe('dark');
  });

  it('ignores a corrupted stored value', () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'neon');
    expect(readStoredTheme()).toBeNull();
  });

  it('applies the theme to the root element', () => {
    applyTheme('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });
});

describe('following the operating system theme', () => {
  it('follows the system while the user has not chosen', () => {
    useUiStore.getState().followSystemTheme('dark');
    expect(useUiStore.getState().theme).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(readStoredTheme()).toBeNull();
  });

  it('keeps an explicit choice when the system changes', () => {
    storeTheme('light');
    useUiStore.getState().followSystemTheme('dark');
    expect(useUiStore.getState().theme).toBe('light');
  });
});

describe('index.html pre-paint script', () => {
  it('reads the same storage key as theme.ts', () => {
    expect(indexHtml).toContain(`getItem('${THEME_STORAGE_KEY}')`);
  });
});
