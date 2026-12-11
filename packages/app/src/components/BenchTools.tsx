import { formatQuantity } from '@circuit-sim/parts';
import { FLOW_MM_PER_S_PER_A, voltageColor, voltageRange } from '../editor/overlay.ts';
import { useSimStore, type Overlay } from '../state/sim-store.ts';
import { ProbeIcon } from './icons.tsx';

const OVERLAYS: readonly { id: Overlay; label: string; title: string }[] = [
  { id: 'plain', label: 'Colours', title: 'Wires keep their own colours' },
  {
    id: 'voltage',
    label: 'Voltage',
    title: 'Wires are coloured by their voltage while the circuit runs',
  },
  {
    id: 'current',
    label: 'Current',
    title: 'Marks move along the wires with the current while the circuit runs',
  },
];

/** The tools that float over the bench in both views: the wire overlays and the probe. */
export function BenchTools() {
  const overlay = useSimStore((state) => state.overlay);
  const probing = useSimStore((state) => state.probing);
  const live = useSimStore((state) => state.snapshot !== null);
  // The legend follows the readings, so it is the only part that redraws with them.
  const range = useSimStore((state) =>
    state.overlay === 'voltage' && state.snapshot !== null
      ? voltageRange(state.snapshot.nets)
      : null,
  );

  return (
    <div className="bench-tools">
      <div className="segmented" role="group" aria-label="Wire overlay">
        {OVERLAYS.map(({ id, label, title }) => (
          <button
            key={id}
            type="button"
            className="segmented__option"
            aria-pressed={overlay === id}
            title={title}
            onClick={() => {
              useSimStore.getState().setOverlay(id);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="button bench-tools__probe"
        aria-pressed={probing}
        title="Probe: click a pin for its voltage or a wire for its current. Click it again to remove the probe."
        onClick={() => {
          useSimStore.getState().setProbing(!probing);
        }}
      >
        <ProbeIcon />
        Probe
      </button>

      {overlay === 'voltage' && range !== null && (
        <div
          className="legend"
          role="img"
          aria-label={`Voltage scale from minus ${range} to plus ${range} volts`}
        >
          <span>{formatQuantity(-range, 'V')}</span>
          <span
            className="legend__scale"
            style={{
              background: `linear-gradient(to right, ${voltageColor(-range, range)}, ${voltageColor(0, range)}, ${voltageColor(range, range)})`,
            }}
          />
          <span>{formatQuantity(range, 'V')}</span>
        </div>
      )}
      {overlay === 'current' && live && (
        <div className="legend">
          Marks move {FLOW_MM_PER_S_PER_A / 100} mm/s for every 10 mA, towards where the current
          goes.
        </div>
      )}
      {overlay !== 'plain' && !live && <div className="legend">Run the circuit to see it.</div>}
    </div>
  );
}
