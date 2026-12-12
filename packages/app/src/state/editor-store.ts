import type { PinRef } from '@circuit-sim/core';
import type { Scalar } from '@circuit-sim/parts';
import {
  ProjectEditError,
  addPart,
  addWire,
  boundsOverlap,
  buildHoleIndex,
  createProject,
  defaultWireColor,
  distance,
  duplicateParts,
  isBreadboard,
  moveParts,
  nextRotation,
  partBounds,
  removeParts,
  removeWires,
  renameProject,
  setRealisticDamage,
  setFirmware,
  setPanelPin,
  setPartControl,
  rotateVector,
  samePin,
  setPartProperty,
  snapPartPosition,
  snapToGrid,
  updateWire,
  type FirmwareData,
  type PanelField,
  type Point,
  type Project,
  type Rotation,
  type WireData,
} from '@circuit-sim/sim';
import { create } from 'zustand';
import {
  NO_HIT,
  hitTest,
  partOfHit,
  sceneOf,
  type HitOptions,
  type HitTarget,
} from '../editor/scene.ts';
import { lookupPart } from '../library/catalog.ts';

/** What the pointer is in the middle of doing. */
export type Mode =
  | { readonly kind: 'idle' }
  /** A part picked from the library follows the pointer until it is dropped. */
  | {
      readonly kind: 'placing';
      readonly partId: string;
      readonly rotation: Rotation;
      readonly position: Point | null;
    }
  /** The button is down but the pointer has not moved far enough to count as a drag. */
  | {
      readonly kind: 'pressing';
      readonly start: Point;
      readonly target: HitTarget;
      readonly shift: boolean;
    }
  | {
      readonly kind: 'dragging';
      readonly start: Point;
      readonly anchorId: string;
      readonly ids: ReadonlySet<string>;
      /** The project before the drag, to measure from and to go back to on Escape. */
      readonly origin: Project;
      readonly moved: boolean;
    }
  | {
      readonly kind: 'marquee';
      readonly start: Point;
      readonly current: Point;
      readonly additive: boolean;
    }
  /** A wire has its first end on a pin; the next pin clicked finishes it. */
  | {
      readonly kind: 'wiring';
      readonly from: PinRef;
      readonly bends: readonly Point[];
      readonly pointer: Point;
      /**
       * True while the wire is being pulled out of a hole with the button held down;
       * letting go on a pin then finishes it. False once it is drawn click by click.
       */
      readonly pulling: boolean;
    }
  | {
      readonly kind: 'bending';
      readonly wireId: string;
      readonly index: number;
      readonly origin: Project;
    };

const IDLE: Mode = { kind: 'idle' };
const EMPTY: ReadonlySet<string> = new Set();

/**
 * What holding the button down and moving would do, starting on a given target:
 * move a bend, pull a wire out of a breadboard hole, drag parts, draw a selection box,
 * or nothing.
 */
export type PressAction = 'bend' | 'wire' | 'drag' | 'marquee' | 'none';

/** The part whose body the view sees under the pointer; see `HitOptions.over`. */
export type Over = string | null | undefined;

export interface PointerModifiers {
  readonly shift: boolean;
  readonly over?: Over;
}

export interface EditorState {
  readonly project: Project;
  readonly past: readonly Project[];
  readonly future: readonly Project[];
  readonly selectedParts: ReadonlySet<string>;
  readonly selectedWires: ReadonlySet<string>;
  readonly mode: Mode;
  /** What the pointer is over while nothing else is going on. */
  readonly hover: HitTarget;
  /** Size of one screen pixel on the bench, mm. The active view keeps it up to date. */
  readonly pixelSize: number;
  /** A message for the user about the last thing that could not be done. */
  readonly notice: string | null;

  // Pointer, in bench coordinates. Both the 2D and the 3D view feed these.
  pointerDown(point: Point, modifiers: PointerModifiers): void;
  pointerMove(point: Point, over?: Over): void;
  pointerUp(point: Point): void;
  pointerLeave(): void;
  setPixelSize(millimetresPerPixel: number): void;
  /** What a press at this bench position would land on. */
  targetAt(point: Point, over?: Over): HitTarget;
  /** What a drag starting at this bench position would do. */
  pressActionAt(point: Point, over?: Over): PressAction;

  // Commands.
  startPlacing(partId: string): void;
  cancel(): void;
  deleteSelection(): void;
  rotateSelection(): void;
  duplicateSelection(): void;
  copySelection(): void;
  paste(): void;
  selectAll(): void;
  undo(): void;
  redo(): void;
  removeLastBend(): void;
  setProperty(instanceId: string, propertyId: string, value: Scalar): void;
  /**
   * Operates a control of a part: turns a knob, presses a button. This is using the
   * circuit, not editing it, so it is not a step that undo goes back over.
   */
  setControl(instanceId: string, controlId: string, value: Scalar): void;
  /** One field of a board pin in the pin panel (SPEC 7.3). */
  setPanelPin(instanceId: string, pinId: string, field: PanelField, value: Scalar): void;
  /** The project's code, compiled program, mode and board (SPEC 7.2). */
  setFirmware(firmware: FirmwareData): void;
  setWireColor(wireId: string, color: string): void;
  rename(name: string): void;
  /** SPEC 11, "Realistic damage": whether overstressed parts fail, or only complain. */
  setRealisticDamage(on: boolean): void;
  /** Selects exactly these parts and wires, ending whatever was going on. */
  select(parts: Iterable<string>, wires?: Iterable<string>): void;
  /** Replaces the whole project: a new one, one opened from a file, one restored at start-up. */
  loadProject(project: Project): void;
  dismissNotice(): void;
}

function newProjectId(): string {
  return globalThis.crypto.randomUUID();
}

const PASTE_OFFSET: Point = { x: 5.08, y: 5.08 };

interface Clipboard {
  readonly project: Project;
  readonly parts: readonly string[];
}
let clipboard: Clipboard | null = null;

/** Pin radius and wire tolerance for picking, scaled so they are never smaller than a few pixels. */
function hitOptions(pixelSize: number): HitOptions {
  // Never smaller than a few pixels, never so large that a pin swallows the part it is on.
  return {
    pinRadius: Math.min(1.2, Math.max(0.9, 5 * pixelSize)),
    wireTolerance: Math.min(1, Math.max(0.6, 4 * pixelSize)),
  };
}

/** Parts that move together: the given ones, plus whatever sits in a breadboard among them. */
function withSeatedParts(project: Project, ids: ReadonlySet<string>): Set<string> {
  const scene = sceneOf(project, lookupPart);
  const all = new Set(ids);
  for (const id of ids) {
    for (const seated of scene.seatedOn.get(id) ?? []) all.add(seated);
  }
  return all;
}

/** Shifts the bend points of the wires that run entirely between the given parts. */
function moveBends(
  project: Project,
  ids: ReadonlySet<string>,
  transform: (point: Point) => Point,
): Project {
  const moves = (wire: WireData): boolean =>
    wire.path.length > 0 && ids.has(wire.from.instanceId) && ids.has(wire.to.instanceId);
  if (!project.wires.some(moves)) return project;
  return {
    ...project,
    wires: project.wires.map((wire) =>
      moves(wire) ? { ...wire, path: wire.path.map(transform) } : wire,
    ),
  };
}

export const useEditorStore = create<EditorState>()((set, get) => {
  /** Makes `next` the project, remembering the current one for undo. */
  const commit = (next: Project, extra: Partial<EditorState> = {}): void => {
    const { project, past } = get();
    if (next === project) {
      set(extra);
      return;
    }
    set({ project: next, past: [...past, project], future: [], ...extra });
  };

  /** Runs an edit; a refused edit becomes a notice instead of an exception. */
  const attempt = (edit: () => void): void => {
    try {
      edit();
    } catch (error) {
      if (!(error instanceof ProjectEditError)) throw error;
      set({ notice: error.message, mode: IDLE });
    }
  };

  const hit = (point: Point, over: Over): HitTarget => {
    const { project, pixelSize } = get();
    const options = hitOptions(pixelSize);
    return hitTest(
      sceneOf(project, lookupPart),
      point,
      over === undefined ? options : { ...options, over },
    );
  };

  /**
   * A breadboard is nearly all holes, and the parts on it are what one usually wants to
   * get hold of. So a breadboard moves only once it has been selected; before that, a
   * drag from one of its holes pulls out a wire and a drag from its surface draws a
   * selection box. Everything else moves as soon as it is dragged, even by a pin.
   */
  const pressAction = (target: HitTarget): PressAction => {
    if (target.kind === 'bend') return 'bend';
    if (target.kind === 'wire') return 'none';
    if (target.kind === 'none') return 'marquee';
    const { project, selectedParts } = get();
    const instanceId = partOfHit(target);
    const instance = project.parts.find((part) => part.instanceId === instanceId);
    const definition = instance === undefined ? undefined : lookupPart(instance.partId)?.definition;
    const board = definition !== undefined && isBreadboard(definition);
    if (!board || (instanceId !== undefined && selectedParts.has(instanceId))) return 'drag';
    return target.kind === 'pin' ? 'wire' : 'marquee';
  };

  const ghostPosition = (partId: string, rotation: Rotation, point: Point): Point => {
    const definition = lookupPart(partId)?.definition;
    if (definition === undefined) return point;
    const holes = sceneOf(get().project, lookupPart).holes;
    return snapPartPosition(definition, { position: point, rotation }, holes).position;
  };

  return {
    project: createProject(newProjectId()),
    past: [],
    future: [],
    selectedParts: EMPTY,
    selectedWires: EMPTY,
    mode: IDLE,
    hover: NO_HIT,
    pixelSize: 0.25,
    notice: null,

    targetAt: (point, over) => hit(point, over),

    pressActionAt: (point, over) => pressAction(hit(point, over)),

    setPixelSize: (millimetresPerPixel) => {
      if (millimetresPerPixel > 0 && millimetresPerPixel !== get().pixelSize) {
        set({ pixelSize: millimetresPerPixel });
      }
    },

    pointerDown: (point, modifiers) => {
      const { mode, project } = get();
      if (mode.kind === 'placing') {
        const definition = lookupPart(mode.partId)?.definition;
        if (definition === undefined) return;
        const position = ghostPosition(mode.partId, mode.rotation, point);
        const added = addPart(project, definition, position, { rotation: mode.rotation });
        commit(added.project, {
          // Holding Shift keeps the part in hand, to place several in a row.
          mode: modifiers.shift ? { ...mode, position } : IDLE,
          // A new part is selected, ready for its properties. Not a breadboard: it has
          // none, and a selected breadboard moves when its holes are dragged.
          selectedParts: isBreadboard(definition) ? EMPTY : new Set([added.instanceId]),
          selectedWires: EMPTY,
        });
        return;
      }
      if (mode.kind === 'wiring') {
        const target = hit(point, modifiers.over);
        if (target.kind !== 'pin') {
          const bend = { x: snapToGrid(point.x), y: snapToGrid(point.y) };
          set({ mode: { ...mode, bends: [...mode.bends, bend], pointer: point } });
          return;
        }
        if (samePin(target.ref, mode.from)) {
          set({ mode: IDLE });
          return;
        }
        attempt(() => {
          const color = defaultWireColor(project, lookupPart, mode.from, target.ref);
          const added = addWire(project, mode.from, target.ref, color, mode.bends);
          commit(added.project, {
            mode: IDLE,
            selectedParts: EMPTY,
            selectedWires: new Set([added.wireId]),
          });
        });
        return;
      }
      set({
        mode: {
          kind: 'pressing',
          start: point,
          target: hit(point, modifiers.over),
          shift: modifiers.shift,
        },
        notice: null,
      });
    },

    pointerMove: (point, over) => {
      const state = get();
      const { mode } = state;
      switch (mode.kind) {
        case 'idle': {
          const target = hit(point, over);
          const previous = state.hover;
          const same =
            target.kind === previous.kind && JSON.stringify(target) === JSON.stringify(previous);
          if (!same) set({ hover: target });
          return;
        }
        case 'placing':
          set({ mode: { ...mode, position: ghostPosition(mode.partId, mode.rotation, point) } });
          return;
        case 'wiring':
          set({ mode: { ...mode, pointer: point }, hover: hit(point, mode.pulling ? null : over) });
          return;
        case 'marquee':
          set({ mode: { ...mode, current: point } });
          return;
        case 'pressing': {
          if (distance(mode.start, point) < 4 * state.pixelSize) return;
          const { target } = mode;
          const action = pressAction(target);
          if (action === 'none') return;
          if (action === 'bend' && target.kind === 'bend') {
            set({
              mode: {
                kind: 'bending',
                wireId: target.wireId,
                index: target.index,
                origin: state.project,
              },
            });
            return;
          }
          if (action === 'wire' && target.kind === 'pin') {
            set({
              mode: { kind: 'wiring', from: target.ref, bends: [], pointer: point, pulling: true },
              selectedParts: EMPTY,
              selectedWires: EMPTY,
              // Bodies are not looked at while pulling: the wire is aimed at pins and holes.
              hover: hit(point, null),
            });
            return;
          }
          const anchorId = partOfHit(target);
          if (action === 'marquee' || anchorId === undefined) {
            set({
              mode: { kind: 'marquee', start: mode.start, current: point, additive: mode.shift },
            });
            return;
          }
          // Dragging something that is not selected selects it first.
          const selected = state.selectedParts.has(anchorId)
            ? state.selectedParts
            : new Set(mode.shift ? [...state.selectedParts, anchorId] : [anchorId]);
          set({
            selectedParts: selected,
            selectedWires: state.selectedParts.has(anchorId) ? state.selectedWires : EMPTY,
            hover: NO_HIT,
            mode: {
              kind: 'dragging',
              start: mode.start,
              anchorId,
              ids: withSeatedParts(state.project, selected),
              origin: state.project,
              moved: false,
            },
          });
          return;
        }
        case 'dragging': {
          const anchor = mode.origin.parts.find((part) => part.instanceId === mode.anchorId);
          const definition =
            anchor === undefined ? undefined : lookupPart(anchor.partId)?.definition;
          if (anchor === undefined || definition === undefined) return;
          const wanted = {
            x: anchor.position.x + point.x - mode.start.x,
            y: anchor.position.y + point.y - mode.start.y,
          };
          // The part under the pointer decides where the whole group snaps to.
          const holes = buildHoleIndex(mode.origin, lookupPart, mode.ids);
          const snapped = snapPartPosition(
            definition,
            { position: wanted, rotation: anchor.rotation },
            holes,
          ).position;
          const delta = { x: snapped.x - anchor.position.x, y: snapped.y - anchor.position.y };
          const moved = moveBends(moveParts(mode.origin, mode.ids, delta), mode.ids, (bend) => ({
            x: bend.x + delta.x,
            y: bend.y + delta.y,
          }));
          set({
            project: moved,
            mode: { ...mode, moved: mode.moved || delta.x !== 0 || delta.y !== 0 },
          });
          return;
        }
        case 'bending': {
          const wire = mode.origin.wires.find((candidate) => candidate.id === mode.wireId);
          if (wire === undefined) return;
          const path = wire.path.map((bend, index) =>
            index === mode.index ? { x: snapToGrid(point.x), y: snapToGrid(point.y) } : bend,
          );
          set({ project: updateWire(mode.origin, mode.wireId, { path }) });
          return;
        }
      }
    },

    pointerUp: (point) => {
      const state = get();
      const { mode } = state;
      switch (mode.kind) {
        case 'pressing': {
          // The button went down and up in one place: a click.
          const { target, shift } = mode;
          const toggle = (set_: ReadonlySet<string>, id: string): Set<string> => {
            const next = new Set(shift ? set_ : []);
            if (shift && set_.has(id)) {
              next.delete(id);
            } else {
              next.add(id);
            }
            return next;
          };
          if (target.kind === 'pin') {
            set({
              mode: { kind: 'wiring', from: target.ref, bends: [], pointer: point, pulling: false },
              selectedParts: EMPTY,
              selectedWires: EMPTY,
            });
          } else if (target.kind === 'part') {
            set({
              mode: IDLE,
              selectedParts: toggle(state.selectedParts, target.instanceId),
              selectedWires: shift ? state.selectedWires : EMPTY,
            });
          } else if (target.kind === 'wire' || target.kind === 'bend') {
            set({
              mode: IDLE,
              selectedWires: toggle(state.selectedWires, target.wireId),
              selectedParts: shift ? state.selectedParts : EMPTY,
            });
          } else {
            set({
              mode: IDLE,
              selectedParts: shift ? state.selectedParts : EMPTY,
              selectedWires: shift ? state.selectedWires : EMPTY,
            });
          }
          return;
        }
        case 'wiring': {
          if (!mode.pulling) return;
          const target = hit(point, null);
          if (target.kind !== 'pin' || samePin(target.ref, mode.from)) {
            // Let go over nothing: the wire stays in hand and goes on click by click.
            set({ mode: { ...mode, pointer: point, pulling: false } });
            return;
          }
          attempt(() => {
            const color = defaultWireColor(state.project, lookupPart, mode.from, target.ref);
            const added = addWire(state.project, mode.from, target.ref, color, mode.bends);
            commit(added.project, {
              mode: IDLE,
              selectedParts: EMPTY,
              selectedWires: new Set([added.wireId]),
            });
          });
          return;
        }
        case 'dragging':
        case 'bending': {
          const moved = state.project;
          const changed = mode.kind === 'bending' ? moved !== mode.origin : mode.moved;
          // Put the pre-drag project back for a moment so that commit() records it for undo.
          set({ project: mode.origin, mode: IDLE });
          if (changed) commit(moved);
          return;
        }
        case 'marquee': {
          const box = {
            minX: Math.min(mode.start.x, mode.current.x),
            minY: Math.min(mode.start.y, mode.current.y),
            maxX: Math.max(mode.start.x, mode.current.x),
            maxY: Math.max(mode.start.y, mode.current.y),
          };
          const scene = sceneOf(state.project, lookupPart);
          const inside = new Set(mode.additive ? state.selectedParts : []);
          for (const part of state.project.parts) {
            const definition = scene.definitionOf(part);
            // A breadboard is only picked up by a box that swallows it whole; otherwise
            // selecting the parts on it would always take the board along.
            if (definition === undefined) continue;
            const bounds = partBounds(definition, part);
            const whole =
              bounds.minX >= box.minX &&
              bounds.maxX <= box.maxX &&
              bounds.minY >= box.minY &&
              bounds.maxY <= box.maxY;
            if (isBreadboard(definition) ? whole : boundsOverlap(bounds, box))
              inside.add(part.instanceId);
          }
          set({
            mode: IDLE,
            selectedParts: inside,
            selectedWires: mode.additive ? state.selectedWires : EMPTY,
          });
          return;
        }
        default:
          return;
      }
    },

    pointerLeave: () => {
      const { mode } = get();
      if (mode.kind === 'idle') set({ hover: NO_HIT });
      if (mode.kind === 'placing') set({ mode: { ...mode, position: null } });
    },

    startPlacing: (partId) => {
      if (lookupPart(partId) === undefined) return;
      set({
        mode: { kind: 'placing', partId, rotation: 0, position: null },
        selectedParts: EMPTY,
        selectedWires: EMPTY,
        hover: NO_HIT,
      });
    },

    cancel: () => {
      const { mode } = get();
      if (mode.kind === 'dragging' || mode.kind === 'bending') {
        set({ project: mode.origin, mode: IDLE });
      } else if (mode.kind !== 'idle') {
        set({ mode: IDLE });
      } else {
        set({ selectedParts: EMPTY, selectedWires: EMPTY, notice: null });
      }
    },

    removeLastBend: () => {
      const { mode } = get();
      if (mode.kind === 'wiring' && mode.bends.length > 0) {
        set({ mode: { ...mode, bends: mode.bends.slice(0, -1) } });
      }
    },

    deleteSelection: () => {
      const { project, selectedParts, selectedWires } = get();
      if (selectedParts.size === 0 && selectedWires.size === 0) return;
      commit(removeWires(removeParts(project, selectedParts), selectedWires), {
        selectedParts: EMPTY,
        selectedWires: EMPTY,
        hover: NO_HIT,
      });
    },

    rotateSelection: () => {
      const { mode, project, selectedParts } = get();
      if (mode.kind === 'placing') {
        const rotation = nextRotation(mode.rotation);
        const position =
          mode.position === null ? null : ghostPosition(mode.partId, rotation, mode.position);
        set({ mode: { ...mode, rotation, position } });
        return;
      }
      if (selectedParts.size === 0) return;
      const scene = sceneOf(project, lookupPart);
      const board = project.parts.find((part) => {
        const definition = scene.definitionOf(part);
        return (
          selectedParts.has(part.instanceId) && definition !== undefined && isBreadboard(definition)
        );
      });
      const group = withSeatedParts(project, selectedParts);
      if (board !== undefined) {
        // A breadboard turns with everything on it, about its own centre.
        const pivot = board.position;
        const turn = (point: Point): Point => {
          const rotated = rotateVector({ x: point.x - pivot.x, y: point.y - pivot.y }, 90);
          return { x: pivot.x + rotated.x, y: pivot.y + rotated.y };
        };
        const parts = project.parts.map((part) =>
          group.has(part.instanceId)
            ? { ...part, position: turn(part.position), rotation: nextRotation(part.rotation) }
            : part,
        );
        commit(moveBends({ ...project, parts }, group, turn));
        return;
      }
      // Otherwise each part turns about its own centre and settles back into its holes.
      const holes = buildHoleIndex(project, lookupPart, selectedParts);
      const parts = project.parts.map((part) => {
        const definition = scene.definitionOf(part);
        if (!selectedParts.has(part.instanceId) || definition === undefined) return part;
        if (definition.visual.placement?.rotatable === false) return part;
        const rotation = nextRotation(part.rotation);
        return {
          ...part,
          rotation,
          position: snapPartPosition(definition, { position: part.position, rotation }, holes)
            .position,
        };
      });
      commit({ ...project, parts });
    },

    duplicateSelection: () => {
      const { project, selectedParts } = get();
      if (selectedParts.size === 0) return;
      const copy = duplicateParts(project, [...selectedParts], PASTE_OFFSET, lookupPart);
      commit(copy.project, { selectedParts: new Set(copy.instanceIds), selectedWires: EMPTY });
    },

    copySelection: () => {
      const { project, selectedParts } = get();
      if (selectedParts.size > 0) clipboard = { project, parts: [...selectedParts] };
    },

    paste: () => {
      if (clipboard === null) return;
      const { project } = get();
      // Copy within the project the parts came from, then carry the copies over.
      const copy = duplicateParts(clipboard.project, clipboard.parts, PASTE_OFFSET, lookupPart);
      const copied = new Set(copy.instanceIds);
      let next = project;
      const renamed = new Map<string, string>();
      for (const part of copy.project.parts) {
        if (!copied.has(part.instanceId)) continue;
        const definition = lookupPart(part.partId)?.definition;
        if (definition === undefined) continue;
        const added = addPart(next, definition, part.position, {
          rotation: part.rotation,
          props: part.props,
        });
        renamed.set(part.instanceId, added.instanceId);
        next = added.project;
      }
      for (const wire of copy.project.wires) {
        const from = renamed.get(wire.from.instanceId);
        const to = renamed.get(wire.to.instanceId);
        if (from === undefined || to === undefined) continue;
        next = addWire(
          next,
          { instanceId: from, pinId: wire.from.pinId },
          { instanceId: to, pinId: wire.to.pinId },
          wire.color,
          wire.path,
        ).project;
      }
      // Paste again and the next copy lands a step further on.
      clipboard = { project: copy.project, parts: copy.instanceIds };
      commit(next, { selectedParts: new Set(renamed.values()), selectedWires: EMPTY });
    },

    selectAll: () => {
      const { project } = get();
      set({
        selectedParts: new Set(project.parts.map((part) => part.instanceId)),
        selectedWires: new Set(project.wires.map((wire) => wire.id)),
      });
    },

    undo: () => {
      const { past, future, project, mode } = get();
      const previous = past[past.length - 1];
      if (previous === undefined || mode.kind === 'dragging' || mode.kind === 'bending') return;
      set({
        project: previous,
        past: past.slice(0, -1),
        future: [project, ...future],
        selectedParts: EMPTY,
        selectedWires: EMPTY,
        hover: NO_HIT,
        mode: IDLE,
      });
    },

    redo: () => {
      const { past, future, project, mode } = get();
      const [next, ...rest] = future;
      if (next === undefined || mode.kind === 'dragging' || mode.kind === 'bending') return;
      set({
        project: next,
        past: [...past, project],
        future: rest,
        selectedParts: EMPTY,
        selectedWires: EMPTY,
        hover: NO_HIT,
        mode: IDLE,
      });
    },

    setProperty: (instanceId, propertyId, value) => {
      attempt(() => {
        commit(setPartProperty(get().project, instanceId, propertyId, value, lookupPart));
      });
    },

    setControl: (instanceId, controlId, value) => {
      attempt(() => {
        const { project } = get();
        const next = setPartControl(project, instanceId, controlId, value, lookupPart);
        if (next !== project) set({ project: next });
      });
    },

    setPanelPin: (instanceId, pinId, field, value) => {
      attempt(() => {
        const { project } = get();
        // Like a control: the setting of the bench while it runs, not an edit to undo.
        const next = setPanelPin(project, instanceId, pinId, field, value, lookupPart);
        if (next !== project) set({ project: next });
      });
    },

    setFirmware: (firmware) => {
      // The code editor keeps its own undo; the bench's undo is for the bench.
      const { project } = get();
      const next = setFirmware(project, firmware);
      if (next !== project) set({ project: next });
    },

    setWireColor: (wireId, color) => {
      attempt(() => {
        commit(updateWire(get().project, wireId, { color }));
      });
    },

    rename: (name) => {
      commit(renameProject(get().project, name));
    },

    setRealisticDamage: (on) => {
      commit(setRealisticDamage(get().project, on));
    },

    select: (parts, wires = []) => {
      const { project } = get();
      const partIds = new Set(project.parts.map((part) => part.instanceId));
      const wireIds = new Set(project.wires.map((wire) => wire.id));
      get().cancel();
      set({
        selectedParts: new Set([...parts].filter((id) => partIds.has(id))),
        selectedWires: new Set([...wires].filter((id) => wireIds.has(id))),
      });
    },

    loadProject: (project) => {
      set({
        project,
        past: [],
        future: [],
        selectedParts: EMPTY,
        selectedWires: EMPTY,
        mode: IDLE,
        hover: NO_HIT,
        notice: null,
      });
    },

    dismissNotice: () => {
      set({ notice: null });
    },
  };
});

/** A fresh, empty project with an id of its own. */
export function newProject(): Project {
  return createProject(newProjectId());
}
