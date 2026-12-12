/**
 * Every way a project can be edited, as functions from one project to the next. They
 * never modify their input, so the editor can keep the old project for undo.
 */
import { parsePinKey, type PinRef } from '@circuit-sim/core';
import type { PartDefinition, PinType, Scalar } from '@circuit-sim/parts';
import { nextRotation } from './layout.ts';
import { buildProjectNetlist } from './netlist.ts';
import {
  PANEL_CONTROL,
  samePin,
  type FirmwareData,
  type PanelField,
  type PartInstanceData,
  type PartLookup,
  type Point,
  type Project,
  type WireData,
} from './types.ts';

/** Thrown when an edit makes no sense: an unknown part, a wire from a pin to itself. */
export class ProjectEditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProjectEditError';
  }
}

/** Letters a part's reference starts with, as on a schematic: R1, C2, LED3. */
export function referencePrefix(definition: PartDefinition): string {
  const { id } = definition;
  const tags = definition.meta.tags ?? [];
  if (definition.model.kind === 'breadboard') return 'BB';
  if (id.startsWith('resistor')) return 'R';
  if (id.startsWith('potentiometer')) return 'RV';
  if (id.startsWith('capacitor')) return 'C';
  if (id.startsWith('inductor')) return 'L';
  if (id.startsWith('led')) return 'LED';
  if (id.startsWith('diode') || id.startsWith('zener')) return 'D';
  if (definition.model.kind === 'instrument') {
    const names: Readonly<Record<string, string>> = {
      'power-supply': 'PS',
      'signal-generator': 'FG',
      multimeter: 'DMM',
      oscilloscope: 'OSC',
    };
    return names[definition.model.instrument] ?? 'M';
  }
  if (tags.includes('battery')) return 'BAT';
  if (tags.includes('motor')) return 'MOT';
  if (tags.includes('transistor')) return 'Q';
  switch (definition.meta.category) {
    case 'switches-input':
      return 'SW';
    case 'power':
      return 'PS';
    case 'instruments':
      return 'M';
    case 'connectors':
      return 'J';
    default:
      return 'U';
  }
}

/** The first of `prefix1`, `prefix2`, ... that is not in `taken`. */
export function nextId(prefix: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  for (let n = 1; ; n++) {
    const candidate = `${prefix}${n}`;
    if (!used.has(candidate)) return candidate;
  }
}

function withParts(project: Project, parts: readonly PartInstanceData[]): Project {
  return { ...project, parts };
}

function requirePart(project: Project, instanceId: string): PartInstanceData {
  const instance = project.parts.find((candidate) => candidate.instanceId === instanceId);
  if (instance === undefined) throw new ProjectEditError(`There is no part "${instanceId}".`);
  return instance;
}

/** Places a new part on the bench and returns the project with it, and its reference. */
export function addPart(
  project: Project,
  definition: PartDefinition,
  position: Point,
  options: {
    rotation?: PartInstanceData['rotation'];
    props?: Readonly<Record<string, Scalar>>;
  } = {},
): { project: Project; instanceId: string } {
  const instanceId = nextId(
    referencePrefix(definition),
    project.parts.map((part) => part.instanceId),
  );
  const instance: PartInstanceData = {
    instanceId,
    partId: definition.id,
    partVersion: definition.version,
    position,
    rotation: options.rotation ?? 0,
    props: options.props ?? {},
    controlValues: {},
    damageState: 'ok',
  };
  return { project: withParts(project, [...project.parts, instance]), instanceId };
}

/** Moves parts by a vector. */
export function moveParts(
  project: Project,
  instanceIds: ReadonlySet<string>,
  delta: Point,
): Project {
  if (delta.x === 0 && delta.y === 0) return project;
  return withParts(
    project,
    project.parts.map((part) =>
      instanceIds.has(part.instanceId)
        ? { ...part, position: { x: part.position.x + delta.x, y: part.position.y + delta.y } }
        : part,
    ),
  );
}

/** Turns each part a quarter turn clockwise about its own centre, if it may be rotated. */
export function rotateParts(
  project: Project,
  instanceIds: ReadonlySet<string>,
  lookup: PartLookup,
): Project {
  return withParts(
    project,
    project.parts.map((part) => {
      if (!instanceIds.has(part.instanceId)) return part;
      const rotatable = lookup(part.partId)?.definition.visual.placement?.rotatable ?? true;
      return rotatable ? { ...part, rotation: nextRotation(part.rotation) } : part;
    }),
  );
}

/** Removes parts, and the wires that end on them. */
export function removeParts(project: Project, instanceIds: ReadonlySet<string>): Project {
  if (instanceIds.size === 0) return project;
  return {
    ...project,
    parts: project.parts.filter((part) => !instanceIds.has(part.instanceId)),
    wires: project.wires.filter(
      (wire) => !instanceIds.has(wire.from.instanceId) && !instanceIds.has(wire.to.instanceId),
    ),
  };
}

/**
 * Copies parts, shifted by `offset`, together with the wires that run between them.
 * Returns the references of the copies in the order of `instanceIds`.
 */
export function duplicateParts(
  project: Project,
  instanceIds: readonly string[],
  offset: Point,
  lookup: PartLookup,
): { project: Project; instanceIds: string[] } {
  const renamed = new Map<string, string>();
  const taken = project.parts.map((part) => part.instanceId);
  const copies: PartInstanceData[] = [];
  for (const instanceId of instanceIds) {
    const original = requirePart(project, instanceId);
    const definition = lookup(original.partId)?.definition;
    const prefix = definition === undefined ? 'U' : referencePrefix(definition);
    const copyId = nextId(prefix, taken);
    taken.push(copyId);
    renamed.set(instanceId, copyId);
    copies.push({
      ...original,
      instanceId: copyId,
      position: { x: original.position.x + offset.x, y: original.position.y + offset.y },
      damageState: 'ok',
    });
  }
  const wireIds = project.wires.map((wire) => wire.id);
  const wires: WireData[] = [];
  for (const wire of project.wires) {
    const from = renamed.get(wire.from.instanceId);
    const to = renamed.get(wire.to.instanceId);
    if (from === undefined || to === undefined) continue;
    const id = nextId('w', wireIds);
    wireIds.push(id);
    wires.push({
      ...wire,
      id,
      from: { instanceId: from, pinId: wire.from.pinId },
      to: { instanceId: to, pinId: wire.to.pinId },
      path: wire.path.map((point) => ({ x: point.x + offset.x, y: point.y + offset.y })),
    });
  }
  return {
    project: {
      ...project,
      parts: [...project.parts, ...copies],
      wires: [...project.wires, ...wires],
    },
    instanceIds: instanceIds.map((instanceId) => renamed.get(instanceId) ?? instanceId),
  };
}

/** Colours a new wire may get, in the order they are handed out. */
export const WIRE_COLORS = [
  '#1565c0',
  '#2e7d32',
  '#f9a825',
  '#ef6c00',
  '#6a1b9a',
  '#00838f',
  '#ad1457',
  '#5d4037',
] as const;
export const SUPPLY_WIRE_COLOR = '#d32f2f';
export const GROUND_WIRE_COLOR = '#212121';

/**
 * The colour a new wire gets (SPEC 12: "auto colour by net role"): black when either end
 * is already on a net with a ground pin, red when on a net with a supply pin, otherwise
 * the next of a cycle of colours. The net counts, not just the two pins, so a jumper
 * from a breadboard rail the battery feeds is red as well.
 */
export function defaultWireColor(
  project: Project,
  lookup: PartLookup,
  from: PinRef,
  to: PinRef,
): string {
  const definitions = new Map<string, PartDefinition | undefined>(
    project.parts.map((part) => [part.instanceId, lookup(part.partId)?.definition]),
  );
  const nets = buildProjectNetlist(project, lookup);
  const types = new Set<PinType>();
  for (const end of [from, to]) {
    for (const key of nets.pinsOnNetOf(end)) {
      const { instanceId, pinId } = parsePinKey(key);
      const type = definitions.get(instanceId)?.pins.find((pin) => pin.id === pinId)?.type;
      if (type !== undefined) types.add(type);
    }
  }
  if (types.has('ground')) return GROUND_WIRE_COLOR;
  if (types.has('power_out') || types.has('power_in')) return SUPPLY_WIRE_COLOR;
  const signalWires = project.wires.filter(
    (wire) => wire.color !== GROUND_WIRE_COLOR && wire.color !== SUPPLY_WIRE_COLOR,
  ).length;
  return WIRE_COLORS[signalWires % WIRE_COLORS.length] ?? WIRE_COLORS[0];
}

/** Connects two pins with a wire. */
export function addWire(
  project: Project,
  from: PinRef,
  to: PinRef,
  color: string,
  path: readonly Point[] = [],
): { project: Project; wireId: string } {
  if (samePin(from, to)) throw new ProjectEditError('A wire needs two different pins.');
  for (const end of [from, to]) requirePart(project, end.instanceId);
  const duplicate = project.wires.some(
    (wire) =>
      (samePin(wire.from, from) && samePin(wire.to, to)) ||
      (samePin(wire.from, to) && samePin(wire.to, from)),
  );
  if (duplicate) throw new ProjectEditError('These two pins are already joined by a wire.');
  const wireId = nextId(
    'w',
    project.wires.map((wire) => wire.id),
  );
  return {
    project: { ...project, wires: [...project.wires, { id: wireId, from, to, color, path }] },
    wireId,
  };
}

export function removeWires(project: Project, wireIds: ReadonlySet<string>): Project {
  if (wireIds.size === 0) return project;
  return { ...project, wires: project.wires.filter((wire) => !wireIds.has(wire.id)) };
}

/** Changes a wire's colour or its bend points. */
export function updateWire(
  project: Project,
  wireId: string,
  patch: { color?: string; path?: readonly Point[] },
): Project {
  if (!project.wires.some((wire) => wire.id === wireId)) {
    throw new ProjectEditError(`There is no wire "${wireId}".`);
  }
  return {
    ...project,
    wires: project.wires.map((wire) => (wire.id === wireId ? { ...wire, ...patch } : wire)),
  };
}

function withoutKey<T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));
}

/** Sets a property of a part. A value equal to the part's default is not stored. */
export function setPartProperty(
  project: Project,
  instanceId: string,
  propertyId: string,
  value: Scalar,
  lookup: PartLookup,
): Project {
  const instance = requirePart(project, instanceId);
  const property = lookup(instance.partId)?.definition.properties?.find(
    (candidate) => candidate.id === propertyId,
  );
  if (property === undefined) {
    throw new ProjectEditError(`${instanceId} has no property "${propertyId}".`);
  }
  const props =
    value === property.default
      ? withoutKey(instance.props, propertyId)
      : { ...instance.props, [propertyId]: value };
  return withParts(
    project,
    project.parts.map((part) => (part.instanceId === instanceId ? { ...part, props } : part)),
  );
}

/** Sets a control of a part. A value equal to the part's default is not stored. */
export function setPartControl(
  project: Project,
  instanceId: string,
  controlId: string,
  value: Scalar,
  lookup: PartLookup,
): Project {
  const instance = requirePart(project, instanceId);
  const control = lookup(instance.partId)?.definition.controls?.find(
    (candidate) => candidate.id === controlId,
  );
  if (control === undefined) {
    throw new ProjectEditError(`${instanceId} has no control "${controlId}".`);
  }
  const controlValues =
    value === control.default
      ? withoutKey(instance.controlValues, controlId)
      : { ...instance.controlValues, [controlId]: value };
  return withParts(
    project,
    project.parts.map((part) =>
      part.instanceId === instanceId ? { ...part, controlValues } : part,
    ),
  );
}

/**
 * The values of a part's own controls: its control values without the board's pin-panel
 * settings, which the part's model does not know.
 */
export function partControls(values: Readonly<Record<string, Scalar>>): Record<string, Scalar> {
  return Object.fromEntries(Object.entries(values).filter(([id]) => !id.startsWith(PANEL_CONTROL)));
}

/**
 * Sets one field of a board pin in the pin panel (SPEC 7.3). The panel is kept with the
 * part's control values, so it is saved with the project.
 */
export function setPanelPin(
  project: Project,
  instanceId: string,
  pinId: string,
  field: PanelField,
  value: Scalar,
  lookup: PartLookup,
): Project {
  const instance = requirePart(project, instanceId);
  const model = lookup(instance.partId)?.definition.model;
  if (model?.kind !== 'mcu') throw new ProjectEditError(`${instanceId} is not a board.`);
  if (!(pinId in model.pinMap)) {
    throw new ProjectEditError(`${instanceId} has no pin "${pinId}" that its chip drives.`);
  }
  const key = `${PANEL_CONTROL}${pinId}.${field}`;
  if (instance.controlValues[key] === value) return project;
  return withParts(
    project,
    project.parts.map((part) =>
      part.instanceId === instanceId
        ? { ...part, controlValues: { ...part.controlValues, [key]: value } }
        : part,
    ),
  );
}

/** Replaces the project's firmware: its code, its compiled program, its mode, its board. */
export function setFirmware(project: Project, firmware: FirmwareData): Project {
  return firmware === project.firmware ? project : { ...project, firmware };
}

export function renameProject(project: Project, name: string): Project {
  const trimmed = name.trim();
  return trimmed === '' || trimmed === project.name ? project : { ...project, name: trimmed };
}

/** SPEC 11, "Realistic damage": whether overstressed parts fail, or only complain. */
export function setRealisticDamage(project: Project, realisticDamage: boolean): Project {
  if (project.settings.realisticDamage === realisticDamage) return project;
  return { ...project, settings: { ...project.settings, realisticDamage } };
}
