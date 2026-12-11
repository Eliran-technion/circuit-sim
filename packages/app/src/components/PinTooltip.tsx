import type { PinRef } from '@circuit-sim/core';
import type { Scene } from '../editor/scene.ts';
import { usePinCurrent, usePinVoltage } from '../editor/readings.ts';

interface PinTooltipProps {
  readonly target: PinRef;
  readonly scene: Scene;
  /** Position of the pin inside the view, in pixels. */
  readonly left: number;
  readonly top: number;
}

/** What a pin is, and while the circuit runs what it carries, shown while the pointer rests on it (SPEC 12). */
export function PinTooltip({ target, scene, left, top }: PinTooltipProps) {
  const instance = scene.project.parts.find((part) => part.instanceId === target.instanceId);
  const pin =
    instance === undefined
      ? undefined
      : scene.definitionOf(instance)?.pins.find((candidate) => candidate.id === target.pinId);
  const voltage = usePinVoltage(scene, target);
  const current = usePinCurrent(target);
  if (pin === undefined) return null;
  const others = scene.nets.pinsOnNetOf(target).length - 1;
  return (
    <div className="pin-tooltip" role="tooltip" style={{ left, top }}>
      <span className="pin-tooltip__name">
        {target.instanceId} {pin.name}
      </span>
      {pin.functions !== undefined && pin.functions.length > 0 && (
        <span className="pin-tooltip__detail">{pin.functions.join(', ')}</span>
      )}
      <span className="pin-tooltip__detail">
        {others === 0
          ? 'Not connected'
          : `Connected to ${others} other ${others === 1 ? 'pin' : 'pins'}`}
      </span>
      {voltage !== null && <span className="pin-tooltip__reading">{voltage}</span>}
      {current !== null && <span className="pin-tooltip__reading">{current} into the part</span>}
    </div>
  );
}
