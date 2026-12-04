import { useUiStore } from '../state/ui-store.ts';
import { BrandMark, MoonIcon, PauseIcon, ResetIcon, RunIcon, SunIcon } from './icons.tsx';

const NOT_YET = 'The simulation engine is not part of this build yet.';

export function TopBar() {
  const theme = useUiStore((state) => state.theme);
  const toggleTheme = useUiStore((state) => state.toggleTheme);
  const nextTheme = theme === 'dark' ? 'light' : 'dark';

  return (
    <header className="top-bar">
      <div className="top-bar__identity">
        <BrandMark />
        <h1 className="top-bar__title">Circuit Sim</h1>
        <span className="top-bar__project">Untitled project</span>
      </div>

      <div className="top-bar__transport" role="group" aria-label="Simulation">
        <button type="button" className="button button--primary" disabled title={NOT_YET}>
          <RunIcon />
          Run
        </button>
        <button type="button" className="button" disabled title={NOT_YET}>
          <PauseIcon />
          Pause
        </button>
        <button type="button" className="button" disabled title={NOT_YET}>
          <ResetIcon />
          Reset
        </button>
      </div>

      <div className="top-bar__settings">
        <button
          type="button"
          className="button button--icon"
          onClick={toggleTheme}
          aria-label={`Switch to ${nextTheme} theme`}
          title={`Switch to ${nextTheme} theme`}
        >
          {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
        </button>
      </div>
    </header>
  );
}
