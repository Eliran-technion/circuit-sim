import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import { useEditorStore } from './state/editor-store.ts';
import { resetCatalog } from './library/catalog.ts';
import { useAnnouncementStore } from './state/announcement-store.ts';
import { useImportStore } from './library/custom-parts.ts';
import { clearScopes, useScopeStore } from './state/scope-store.ts';
import { disconnectSimulation, useSimStore } from './state/sim-store.ts';
import { useUiStore } from './state/ui-store.ts';

// jsdom has no layout, so it leaves out the parts of the DOM that depend on one. The
// editor only needs them to exist.
class ResizeObserverStub {
  observe(): void {
    // Nothing is ever resized in jsdom.
  }
  unobserve(): void {
    // See observe.
  }
  disconnect(): void {
    // See observe.
  }
}
/** Adds a property that the DOM typings promise but jsdom does not have. */
function provide(target: object, name: string, value: unknown): void {
  if (!(name in target)) {
    Object.defineProperty(target, name, { value, configurable: true, writable: true });
  }
}
provide(globalThis, 'ResizeObserver', ResizeObserverStub);
provide(Element.prototype, 'setPointerCapture', () => undefined);
provide(Element.prototype, 'releasePointerCapture', () => undefined);
provide(Element.prototype, 'hasPointerCapture', () => false);
provide(Element.prototype, 'scrollIntoView', () => undefined);
provide(document, 'elementFromPoint', () => null);
// jsdom cannot draw: asked for a drawing context it complains at length. Here it says no quietly.
Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
  value: () => null,
  configurable: true,
  writable: true,
});
provide(document, 'elementsFromPoint', () => []);

// Vitest runs without injected globals, so Testing Library cannot register its own cleanup.
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
  useUiStore.setState(useUiStore.getInitialState(), true);
  disconnectSimulation();
  useSimStore.setState(useSimStore.getInitialState(), true);
  clearScopes();
  useScopeStore.setState(useScopeStore.getInitialState(), true);
  useEditorStore.setState(useEditorStore.getInitialState(), true);
  useImportStore.setState(useImportStore.getInitialState(), true);
  resetCatalog();
  useAnnouncementStore.getState().dismiss();
});
