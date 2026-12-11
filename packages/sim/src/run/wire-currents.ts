import { parsePinKey, pinKey, type PinRef } from '@circuit-sim/core';
import type { ProjectNetlist } from '../project/netlist.ts';
import type { PartLookup, Project } from '../project/types.ts';

/**
 * The current in each wire.
 *
 * Wires are ideal: the solver sees a whole net as one node and knows only the current
 * entering it at each part pin. How that current divides over the wires of the net
 * follows from Kirchhoff's current law alone when the wires form a tree, which is the
 * usual case. Where wires form a loop (two jumpers in parallel) the split is that of
 * equal wires, which is what the real ones are.
 *
 * Within a net, the pins joined without a wire (a breadboard strip, a pin sitting in a
 * hole) form a junction. Junctions are the vertices of a graph, wires its edges, and the
 * currents are found by solving that graph with one unit of conductance per wire. The
 * matrices are inverted once, when the circuit is built.
 */
interface Edge {
  readonly wireId: string;
  readonly a: number;
  readonly b: number;
}

interface NetGraph {
  /** Part pins at each junction. Breadboard holes carry no current of their own. */
  readonly pins: readonly (readonly PinRef[])[];
  readonly edges: readonly Edge[];
  /** Inverse of the graph's Laplacian with junction 0 taken as the reference, row by row. */
  readonly inverse: Float64Array;
}

function find(parent: Map<string, string>, key: string): string {
  let root = key;
  for (let next = parent.get(root); next !== undefined && next !== root; next = parent.get(root)) {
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
}

/** Inverts a small dense symmetric positive-definite matrix in place (Gauss-Jordan). */
function invert(matrix: Float64Array, size: number): Float64Array {
  const inverse = new Float64Array(size * size);
  for (let i = 0; i < size; i++) inverse[i * size + i] = 1;
  for (let column = 0; column < size; column++) {
    // Largest pivot of the column, for accuracy.
    let pivot = column;
    for (let row = column + 1; row < size; row++) {
      if (
        Math.abs(matrix[row * size + column] ?? 0) > Math.abs(matrix[pivot * size + column] ?? 0)
      ) {
        pivot = row;
      }
    }
    if (pivot !== column) {
      for (let k = 0; k < size; k++) {
        const a = column * size + k;
        const b = pivot * size + k;
        [matrix[a], matrix[b]] = [matrix[b] ?? 0, matrix[a] ?? 0];
        [inverse[a], inverse[b]] = [inverse[b] ?? 0, inverse[a] ?? 0];
      }
    }
    const scale = 1 / (matrix[column * size + column] ?? 1);
    for (let k = 0; k < size; k++) {
      matrix[column * size + k] = (matrix[column * size + k] ?? 0) * scale;
      inverse[column * size + k] = (inverse[column * size + k] ?? 0) * scale;
    }
    for (let row = 0; row < size; row++) {
      if (row === column) continue;
      const factor = matrix[row * size + column] ?? 0;
      if (factor === 0) continue;
      for (let k = 0; k < size; k++) {
        matrix[row * size + k] =
          (matrix[row * size + k] ?? 0) - factor * (matrix[column * size + k] ?? 0);
        inverse[row * size + k] =
          (inverse[row * size + k] ?? 0) - factor * (inverse[column * size + k] ?? 0);
      }
    }
  }
  return inverse;
}

export class WireCurrents {
  private readonly graphs: NetGraph[] = [];
  /** Wires that carry no current by construction: both ends on the same junction. */
  private readonly idle: string[] = [];

  constructor(project: Project, nets: ProjectNetlist, lookup: PartLookup) {
    // Junctions: union of everything that joins pins without a wire.
    const parent = new Map<string, string>();
    const join = (a: string, b: string): void => {
      const rootA = find(parent, a);
      const rootB = find(parent, b);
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

    // One graph per net that has wires.
    const wiresOfNet = new Map<string, (typeof project.wires)[number][]>();
    for (const wire of project.wires) {
      const net = nets.netOf(wire.from);
      if (net === undefined || nets.netOf(wire.to) !== net) continue;
      const list = wiresOfNet.get(net);
      if (list === undefined) {
        wiresOfNet.set(net, [wire]);
      } else {
        list.push(wire);
      }
    }
    for (const [, wires] of wiresOfNet) {
      const first = wires[0];
      if (first === undefined) continue;
      const index = new Map<string, number>();
      const pins: PinRef[][] = [];
      for (const key of nets.pinsOnNetOf(first.from)) {
        const root = find(parent, key);
        let vertex = index.get(root);
        if (vertex === undefined) {
          vertex = pins.length;
          index.set(root, vertex);
          pins.push([]);
        }
        const ref = parsePinKey(key);
        if (!boards.has(ref.instanceId)) pins[vertex]?.push(ref);
      }
      const edges: Edge[] = [];
      for (const wire of wires) {
        const a = index.get(find(parent, pinKey(wire.from)));
        const b = index.get(find(parent, pinKey(wire.to)));
        if (a === undefined || b === undefined || a === b) {
          this.idle.push(wire.id);
        } else {
          edges.push({ wireId: wire.id, a, b });
        }
      }
      const size = pins.length - 1;
      const laplacian = new Float64Array(size * size);
      for (const { a, b } of edges) {
        // Junction 0 is the reference and has no row or column.
        if (a > 0)
          laplacian[(a - 1) * size + (a - 1)] = (laplacian[(a - 1) * size + (a - 1)] ?? 0) + 1;
        if (b > 0)
          laplacian[(b - 1) * size + (b - 1)] = (laplacian[(b - 1) * size + (b - 1)] ?? 0) + 1;
        if (a > 0 && b > 0) {
          laplacian[(a - 1) * size + (b - 1)] = (laplacian[(a - 1) * size + (b - 1)] ?? 0) - 1;
          laplacian[(b - 1) * size + (a - 1)] = (laplacian[(b - 1) * size + (a - 1)] ?? 0) - 1;
        }
      }
      this.graphs.push({ pins, edges, inverse: invert(laplacian, size) });
    }
  }

  /**
   * The current in every wire, in amperes, counted from the wire's `from` end to its `to`
   * end. `into` gives the current flowing into a part at one of its pins.
   */
  compute(into: (pin: PinRef) => number): Record<string, number> {
    const currents: Record<string, number> = {};
    for (const wireId of this.idle) currents[wireId] = 0;
    for (const { pins, edges, inverse } of this.graphs) {
      const size = pins.length - 1;
      // What each junction receives from the parts on it: the opposite of what they take.
      const injected = new Float64Array(size);
      for (let vertex = 1; vertex <= size; vertex++) {
        let sum = 0;
        for (const pin of pins[vertex] ?? []) sum -= into(pin);
        injected[vertex - 1] = sum;
      }
      const potential = new Float64Array(size + 1);
      for (let row = 0; row < size; row++) {
        let sum = 0;
        for (let column = 0; column < size; column++) {
          sum += (inverse[row * size + column] ?? 0) * (injected[column] ?? 0);
        }
        potential[row + 1] = sum;
      }
      for (const { wireId, a, b } of edges) {
        currents[wireId] = (potential[a] ?? 0) - (potential[b] ?? 0);
      }
    }
    return currents;
  }
}
