import { formatQuantity } from '@circuit-sim/parts';
import { useEffect, useId, useRef, type KeyboardEvent } from 'react';
import { countProblems, showProblem, useProblems, type Problem } from '../editor/problems.ts';
import { useEditorStore } from '../state/editor-store.ts';
import { useSimStore } from '../state/sim-store.ts';
import { BOTTOM_TABS, useUiStore, type BottomTabId } from '../state/ui-store.ts';
import { CodePanel } from './CodePanel.tsx';
import { ScopePanel } from './ScopePanel.tsx';
import { SerialPanel } from './SerialPanel.tsx';

const SEVERITY_LABEL = { error: 'Error', warning: 'Warning', info: 'Note' } as const;

const STATE_LABEL: Record<Problem['state'], string> = {
  wiring: 'In the wiring',
  now: 'Happening now',
  earlier: 'Earlier in this run',
};

function ProblemRow({ problem, pointed }: { problem: Problem; pointed: boolean }) {
  const { issue, state } = problem;
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!pointed) return;
    row.current?.scrollIntoView({ block: 'nearest' });
  }, [pointed]);
  return (
    <li
      ref={row}
      className="issue"
      data-severity={issue.severity}
      data-state={state}
      data-rule={issue.ruleId}
      aria-current={pointed ? 'true' : undefined}
    >
      <button
        type="button"
        className="issue__show"
        title="Show where this is on the bench"
        onClick={() => {
          useUiStore.getState().pointAtIssue(issue.id);
          showProblem(issue);
        }}
      >
        <span className="issue__title">
          {SEVERITY_LABEL[issue.severity]}: {issue.title}
          {issue.targets.parts.length > 0 && ` (${issue.targets.parts.join(', ')})`}
        </span>
        <span className="issue__state">{STATE_LABEL[state]}</span>
      </button>
      <span>{issue.explanation}</span>
      {issue.measured !== undefined && (
        <span className="issue__measured">
          Measured {formatQuantity(issue.measured.value, issue.measured.unit)}; the limit is{' '}
          {formatQuantity(issue.measured.limit, issue.measured.unit)}.
        </span>
      )}
      <span className="issue__suggestion">{issue.suggestion}</span>
    </li>
  );
}

/**
 * Everything that is wrong with the circuit, in one list (SPEC 10): what its wiring
 * gives away, checked with every edit, and what goes wrong while it runs. Each entry
 * says what, where, why and what to do, and clicking it shows the place on the bench.
 */
function Problems() {
  const problems = useProblems();
  const unsupported = useSimStore((state) => state.unsupported);
  const running = useSimStore((state) => state.status !== 'stopped');
  const pointed = useUiStore((state) => state.pointedIssue);
  const realisticDamage = useEditorStore((state) => state.project.settings.realisticDamage);
  const summary = countProblems(problems);

  return (
    <div className="problems">
      <div className="problems__bar">
        <p className="problems__summary" role="status">
          {summary ??
            (running
              ? 'No problems: the wiring is sound, and nothing has gone wrong since the circuit was started.'
              : 'No problems found in the wiring. What goes wrong while the circuit runs is listed here too.')}
        </p>
        <label
          className="problems__setting"
          title="When on, a part that is overloaded for too long is destroyed, as a real one would be. When off, it only reports the overload."
        >
          <input
            type="checkbox"
            checked={realisticDamage}
            onChange={(event) => {
              useEditorStore.getState().setRealisticDamage(event.currentTarget.checked);
            }}
          />
          Realistic damage
        </label>
      </div>
      {(problems.length > 0 || unsupported.length > 0) && (
        <ul className="issues" aria-label="Problems">
          {problems.map((problem) => (
            <ProblemRow
              key={problem.issue.id}
              problem={problem}
              pointed={problem.issue.id === pointed}
            />
          ))}
          {unsupported.map((part) => (
            <li key={part.instanceId} className="issue" data-severity="info">
              <span className="issue__title">Note: {part.instanceId} is not simulated</span>
              <span>{part.reason}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The number of problems, beside the name of their tab. */
function ProblemCount() {
  const problems = useProblems();
  if (problems.length === 0) return null;
  const worst = problems[0]?.issue.severity ?? 'info';
  return (
    <span className="tabs__count" data-severity={worst}>
      {problems.length}
    </span>
  );
}

/** Bottom tool tabs, following the WAI-ARIA tabs pattern with automatic activation. */
export function BottomPanel() {
  const activeTab = useUiStore((state) => state.bottomTab);
  const selectBottomTab = useUiStore((state) => state.selectBottomTab);
  // Another project gets a Code panel of its own: no build result of the last one stays.
  const projectId = useEditorStore((state) => state.project.id);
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
    <section className="bottom-panel" data-tab={activeTab}>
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
              {tab.id === 'problems' && <ProblemCount />}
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
        ) : activeTab === 'scope' ? (
          <ScopePanel />
        ) : activeTab === 'serial' ? (
          <SerialPanel />
        ) : (
          <CodePanel key={projectId} />
        )}
      </div>
    </section>
  );
}
