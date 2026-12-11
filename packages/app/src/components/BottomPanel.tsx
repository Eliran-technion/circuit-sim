import { useId, useRef, type KeyboardEvent } from 'react';
import { useSimStore } from '../state/sim-store.ts';
import { BOTTOM_TABS, useUiStore, type BottomTabId } from '../state/ui-store.ts';

/** What each tab truthfully has to say while its feature does not exist yet. */
const EMPTY_STATE: Record<BottomTabId, string> = {
  problems:
    'Nothing has run yet. Problems found while the circuit runs are listed here; wiring checks before a run are not part of this build yet.',
  serial: 'No board is running, so there is no serial output.',
  code: 'The firmware editor is not part of this build yet.',
  scope: 'No oscilloscope is connected.',
};

/**
 * What went wrong while the circuit ran: the rules the parts declare for themselves and
 * the solver's own findings, each with its measured value. The static checks and the
 * full panel of SPEC 10 arrive with milestone M5.
 */
function Problems() {
  const issues = useSimStore((state) => state.snapshot?.issues);
  const unsupported = useSimStore((state) => state.unsupported);
  if (issues === undefined) return <p className="panel__note">{EMPTY_STATE.problems}</p>;
  if (issues.length === 0 && unsupported.length === 0) {
    return (
      <p className="panel__note" role="status">
        No problems since the circuit was started.
      </p>
    );
  }
  return (
    <ul className="issues" aria-label="Problems">
      {issues.map((issue) => (
        <li key={issue.id} className="issue" data-severity={issue.severity}>
          <span className="issue__title">
            {issue.severity === 'error'
              ? 'Error'
              : issue.severity === 'warning'
                ? 'Warning'
                : 'Note'}
            : {issue.title}
            {issue.targets.parts.length > 0 && ` (${issue.targets.parts.join(', ')})`}
          </span>
          <span>{issue.explanation}</span>
          <span className="issue__suggestion">{issue.suggestion}</span>
        </li>
      ))}
      {unsupported.map((part) => (
        <li key={part.instanceId} className="issue" data-severity="info">
          <span className="issue__title">Note: {part.instanceId} is not simulated</span>
          <span>{part.reason}</span>
        </li>
      ))}
    </ul>
  );
}

/** Bottom tool tabs, following the WAI-ARIA tabs pattern with automatic activation. */
export function BottomPanel() {
  const activeTab = useUiStore((state) => state.bottomTab);
  const selectBottomTab = useUiStore((state) => state.selectBottomTab);
  const baseId = useId();
  const tabRefs = useRef(new Map<BottomTabId, HTMLButtonElement>());

  const tabId = (id: BottomTabId) => `${baseId}-tab-${id}`;
  const panelId = `${baseId}-panel`;

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = BOTTOM_TABS.findIndex((tab) => tab.id === activeTab);
    const last = BOTTOM_TABS.length - 1;
    let nextIndex: number;
    switch (event.key) {
      case 'ArrowRight':
        nextIndex = index === last ? 0 : index + 1;
        break;
      case 'ArrowLeft':
        nextIndex = index === 0 ? last : index - 1;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = last;
        break;
      default:
        return;
    }
    const next = BOTTOM_TABS[nextIndex];
    if (next === undefined) return;
    event.preventDefault();
    selectBottomTab(next.id);
    tabRefs.current.get(next.id)?.focus();
  }

  return (
    <section className="bottom-panel">
      {/* The key handler sits on the tablist so one listener serves every tab. */}
      <div className="tabs" role="tablist" aria-label="Tools" onKeyDown={onKeyDown}>
        {BOTTOM_TABS.map((tab) => {
          const selected = tab.id === activeTab;
          return (
            <button
              key={tab.id}
              ref={(element) => {
                if (element === null) {
                  tabRefs.current.delete(tab.id);
                } else {
                  tabRefs.current.set(tab.id, element);
                }
              }}
              type="button"
              role="tab"
              id={tabId(tab.id)}
              className="tabs__tab"
              aria-selected={selected}
              aria-controls={panelId}
              tabIndex={selected ? 0 : -1}
              onClick={() => {
                selectBottomTab(tab.id);
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div
        className="bottom-panel__body"
        role="tabpanel"
        id={panelId}
        aria-labelledby={tabId(activeTab)}
        tabIndex={0}
      >
        {activeTab === 'problems' ? (
          <Problems />
        ) : (
          <p className="panel__note">{EMPTY_STATE[activeTab]}</p>
        )}
      </div>
    </section>
  );
}
