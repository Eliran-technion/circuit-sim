import {
  checkWiring,
  describeElement,
  pinKey,
  type ErcCircuit,
  type ErcElement,
  type ErcPart,
  type ErcWire,
  type Issue,
  type PinRef,
} from '@circuit-sim/core';
import { PartInstance, PartRuntimeError, type LoadedPart } from '@circuit-sim/parts';
import { partControls } from '../project/edits.ts';
import { buildProjectNetlist, type ProjectNetlist } from '../project/netlist.ts';
import type { PartInstanceData, PartLookup, Project } from '../project/types.ts';
import { findJunctions } from './junctions.ts';

/** The property a part names its power rating by, W, and its rated voltage, V. */
const POWER_RATING = 'powerRating';
const VOLTAGE_RATING = 'voltageRating';

function partFacts(
  data: PartInstanceData,
  part: LoadedPart,
  nets: ProjectNetlist,
  instance: PartInstance | undefined,
): ErcPart {
  const { definition } = part;
  const netOf = (pinId: string): string =>
    nets.netOf({ instanceId: data.instanceId, pinId }) ??
    pinKey({ instanceId: data.instanceId, pinId });
  const groups = definition.internalConnections ?? [];
  const prop = (id: string): number | undefined => {
    const property = definition.properties?.find((candidate) => candidate.id === id);
    const value = data.props[id] ?? property?.default;
    return typeof value === 'number' ? value : undefined;
  };
  // A part that measures its own dissipation in a rule is left to that rule.
  const ownPower = part.rules.some(({ rule }) => rule.measure?.unit === 'W');
  const power = ownPower ? undefined : prop(POWER_RATING);
  const voltage = prop(VOLTAGE_RATING);
  return {
    instanceId: data.instanceId,
    name: definition.meta.name,
    tags: (definition.meta.tags ?? []).map((tag) => tag.toLowerCase()),
    pins: definition.pins.map((pin) => ({
      ref: { instanceId: data.instanceId, pinId: pin.id },
      name: pin.name,
      type: pin.type,
      net: netOf(pin.id),
      ...(pin.limits === undefined ? {} : { limits: pin.limits }),
      ...(pin.operating === undefined ? {} : { operating: pin.operating }),
      ...(pin.logic === undefined ? {} : { logic: pin.logic }),
      ...(pin.functions === undefined ? {} : { functions: pin.functions }),
      ...(pin.required === undefined ? {} : { required: pin.required }),
      ...(pin.polarity === undefined ? {} : { polarity: pin.polarity }),
    })),
    elements: (instance?.elements ?? []).map((element): ErcElement => describeElement(element)),
    allPinsJoinedInside:
      definition.pins.length > 1 &&
      groups.some((group) => definition.pins.every((pin) => group.includes(pin.id))),
    ...(power === undefined && voltage === undefined
      ? {}
      : {
          ratings: {
            ...(power === undefined ? {} : { power }),
            ...(voltage === undefined ? {} : { voltage }),
          },
        }),
    ownRules: part.rules.map(({ rule }) => rule.id),
  };
}

/**
 * A project as the rule check of the core sees it (SPEC 10): pins with their types and
 * ratings, and the primitives each part's model is made of at this moment (a switch is
 * open or closed as its control stands).
 *
 * `instances` are the parts of a running simulation, when there is one; otherwise the
 * models are built here just to be looked at.
 */
export function describeCircuit(
  project: Project,
  lookup: PartLookup,
  instances?: ReadonlyMap<string, PartInstance>,
): ErcCircuit {
  const nets = buildProjectNetlist(project, lookup);
  const junctions = findJunctions(project, nets, lookup);
  const parts: ErcPart[] = [];
  for (const data of project.parts) {
    const part = lookup(data.partId);
    if (part === undefined || part.definition.model.kind === 'breadboard') continue;
    let instance = instances?.get(data.instanceId);
    if (instance === undefined && part.elements.length > 0) {
      try {
        instance = new PartInstance(part, {
          instanceId: data.instanceId,
          props: data.props,
          controls: partControls(data.controlValues),
          nodeOf: (pinId) =>
            nets.netOf({ instanceId: data.instanceId, pinId }) ??
            pinKey({ instanceId: data.instanceId, pinId }),
        });
      } catch (error) {
        // A part whose values make no model is reported when the circuit is run.
        if (!(error instanceof PartRuntimeError)) throw error;
      }
    }
    parts.push(partFacts(data, part, nets, instance));
  }

  // How much company each wire end has at its junction: pins of parts, and other wires.
  const atJunction = new Map<string, number>();
  const count = (pin: PinRef): void => {
    const junction = junctions.of(pin);
    atJunction.set(junction, (atJunction.get(junction) ?? 0) + 1);
  };
  for (const part of parts) for (const pin of part.pins) count(pin.ref);
  for (const wire of project.wires) {
    count(wire.from);
    count(wire.to);
  }
  const wires: ErcWire[] = project.wires.map((wire) => {
    const sameJunction = junctions.of(wire.from) === junctions.of(wire.to);
    const company = (pin: PinRef): number =>
      // Not counting this end itself, nor the wire's own other end if it comes back here.
      (atJunction.get(junctions.of(pin)) ?? 1) - (sameJunction ? 2 : 1);
    return {
      id: wire.id,
      ends: [
        { pin: wire.from, company: company(wire.from) },
        { pin: wire.to, company: company(wire.to) },
      ],
    };
  });
  return { parts, wires };
}

/** The static issues of a project (SPEC 10.2): what its wiring alone gives away. */
export function checkProject(project: Project, lookup: PartLookup): Issue[] {
  return checkWiring(describeCircuit(project, lookup));
}
