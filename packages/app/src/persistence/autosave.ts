import type { Project } from '@circuit-sim/sim';
import { useEditorStore } from '../state/editor-store.ts';
import { useUiStore } from '../state/ui-store.ts';
import { openProject } from './project-io.ts';
import { loadLastProject, saveProject } from './storage.ts';

const DELAY_MS = 400;

/**
 * Brings back the project that was open last, then keeps the open project stored in the
 * browser as it changes (SPEC 16). Returns a function that stops it.
 */
export function startAutosave(): () => void {
  let stopped = false;
  let timer: number | undefined;
  let stored: Project | undefined;

  const store = async (): Promise<void> => {
    const { project, mode } = useEditorStore.getState();
    // Half-way through a drag the project is not something to keep.
    if (mode.kind === 'dragging' || mode.kind === 'bending') {
      schedule();
      return;
    }
    const ok = await saveProject(project);
    if (stopped) return;
    stored = project;
    if (useEditorStore.getState().project === project) {
      useUiStore.getState().setSaveState(ok ? 'saved' : 'unavailable');
    }
  };

  const schedule = (): void => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void store(), DELAY_MS);
  };

  const initial = useEditorStore.getState().project;
  void loadLastProject().then((last) => {
    if (stopped) return;
    // Only if the user has not already started on something in the meantime.
    const current = useEditorStore.getState();
    if (last !== null && current.project === initial && current.past.length === 0) {
      openProject(last);
      stored = useEditorStore.getState().project;
      useUiStore.getState().setSaveState('saved');
    } else {
      schedule();
    }
  });

  const unsubscribe = useEditorStore.subscribe((state, previous) => {
    if (state.project === previous.project || state.project === stored) return;
    useUiStore.getState().setSaveState('pending');
    schedule();
  });

  // A change made in the last moments before the page goes away is written at once.
  const flush = (): void => {
    if (document.visibilityState === 'hidden' && useEditorStore.getState().project !== stored) {
      window.clearTimeout(timer);
      void store();
    }
  };
  document.addEventListener('visibilitychange', flush);

  return () => {
    stopped = true;
    window.clearTimeout(timer);
    unsubscribe();
    document.removeEventListener('visibilitychange', flush);
  };
}
