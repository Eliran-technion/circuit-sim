import { SOLVER_RULES, createIssue, type Issue } from '../issues.ts';
import { DisjointSet } from '../netlist/disjoint-set.ts';
import type { CircuitElement } from './element.ts';
import type { NodeName } from './types.ts';

/**
 * Which analysis the circuit is about to be solved for. At DC an inductor is a short
 * circuit and a capacitor is an open one, which changes what counts as a problem.
 */
export type AnalysisMode = 'dc' | 'transient';

interface Link {
  readonly to: NodeName;
  readonly element: string;
}

function quoteList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1] ?? ''}`;
}

/** Breadth-first search for the chain of elements joining two nodes. */
function findPath(
  links: ReadonlyMap<NodeName, readonly Link[]>,
  from: NodeName,
  to: NodeName,
): { elements: string[]; nodes: NodeName[] } {
  const cameFrom = new Map<NodeName, { node: NodeName; element: string }>();
  const queue: NodeName[] = [from];
  const visited = new Set<NodeName>([from]);
  // The queue grows while it is walked; a for-of loop over an array picks up the new entries.
  for (const node of queue) {
    if (node === to) break;
    for (const link of links.get(node) ?? []) {
      if (visited.has(link.to)) continue;
      visited.add(link.to);
      cameFrom.set(link.to, { node, element: link.element });
      queue.push(link.to);
    }
  }
  const elements: string[] = [];
  const nodes: NodeName[] = [to];
  for (let node = to; node !== from;) {
    const step = cameFrom.get(node);
    if (step === undefined) break;
    elements.push(step.element);
    nodes.push(step.node);
    node = step.node;
  }
  return { elements: elements.reverse(), nodes: nodes.reverse() };
}

/**
 * Finds the structural reasons a circuit has no unique solution (SPEC 6.2: "singular
 * matrix -> identify the offending loop/node and raise an ERC issue"), by looking at the
 * circuit graph rather than at the numbers:
 *
 * - `SOLVER-VOLTAGE-LOOP`: a closed loop made only of elements that fix the voltage
 *   across them, e.g. two ideal sources in parallel.
 * - `SOLVER-CURRENT-CUTSET`: an element that forces a current between two nodes that
 *   nothing else connects, so the current has no return path.
 */
export function diagnoseTopology(elements: readonly CircuitElement[], mode: AnalysisMode): Issue[] {
  const issues: Issue[] = [];

  // ----- Loops of voltage-defining elements -----
  const stiff = new DisjointSet();
  const links = new Map<NodeName, Link[]>();
  const addLink = (from: NodeName, to: NodeName, element: string): void => {
    const list = links.get(from);
    if (list === undefined) {
      links.set(from, [{ to, element }]);
    } else {
      list.push({ to, element });
    }
  };
  for (const element of elements) {
    for (const edge of element.topologyEdges()) {
      const fixesVoltage = edge.kind === 'voltage' || (mode === 'dc' && edge.kind === 'inductive');
      if (!fixesVoltage) continue;
      if (edge.a !== edge.b && !stiff.connected(edge.a, edge.b)) {
        stiff.union(edge.a, edge.b);
        addLink(edge.a, edge.b, element.id);
        addLink(edge.b, edge.a, element.id);
        continue;
      }
      const path =
        edge.a === edge.b ? { elements: [], nodes: [edge.a] } : findPath(links, edge.a, edge.b);
      const parts = [...new Set([...path.elements, element.id])];
      const shorted = parts.length === 1;
      issues.push(
        createIssue({
          ruleId: SOLVER_RULES.voltageLoop,
          severity: 'error',
          phase: 'static',
          title: shorted ? `${element.id} is short-circuited` : 'Ideal voltage sources form a loop',
          explanation: shorted
            ? `Both ends of ${element.id} are on the same node ("${edge.a}"), but it fixes the voltage between them. Its current is then undefined, so the circuit has no solution.`
            : `${quoteList(parts)} form a closed loop with no resistance in it (through ${quoteList(path.nodes.map((node) => `"${node}"`))}). Each of them fixes the voltage across itself${mode === 'dc' ? ' (an inductor is a short circuit at DC)' : ''}, so their voltages cannot all hold at once and the circuit has no solution.`,
          suggestion: shorted
            ? `Connect the two ends of ${element.id} to different nodes, or remove it.`
            : 'Remove one of them, or put a resistance in series with it.',
          parts,
          nets: path.nodes,
        }),
      );
    }
  }

  // ----- Forced currents with no return path -----
  const reachable = new DisjointSet();
  for (const element of elements) {
    for (const edge of element.topologyEdges()) {
      reachable.add(edge.a);
      reachable.add(edge.b);
      const carriesCurrentFreely =
        edge.kind !== 'current' && !(mode === 'dc' && edge.kind === 'capacitive');
      if (carriesCurrentFreely) reachable.union(edge.a, edge.b);
    }
  }
  for (const element of elements) {
    for (const edge of element.topologyEdges()) {
      if (edge.kind !== 'current' || reachable.connected(edge.a, edge.b)) continue;
      issues.push(
        createIssue({
          ruleId: SOLVER_RULES.currentCutset,
          severity: 'error',
          phase: 'static',
          title: `The current of ${element.id} has no return path`,
          explanation: `${element.id} forces a current between nodes "${edge.a}" and "${edge.b}", but nothing else connects those nodes${mode === 'dc' ? ' at DC (a capacitor blocks direct current)' : ''}. The current has nowhere to go, so the circuit has no solution.`,
          suggestion: `Give the current a path: connect a resistor or another part between "${edge.a}" and "${edge.b}".`,
          parts: [element.id],
          nets: [edge.a, edge.b],
        }),
      );
    }
  }

  return issues;
}
