import { PART_SCHEMA_VERSION } from '@circuit-sim/parts';
import { lookupPart } from '../library/catalog.ts';
import { useEditorStore, type Mode } from '../state/editor-store.ts';
import { useSimStore } from '../state/sim-store.ts';
import { useUiStore, type SaveState } from '../state/ui-store.ts';

const SAVE_LABELS: Record<SaveState, string> = {
  pending: 'Saving in this browser…',
  saved: 'Saved in this browser',
  unavailable: 'Not saved: this browser does not allow storage. Use Save as file.',
};

/** What the next click does, said in one line. */
function hint(mode: Mode): string | null {
  switch (mode.kind) {
    case 'placing': {
      const name = lookupPart(mode.partId)?.definition.meta.name ?? 'the part';
      return `Click the bench to put down ${name}. R turns it, Shift+click places several, Esc cancels.`;
    }
    case 'wiring':
      if (mode.pulling) return 'Let go on a pin or a hole to plug the wire in.';
      return 'Click a pin to finish the wire, or the bench to add a bend. Backspace removes the last bend, Esc cancels.';
    case 'dragging':
      return 'Release to drop. Esc puts everything back.';
    case 'bending':
      return 'Release to set the bend. Esc puts it back.';
    case 'marquee':
      return 'Release to select what the box touches.';
    default:
      return null;
  }
}

/**
 * Seconds of simulation time: to the tenth while it runs (it is redrawn that often), to
 * the millisecond when it stands still and can be read.
 */
function formatTime(seconds: number, still: boolean): string {
  return `${seconds.toFixed(still ? 3 : 1)} s`;
}

function SimulationState() {
  const status = useSimStore((state) => state.status);
  const crash = useSimStore((state) => state.crash);
  // Coarse values only, so the status bar is not redrawn thirty times a second.
  const time = useSimStore((state) =>
    state.snapshot === null ? null : Math.floor(state.snapshot.time * 10) / 10,
  );
  const speed = useSimStore((state) => Math.round(state.speed * 100));
  const exact = useSimStore((state) => (state.status === 'running' ? null : state.snapshot?.time));
  const problems = useSimStore((state) => state.issues.length + state.wiring.length);
  const shown = exact ?? time;
  const clock = shown === null ? '' : ` t = ${formatTime(shown, status !== 'running')}.`;

  if (crash !== null) return <>The simulation stopped unexpectedly: {crash}</>;
  switch (status) {
    case 'running':
      return (
        <>
          Running.{clock} Simulation speed: {speed} %.
          {problems > 0 && ` ${problems} ${problems === 1 ? 'problem' : 'problems'}: see Problems.`}
        </>
      );
    case 'paused':
      return <>Paused.{clock}</>;
    case 'failed':
      return <>The circuit cannot be solved as it is wired. The reason is under Problems.</>;
    default:
      return <>Stopped. Press Run to power the circuit.</>;
  }
}

export function StatusBar() {
  const mode = useEditorStore((state) => state.mode);
  const parts = useEditorStore((state) => state.project.parts.length);
  const wires = useEditorStore((state) => state.project.wires.length);
  const saveState = useUiStore((state) => state.saveState);
  return (
    <footer className="status-bar">
      <span className="status-bar__state" role="status">
        {hint(mode) ?? <SimulationState />}
      </span>
      <span className="status-bar__meta">
        {parts} {parts === 1 ? 'part' : 'parts'}, {wires} {wires === 1 ? 'wire' : 'wires'}
      </span>
      <span className="status-bar__meta">{SAVE_LABELS[saveState]}</span>
      <span className="status-bar__meta">Part format {PART_SCHEMA_VERSION}</span>
      <span className="status-bar__meta">Version {__APP_VERSION__}</span>
    </footer>
  );
}
