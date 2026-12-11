import { pinKey, type PinRef } from '@circuit-sim/core';
import type { ProjectNetlist } from '../project/netlist.ts';
import type { PartLookup, Project } from '../project/types.ts';

/**
 * Within a net, the pins that are joined without a wire form a junction: the holes of a
 * breadboard strip, a pin sitting in a hole, pins a part joins inside itself. Wires run
 * from junction to junction.
 */
export interface Junctions {
  /** The junction a pin belongs to, as an opaque name. */
  of(pin: PinRef): string;
  /** References of the breadboards: their holes are places, not pins of a part. */
  readonly boards: ReadonlySet<string>;
}

export function findJunctions(
  project: Project,
  nets: ProjectNetlist,
  lookup: PartLookup,
): Junctions {
  const parent = new Map<string, string>();
  const find = (key: string): string => {
    let root = key;
    for (
      let next = parent.get(root);
      next !== undefined && next !== root;
      next = parent.get(root)
    ) {
      root = next;
    }
    // Path compression.
    let node = key;
    while (node !== root) {
      const next = parent.get(node) ?? root;
      parent.set(node, root);
      node = next;
    }
    return root;
  };
  const join = (a: string, b: string): void => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent.set(rootA, rootB);
  };

  const boards = new Set<string>();
  for (const instance of project.parts) {
    const definition = lookup(instance.partId)?.definition;
    if (definition === undefined) continue;
    if (definition.model.kind === 'breadboard') boards.add(instance.instanceId);
    for (const pin of definition.pins) {
      const key = pinKey({ instanceId: instance.instanceId, pinId: pin.id });
      parent.set(key, key);
    }
    for (const group of definition.internalConnections ?? []) {
      const [first, ...rest] = group;
      if (first === undefined) continue;
      for (const pinId of rest) {
        join(
          pinKey({ instanceId: instance.instanceId, pinId: first }),
          pinKey({ instanceId: instance.instanceId, pinId }),
        );
      }
    }
  }
  for (const { pin, hole } of nets.insertions) join(pinKey(pin), pinKey(hole));
  return { of: (pin) => find(pinKey(pin)), boards };
}
