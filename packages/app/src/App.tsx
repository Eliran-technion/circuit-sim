import { BottomPanel } from './components/BottomPanel.tsx';
import { Canvas } from './components/Canvas.tsx';
import { InspectorPanel } from './components/InspectorPanel.tsx';
import { LibraryPanel } from './components/LibraryPanel.tsx';
import { StatusBar } from './components/StatusBar.tsx';
import { TopBar } from './components/TopBar.tsx';

/**
 * The application shell (spec section 12): library on the left, canvas in the centre,
 * inspector on the right, tool tabs at the bottom.
 */
export function App() {
  return (
    <div className="shell">
      <TopBar />
      <LibraryPanel />
      <Canvas />
      <BottomPanel />
      <InspectorPanel />
      <StatusBar />
    </div>
  );
}
