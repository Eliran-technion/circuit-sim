import { showProblem } from '../editor/problems.ts';
import { useSimStore } from '../state/sim-store.ts';
import { useUiStore } from '../state/ui-store.ts';
import { Dialog } from './Dialog.tsx';

/** How many errors the dialog spells out before it says "and n more". */
const SHOWN = 4;

/**
 * The question asked when Run is pressed while the wiring has errors (SPEC 10.5): fix
 * them first, or run anyway. Running anyway is a fair answer; seeing the part burn is
 * part of learning.
 */
export function RunGate() {
  const gate = useSimStore((state) => state.gate);
  if (gate === null) return null;
  const [first] = gate;
  const fixFirst = (): void => {
    useSimStore.getState().answerGate(false);
    if (first === undefined) return;
    useUiStore.getState().pointAtIssue(first.id);
    showProblem(first);
  };
  return (
    <Dialog
      title={gate.length === 1 ? 'The wiring has an error' : `The wiring has ${gate.length} errors`}
      onDismiss={() => {
        useSimStore.getState().answerGate(false);
      }}
      actions={
        <>
          <button type="button" className="button button--primary" onClick={fixFirst}>
            Fix first
          </button>
          <button
            type="button"
            className="button"
            onClick={() => {
              useSimStore.getState().answerGate(true);
            }}
          >
            Run anyway
          </button>
        </>
      }
    >
      <ul className="gate__list">
        {gate.slice(0, SHOWN).map((issue) => (
          <li key={issue.id}>
            <strong>{issue.title}.</strong> {issue.explanation}
          </li>
        ))}
      </ul>
      {gate.length > SHOWN && (
        <p>And {gate.length - SHOWN} more: all of them are listed under Problems.</p>
      )}
      <p className="gate__note">
        You can run the circuit as it is to see what happens. Parts that are overloaded may be
        destroyed; Reset makes them whole again.
      </p>
    </Dialog>
  );
}
