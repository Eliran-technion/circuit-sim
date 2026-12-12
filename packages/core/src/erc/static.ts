import { formatQuantity } from '../format.ts';
import { createIssue, type Issue, type IssueSeverity, type PinRef } from '../issues.ts';
import { pinPairVerdict, pinTypeName } from './pin-matrix.ts';
import type { PinType } from './pin-types.ts';
import type { ErcCircuit, ErcElement, ErcPart, ErcPin } from './types.ts';

/**
 * The static rules of SPEC 10.2: what can be said about a circuit from its wiring alone,
 * before anything is simulated. They run on every edit.
 */
export const STATIC_RULE_IDS = [
  'NET-SHORT-SUPPLY',
  'NET-OUTPUT-CONTENTION',
  'NET-PINTYPE-CONFLICT',
  'PIN-OVERVOLTAGE-STATIC',
  'PIN-UNDERVOLTAGE-SUPPLY',
  'LOGIC-LEVEL-MISMATCH',
  'PIN-REQUIRED-UNCONNECTED',
  'PIN-INPUT-FLOATING',
  'PART-REVERSED',
  'PART-SELF-SHORTED',
  'LED-NO-SERIES-RESISTANCE',
  'GND-NOT-COMMON',
  'BUS-MISSING-PULLUP',
  'LOAD-ON-GPIO',
  'INDUCTIVE-NO-FLYBACK',
  'MCU-PIN-CAPABILITY',
  'NET-ISLAND',
  'WIRE-DANGLING',
] as const;

export type StaticRuleId = (typeof STATIC_RULE_IDS)[number];

/** A direct-current path longer than this is no path, Ω (an open switch is 1 TΩ). */
const OPEN_CIRCUIT_OHMS = 1e7;
/** Less series resistance than this in front of a diode is none at all, Ω. */
const NO_RESISTANCE_OHMS = 10;
/** A current that a small diode or LED carries without harm, A. */
const SAFE_DIODE_AMPS = 0.03;
/** A winding with at least this inductance kicks when it is switched off, H. */
const INDUCTIVE_HENRY = 1e-3;
/** Tags that mark a part as a load too heavy or too inductive for a logic pin. */
const HEAVY_LOAD_TAGS = new Set([
  'motor',
  'relay',
  'solenoid',
  'servo',
  'pump',
  'heater',
  'inductive',
]);

/** Functions that mark a pin as a microcontroller's general-purpose pin. */
const MCU_PIN_FUNCTIONS: ReadonlySet<string> = new Set(['GPIO', 'INPUT_ONLY']);

/** Pin types that put a voltage on a net of their own accord. */
const DRIVERS = new Set<PinType>([
  'output',
  'power_out',
  'ground',
  'bidirectional',
  'tri_state',
  'open_drain',
  'open_source',
  'analog_out',
]);
/** Pin types that carry signals between parts. */
const SIGNALS = new Set<PinType>([
  'input',
  'output',
  'bidirectional',
  'tri_state',
  'open_drain',
  'open_source',
  'analog_in',
  'analog_out',
]);

interface Located {
  readonly pin: ErcPin;
  readonly part: ErcPart;
}

/** True for a microcontroller's general-purpose pin, whose direction the program sets. */
function isMcuPin({ pin }: Located): boolean {
  return pin.functions?.some((f) => MCU_PIN_FUNCTIONS.has(f)) ?? false;
}

interface Rail {
  /** Volts above the supply's own ground pin. */
  readonly voltage: number;
  /** Resistance inside the supply between its source and this pin, Ω. */
  readonly internalResistance: number;
  /** The most the supply delivers, A, when it limits its own current. */
  readonly currentLimit?: number;
  readonly pin: ErcPin;
  readonly part: ErcPart;
}

/** A supply rail or a ground that direct current can reach from somewhere. */
interface Reached {
  readonly net: string;
  readonly voltage: number;
  /** Resistance on the way there, the supply's own included, Ω. */
  readonly resistance: number;
  /** The most the supply behind the rail delivers, A, when it limits its own current. */
  readonly currentLimit?: number;
}

/** A plain direct-current path between two nodes, belonging to a part. */
interface Conductor {
  readonly a: string;
  readonly b: string;
  readonly resistance: number;
  readonly part: ErcPart;
}

const volts = (value: number): string => formatQuantity(value, 'V');
const ohms = (value: number): string => formatQuantity(value, 'Ω');

/** "R1 Lead 1" */
function label({ pin, part }: Located): string {
  return `${part.instanceId} ${pin.name}`;
}

function list(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1] ?? ''}`;
}

/** Everything the rules ask about a circuit, worked out once. */
class Analysis {
  readonly circuit: ErcCircuit;
  readonly pinsOfNet = new Map<string, Located[]>();
  readonly groundNets = new Set<string>();
  /** Supply rails by net: the nets that hold a supply output whose voltage is known. */
  readonly rails = new Map<string, Rail>();
  private readonly conductors: Conductor[] = [];
  private readonly conductorsAt = new Map<string, Conductor[]>();

  constructor(circuit: ErcCircuit) {
    this.circuit = circuit;
    for (const part of circuit.parts) {
      for (const pin of part.pins) {
        const members = this.pinsOfNet.get(pin.net);
        if (members === undefined) {
          this.pinsOfNet.set(pin.net, [{ pin, part }]);
        } else {
          members.push({ pin, part });
        }
        if (pin.type === 'ground') this.groundNets.add(pin.net);
      }
      for (const element of part.elements) {
        const [a, b] = element.nodes;
        if (
          a === undefined ||
          b === undefined ||
          element.resistance === undefined ||
          element.resistance > OPEN_CIRCUIT_OHMS
        ) {
          continue;
        }
        const conductor: Conductor = { a, b, resistance: element.resistance, part };
        this.conductors.push(conductor);
        for (const node of [a, b]) {
          const here = this.conductorsAt.get(node);
          if (here === undefined) {
            this.conductorsAt.set(node, [conductor]);
          } else {
            here.push(conductor);
          }
        }
      }
    }
    for (const part of circuit.parts) this.findRails(part);
  }

  /**
   * The voltage each supply output of a part stands at above the part's ground pin with
   * nothing connected, found by walking the part's own sources and resistances.
   */
  private findRails(part: ErcPart): void {
    const outputs = part.pins.filter((pin) => pin.type === 'power_out');
    const ground = part.pins.find((pin) => pin.type === 'ground');
    if (outputs.length === 0 || ground === undefined) return;

    const potential = new Map<string, { volts: number; ohms: number; limit?: number }>([
      [ground.net, { volts: 0, ohms: 0 }],
    ]);
    const queue = [ground.net];
    for (let node = queue.shift(); node !== undefined; node = queue.shift()) {
      const here = potential.get(node);
      if (here === undefined) continue;
      for (const element of part.elements) {
        const [a, b] = element.nodes;
        if (a === undefined || b === undefined || (a !== node && b !== node)) continue;
        const other = a === node ? b : a;
        if (potential.has(other)) continue;
        if (element.role === 'source' && element.voltage !== undefined) {
          // Node 0 of a source is `voltage` above node 1.
          const step = a === node ? -element.voltage : element.voltage;
          const limit = Math.min(here.limit ?? Infinity, element.currentLimit ?? Infinity);
          potential.set(other, {
            volts: here.volts + step,
            ohms: here.ohms,
            ...(Number.isFinite(limit) ? { limit } : {}),
          });
        } else if (element.resistance !== undefined && element.resistance <= OPEN_CIRCUIT_OHMS) {
          potential.set(other, { ...here, ohms: here.ohms + element.resistance });
        } else {
          continue;
        }
        queue.push(other);
      }
    }
    for (const pin of outputs) {
      const found = potential.get(pin.net);
      if (found === undefined || this.rails.has(pin.net)) continue;
      this.rails.set(pin.net, {
        voltage: found.volts,
        internalResistance: found.ohms,
        ...(found.limit === undefined ? {} : { currentLimit: found.limit }),
        pin,
        part,
      });
    }
  }

  /** The voltage a net is held at by a supply, when it is: 0 for a ground net. */
  knownVoltage(net: string): number | undefined {
    const rail = this.rails.get(net);
    if (rail !== undefined) return rail.voltage;
    return this.groundNets.has(net) ? 0 : undefined;
  }

  /**
   * The supply rails and grounds that direct current can reach from a node through
   * plain conductors (resistors, windings, closed switches), each with the least
   * resistance on the way. The search does not go on past a rail, and never through a
   * part in `without`.
   */
  reach(from: string, without?: ErcPart): Reached[] {
    const best = new Map<string, number>([[from, 0]]);
    const pending = [from];
    const found: Reached[] = [];
    while (pending.length > 0) {
      // The nearest node not yet settled; the graphs are small.
      pending.sort((a, b) => (best.get(a) ?? 0) - (best.get(b) ?? 0));
      const node = pending.shift();
      if (node === undefined) break;
      const sofar = best.get(node) ?? 0;
      const voltage = this.knownVoltage(node);
      if (voltage !== undefined) {
        const rail = this.rails.get(node);
        found.push({
          net: node,
          voltage,
          resistance: sofar + (rail?.internalResistance ?? 0),
          ...(rail?.currentLimit === undefined ? {} : { currentLimit: rail.currentLimit }),
        });
        continue;
      }
      for (const conductor of this.conductorsAt.get(node) ?? []) {
        if (conductor.part === without) continue;
        const next = conductor.a === node ? conductor.b : conductor.a;
        const resistance = sofar + conductor.resistance;
        const known = best.get(next);
        if (known === undefined || resistance < known) {
          if (known === undefined) pending.push(next);
          best.set(next, resistance);
        }
      }
    }
    return found;
  }

  /** The other pins on the net of a pin. */
  company(pin: ErcPin): Located[] {
    return (this.pinsOfNet.get(pin.net) ?? []).filter((member) => member.pin !== pin);
  }

  /** The net a part's ground pin is on, if it has one. */
  groundOf(part: ErcPart): string | undefined {
    return part.pins.find((pin) => pin.type === 'ground')?.net;
  }

  /** The voltage of the supply rail a part is fed from, if it is on a known one. */
  supplyOf(part: ErcPart, pinId?: string): number | undefined {
    const pins = part.pins.filter((pin) => pin.type === 'power_in');
    const chosen = pins.find((pin) => pin.ref.pinId === pinId) ?? pins[0];
    return chosen === undefined ? undefined : this.knownVoltage(chosen.net);
  }
}

type Rule = (analysis: Analysis, report: (issue: Issue) => void) => void;

const refs = (...pins: Located[]): PinRef[] => pins.map(({ pin }) => pin.ref);
const partIds = (...pins: Located[]): string[] => [
  ...new Set(pins.map(({ part }) => part.instanceId)),
];

const RULES: Record<StaticRuleId, Rule> = {
  'NET-SHORT-SUPPLY': (analysis, report) => {
    for (const [net, members] of analysis.pinsOfNet) {
      const outputs = members.filter(({ pin }) => pin.type === 'power_out');
      const [supply] = outputs;
      if (supply === undefined) continue;
      const ground = members.find(({ pin }) => pin.type === 'ground');
      if (ground !== undefined) {
        report(
          createIssue({
            ruleId: 'NET-SHORT-SUPPLY',
            severity: 'error',
            phase: 'static',
            title: 'Supply shorted to ground',
            explanation: `${label(supply)} is wired straight to ${label(ground)}, with nothing in between. The supply is short-circuited: all the current it can give flows through the wires, which heats them and drains or damages the supply.`,
            suggestion:
              'Find the wire or the breadboard strip that joins the two and move one end. Supply and ground must only meet through a load.',
            nets: [net],
            pins: refs(supply, ground),
            parts: partIds(supply, ground),
          }),
        );
        continue;
      }
      const rail = analysis.rails.get(net);
      const other = outputs.find(
        (candidate) =>
          candidate.part !== supply.part &&
          rail !== undefined &&
          differs(rail.voltage, railVoltageOf(analysis, candidate)),
      );
      if (other !== undefined && rail !== undefined) {
        report(
          createIssue({
            ruleId: 'NET-SHORT-SUPPLY',
            severity: 'error',
            phase: 'static',
            title: 'Two supplies of different voltage tied together',
            explanation: `${label(supply)} (${volts(rail.voltage)}) and ${label(other)} (${volts(railVoltageOf(analysis, other) ?? 0)}) are on the same net. The higher supply drives current backwards into the lower one, limited only by their internal resistance.`,
            suggestion:
              'Give each supply its own rail. To power one circuit from either supply, put a diode in series with each.',
            nets: [net],
            pins: refs(supply, other),
            parts: partIds(supply, other),
          }),
        );
      }
    }
  },

  'NET-OUTPUT-CONTENTION': (analysis, report) => {
    for (const [net, members] of analysis.pinsOfNet) {
      const outputs = members.filter(({ pin }) => pin.type === 'output');
      if (outputs.length < 2) continue;
      report(
        createIssue({
          ruleId: 'NET-OUTPUT-CONTENTION',
          severity: 'error',
          phase: 'static',
          title: 'Two outputs drive the same net',
          explanation: `${list(outputs.map(label))} are push-pull outputs wired together. Whenever one drives high while another drives low they short the supply through their output transistors, and the level on the wire is anybody's guess.`,
          suggestion:
            'Only one output may drive a net. Remove the connection, or combine the signals with a gate, diodes or open-drain outputs and a pull-up.',
          nets: [net],
          pins: refs(...outputs),
          parts: partIds(...outputs),
        }),
      );
    }
  },

  'NET-PINTYPE-CONFLICT': (analysis, report) => {
    for (const [net, members] of analysis.pinsOfNet) {
      let worst: { a: Located; b: Located; verdict: 'warning' | 'error' } | undefined;
      for (let i = 0; i < members.length; i++) {
        for (let j = i + 1; j < members.length; j++) {
          const a = members[i];
          const b = members[j];
          if (a === undefined || b === undefined) continue;
          const types = [a.pin.type, b.pin.type].sort().join('|');
          // These pairs have rules of their own, with better things to say.
          if (types === 'output|output' || types === 'ground|power_out') continue;
          if (types === 'power_out|power_out') continue;
          // A microcontroller's pin is an input or an output as the program sets it, so a
          // sensor's output on it is the normal way to read the sensor. If the program
          // drives the pin against it, the run reports that from the currents.
          if (types === 'bidirectional|output' && [a, b].some(isMcuPin)) continue;
          const verdict = pinPairVerdict(a.pin.type, b.pin.type);
          if (verdict === 'ok') continue;
          if (worst === undefined || (verdict === 'error' && worst.verdict === 'warning')) {
            worst = { a, b, verdict };
          }
        }
      }
      if (worst === undefined) continue;
      const { a, b, verdict } = worst;
      const nc = [a, b].find(({ pin }) => pin.type === 'no_connect');
      report(
        createIssue({
          ruleId: 'NET-PINTYPE-CONFLICT',
          severity: verdict,
          phase: 'static',
          title:
            nc === undefined
              ? 'Pins that should not be joined'
              : 'A pin that must stay unconnected is wired',
          explanation:
            nc === undefined
              ? `${label(a)} is a ${pinTypeName(a.pin.type)} and ${label(b)} is a ${pinTypeName(b.pin.type)}. ${verdict === 'error' ? 'Both insist on the voltage of the wire, so one will overpower the other and may be damaged.' : 'They can end up driving the wire against each other.'}`
              : `${label(nc)} is marked "do not connect" by its maker, but it is wired to ${label(nc === a ? b : a)}. Such pins are used inside the part and may be damaged or upset it.`,
          suggestion:
            nc === undefined
              ? 'Check the wiring against the pin descriptions of both parts. If the connection is intended, put a resistor between the two.'
              : `Remove the connection to ${label(nc)}.`,
          nets: [net],
          pins: refs(a, b),
          parts: partIds(a, b),
        }),
      );
    }
  },

  'PIN-OVERVOLTAGE-STATIC': (analysis, report) => {
    for (const [net, rail] of analysis.rails) {
      for (const member of analysis.pinsOfNet.get(net) ?? []) {
        const limit = member.pin.limits?.vMax;
        if (member.part === rail.part || limit === undefined || rail.voltage <= limit + 1e-9) {
          continue;
        }
        report(
          createIssue({
            ruleId: 'PIN-OVERVOLTAGE-STATIC',
            severity: 'error',
            phase: 'static',
            title: 'Supply voltage above what the pin withstands',
            explanation: `${label(member)} is wired to the ${volts(rail.voltage)} supply of ${rail.part.instanceId}. The absolute maximum for this pin is ${volts(limit)}; above it the part is destroyed.`,
            suggestion: `Power ${member.part.instanceId} from a supply of ${volts(limit)} or less, or put a regulator or a level shifter in between.`,
            measured: { quantity: 'voltage', value: rail.voltage, limit, unit: 'V' },
            nets: [net],
            pins: refs(member),
            parts: partIds(member),
          }),
        );
      }
    }
  },

  'PIN-UNDERVOLTAGE-SUPPLY': (analysis, report) => {
    for (const [net, rail] of analysis.rails) {
      for (const member of analysis.pinsOfNet.get(net) ?? []) {
        const needed = member.pin.operating?.vMin;
        if (member.pin.type !== 'power_in' || needed === undefined) continue;
        if (rail.voltage >= needed - 1e-9) continue;
        report(
          createIssue({
            ruleId: 'PIN-UNDERVOLTAGE-SUPPLY',
            severity: 'warning',
            phase: 'static',
            title: 'Supply voltage too low for the part',
            explanation: `${label(member)} is fed ${volts(rail.voltage)} by ${rail.part.instanceId}, but ${member.part.instanceId} needs at least ${volts(needed)} to work. Below that it may not start, or may behave erratically.`,
            suggestion: `Use a supply of at least ${volts(needed)} for ${member.part.instanceId}.`,
            measured: { quantity: 'voltage', value: rail.voltage, limit: needed, unit: 'V' },
            nets: [net],
            pins: refs(member),
            parts: partIds(member),
          }),
        );
      }
    }
  },

  'LOGIC-LEVEL-MISMATCH': (analysis, report) => {
    for (const [net, members] of analysis.pinsOfNet) {
      const drivers = members.filter(
        ({ pin }) =>
          (pin.type === 'output' || pin.type === 'bidirectional' || pin.type === 'tri_state') &&
          pin.logic !== undefined,
      );
      const inputs = members.filter(
        ({ pin }) => pin.type === 'input' || pin.type === 'bidirectional',
      );
      for (const driver of drivers) {
        const supply = analysis.supplyOf(driver.part, driver.pin.logic?.relativeTo);
        // A CMOS output swings to its supply; without a known supply, to its rated level.
        const high = supply ?? driver.pin.logic?.voh;
        if (high === undefined) continue;
        for (const input of inputs) {
          if (input.part === driver.part) continue;
          const limit = input.pin.limits?.vMax;
          if (limit !== undefined && high > limit + 1e-9 && input.pin.logic?.tolerant5V !== true) {
            report(
              createIssue({
                ruleId: 'LOGIC-LEVEL-MISMATCH',
                severity: 'error',
                phase: 'static',
                title: 'Logic level too high for the input',
                explanation: `${label(driver)} drives ${volts(high)} when high, into ${label(input)}, which withstands ${volts(limit)} at most. The input's protection diodes conduct and the part is damaged over time or at once.`,
                suggestion:
                  'Put a level shifter or a resistor divider between the two, or run both parts from the same supply voltage.',
                measured: { quantity: 'voltage', value: high, limit, unit: 'V' },
                nets: [net],
                pins: refs(driver, input),
                parts: partIds(driver, input),
              }),
            );
            continue;
          }
          const threshold = input.pin.logic?.vih;
          if (threshold === undefined) continue;
          const inputSupply = analysis.supplyOf(input.part, input.pin.logic?.relativeTo);
          const needed =
            input.pin.logic?.relativeTo === undefined
              ? threshold
              : inputSupply === undefined
                ? undefined
                : threshold * inputSupply;
          const given = driver.pin.logic?.voh ?? high;
          if (needed === undefined || given >= needed - 1e-9) continue;
          report(
            createIssue({
              ruleId: 'LOGIC-LEVEL-MISMATCH',
              severity: 'warning',
              phase: 'static',
              title: 'Logic level too low for the input',
              explanation: `${label(driver)} is only guaranteed to reach ${volts(given)} when high, but ${label(input)} needs ${volts(needed)} to see a high. The input may read low, or flicker.`,
              suggestion:
                'Add a level shifter, or a pull-up to the supply of the receiving part if the output allows it.',
              measured: { quantity: 'voltage', value: given, limit: needed, unit: 'V' },
              nets: [net],
              pins: refs(driver, input),
              parts: partIds(driver, input),
            }),
          );
        }
      }
    }
  },

  'PIN-REQUIRED-UNCONNECTED': (analysis, report) => {
    for (const part of analysis.circuit.parts) {
      const open = part.pins.filter(
        (pin) => pin.required === true && analysis.company(pin).length === 0,
      );
      // A part with nothing connected at all is one finding (NET-ISLAND), not one per pin.
      if (open.length === 0 || part.pins.every((pin) => analysis.company(pin).length === 0)) {
        continue;
      }
      for (const pin of open) {
        const supply = pin.type === 'power_in' || pin.type === 'ground';
        report(
          createIssue({
            ruleId: 'PIN-REQUIRED-UNCONNECTED',
            severity: supply ? 'error' : 'warning',
            phase: 'static',
            title: supply ? 'Supply pin not connected' : 'Pin not connected',
            explanation: `${part.instanceId} ${pin.name} is connected to nothing. ${supply ? `Without it ${part.instanceId} (${part.name}) has no power and cannot work.` : `${part.instanceId} (${part.name}) does nothing with this pin open.`}`,
            suggestion: supply
              ? `Wire ${pin.name} to the ${pin.type === 'ground' ? 'ground' : 'supply'} rail.`
              : `Wire ${pin.name} into the circuit, or remove ${part.instanceId}.`,
            pins: [pin.ref],
            parts: [part.instanceId],
          }),
        );
      }
    }
  },

  'PIN-INPUT-FLOATING': (analysis, report) => {
    for (const part of analysis.circuit.parts) {
      for (const pin of part.pins) {
        if (pin.type !== 'input') continue;
        const company = analysis.company(pin);
        // A microcontroller pin wired to nothing is simply not used: its program decides
        // what it is, and it reads nothing it could misread.
        if (company.length === 0 && pin.functions?.some((f) => MCU_PIN_FUNCTIONS.has(f))) continue;
        if (company.some((other) => DRIVERS.has(other.pin.type))) continue;
        // A resistor to a rail (a pull-up or pull-down) settles the level too.
        if (analysis.reach(pin.net).length > 0) continue;
        report(
          createIssue({
            ruleId: 'PIN-INPUT-FLOATING',
            severity: 'warning',
            phase: 'static',
            title: 'Input left floating',
            explanation: `Nothing drives ${part.instanceId} ${pin.name}, and no resistor pulls it to a level. A floating input picks up noise and reads high or low at random.`,
            suggestion: `Connect ${pin.name} to the signal it should read, or add a pull-up or pull-down resistor of about 10 kΩ.`,
            nets: [pin.net],
            pins: [pin.ref],
            parts: [part.instanceId],
          }),
        );
      }
    }
  },

  'PART-REVERSED': (analysis, report) => {
    for (const part of analysis.circuit.parts) {
      // An integrated circuit with its supply pins swapped.
      const feed = part.pins.find((pin) => pin.type === 'power_in');
      const ground = part.pins.find((pin) => pin.type === 'ground');
      if (feed !== undefined && ground !== undefined) {
        const onGround = analysis.knownVoltage(feed.net);
        const onSupply = analysis.rails.get(ground.net);
        if (onGround === 0 && onSupply !== undefined && onSupply.voltage > 0) {
          report(
            createIssue({
              ruleId: 'PART-REVERSED',
              severity: 'error',
              phase: 'static',
              title: 'Supply connected the wrong way round',
              explanation: `${part.instanceId} ${ground.name} is on the ${volts(onSupply.voltage)} supply and ${feed.name} is on ground. With its supply reversed ${part.instanceId} (${part.name}) conducts heavily through its protection diodes and is destroyed.`,
              suggestion: `Swap the two connections: ${feed.name} to the supply, ${ground.name} to ground.`,
              pins: [feed.ref, ground.ref],
              parts: [part.instanceId],
            }),
          );
        }
        continue;
      }

      // A polarised two-lead part: an LED, or an electrolytic capacitor.
      const positive = part.pins.filter((pin) => pin.polarity === 'positive');
      const negative = part.pins.filter((pin) => pin.polarity === 'negative');
      const [plus] = positive;
      const [minus] = negative;
      if (plus === undefined || minus === undefined) continue;
      if (positive.length !== 1 || negative.length !== 1) continue;
      // What lies between the two leads, possibly behind a resistance inside the part
      // (the series resistance of a real capacitor, say).
      const between = (role: ErcElement['role']): boolean =>
        part.pins.length === 2 && part.elements.some((element) => element.role === role);
      const capacitor = between('capacitor');
      // A plain diode or a zener is often meant to sit backwards (clamp, flyback,
      // regulator), so only a diode that is there to light up is called reversed.
      const led = between('diode') && part.tags.includes('led');
      if (!capacitor && !led) continue;
      const above = analysis.reach(plus.net, part).map((rail) => rail.voltage);
      const below = analysis.reach(minus.net, part).map((rail) => rail.voltage);
      if (above.length === 0 || below.length === 0) continue;
      const highest = Math.max(...above);
      const lowest = Math.min(...below);
      if (highest >= lowest - 0.1) continue;
      report(
        createIssue({
          ruleId: 'PART-REVERSED',
          severity: capacitor ? 'error' : 'warning',
          phase: 'static',
          title: capacitor ? 'Polarised capacitor the wrong way round' : 'LED the wrong way round',
          explanation: capacitor
            ? `${part.instanceId} ${plus.name} leads to ${volts(highest)} and ${minus.name} to ${volts(lowest)}: it is in backwards. A reversed electrolytic capacitor conducts, heats up and can burst.`
            : `${part.instanceId} ${plus.name} leads to ${volts(highest)} and ${minus.name} to ${volts(lowest)}: it is in backwards. An LED only conducts from ${plus.name} to ${minus.name}, so it will stay dark.`,
          suggestion: `Turn ${part.instanceId} round, so that ${plus.name} is on the positive side.`,
          pins: [plus.ref, minus.ref],
          parts: [part.instanceId],
        }),
      );
    }
  },

  'PART-SELF-SHORTED': (analysis, report) => {
    for (const part of analysis.circuit.parts) {
      const [first] = part.pins;
      if (first === undefined || part.pins.length < 2 || part.allPinsJoinedInside === true)
        continue;
      if (!part.pins.every((pin) => pin.net === first.net)) continue;
      report(
        createIssue({
          ruleId: 'PART-SELF-SHORTED',
          severity: 'warning',
          phase: 'static',
          title: 'All pins of the part are joined together',
          explanation: `Every pin of ${part.instanceId} (${part.name}) is on the same net, so there is never any voltage across it and it does nothing. On a breadboard this happens when both legs sit in the same row of five.`,
          suggestion: `Move ${part.instanceId} so that its legs are in different rows, or turn it a quarter turn.`,
          nets: [first.net],
          pins: part.pins.map((pin) => pin.ref),
          parts: [part.instanceId],
        }),
      );
    }
  },

  'LED-NO-SERIES-RESISTANCE': (analysis, report) => {
    for (const part of analysis.circuit.parts) {
      for (const element of part.elements) {
        const [anode, cathode] = element.nodes;
        if (element.role !== 'diode' || anode === undefined || cathode === undefined) continue;
        const sources = analysis.reach(anode, part);
        const returns = analysis.reach(cathode, part);
        let worst: { drop: number; resistance: number; limit?: number } | undefined;
        for (const source of sources) {
          for (const sink of returns) {
            const drop = source.voltage - sink.voltage;
            const resistance = source.resistance + sink.resistance;
            // Enough voltage to turn any diode on hard, and nothing to limit the current.
            if (drop <= 1.5 || resistance >= NO_RESISTANCE_OHMS) continue;
            // A bench supply set to limit the current to what a small diode takes is
            // itself what limits it: that is what its current knob is for.
            const limit = source.currentLimit;
            if (limit !== undefined && limit <= SAFE_DIODE_AMPS) continue;
            if (worst === undefined || resistance < worst.resistance) {
              worst = { drop, resistance, ...(limit === undefined ? {} : { limit }) };
            }
          }
        }
        if (worst === undefined) continue;
        const pins = part.pins.filter((pin) => pin.net === anode || pin.net === cathode);
        report(
          createIssue({
            ruleId: 'LED-NO-SERIES-RESISTANCE',
            severity: 'error',
            phase: 'static',
            title: 'Nothing limits the current through the diode',
            explanation: `${part.instanceId} (${part.name}) sits across ${volts(worst.drop)} with only ${ohms(worst.resistance)} in series. A diode does not limit its own current: ${worst.limit === undefined ? 'several amperes' : `the supply's limit of ${formatQuantity(worst.limit, 'A')}`} would flow, far more than it survives.`,
            suggestion: `${worst.limit === undefined ? 'Put' : "Turn the supply's current limit down to about 20 mA, or put"} a resistor in series with ${part.instanceId}. For an LED on ${volts(worst.drop)}, ${ohms(Math.max(100, Math.ceil((worst.drop - 2) / 0.015 / 10) * 10))} gives about 15 mA.`,
            measured: {
              quantity: 'resistance',
              value: worst.resistance,
              limit: NO_RESISTANCE_OHMS,
              unit: 'Ω',
            },
            pins: pins.map((pin) => pin.ref),
            parts: [part.instanceId],
          }),
        );
      }
    }
  },

  'GND-NOT-COMMON': (analysis, report) => {
    const reported = new Set<string>();
    for (const [net, members] of analysis.pinsOfNet) {
      const signals = members.filter(({ pin }) => SIGNALS.has(pin.type));
      for (let i = 0; i < signals.length; i++) {
        for (let j = i + 1; j < signals.length; j++) {
          const a = signals[i];
          const b = signals[j];
          if (a === undefined || b === undefined || a.part === b.part) continue;
          const groundA = analysis.groundOf(a.part);
          const groundB = analysis.groundOf(b.part);
          if (groundA === undefined || groundB === undefined || groundA === groundB) continue;
          const key = [groundA, groundB].sort().join('|');
          if (reported.has(key)) continue;
          reported.add(key);
          report(
            createIssue({
              ruleId: 'GND-NOT-COMMON',
              severity: 'warning',
              phase: 'static',
              title: 'Signal between parts that share no ground',
              explanation: `${label(a)} and ${label(b)} exchange a signal, but the grounds of ${a.part.instanceId} and ${b.part.instanceId} are not connected. A voltage only means something against a common reference, so the level the receiver sees is anybody's guess and may exceed its limits.`,
              suggestion: `Join the ground of ${a.part.instanceId} to the ground of ${b.part.instanceId} with a wire.`,
              nets: [net, groundA, groundB],
              pins: refs(a, b),
              parts: partIds(a, b),
            }),
          );
        }
      }
    }
  },

  'BUS-MISSING-PULLUP': (analysis, report) => {
    for (const [net, members] of analysis.pinsOfNet) {
      const openDrain = members.filter(({ pin }) => pin.type === 'open_drain');
      if (openDrain.length === 0) continue;
      if (members.some(({ pin }) => pin.type === 'output' || pin.type === 'power_out')) continue;
      if (analysis.reach(net).some((rail) => rail.voltage > 0)) continue;
      report(
        createIssue({
          ruleId: 'BUS-MISSING-PULLUP',
          severity: 'warning',
          phase: 'static',
          title: 'Open-drain line without a pull-up',
          explanation: `${list(openDrain.map(label))} can only pull this line low. Nothing pulls it high, so it never reaches a high level and nothing is ever transmitted. Buses such as I²C and 1-Wire need a pull-up resistor.`,
          suggestion:
            'Add a resistor of 4.7 kΩ (2.2 kΩ to 10 kΩ) from this line to the supply of the parts on it.',
          nets: [net],
          pins: refs(...openDrain),
          parts: partIds(...openDrain),
        }),
      );
    }
  },

  'LOAD-ON-GPIO': (analysis, report) => {
    for (const part of analysis.circuit.parts) {
      if (!part.tags.some((tag) => HEAVY_LOAD_TAGS.has(tag))) continue;
      for (const pin of part.pins) {
        // A logic input of the load (a servo's signal) is made to be driven by a logic pin.
        if (pin.logic !== undefined) continue;
        const logic = analysis
          .company(pin)
          .find(
            (other) =>
              other.part !== part &&
              (other.pin.type === 'output' ||
                other.pin.type === 'bidirectional' ||
                other.pin.type === 'tri_state') &&
              (other.pin.logic !== undefined || other.pin.limits?.iMaxSource !== undefined),
          );
        if (logic === undefined) continue;
        const limit = logic.pin.limits?.iMaxSource;
        report(
          createIssue({
            ruleId: 'LOAD-ON-GPIO',
            severity: 'error',
            phase: 'static',
            title: 'Heavy load driven straight from a logic pin',
            explanation: `${part.instanceId} (${part.name}) is wired directly to ${label(logic)}. A logic pin can give ${limit === undefined ? 'a few tens of milliamperes' : formatQuantity(limit, 'A')}; a motor, relay or coil takes many times that when it starts, and kicks back a voltage spike when it stops.`,
            suggestion: `Drive ${part.instanceId} through a transistor or a driver, with a diode across it, and let the pin control the transistor through a resistor.`,
            ...(limit === undefined
              ? {}
              : { measured: { quantity: 'current', value: limit, limit, unit: 'A' } }),
            nets: [pin.net],
            pins: [pin.ref, logic.pin.ref],
            parts: [part.instanceId, logic.part.instanceId],
          }),
        );
        break;
      }
    }
  },

  'INDUCTIVE-NO-FLYBACK': (analysis, report) => {
    const diodes = analysis.circuit.parts.flatMap((part) =>
      part.elements.filter((element) => element.role === 'diode'),
    );
    for (const part of analysis.circuit.parts) {
      const inductive =
        part.tags.some((tag) => HEAVY_LOAD_TAGS.has(tag)) ||
        part.elements.some(
          (element) => element.role === 'inductor' && (element.inductance ?? 0) >= INDUCTIVE_HENRY,
        );
      const nets = [...new Set(part.pins.map((pin) => pin.net))];
      if (!inductive || nets.length !== 2) continue;
      // Switched: something that can interrupt the current sits on one of its ends.
      const switcher = analysis.circuit.parts.find(
        (other) =>
          other !== part &&
          other.elements.some(
            (element) =>
              (element.role === 'transistor' || element.role === 'switch') &&
              element.nodes.some((node) => nets.includes(node)),
          ),
      );
      if (switcher === undefined) continue;
      const [a, b] = nets;
      if (a === undefined || b === undefined) continue;
      // A path for the current to die away in: a diode across the coil, or from the
      // switched end to a rail.
      const protectedBy = diodes.some((diode) => {
        const [anode, cathode] = diode.nodes;
        if (anode === undefined || cathode === undefined) return false;
        const across = (anode === a && cathode === b) || (anode === b && cathode === a);
        const clamp =
          (nets.includes(anode) && analysis.knownVoltage(cathode) !== undefined) ||
          (nets.includes(cathode) && analysis.knownVoltage(anode) !== undefined);
        return across || clamp;
      });
      if (protectedBy) continue;
      report(
        createIssue({
          ruleId: 'INDUCTIVE-NO-FLYBACK',
          severity: 'warning',
          phase: 'static',
          title: 'Switched coil without a flyback diode',
          explanation: `${part.instanceId} (${part.name}) is switched by ${switcher.instanceId}, and its winding is an inductor: when the current is cut it forces a voltage spike of tens or hundreds of volts across ${switcher.instanceId}, which wears out contacts and destroys transistors.`,
          suggestion: `Put a diode (1N4007 or 1N4148) across ${part.instanceId}, cathode towards the positive supply, so the current has a path to die away in.`,
          nets: [a, b],
          pins: part.pins.map((pin) => pin.ref),
          parts: [part.instanceId, switcher.instanceId],
        }),
      );
    }
  },

  'MCU-PIN-CAPABILITY': (analysis, report) => {
    for (const part of analysis.circuit.parts) {
      for (const pin of part.pins) {
        const functions = (pin.functions ?? []).map((name) => name.toUpperCase());
        const company = analysis.company(pin).filter((other) => other.part !== part);
        if (company.length === 0) continue;
        const located: Located = { pin, part };

        // A pin that can only read, wired as if it were to drive something.
        if (functions.includes('INPUT_ONLY')) {
          const driven = company.some((other) => DRIVERS.has(other.pin.type));
          const load = company.find((other) => other.pin.type === 'passive');
          if (!driven && load !== undefined && analysis.reach(pin.net).length === 0) {
            report(
              createIssue({
                ruleId: 'MCU-PIN-CAPABILITY',
                severity: 'error',
                phase: 'static',
                title: 'Input-only pin used as an output',
                explanation: `${label(located)} can only read: it has no output driver. It is wired to ${label(load)} with nothing else driving the line, so ${load.part.instanceId} will never be switched.`,
                suggestion: `Move the connection to a pin of ${part.instanceId} that can be an output.`,
                nets: [pin.net],
                pins: [pin.ref, load.pin.ref],
                parts: [part.instanceId, load.part.instanceId],
              }),
            );
          }
        }

        // An analogue signal on a pin without a converter.
        const source = company.find((other) => other.pin.type === 'analog_out');
        if (
          source !== undefined &&
          pin.type !== 'analog_in' &&
          pin.type !== 'passive' &&
          !functions.includes('ADC')
        ) {
          report(
            createIssue({
              ruleId: 'MCU-PIN-CAPABILITY',
              severity: 'warning',
              phase: 'static',
              title: 'Analogue signal on a pin that cannot measure it',
              explanation: `${label(source)} gives an analogue voltage, but ${label(located)} has no analogue-to-digital converter: it can only tell high from low.`,
              suggestion: `Wire ${label(source)} to a pin of ${part.instanceId} that lists ADC among its functions.`,
              nets: [pin.net],
              pins: [pin.ref, source.pin.ref],
              parts: [part.instanceId, source.part.instanceId],
            }),
          );
        }

        // A pin read at reset to choose the boot mode, held by something outside.
        if (functions.includes('STRAPPING')) {
          const held =
            company.some((other) => DRIVERS.has(other.pin.type)) ||
            analysis.reach(pin.net).length > 0;
          if (held) {
            report(
              createIssue({
                ruleId: 'MCU-PIN-CAPABILITY',
                severity: 'warning',
                phase: 'static',
                title: 'Strapping pin loaded at boot',
                explanation: `${label(located)} is read when ${part.instanceId} resets, to choose how it starts. What is wired to it can hold it at the wrong level, and the board then fails to boot or enters its programming mode.`,
                suggestion: `Use another pin of ${part.instanceId} for this connection, or make sure the level at reset is the one the board expects.`,
                nets: [pin.net],
                pins: [pin.ref],
                parts: [part.instanceId],
              }),
            );
          }
        }
      }
    }
  },

  'NET-ISLAND': (analysis, report) => {
    // Parts that share a net belong together.
    const group = new Map<ErcPart, ErcPart>();
    const find = (part: ErcPart): ErcPart => {
      let root = part;
      for (
        let next = group.get(root);
        next !== undefined && next !== root;
        next = group.get(root)
      ) {
        root = next;
      }
      return root;
    };
    for (const part of analysis.circuit.parts) group.set(part, part);
    for (const members of analysis.pinsOfNet.values()) {
      const [first] = members;
      if (first === undefined) continue;
      for (const member of members) group.set(find(member.part), find(first.part));
    }
    const islands = new Map<ErcPart, ErcPart[]>();
    for (const part of analysis.circuit.parts) {
      const root = find(part);
      const island = islands.get(root);
      if (island === undefined) {
        islands.set(root, [part]);
      } else {
        island.push(part);
      }
    }
    for (const island of islands.values()) {
      const powered = island.some(
        (part) =>
          part.pins.some((pin) => pin.type === 'power_out') ||
          part.elements.some((element) => element.role === 'source'),
      );
      if (powered) continue;
      const names = island.map((part) => part.instanceId);
      const alone = island.length === 1;
      report(
        createIssue({
          ruleId: 'NET-ISLAND',
          severity: 'info',
          phase: 'static',
          title: alone ? 'Part not connected to a supply' : 'Parts not connected to a supply',
          explanation: alone
            ? `${names[0] ?? ''} (${island[0]?.name ?? ''}) is not connected to anything that is powered, so nothing will happen in it.`
            : `${list(names)} are wired to each other but to nothing that is powered, so nothing will happen in them.`,
          suggestion: 'Connect it to the rest of the circuit, or add a battery or a supply.',
          parts: names,
        }),
      );
    }
  },

  'WIRE-DANGLING': (analysis, report) => {
    for (const wire of analysis.circuit.wires) {
      const loose = wire.ends.find((end) => end.company === 0);
      if (loose === undefined) continue;
      report(
        createIssue({
          ruleId: 'WIRE-DANGLING',
          severity: 'warning',
          phase: 'static',
          title: 'Wire with a loose end',
          explanation: `The wire that ends in ${loose.pin.instanceId} ${loose.pin.pinId} meets nothing there: no part has a leg in that row and no other wire joins it. It connects nothing.`,
          suggestion: 'Move the end to the row of the part it is meant for, or remove the wire.',
          nets: [wire.id],
          pins: [loose.pin],
        }),
      );
    }
  },
};

function railVoltageOf(analysis: Analysis, located: Located): number | undefined {
  // The voltage this particular supply would put on the net, were it alone on it.
  const alone = new Analysis({ parts: [located.part], wires: [] });
  return alone.rails.get(located.pin.net)?.voltage ?? analysis.rails.get(located.pin.net)?.voltage;
}

function differs(a: number, b: number | undefined): boolean {
  return b !== undefined && Math.abs(a - b) > 0.1;
}

const SEVERITY_ORDER: Record<IssueSeverity, number> = { error: 0, warning: 1, info: 2 };

/**
 * Checks the wiring of a circuit (SPEC 10.2). The issues come most serious first, and
 * within one severity in the order of the specification's table.
 */
export function checkWiring(circuit: ErcCircuit): Issue[] {
  const analysis = new Analysis(circuit);
  const issues: Issue[] = [];
  const seen = new Set<string>();
  // A part that declares a rule of its own with a generic id is left to that rule.
  const owners = new Map<string, Set<string>>();
  for (const part of circuit.parts) {
    for (const ruleId of part.ownRules ?? []) {
      const parts = owners.get(ruleId) ?? new Set<string>();
      parts.add(part.instanceId);
      owners.set(ruleId, parts);
    }
  }
  for (const ruleId of STATIC_RULE_IDS) {
    RULES[ruleId](analysis, (issue) => {
      if (seen.has(issue.id)) return;
      const own = owners.get(issue.ruleId);
      const about = issue.targets.parts;
      if (own !== undefined && about.length > 0 && about.every((part) => own.has(part))) return;
      seen.add(issue.id);
      issues.push(issue);
    });
  }
  return issues.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}
