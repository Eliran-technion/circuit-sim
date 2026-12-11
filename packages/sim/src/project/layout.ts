/**
 * Where things are on the bench. All of it is plane geometry in millimetres, shared by
 * the 2D view, the 3D view and the netlist (a pin is connected to a breadboard hole
 * simply by being in it).
 */
import type { PinRef } from '@circuit-sim/core';
import { PIN_GRID_PITCH_MM, type PartDefinition } from '@circuit-sim/parts';
import type { PartInstanceData, PartLookup, Point, Project, Rotation } from './types.ts';

export interface Bounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/** A pin counts as inserted in a hole when it is this close to the hole's centre, mm. */
export const INSERTION_TOLERANCE_MM = 0.3;
/** While dragging, a part jumps into a breadboard when its first pin is this close to a hole, mm. */
export const SNAP_RADIUS_MM = 1.6;

/** Rotates a vector clockwise (as seen on screen, where y points down) about the origin. */
export function rotateVector(vector: Point, rotation: Rotation): Point {
  switch (rotation) {
    case 0:
      return vector;
    case 90:
      return { x: -vector.y, y: vector.x };
    case 180:
      return { x: -vector.x, y: -vector.y };
    case 270:
      return { x: vector.y, y: -vector.x };
  }
}

/** The next quarter turn clockwise. */
export function nextRotation(rotation: Rotation): Rotation {
  return ((rotation + 90) % 360) as Rotation;
}

/** Bench position of a point given in the part's own drawing coordinates (mm from its top-left). */
export function localToBench(
  definition: PartDefinition,
  instance: Pick<PartInstanceData, 'position' | 'rotation'>,
  local: Point,
): Point {
  const { widthMm, heightMm } = definition.visual;
  const rotated = rotateVector(
    { x: local.x - widthMm / 2, y: local.y - heightMm / 2 },
    instance.rotation,
  );
  return { x: instance.position.x + rotated.x, y: instance.position.y + rotated.y };
}

/** Bench position of a pin, or undefined when the part has no such pin. */
export function pinPosition(
  definition: PartDefinition,
  instance: Pick<PartInstanceData, 'position' | 'rotation'>,
  pinId: string,
): Point | undefined {
  const pin = definition.pins.find((candidate) => candidate.id === pinId);
  return pin === undefined ? undefined : localToBench(definition, instance, pin.position);
}

/** The axis-aligned box the part's drawing occupies on the bench. */
export function partBounds(
  definition: PartDefinition,
  instance: Pick<PartInstanceData, 'position' | 'rotation'>,
): Bounds {
  const { widthMm, heightMm } = definition.visual;
  const quarterTurn = instance.rotation === 90 || instance.rotation === 270;
  const halfWidth = (quarterTurn ? heightMm : widthMm) / 2;
  const halfHeight = (quarterTurn ? widthMm : heightMm) / 2;
  return {
    minX: instance.position.x - halfWidth,
    minY: instance.position.y - halfHeight,
    maxX: instance.position.x + halfWidth,
    maxY: instance.position.y + halfHeight,
  };
}

export function containsPoint(bounds: Bounds, point: Point, margin = 0): boolean {
  return (
    point.x >= bounds.minX - margin &&
    point.x <= bounds.maxX + margin &&
    point.y >= bounds.minY - margin &&
    point.y <= bounds.maxY + margin
  );
}

export function boundsOverlap(a: Bounds, b: Bounds): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** The nearest multiple of the 2.54 mm grid. */
export function snapToGrid(value: number): number {
  return Math.round(value / PIN_GRID_PITCH_MM) * PIN_GRID_PITCH_MM;
}

export function isBreadboard(definition: PartDefinition): boolean {
  return definition.model.kind === 'breadboard';
}

export interface Hole {
  readonly ref: PinRef;
  readonly position: Point;
}

/** Every breadboard hole on the bench, searchable by position. */
export class HoleIndex {
  private readonly cells = new Map<string, Hole[]>();
  private static readonly CELL = PIN_GRID_PITCH_MM;

  private static key(cellX: number, cellY: number): string {
    return `${cellX},${cellY}`;
  }

  add(hole: Hole): void {
    const key = HoleIndex.key(
      Math.floor(hole.position.x / HoleIndex.CELL),
      Math.floor(hole.position.y / HoleIndex.CELL),
    );
    const cell = this.cells.get(key);
    if (cell === undefined) {
      this.cells.set(key, [hole]);
    } else {
      cell.push(hole);
    }
  }

  /** The hole closest to `point`, if one lies within `maxDistance`. */
  nearest(point: Point, maxDistance: number): Hole | undefined {
    const cellX = Math.floor(point.x / HoleIndex.CELL);
    const cellY = Math.floor(point.y / HoleIndex.CELL);
    const reach = Math.ceil(maxDistance / HoleIndex.CELL);
    let best: Hole | undefined;
    let bestDistance = maxDistance;
    for (let dx = -reach; dx <= reach; dx++) {
      for (let dy = -reach; dy <= reach; dy++) {
        for (const hole of this.cells.get(HoleIndex.key(cellX + dx, cellY + dy)) ?? []) {
          const d = distance(hole.position, point);
          if (d <= bestDistance) {
            best = hole;
            bestDistance = d;
          }
        }
      }
    }
    return best;
  }
}

/** Indexes the holes of every breadboard in the project, except those in `exclude`. */
export function buildHoleIndex(
  project: Pick<Project, 'parts'>,
  lookup: PartLookup,
  exclude: ReadonlySet<string> = new Set(),
): HoleIndex {
  const index = new HoleIndex();
  for (const instance of project.parts) {
    if (exclude.has(instance.instanceId)) continue;
    const definition = lookup(instance.partId)?.definition;
    if (definition === undefined || !isBreadboard(definition)) continue;
    for (const pin of definition.pins) {
      index.add({
        ref: { instanceId: instance.instanceId, pinId: pin.id },
        position: localToBench(definition, instance, pin.position),
      });
    }
  }
  return index;
}

export interface Insertion {
  /** The pin of a part... */
  readonly pin: PinRef;
  /** ...and the breadboard hole it sits in. */
  readonly hole: PinRef;
}

/** Which part pins are plugged into which breadboard holes, judged by position alone. */
export function findInsertions(project: Pick<Project, 'parts'>, lookup: PartLookup): Insertion[] {
  const holes = buildHoleIndex(project, lookup);
  const insertions: Insertion[] = [];
  for (const instance of project.parts) {
    const definition = lookup(instance.partId)?.definition;
    if (definition === undefined || isBreadboard(definition)) continue;
    for (const pin of definition.pins) {
      const hole = holes.nearest(
        localToBench(definition, instance, pin.position),
        INSERTION_TOLERANCE_MM,
      );
      if (hole !== undefined) {
        insertions.push({
          pin: { instanceId: instance.instanceId, pinId: pin.id },
          hole: hole.ref,
        });
      }
    }
  }
  return insertions;
}

/**
 * Where a part being dragged to `position` should actually land. If its first pin is
 * near a breadboard hole the part jumps so the pin sits exactly in it; otherwise the
 * first pin goes to the nearest point of the 2.54 mm grid.
 */
export function snapPartPosition(
  definition: PartDefinition,
  instance: Pick<PartInstanceData, 'position' | 'rotation'>,
  holes: HoleIndex,
): { position: Point; inserted: boolean } {
  const anchorPin = definition.pins[0];
  if (anchorPin === undefined) return { position: instance.position, inserted: false };
  const anchor = localToBench(definition, instance, anchorPin.position);
  const plugsIn = definition.visual.placement?.breadboard === true && !isBreadboard(definition);
  const hole = plugsIn ? holes.nearest(anchor, SNAP_RADIUS_MM) : undefined;
  const target = hole?.position ?? { x: snapToGrid(anchor.x), y: snapToGrid(anchor.y) };
  return {
    position: {
      x: instance.position.x + target.x - anchor.x,
      y: instance.position.y + target.y - anchor.y,
    },
    inserted: hole !== undefined,
  };
}
