import { useRef, useState } from 'react';
import {
  openProjectFromText,
  saveProjectAsFile,
  startNewProject,
} from '../persistence/project-io.ts';
import { useEditorStore } from '../state/editor-store.ts';
import { useSimStore } from '../state/sim-store.ts';
import { useUiStore, type BenchView } from '../state/ui-store.ts';
import { Dialog } from './Dialog.tsx';
import { ProjectsDialog } from './ProjectsDialog.tsx';
import {
  BrandMark,
  MoonIcon,
  NewIcon,
  OpenIcon,
  PauseIcon,
  ProjectsIcon,
  RedoIcon,
  ResetIcon,
  RunIcon,
  SaveIcon,
  StepIcon,
  SunIcon,
  UndoIcon,
} from './icons.tsx';

/** Ctrl on Windows and Linux, the command key on a Mac. */
const MOD = typeof navigator !== 'undefined' && /mac/i.test(navigator.userAgent) ? '⌘' : 'Ctrl+';

const VIEWS: readonly { id: BenchView; label: string; title: string }[] = [
  { id: '2d', label: '2D', title: 'Look at the bench from above' },
  { id: '3d', label: '3D', title: 'Look at the bench in three dimensions' },
];

function ProjectName() {
  const name = useEditorStore((state) => state.project.name);
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      className="top-bar__project"
      aria-label="Project name"
      title="Project name"
      value={draft ?? name}
      spellCheck={false}
      onChange={(event) => {
        setDraft(event.target.value);
      }}
      onBlur={() => {
        if (draft !== null) useEditorStore.getState().rename(draft);
        setDraft(null);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          setDraft(null);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

export function TopBar() {
  const theme = useUiStore((state) => state.theme);
  const toggleTheme = useUiStore((state) => state.toggleTheme);
  const view = useUiStore((state) => state.view);
  const canUndo = useEditorStore((state) => state.past.length > 0);
  const canRedo = useEditorStore((state) => state.future.length > 0);
  const nextTheme = theme === 'dark' ? 'light' : 'dark';
  const status = useSimStore((state) => state.status);
  const fileInput = useRef<HTMLInputElement>(null);
  const [confirmingNew, setConfirmingNew] = useState(false);
  const showingProjects = useUiStore((state) => state.projectsDialog);
  const setProjectsDialog = useUiStore((state) => state.setProjectsDialog);

  const onNew = (): void => {
    const { project } = useEditorStore.getState();
    if (project.parts.length === 0) {
      startNewProject();
    } else {
      setConfirmingNew(true);
    }
  };

  return (
    <header className="top-bar">
      <div className="top-bar__identity">
        <BrandMark />
        <h1 className="top-bar__title">Circuit Sim</h1>
        <ProjectName />
        <div className="top-bar__group" role="group" aria-label="Project">
          <button
            type="button"
            className="button button--icon"
            aria-label="New project"
            title="New project"
            onClick={onNew}
          >
            <NewIcon />
          </button>
          <button
            type="button"
            className="button button--icon"
            aria-label="Projects and examples"
            title="Examples, and the projects kept in this browser"
            onClick={() => {
              setProjectsDialog('examples');
            }}
          >
            <ProjectsIcon />
          </button>
          <button
            type="button"
            className="button button--icon"
            aria-label="Open file"
            title={`Open a .circuit.json file (${MOD}O)`}
            onClick={() => fileInput.current?.click()}
          >
            <OpenIcon />
          </button>
          <button
            type="button"
            className="button button--icon"
            aria-label="Save as file"
            title={`Save as a .circuit.json file (${MOD}S)`}
            onClick={saveProjectAsFile}
          >
            <SaveIcon />
          </button>
          <input
            ref={fileInput}
            id="open-project-file"
            type="file"
            accept=".json,application/json"
            className="visually-hidden"
            aria-label="Project file to open"
            tabIndex={-1}
            onChange={(event) => {
              const input = event.currentTarget;
              const file = input.files?.[0];
              if (file === undefined) return;
              void file.text().then((text) => {
                openProjectFromText(text, file.name);
                // Let the same file be chosen again later.
                input.value = '';
              });
            }}
          />
        </div>
        <div className="top-bar__group" role="group" aria-label="History">
          <button
            type="button"
            className="button button--icon"
            aria-label="Undo"
            title={`Undo (${MOD}Z)`}
            disabled={!canUndo}
            onClick={() => {
              useEditorStore.getState().undo();
            }}
          >
            <UndoIcon />
          </button>
          <button
            type="button"
            className="button button--icon"
            aria-label="Redo"
            title={`Redo (${MOD}Y)`}
            disabled={!canRedo}
            onClick={() => {
              useEditorStore.getState().redo();
            }}
          >
            <RedoIcon />
          </button>
        </div>
      </div>

      <div className="top-bar__transport" role="group" aria-label="Simulation">
        <button
          type="button"
          className="button button--primary"
          disabled={status === 'running'}
          title={
            status === 'paused'
              ? 'Go on from where the circuit was paused'
              : 'Power the circuit and let it run'
          }
          onClick={() => {
            useSimStore.getState().requestRun();
          }}
        >
          <RunIcon />
          {status === 'paused' ? 'Resume' : 'Run'}
        </button>
        <button
          type="button"
          className="button"
          disabled={status !== 'running'}
          title="Hold time still; every reading stays on screen"
          onClick={() => {
            useSimStore.getState().pause();
          }}
        >
          <PauseIcon />
          Pause
        </button>
        <button
          type="button"
          className="button button--icon"
          disabled={status === 'running'}
          aria-label="Step"
          title="Advance the circuit by one millisecond"
          onClick={() => {
            useSimStore.getState().step();
          }}
        >
          <StepIcon />
        </button>
        <button
          type="button"
          className="button"
          disabled={status === 'stopped'}
          title="Switch the circuit off and forget every reading"
          onClick={() => {
            useSimStore.getState().reset();
          }}
        >
          <ResetIcon />
          Reset
        </button>
      </div>

      <div className="top-bar__settings">
        <div className="segmented" role="group" aria-label="Bench view">
          {VIEWS.map(({ id, label, title }) => (
            <button
              key={id}
              type="button"
              className="segmented__option"
              aria-pressed={view === id}
              title={title}
              onClick={() => {
                useUiStore.getState().setView(id);
              }}
            >
              {label}
            </button>
          ))}
        </div>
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

      {showingProjects !== null && (
        <ProjectsDialog
          initialTab={showingProjects}
          onClose={() => {
            setProjectsDialog(null);
          }}
        />
      )}
      {confirmingNew && (
        <Dialog
          title="Start a new project?"
          onDismiss={() => {
            setConfirmingNew(false);
          }}
          actions={
            <>
              <button
                type="button"
                className="button"
                onClick={() => {
                  setConfirmingNew(false);
                }}
              >
                Keep working
              </button>
              <button
                type="button"
                className="button"
                onClick={() => {
                  saveProjectAsFile();
                  startNewProject();
                  setConfirmingNew(false);
                }}
              >
                Save as file, then start
              </button>
              <button
                type="button"
                className="button button--primary"
                onClick={() => {
                  startNewProject();
                  setConfirmingNew(false);
                }}
              >
                Start new project
              </button>
            </>
          }
        >
          <p>
            The bench is cleared. The project you have open now stays in this browser: open it again
            from Projects, under My projects.
          </p>
        </Dialog>
      )}
    </header>
  );
}
