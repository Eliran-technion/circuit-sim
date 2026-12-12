import { formatQuantity } from '../format.ts';
import { createIssue, type Issue, type PinRef } from '../issues.ts';
import type { ErcCircuit, ErcPart, ErcPin } from './types.ts';

/**
 * The generic runtime rules of SPEC 10.4: what the ratings of pins and parts say about
 * the voltages and currents a running circuit actually has. `SOLVER-NOT-CONVERGING` is
 * the tenth id of that list; the solver raises it itself.
 */
export const RUNTIME_RULE_IDS = [
  'PIN-OVERVOLTAGE',
  'PIN-NEGATIVE-VOLTAGE',
  'PIN-OVERCURRENT',
  'PART-OVERPOWER',
  'SUPPLY-OVERLOAD',
  'CAP-OVERVOLTAGE',
  'CAP-REVERSE',
  'LOGIC-UNDEFINED-LEVEL',
  'BUS-CONTENTION-RUNTIME',
] as const;

export type RuntimeRuleId = (typeof RUNTIME_RULE_IDS)[number];

/** What a running circuit is asked for. */
export interface RuntimeReadings {
  /** Voltage of a pin above the 0 V of its part of the circuit. */
  voltage(pin: PinRef): number;
  /** Current flowing into the part at the pin, A. */
  current(pin: PinRef): number;
  /** Power dissipated in a part, W. */
  power(instanceId: string): number;
}

/**
 * Readings are smoothed over about this long before they are judged (SPEC 10.4: "use
 * sustain windows ... so switching spikes do not spam"), s.
 */
export const SUSTAIN_SECONDS = 0.02;
/** An input must sit between its thresholds for this long to be called undefined, s. */
export const UNDEFINED_LEVEL_SECONDS = 0.05;
/** A polarised capacitor takes about this much the wrong way without harm, V. */
const REVERSE_TOLERANCE_V = 1;
/** Outputs fighting over a net pass at least this much current between them, A. */
const CONTENTION_A = 0.005;

const volts = (value: number): string => formatQuantity(value, 'V');
const amps = (value: number): string => formatQuantity(value, 'A');
const watts = (value: number): string => formatQuantity(value, 'W');

/** A reading with its switching spikes smoothed away: a first-order average. */
class Smoothed {
  value = 0;
  private last: number | undefined;

  update(time: number, reading: number): number {
    if (this.last !== undefined && time > this.last) {
      this.value += (reading - this.value) * (1 - Math.exp(-(time - this.last) / SUSTAIN_SECONDS));
    }
    this.last = time;
    return this.value;
  }
}

interface WatchedPin {
  readonly pin: ErcPin;
  readonly part: ErcPart;
  readonly ground: PinRef | undefined;
  /** The rules the part checks itself, which the generic ones leave alone. */
  readonly own: ReadonlySet<string>;
  readonly voltage: Smoothed;
  readonly current: Smoothed;
  /** Since when the pin has sat between its logic thresholds, or null. */
  undefinedSince: number | null;
}

interface WatchedCapacitor {
  readonly part: ErcPart;
  readonly positive: ErcPin;
  readonly negative: ErcPin;
  readonly polarised: boolean;
  readonly own: ReadonlySet<string>;
  readonly across: Smoothed;
}

/**
 * Watches a running circuit against the ratings of its pins and parts. Feed it every
 * accepted solution; it keeps every problem seen since it was made.
 */
export class RuntimeRules {
  private readonly pins: WatchedPin[] = [];
  private readonly powers: { part: ErcPart; rating: number; power: Smoothed }[] = [];
  private readonly capacitors: WatchedCapacitor[] = [];
  private readonly outputsByNet = new Map<string, WatchedPin[]>();
  private readonly found = new Map<string, Issue>();
  private readonly holding = new Set<string>();

  constructor(circuit: ErcCircuit) {
    for (const part of circuit.parts) {
      const own = new Set(part.ownRules ?? []);
      const ground = part.pins.find((pin) => pin.type === 'ground')?.ref;
      for (const pin of part.pins) {
        const watched: WatchedPin = {
          pin,
          part,
          ground: pin.type === 'ground' ? undefined : ground,
          own,
          voltage: new Smoothed(),
          current: new Smoothed(),
          undefinedSince: null,
        };
        if (pin.limits !== undefined || pin.logic !== undefined) this.pins.push(watched);
        if (pin.type === 'output' || pin.type === 'tri_state' || pin.type === 'bidirectional') {
          if (pin.limits === undefined && pin.logic === undefined) this.pins.push(watched);
          const outputs = this.outputsByNet.get(pin.net);
          if (outputs === undefined) {
            this.outputsByNet.set(pin.net, [watched]);
          } else {
            outputs.push(watched);
          }
        }
      }
      if (part.ratings?.power !== undefined && !own.has('PART-OVERPOWER')) {
        this.powers.push({ part, rating: part.ratings.power, power: new Smoothed() });
      }
      // A capacitor between two pins: the polarised pins if it has them, else its two leads.
      const positive = part.pins.find((pin) => pin.polarity === 'positive') ?? part.pins[0];
      const negative = part.pins.find((pin) => pin.polarity === 'negative') ?? part.pins[1];
      if (positive === undefined || negative === undefined) continue;
      // A two-lead part with a capacitor in it, possibly behind its series resistance.
      const capacitor =
        part.pins.length === 2 && part.elements.some((element) => element.role === 'capacitor');
      if (capacitor) {
        this.capacitors.push({
          part,
          positive,
          negative,
          polarised: positive.polarity === 'positive' && negative.polarity === 'negative',
          own,
          across: new Smoothed(),
        });
      }
    }
    for (const [net, outputs] of this.outputsByNet) {
      if (outputs.length < 2) this.outputsByNet.delete(net);
    }
  }

  /** Every problem seen so far, in the order of first appearance. */
  get raised(): readonly Issue[] {
    return [...this.found.values()];
  }

  /** Ids of the problems that held at the last sample. */
  get active(): ReadonlySet<string> {
    return this.holding;
  }

  private raise(issue: Issue): void {
    // The latest reading replaces the earlier one: the worst is usually the last.
    this.found.set(issue.id, issue);
    this.holding.add(issue.id);
  }

  /** Judges the solution the solver has just accepted. */
  sample(time: number, readings: RuntimeReadings): void {
    this.holding.clear();
    for (const watched of this.pins) this.checkPin(time, watched, readings);
    for (const watched of this.powers) {
      const power = watched.power.update(time, readings.power(watched.part.instanceId));
      if (power <= watched.rating) continue;
      const { part, rating } = watched;
      this.raise(
        createIssue({
          ruleId: 'PART-OVERPOWER',
          severity: 'error',
          phase: 'runtime',
          title: 'Part dissipating more than its rating',
          explanation: `${part.instanceId} (${part.name}) is turning ${watts(power)} into heat; it is rated for ${watts(rating)}. It overheats and fails.`,
          suggestion: `Reduce the current through ${part.instanceId} or the voltage across it, or use a part rated for more power.`,
          measured: { quantity: 'power', value: power, limit: rating, unit: 'W' },
          parts: [part.instanceId],
        }),
      );
    }
    for (const watched of this.capacitors) this.checkCapacitor(time, watched, readings);
    for (const [net, outputs] of this.outputsByNet) this.checkContention(net, outputs);
  }

  private checkPin(time: number, watched: WatchedPin, readings: RuntimeReadings): void {
    const { pin, part, ground, own } = watched;
    const reference = ground === undefined ? 0 : readings.voltage(ground);
    const instant = readings.voltage(pin.ref) - reference;
    const voltage = watched.voltage.update(time, instant);
    const into = watched.current.update(time, readings.current(pin.ref));
    const where = `${part.instanceId} ${pin.name}`;
    const base = { phase: 'runtime' as const, pins: [pin.ref], parts: [part.instanceId] };

    const vMax = pin.limits?.vMax;
    if (vMax !== undefined && voltage > vMax && !own.has('PIN-OVERVOLTAGE')) {
      this.raise(
        createIssue({
          ...base,
          ruleId: 'PIN-OVERVOLTAGE',
          severity: 'error',
          title: 'Voltage on a pin above its absolute maximum',
          explanation: `${where} is at ${volts(voltage)}. The absolute maximum for this pin of ${part.name} is ${volts(vMax)}; beyond it the part is damaged.`,
          suggestion: `Find where the ${volts(voltage)} comes from and bring it below ${volts(vMax)} with a divider, a regulator or a level shifter.`,
          measured: { quantity: 'voltage', value: voltage, limit: vMax, unit: 'V' },
        }),
      );
    }
    const vMin = pin.limits?.vMin;
    if (vMin !== undefined && voltage < vMin && !own.has('PIN-NEGATIVE-VOLTAGE')) {
      this.raise(
        createIssue({
          ...base,
          ruleId: 'PIN-NEGATIVE-VOLTAGE',
          severity: 'error',
          title: 'Voltage on a pin below its absolute minimum',
          explanation: `${where} is at ${volts(voltage)}, below the ${volts(vMin)} this pin of ${part.name} withstands. Its protection diode conducts and the part is damaged.`,
          suggestion:
            'Check the polarity of what is connected to the pin. For a signal that swings negative, add a series resistor and a clamp diode.',
          measured: { quantity: 'voltage', value: voltage, limit: vMin, unit: 'V' },
        }),
      );
    }

    const supply = pin.type === 'power_out';
    const iSource = pin.limits?.iMaxSource;
    const out = -into;
    if (iSource !== undefined && iSource > 0 && out > iSource) {
      const ruleId = supply ? 'SUPPLY-OVERLOAD' : 'PIN-OVERCURRENT';
      if (!own.has(ruleId)) {
        this.raise(
          createIssue({
            ...base,
            ruleId,
            severity: 'error',
            title: supply
              ? 'Supply loaded beyond what it can give'
              : 'Pin sourcing too much current',
            explanation: supply
              ? `${where} is delivering ${amps(out)}; ${part.name} can give ${amps(iSource)}. Its voltage sags, it overheats or it shuts down.`
              : `${where} is sourcing ${amps(out)}. The limit for this pin of ${part.name} is ${amps(iSource)} (absolute maximum).`,
            suggestion: supply
              ? 'Reduce what the supply feeds, or use one that can deliver more current.'
              : `Add a series resistor, or drive the load through a transistor so the pin only supplies the control current.`,
            measured: { quantity: 'current', value: out, limit: iSource, unit: 'A' },
          }),
        );
      }
    }
    const iSink = pin.limits?.iMaxSink;
    if (iSink !== undefined && iSink > 0 && into > iSink && !own.has('PIN-OVERCURRENT')) {
      this.raise(
        createIssue({
          ...base,
          ruleId: 'PIN-OVERCURRENT',
          severity: 'error',
          title: 'Pin sinking too much current',
          explanation: `${where} is sinking ${amps(into)}. The limit for this pin of ${part.name} is ${amps(iSink)} (absolute maximum).`,
          suggestion:
            'Add a series resistor, or switch the load with a transistor so the pin only carries the control current.',
          measured: { quantity: 'current', value: into, limit: iSink, unit: 'A' },
        }),
      );
    }

    // An input sitting between "low" and "high" for a while.
    const logic = pin.logic;
    if (pin.type !== 'input' || logic?.vil === undefined || logic.vih === undefined) return;
    const supplyPin = part.pins.find((candidate) => candidate.ref.pinId === logic.relativeTo);
    const scale =
      logic.relativeTo === undefined
        ? 1
        : supplyPin === undefined
          ? undefined
          : readings.voltage(supplyPin.ref) - reference;
    if (scale === undefined || scale <= 0) return;
    const low = logic.vil * scale;
    const high = logic.vih * scale;
    if (instant <= low || instant >= high) {
      watched.undefinedSince = null;
      return;
    }
    watched.undefinedSince ??= time;
    if (
      time - watched.undefinedSince < UNDEFINED_LEVEL_SECONDS ||
      own.has('LOGIC-UNDEFINED-LEVEL')
    ) {
      return;
    }
    this.raise(
      createIssue({
        ...base,
        ruleId: 'LOGIC-UNDEFINED-LEVEL',
        severity: 'warning',
        title: 'Input held between low and high',
        explanation: `${where} is at ${volts(instant)}. ${part.name} reads low below ${volts(low)} and high above ${volts(high)}; in between it may read either, and its input stage draws extra current.`,
        suggestion:
          'Drive the input fully low or high. If it comes from a divider or a sensor, add a comparator or a Schmitt trigger, or use an analogue input.',
        measured: { quantity: 'voltage', value: instant, limit: high, unit: 'V' },
      }),
    );
  }

  private checkCapacitor(time: number, watched: WatchedCapacitor, readings: RuntimeReadings): void {
    const { part, positive, negative, polarised, own } = watched;
    const across = watched.across.update(
      time,
      readings.voltage(positive.ref) - readings.voltage(negative.ref),
    );
    const base = {
      phase: 'runtime' as const,
      pins: [positive.ref, negative.ref],
      parts: [part.instanceId],
    };
    const rated = part.ratings?.voltage;
    if (rated !== undefined && Math.abs(across) > rated && !own.has('CAP-OVERVOLTAGE')) {
      this.raise(
        createIssue({
          ...base,
          ruleId: 'CAP-OVERVOLTAGE',
          severity: 'error',
          title: 'Capacitor above its rated voltage',
          explanation: `${part.instanceId} (${part.name}) has ${volts(Math.abs(across))} across it and is rated for ${volts(rated)}. Its dielectric breaks down and it fails, often as a short.`,
          suggestion: `Use a capacitor rated for at least ${volts(Math.abs(across) * 1.5)}.`,
          measured: { quantity: 'voltage', value: Math.abs(across), limit: rated, unit: 'V' },
        }),
      );
    }
    if (polarised && across < -REVERSE_TOLERANCE_V && !own.has('CAP-REVERSE')) {
      this.raise(
        createIssue({
          ...base,
          ruleId: 'CAP-REVERSE',
          severity: 'error',
          title: 'Polarised capacitor reverse biased',
          explanation: `${part.instanceId} (${part.name}) has ${volts(-across)} across it the wrong way round: ${negative.name} is above ${positive.name}. A reversed electrolytic capacitor conducts, heats up and can burst.`,
          suggestion: `Turn ${part.instanceId} round so that ${positive.name} is on the more positive side.`,
          measured: {
            quantity: 'voltage',
            value: -across,
            limit: REVERSE_TOLERANCE_V,
            unit: 'V',
          },
        }),
      );
    }
  }

  private checkContention(net: string, outputs: readonly WatchedPin[]): void {
    let source: WatchedPin | undefined;
    let sink: WatchedPin | undefined;
    for (const output of outputs) {
      // The smoothed currents were brought up to date by checkPin, or stay at zero.
      const into = output.current.value;
      if (-into > CONTENTION_A && (source === undefined || into < source.current.value)) {
        source = output;
      }
      if (into > CONTENTION_A && (sink === undefined || into > sink.current.value)) sink = output;
    }
    if (source === undefined || sink === undefined || source.part === sink.part) return;
    const fighting = Math.min(-source.current.value, sink.current.value);
    this.raise(
      createIssue({
        ruleId: 'BUS-CONTENTION-RUNTIME',
        severity: 'error',
        phase: 'runtime',
        title: 'Two outputs are fighting over a net',
        explanation: `${source.part.instanceId} ${source.pin.name} is driving the line high while ${sink.part.instanceId} ${sink.pin.name} drives it low: ${amps(fighting)} flows straight from one output into the other.`,
        suggestion:
          'Make sure only one of them drives at a time: check which pins are set as outputs, or separate them with a resistor.',
        measured: { quantity: 'current', value: fighting, limit: CONTENTION_A, unit: 'A' },
        nets: [net],
        pins: [source.pin.ref, sink.pin.ref],
        parts: [source.part.instanceId, sink.part.instanceId],
      }),
    );
  }
}
