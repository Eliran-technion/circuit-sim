import { Suspense, lazy, useEffect } from 'react';
import { BottomPanel } from './components/BottomPanel.tsx';
import { Canvas } from './components/Canvas.tsx';
import { InspectorPanel } from './components/InspectorPanel.tsx';
import { LibraryPanel } from './components/LibraryPanel.tsx';
import { Notice } from './components/Notice.tsx';
import { RunGate } from './components/RunGate.tsx';
import { StatusBar } from './components/StatusBar.tsx';
import { TopBar } from './components/TopBar.tsx';
import { handleShortcut } from './editor/shortcuts.ts';
import { startAutosave } from './persistence/autosave.ts';
import { startSimulation } from './state/sim-store.ts';
import { useUiStore } from './state/ui-store.ts';

// The 3D view brings a rendering library with it; it is fetched when first asked for.
const Bench3D = lazy(() => import('./components/Bench3D.tsx'));

/**
 * The application shell (spec section 12): library on the left, canvas in the centre,
 * inspector on the right, tool tabs at the bottom.
 */
export function App() {
  const view = useUiStore((state) => state.view);
  // The oscilloscope's screen needs room: its tab takes the full width of the window.
  const bottomTab = useUiStore((state) => state.bottomTab);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (handleShortcut(event)) event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    const stopAutosave = startAutosave();
    // From here on every edit is checked for wiring mistakes, running or not.
    startSimulation();
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      stopAutosave();
    };
  }, []);

  return (
    <div className="shell" data-bottom={bottomTab}>
      <TopBar />
      <LibraryPanel />
      {view === '3d' ? (
        <Suspense
          fallback={
            <main className="canvas" aria-label="Canvas" aria-busy="true">
              <p className="canvas__loading">Loading the 3D view…</p>
            </main>
          }
        >
          <Bench3D />
        </Suspense>
      ) : (
        <Canvas />
      )}
      <BottomPanel />
      <InspectorPanel />
      <StatusBar />
      <Notice />
      <RunGate />
    </div>
  );
}
