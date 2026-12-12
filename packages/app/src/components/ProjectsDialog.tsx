import { useEffect, useId, useState } from 'react';
import { parseProject } from '@circuit-sim/sim';
import { EXAMPLES, exampleText, type Example } from '../examples/gallery.ts';
import { openProject } from '../persistence/project-io.ts';
import {
  deleteStoredProject,
  loadStoredProject,
  saveProject,
  storedProjects,
  type StoredProject,
} from '../persistence/storage.ts';
import { useEditorStore } from '../state/editor-store.ts';
import { Dialog } from './Dialog.tsx';

export type ProjectsTab = 'examples' | 'mine';

interface ProjectsDialogProps {
  readonly initialTab?: ProjectsTab;
  readonly onClose: () => void;
}

/** How long ago a time was, in words. */
function ago(time: number | undefined, now: number): string {
  if (time === undefined) return 'earlier';
  const seconds = Math.max(0, (now - time) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  return new Date(time).toLocaleDateString(undefined, { dateStyle: 'medium' });
}

/** Keeps the open project before another one replaces it, so no recent change is lost. */
async function keepOpenProject(): Promise<void> {
  const { project } = useEditorStore.getState();
  if (project.parts.length > 0) await saveProject(project);
}

/**
 * The example gallery and the projects kept in this browser (SPEC 16, M10). Opening an
 * example makes a new project from it, so the example itself never changes.
 */
export function ProjectsDialog({ initialTab = 'examples', onClose }: ProjectsDialogProps) {
  const [tab, setTab] = useState<ProjectsTab>(initialTab);
  const [mine, setMine] = useState<readonly StoredProject[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [now] = useState(() => Date.now());
  const openId = useEditorStore((state) => state.project.id);
  const tabsId = useId();

  useEffect(() => {
    let live = true;
    // The open project is written first, so the list has it as it is now.
    void keepOpenProject()
      .then(storedProjects)
      .then((list) => {
        if (live) setMine(list);
      });
    return () => {
      live = false;
    };
  }, []);

  const openExample = async (example: Example): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const parsed = parseProject(await exampleText(example.slug));
      if (!parsed.ok) throw new Error(parsed.errors[0] ?? 'The file could not be read.');
      await keepOpenProject();
      openProject({ ...parsed.project, id: globalThis.crypto.randomUUID() });
      onClose();
    } catch (reason) {
      setError(
        `${example.title} could not be opened. ${reason instanceof Error ? reason.message : ''}`,
      );
      setBusy(false);
    }
  };

  const openStored = async (stored: StoredProject): Promise<void> => {
    if (stored.id === openId) {
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    await keepOpenProject();
    const project = await loadStoredProject(stored.id);
    if (project === null) {
      setError(`${stored.name} could not be read from this browser's storage.`);
      setBusy(false);
      return;
    }
    openProject(project);
    onClose();
  };

  const remove = async (stored: StoredProject): Promise<void> => {
    setConfirmingDelete(null);
    if (await deleteStoredProject(stored.id)) {
      setMine((list) => list?.filter((entry) => entry.id !== stored.id) ?? null);
    } else {
      setError(`${stored.name} could not be deleted.`);
    }
  };

  // An empty project that was never worked on is not worth listing, unless it is open.
  const listed = (mine ?? []).filter((entry) => entry.parts > 0 || entry.id === openId);

  return (
    <Dialog
      title="Projects"
      wide
      onDismiss={onClose}
      actions={
        <button type="button" className="button" onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="projects">
        <div className="projects__tabs" role="tablist" aria-label="Projects">
          {(
            [
              ['examples', 'Examples'],
              ['mine', 'My projects'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`${tabsId}-${id}`}
              aria-selected={tab === id}
              aria-controls={`${tabsId}-${id}-panel`}
              className="tabs__tab"
              onClick={() => {
                setTab(id);
              }}
            >
              {label}
            </button>
          ))}
        </div>

        {error !== null && (
          <p className="projects__error" role="alert">
            {error}
          </p>
        )}

        {tab === 'examples' ? (
          <div
            className="projects__panel"
            role="tabpanel"
            id={`${tabsId}-examples-panel`}
            aria-labelledby={`${tabsId}-examples`}
          >
            <p className="projects__intro">
              Ready circuits to run and change. Opening one starts a new project from it; the
              project you have open now stays under My projects.
            </p>
            <ul className="projects__grid">
              {EXAMPLES.map((example) => (
                <li key={example.slug} className="example-card">
                  <h3 className="example-card__title">{example.title}</h3>
                  <ul className="example-card__tags" aria-label="Tags">
                    {example.tags.map((tag) => (
                      <li key={tag}>{tag}</li>
                    ))}
                  </ul>
                  <p className="example-card__summary">{example.summary}</p>
                  <p className="example-card__try">
                    <strong>Try it: </strong>
                    {example.tryThis}
                  </p>
                  <button
                    type="button"
                    className="button button--primary example-card__open"
                    disabled={busy}
                    aria-label={`Open ${example.title}`}
                    onClick={() => void openExample(example)}
                  >
                    Open
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div
            className="projects__panel"
            role="tabpanel"
            id={`${tabsId}-mine-panel`}
            aria-labelledby={`${tabsId}-mine`}
          >
            <p className="projects__intro">
              Projects are kept in this browser as you work. To move one to another computer, save
              it as a file.
            </p>
            {mine === null ? (
              <p className="projects__empty">Reading the projects kept in this browser…</p>
            ) : listed.length === 0 ? (
              <p className="projects__empty">
                No projects are kept in this browser yet, or its storage is not available here.
              </p>
            ) : (
              <ul className="project-list">
                {listed.map((stored) => (
                  <li key={stored.id} className="project-list__row">
                    <div className="project-list__text">
                      <span className="project-list__name">{stored.name}</span>
                      <span className="project-list__meta">
                        {stored.parts} {stored.parts === 1 ? 'part' : 'parts'} · saved{' '}
                        {ago(stored.savedAt, now)}
                        {stored.id === openId && ' · open now'}
                      </span>
                    </div>
                    {confirmingDelete === stored.id ? (
                      <div className="project-list__buttons" role="group" aria-label="Delete?">
                        <span>Delete it for good?</span>
                        <button
                          type="button"
                          className="button"
                          onClick={() => {
                            setConfirmingDelete(null);
                          }}
                        >
                          Keep
                        </button>
                        <button
                          type="button"
                          className="button button--danger"
                          onClick={() => void remove(stored)}
                        >
                          Delete
                        </button>
                      </div>
                    ) : (
                      <div className="project-list__buttons">
                        <button
                          type="button"
                          className="button"
                          disabled={busy || stored.id === openId}
                          aria-label={`Open ${stored.name}`}
                          onClick={() => void openStored(stored)}
                        >
                          Open
                        </button>
                        <button
                          type="button"
                          className="button"
                          disabled={busy || stored.id === openId}
                          aria-label={`Delete ${stored.name}`}
                          title={
                            stored.id === openId
                              ? 'The open project cannot be deleted'
                              : `Delete ${stored.name}`
                          }
                          onClick={() => {
                            setConfirmingDelete(stored.id);
                          }}
                        >
                          Delete
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
