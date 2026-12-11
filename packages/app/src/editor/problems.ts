import { pinKey, type Issue, type IssueSeverity, type PinRef } from '@circuit-sim/core';
import { partBounds, type Bounds, type Point } from '@circuit-sim/sim';
import { useMemo } from 'react';
import { lookupPart } from '../library/catalog.ts';
import { useEditorStore } from '../state/editor-store.ts';
import { useSimStore } from '../state/sim-store.ts';
import { useUiStore } from '../state/ui-store.ts';
import { sceneOf, type Scene } from './scene.ts';

/**
 * The one list behind the Problems panel and the marks on the bench (SPEC 10: "two
 * engines feeding one Problems panel"). Nothing is judged here: the issues are the
 * simulation's, and this only puts them in order and finds where they are.
 */

/**
 * Where a problem comes from: the wiring as it stands, something happening in the
 * running circuit right now, or something that happened earlier in this run.
 */
export type ProblemState = 'wiring' | 'now' | 'earlier';

export interface Problem {
  readonly issue: Issue;
  readonly state: ProblemState;
}

const SEVERITY_ORDER: Record<IssueSeverity, number> = { error: 0, warning: 1, info: 2 };
const STATE_ORDER: Record<ProblemState, number> = { now: 0, wiring: 1, earlier: 2 };

/** Every problem once, the most serious and the most pressing first. */
export function listProblems(
  wiring: readonly Issue[],
  issues: readonly Issue[],
  active: readonly string[],
): Problem[] {
  const now = new Set(active);
  const byId = new Map<string, Problem>();
  for (const issue of issues) {
    const state = issue.phase === 'static' ? 'wiring' : now.has(issue.id) ? 'now' : 'earlier';
    byId.set(issue.id, { issue, state });
  }
  for (const issue of wiring) byId.set(issue.id, { issue, state: 'wiring' });
  return [...byId.values()].sort(
    (a, b) =>
      SEVERITY_ORDER[a.issue.severity] - SEVERITY_ORDER[b.issue.severity] ||
      STATE_ORDER[a.state] - STATE_ORDER[b.state],
  );
}

export function useProblems(): Problem[] {
  const wiring = useSimStore((state) => state.wiring);
  const issues = useSimStore((state) => state.issues);
  const active = useSimStore((state) => state.active);
  return useMemo(() => listProblems(wiring, issues, active), [wiring, issues, active]);
}

const COUNTED: readonly (readonly [IssueSeverity, string, string])[] = [
  ['error', 'error', 'errors'],
  ['warning', 'warning', 'warnings'],
  ['info', 'note', 'notes'],
];

/** "2 errors, 1 warning", or null when there is nothing to count. */
export function countProblems(problems: readonly Problem[]): string | null {
  const parts = COUNTED.flatMap(([severity, one, many]) => {
    const n = problems.filter((problem) => problem.issue.severity === severity).length;
    return n === 0 ? [] : [`${n} ${n === 1 ? one : many}`];
  });
  return parts.length === 0 ? null : parts.join(', ');
}

/** The pins a problem is at, when it names no part: its own, or else those of its nets. */
function pinsOf(scene: Scene, issue: Issue): PinRef[] {
  if (issue.targets.pins.length > 0) return [...issue.targets.pins];
  const nets = new Set(issue.targets.nets);
  if (nets.size === 0) return [];
  const pins: PinRef[] = [];
  for (const part of scene.project.parts) {
    const definition = scene.definitionOf(part);
    // The holes of a breadboard are places for pins, not what a problem is about.
    if (definition === undefined || definition.model.kind === 'breadboard') continue;
    for (const pin of definition.pins) {
      const ref = { instanceId: part.instanceId, pinId: pin.id };
      const net = scene.nets.netOf(ref);
      if (net !== undefined && nets.has(net)) pins.push(ref);
    }
  }
  return pins;
}

/** The piece of the bench a problem is about, with some room around it; undefined if it is nowhere. */
export function problemBox(scene: Scene, issue: Issue): Bounds | undefined {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const include = (x: number, y: number): void => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  };
  for (const instanceId of issue.targets.parts) {
    const part = scene.project.parts.find((candidate) => candidate.instanceId === instanceId);
    const definition = part === undefined ? undefined : scene.definitionOf(part);
    if (part === undefined || definition === undefined) continue;
    const bounds = partBounds(definition, part);
    include(bounds.minX, bounds.minY);
    include(bounds.maxX, bounds.maxY);
  }
  for (const ref of pinsOf(scene, issue)) {
    const position = scene.pinPosition(ref);
    if (position !== undefined) include(position.x, position.y);
  }
  if (!Number.isFinite(minX)) return undefined;
  const room = 8;
  return { minX: minX - room, minY: minY - room, maxX: maxX + room, maxY: maxY + room };
}

const samePin = (a: PinRef, b: PinRef): boolean =>
  a.instanceId === b.instanceId && a.pinId === b.pinId;

/**
 * Shows where a problem is (SPEC 10.2: "Clicking an issue zooms to it"): selects what
 * it is about and asks the view to bring that into sight.
 */
export function showProblem(issue: Issue): void {
  const editor = useEditorStore.getState();
  const scene = sceneOf(editor.project, lookupPart);
  const parts = issue.targets.parts;
  // A problem at a pin with no part to its name is about the wire that ends there.
  const wires =
    parts.length > 0
      ? []
      : scene.project.wires
          .filter((wire) =>
            issue.targets.pins.some((pin) => samePin(pin, wire.from) || samePin(pin, wire.to)),
          )
          .map((wire) => wire.id);
  editor.select(parts, wires);
  const box = problemBox(scene, issue);
  if (box !== undefined) useUiStore.getState().showOnBench(box);
}

/** A mark on the bench: on a part, or at a pin. */
export interface Mark {
  readonly key: string;
  readonly at: { readonly part: string } | { readonly pin: PinRef; readonly position: Point };
  /** The problems here, the most serious first. */
  readonly problems: readonly Problem[];
  readonly severity: IssueSeverity;
  /** True when one of them is happening right now. */
  readonly live: boolean;
}

/** How many pins one problem may be marked at: a net can have dozens. */
const MAX_PIN_MARKS = 4;

/** Where the problems are to be marked on the bench: each on its parts, or else at its pins. */
export function marksOf(scene: Scene, problems: readonly Problem[]): Mark[] {
  const marks = new Map<string, { at: Mark['at']; problems: Problem[] }>();
  const add = (key: string, at: Mark['at'], problem: Problem): void => {
    const mark = marks.get(key);
    if (mark === undefined) {
      marks.set(key, { at, problems: [problem] });
    } else {
      mark.problems.push(problem);
    }
  };
  const present = new Set(scene.project.parts.map((part) => part.instanceId));
  for (const problem of problems) {
    // What is over is history: it stays on the list, but the bench shows what is.
    if (problem.state === 'earlier') continue;
    const parts = problem.issue.targets.parts.filter((instanceId) => present.has(instanceId));
    if (parts.length > 0) {
      for (const instanceId of parts) add(`part:${instanceId}`, { part: instanceId }, problem);
      continue;
    }
    for (const pin of pinsOf(scene, problem.issue).slice(0, MAX_PIN_MARKS)) {
      const position = scene.pinPosition(pin);
      if (position !== undefined) add(`pin:${pinKey(pin)}`, { pin, position }, problem);
    }
  }
  return [...marks].map(([key, mark]) => ({
    key,
    at: mark.at,
    problems: mark.problems,
    // The list is in order of severity, so the first is the worst.
    severity: mark.problems[0]?.issue.severity ?? 'info',
    live: mark.problems.some((problem) => problem.state === 'now'),
  }));
}
