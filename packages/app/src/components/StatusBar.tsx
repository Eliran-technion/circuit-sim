import { PART_SCHEMA_VERSION } from '@circuit-sim/parts';
import { lookupPart } from '../library/catalog.ts';
import { useEditorStore, type Mode } from '../state/editor-store.ts';
import { useUiStore, type SaveState } from '../state/ui-store.ts';

const SAVE_LABELS: Record<SaveState, string> = {
  pending: 'Saving in this browser…',
  saved: 'Saved in this browser',
  unavailable: 'Not saved: this browser does not allow storage. Use Save as file.',
};

/** What the next click does, said in one line. */
function hint(mode: Mode): string {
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
      return 'Simulation is not available in this build';
  }
}

export function StatusBar() {
  const mode = useEditorStore((state) => state.mode);
  const parts = useEditorStore((state) => state.project.parts.length);
  const wires = useEditorStore((state) => state.project.wires.length);
  const saveState = useUiStore((state) => state.saveState);
  return (
    <footer className="status-bar">
      <span className="status-bar__state">{hint(mode)}</span>
      <span className="status-bar__meta">
        {parts} {parts === 1 ? 'part' : 'parts'}, {wires} {wires === 1 ? 'wire' : 'wires'}
      </span>
      <span className="status-bar__meta" role="status">
        {SAVE_LABELS[saveState]}
      </span>
      <span className="status-bar__meta">Part format {PART_SCHEMA_VERSION}</span>
      <span className="status-bar__meta">Version {__APP_VERSION__}</span>
    </footer>
  );
}
