import { Netlist, pinKey, type PinRef } from '@circuit-sim/core';
import { findInsertions, type Insertion } from './layout.ts';
import type { PartLookup, Project } from './types.ts';

export interface ProjectNetlist {
  /** Every pin of every part, grouped into nets. */
  readonly netlist: Netlist;
  /** Part pins that sit in breadboard holes. */
  readonly insertions: readonly Insertion[];
  /** Id of the net a pin is on, or undefined for a pin the project does not have. */
  netOf(ref: PinRef): string | undefined;
  /** Every pin on the same net as `ref`, itself included. */
  pinsOnNetOf(ref: PinRef): readonly string[];
}

/**
 * Resolves a project into nets (SPEC 6.1). Three things join pins: a wire, a connection
 * inside a part (a breadboard strip, the two legs of one side of a button) and a part
 * pin sitting in a breadboard hole.
 */
export function buildProjectNetlist(project: Project, lookup: PartLookup): ProjectNetlist {
  const netlist = new Netlist();
  for (const instance of project.parts) {
    const definition = lookup(instance.partId)?.definition;
    if (definition === undefined) continue;
    for (const pin of definition.pins) {
      netlist.addPin(pinKey({ instanceId: instance.instanceId, pinId: pin.id }));
    }
  }
  for (const instance of project.parts) {
    const groups = lookup(instance.partId)?.definition.internalConnections ?? [];
    groups.forEach((group, index) => {
      netlist.connect(
        `internal:${instance.instanceId}:${index}`,
        group.map((pinId) => pinKey({ instanceId: instance.instanceId, pinId })),
      );
    });
  }
  for (const wire of project.wires) {
    const from = pinKey(wire.from);
    const to = pinKey(wire.to);
    // A wire whose part was removed, or that loops back to its own pin, joins nothing.
    if (netlist.hasPin(from) && netlist.hasPin(to) && from !== to) {
      netlist.connect(`wire:${wire.id}`, [from, to]);
    }
  }
  const insertions = findInsertions(project, lookup);
  for (const insertion of insertions) {
    netlist.connect(`insert:${pinKey(insertion.pin)}`, [
      pinKey(insertion.pin),
      pinKey(insertion.hole),
    ]);
  }

  const netOf = (ref: PinRef): string | undefined => {
    const key = pinKey(ref);
    return netlist.hasPin(key) ? netlist.netOf(key) : undefined;
  };
  return {
    netlist,
    insertions,
    netOf,
    pinsOnNetOf: (ref) => {
      const net = netOf(ref);
      return netlist.nets().find((candidate) => candidate.id === net)?.pins ?? [];
    },
  };
}
