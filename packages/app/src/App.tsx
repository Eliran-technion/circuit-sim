import { Suspense, lazy, useEffect } from 'react';
import { BottomPanel } from './components/BottomPanel.tsx';
import { Canvas } from './components/Canvas.tsx';
import { InspectorPanel } from './components/InspectorPanel.tsx';
import { LibraryPanel } from './components/LibraryPanel.tsx';
import { Notice } from './components/Notice.tsx';
import { ImportDialog, ManagePartDialog } from './components/PartImport.tsx';
import { RunGate } from './components/RunGate.tsx';
import { StatusBar } from './components/StatusBar.tsx';
import { TopBar } from './components/TopBar.tsx';
import { handleShortcut } from './editor/shortcuts.ts';
import { importFiles, loadRepositoryParts, loadStoredParts } from './library/custom-parts.ts';
import { startAutosave } from './persistence/autosave.ts';
import { openProjectFromText } from './persistence/project-io.ts';
import { useEditorStore } from './state/editor-store.ts';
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

    // Files dropped onto the window: part files are imported, a project file is opened.
    const onDragOver = (event: DragEvent): void => {
      if (event.dataTransfer?.types.includes('Files') === true) event.preventDefault();
    };
    const onDrop = (event: DragEvent): void => {
      const files = [...(event.dataTransfer?.files ?? [])];
      if (files.length === 0) return;
      event.preventDefault();
      const project = files.find((file) => file.name.endsWith('.circuit.json'));
      if (project !== undefined) {
        void project.text().then((text) => openProjectFromText(text, project.name));
      }
      void importFiles(files.filter((file) => !file.name.endsWith('.circuit.json')));
    };
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);

    // The user's own parts, and those committed to the repository.
    void Promise.all([loadStoredParts(), loadRepositoryParts()]).then(([refused, problems]) => {
      if (refused > 0 || problems.length > 0) {
        useEditorStore.setState({
          notice:
            refused > 0
              ? `${refused} part ${refused === 1 ? 'file' : 'files'} kept in this browser could not be loaded.`
              : `A part file in public/parts could not be loaded: ${problems[0] ?? ''}`,
        });
      }
    });
    const stopAutosave = startAutosave();
    // From here on every edit is checked for wiring mistakes, running or not.
    startSimulation();
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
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
      <ImportDialog />
      <ManagePartDialog />
    </div>
  );
}
