import type { PinRef } from '@circuit-sim/core';
import type { PartDefinition } from '@circuit-sim/parts';
import {
  buildHoleIndex,
  buildProjectNetlist,
  containsPoint,
  distance,
  isBreadboard,
  partBounds,
  pinPosition,
  type Bounds,
  type HoleIndex,
  type PartInstanceData,
  type PartLookup,
  type Point,
  type Project,
  type ProjectNetlist,
} from '@circuit-sim/sim';

/**
 * Everything about a project that the views and the editor need again and again, worked
 * out once per project. A project is immutable, so the result is cached against it.
 */
export interface Scene {
  readonly project: Project;
  readonly holes: HoleIndex;
  readonly nets: ProjectNetlist;
  /** For each wire: its two ends and the bends between them, as bench positions. */
  readonly wirePoints: ReadonlyMap<string, readonly Point[]>;
  /** Breadboards first, so everything else is drawn and picked on top of them. */
  readonly drawOrder: readonly PartInstanceData[];
  /** For each breadboard: the parts with at least one pin in it. */
  readonly seatedOn: ReadonlyMap<string, ReadonlySet<string>>;
  /** For each part sitting in a breadboard: that breadboard. */
  readonly boardOf: ReadonlyMap<string, string>;
  definitionOf(instance: PartInstanceData): PartDefinition | undefined;
  pinPosition(ref: PinRef): Point | undefined;
}

const cache = new WeakMap<Project, Scene>();

export function sceneOf(project: Project, lookup: PartLookup): Scene {
  const cached = cache.get(project);
  if (cached !== undefined) return cached;

  const byId = new Map(project.parts.map((part) => [part.instanceId, part]));
  const definitionOf = (instance: PartInstanceData): PartDefinition | undefined =>
    lookup(instance.partId)?.definition;
  const positionOf = (ref: PinRef): Point | undefined => {
    const instance = byId.get(ref.instanceId);
    const definition = instance === undefined ? undefined : definitionOf(instance);
    return instance === undefined || definition === undefined
      ? undefined
      : pinPosition(definition, instance, ref.pinId);
  };

  const wirePoints = new Map<string, Point[]>();
  for (const wire of project.wires) {
    const from = positionOf(wire.from);
    const to = positionOf(wire.to);
    if (from !== undefined && to !== undefined) wirePoints.set(wire.id, [from, ...wire.path, to]);
  }

  const nets = buildProjectNetlist(project, lookup);
  const seatedOn = new Map<string, Set<string>>();
  const boardOf = new Map<string, string>();
  for (const { pin, hole } of nets.insertions) {
    const seated = seatedOn.get(hole.instanceId) ?? new Set<string>();
    seated.add(pin.instanceId);
    seatedOn.set(hole.instanceId, seated);
    boardOf.set(pin.instanceId, hole.instanceId);
  }

  const boards: PartInstanceData[] = [];
  const others: PartInstanceData[] = [];
  for (const part of project.parts) {
    const definition = definitionOf(part);
    (definition !== undefined && isBreadboard(definition) ? boards : others).push(part);
  }

  const scene: Scene = {
    project,
    holes: buildHoleIndex(project, lookup),
    nets,
    wirePoints,
    drawOrder: [...boards, ...others],
    seatedOn,
    boardOf,
    definitionOf,
    pinPosition: positionOf,
  };
  cache.set(project, scene);
  return scene;
}

/** What is under a point on the bench. */
export type HitTarget =
  | { readonly kind: 'none' }
  | { readonly kind: 'pin'; readonly ref: PinRef; readonly position: Point }
  | { readonly kind: 'bend'; readonly wireId: string; readonly index: number }
  | { readonly kind: 'wire'; readonly wireId: string }
  | { readonly kind: 'part'; readonly instanceId: string };

export const NO_HIT: HitTarget = { kind: 'none' };

/** Distance from a point to the segment between two others. */
function distanceToSegment(point: Point, a: Point, b: Point): number {
  const lengthSquared = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  if (lengthSquared === 0) return distance(point, a);
  const t = Math.min(
    1,
    Math.max(0, ((point.x - a.x) * (b.x - a.x) + (point.y - a.y) * (b.y - a.y)) / lengthSquared),
  );
  return distance(point, { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
}

export interface HitOptions {
  /** How close to a pin counts as on it, mm. */
  readonly pinRadius: number;
  /** How close to a wire counts as on it, mm. */
  readonly wireTolerance: number;
  /**
   * The part whose body is visibly under the pointer, as the view sees it: its drawing
   * in 2D, its solids in 3D. `null` says the view looked and found none. Left out, the
   * rectangle around each part's drawing is used instead, which is coarser: the corners
   * of a round LED then cover the holes next to it.
   */
  readonly over?: string | null;
}

/**
 * Finds what is under a point. What is drawn on top wins: a bend handle, then the pin of
 * an ordinary part, then a wire, then the body of an ordinary part, then a breadboard
 * hole, then the breadboard itself.
 *
 * Pins, bends, wires and holes are found by distance, so both views agree on them
 * exactly. Only "is the pointer on the body of a part" is left to the view (see
 * `HitOptions.over`), because only the view knows the part's real outline.
 */
export function hitTest(scene: Scene, point: Point, options: HitOptions): HitTarget {
  const { project } = scene;

  for (const wire of project.wires) {
    const index = wire.path.findIndex((bend) => distance(bend, point) <= options.pinRadius);
    if (index >= 0) return { kind: 'bend', wireId: wire.id, index };
  }

  // Pins of ordinary parts, the nearest one.
  let best: { ref: PinRef; position: Point; distance: number } | undefined;
  let body: string | undefined;
  for (const instance of scene.drawOrder) {
    const definition = scene.definitionOf(instance);
    if (definition === undefined) {
      const missing: Bounds = {
        minX: instance.position.x - 2.5,
        minY: instance.position.y - 2.5,
        maxX: instance.position.x + 2.5,
        maxY: instance.position.y + 2.5,
      };
      if (containsPoint(missing, point)) body = instance.instanceId;
      continue;
    }
    if (isBreadboard(definition)) continue;
    const bounds = partBounds(definition, instance);
    if (!containsPoint(bounds, point, options.pinRadius)) continue;
    // The last one drawn is the one on top.
    if (containsPoint(bounds, point)) body = instance.instanceId;
    for (const pin of definition.pins) {
      const position = pinPosition(definition, instance, pin.id);
      if (position === undefined) continue;
      const d = distance(position, point);
      if (d <= options.pinRadius && (best === undefined || d < best.distance)) {
        best = { ref: { instanceId: instance.instanceId, pinId: pin.id }, position, distance: d };
      }
    }
  }
  if (best !== undefined) return { kind: 'pin', ref: best.ref, position: best.position };

  for (const wire of [...project.wires].reverse()) {
    const points = scene.wirePoints.get(wire.id);
    if (points === undefined) continue;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      if (
        a !== undefined &&
        b !== undefined &&
        distanceToSegment(point, a, b) <= options.wireTolerance
      ) {
        return { kind: 'wire', wireId: wire.id };
      }
    }
  }

  if (options.over !== undefined) {
    // The view's answer replaces the rectangles, unless it names a breadboard or nothing real.
    const named = scene.drawOrder.find((instance) => instance.instanceId === options.over);
    const definition = named === undefined ? undefined : scene.definitionOf(named);
    body =
      named === undefined || (definition !== undefined && isBreadboard(definition))
        ? undefined
        : named.instanceId;
  }
  if (body !== undefined) return { kind: 'part', instanceId: body };

  const hole = scene.holes.nearest(point, options.pinRadius);
  if (hole !== undefined) return { kind: 'pin', ref: hole.ref, position: hole.position };

  for (const instance of [...scene.drawOrder].reverse()) {
    const definition = scene.definitionOf(instance);
    if (definition === undefined || !isBreadboard(definition)) continue;
    if (containsPoint(partBounds(definition, instance), point)) {
      return { kind: 'part', instanceId: instance.instanceId };
    }
  }
  return NO_HIT;
}

/** The part a hit belongs to, if any: the part itself, or the owner of the pin. */
export function partOfHit(target: HitTarget): string | undefined {
  if (target.kind === 'part') return target.instanceId;
  if (target.kind === 'pin') return target.ref.instanceId;
  return undefined;
}
