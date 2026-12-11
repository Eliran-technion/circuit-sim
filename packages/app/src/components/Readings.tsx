import type { Point } from '@circuit-sim/sim';
import { probeAnchor, usePinVoltage, useWireCurrent } from '../editor/readings.ts';
import type { Scene } from '../editor/scene.ts';
import { useSimStore, type Probe } from '../state/sim-store.ts';
import { CloseIcon } from './icons.tsx';

/**
 * Live readings shown on the bench: what a tooltip adds while the circuit runs, and the
 * probes the user pinned down. Every number is read from the simulation's snapshot; when
 * there is none, nothing is shown in its place.
 */

interface WireTooltipProps {
  readonly wireId: string;
  readonly scene: Scene;
  readonly left: number;
  readonly top: number;
}

/** What a wire carries, shown while the pointer rests on it (SPEC 12). */
export function WireTooltip({ wireId, scene, left, top }: WireTooltipProps) {
  const wire = scene.project.wires.find((candidate) => candidate.id === wireId);
  const voltage = usePinVoltage(scene, wire?.from);
  const current = useWireCurrent(wireId);
  if (wire === undefined || (voltage === null && current === null)) return null;
  return (
    <div className="pin-tooltip" role="tooltip" style={{ left, top }}>
      <span className="pin-tooltip__name">
        Wire {wire.from.instanceId}.{wire.from.pinId} to {wire.to.instanceId}.{wire.to.pinId}
      </span>
      {voltage !== null && <span className="pin-tooltip__reading">{voltage}</span>}
      {current !== null && <span className="pin-tooltip__reading">{current}</span>}
    </div>
  );
}

function ProbeLabel({
  probe,
  scene,
  left,
  top,
}: {
  probe: Probe;
  scene: Scene;
  left: number;
  top: number;
}) {
  const voltage = usePinVoltage(scene, probe.kind === 'pin' ? probe.ref : undefined);
  const current = useWireCurrent(probe.kind === 'wire' ? probe.wireId : undefined);
  const reading = probe.kind === 'pin' ? voltage : current;
  const where =
    probe.kind === 'pin' ? `${probe.ref.instanceId}.${probe.ref.pinId}` : `wire ${probe.wireId}`;
  return (
    <div className="probe" style={{ left, top }} data-probe={probe.id}>
      <span className="probe__reading" role="status" aria-label={`Probe on ${where}`}>
        {reading ?? '—'}
      </span>
      <button
        type="button"
        className="probe__remove"
        aria-label={`Remove the probe on ${where}`}
        onClick={() => {
          useSimStore.getState().removeProbe(probe.id);
        }}
      >
        <CloseIcon />
      </button>
    </div>
  );
}

interface ProbeLabelsProps {
  readonly scene: Scene;
  /** Where a probe's anchor is on screen, in pixels inside the view; null when out of sight. */
  readonly place: (probe: Probe, anchor: Point) => { left: number; top: number } | null;
}

/** The probes pinned to the bench (SPEC 13: "click any net for a quick voltage reading"). */
export function ProbeLabels({ scene, place }: ProbeLabelsProps) {
  const probes = useSimStore((state) => state.probes);
  return (
    <>
      {probes.map((probe) => {
        const anchor = probeAnchor(scene, probe);
        const at = anchor === undefined ? null : place(probe, anchor);
        return at === null ? null : (
          <ProbeLabel key={probe.id} probe={probe} scene={scene} left={at.left} top={at.top} />
        );
      })}
    </>
  );
}
