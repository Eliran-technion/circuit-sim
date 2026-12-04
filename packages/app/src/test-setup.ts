import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import { useUiStore } from './state/ui-store.ts';

// Vitest runs without injected globals, so Testing Library cannot register its own cleanup.
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
  useUiStore.setState(useUiStore.getInitialState(), true);
});
