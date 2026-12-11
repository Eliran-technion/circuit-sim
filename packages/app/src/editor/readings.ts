import type { PinRef } from '@circuit-sim/core';
import { formatQuantity } from '@circuit-sim/parts';
import type { Point } from '@circuit-sim/sim';
import { useSimStore, type Probe } from '../state/sim-store.ts';
import type { Scene } from './scene.ts';

/**
 * Readings taken from the simulation's snapshot, ready to show. Each hook redraws only
 * the component that uses it, and only when its own number changes. When there is no
 * reading the answer is null, and nothing is shown in its place.
 */

/** Voltage of the net a pin is on, formatted, or null when there is no reading. */
export function usePinVoltage(scene: Scene, ref: PinRef | undefined): string | null {
  const net = ref === undefined ? undefined : scene.nets.netOf(ref);
  const voltage = useSimStore((state) =>
    net === undefined ? undefined : state.snapshot?.nets[net],
  );
  return voltage === undefined ? null : formatQuantity(voltage, 'V');
}

/** Current flowing into a part at one of its pins, formatted, or null. */
export function usePinCurrent(ref: PinRef | undefined): string | null {
  const current = useSimStore((state) =>
    ref === undefined ? undefined : state.snapshot?.parts[ref.instanceId]?.currents[ref.pinId],
  );
  return current === undefined ? null : formatQuantity(current, 'A');
}

/** Current in a wire from its first end to its second, formatted, or null. */
export function useWireCurrent(wireId: string | undefined): string | null {
  const current = useSimStore((state) =>
    wireId === undefined ? undefined : state.snapshot?.wires[wireId],
  );
  return current === undefined ? null : formatQuantity(Math.abs(current), 'A');
}

/** Where on the bench a probe sits: on its pin, or in the middle of its wire. */
export function probeAnchor(scene: Scene, probe: Probe): Point | undefined {
  if (probe.kind === 'pin') return scene.pinPosition(probe.ref);
  const points = scene.wirePoints.get(probe.wireId);
  if (points === undefined) return undefined;
  // Half-way along the wire, measured along its bends.
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (a !== undefined && b !== undefined) total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  let walked = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (a === undefined || b === undefined) continue;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (walked + length >= total / 2 && length > 0) {
      const t = (total / 2 - walked) / length;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    walked += length;
  }
  return points[0];
}
