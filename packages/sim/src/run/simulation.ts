import {
  Circuit,
  MnaSolver,
  createIssue,
  parsePinKey,
  pinKey,
  type Issue,
  type PinRef,
  type SolverOptions,
} from '@circuit-sim/core';
import {
  PartInstance,
  PartRuntimeError,
  RuleMonitor,
  type CompiledExpression,
  type ExpressionScope,
  type LoadedPart,
  type Scalar,
  type WindowState,
} from '@circuit-sim/parts';
import { buildProjectNetlist, type ProjectNetlist } from '../project/netlist.ts';
import type { PartInstanceData, PartLookup, Project } from '../project/types.ts';
import { WireCurrents } from './wire-currents.ts';

/** What one part is doing at one moment. */
export interface PartReading {
  /** Current flowing into the part at each pin, A, by pin id. */
  readonly currents: Readonly<Record<string, number>>;
  /** Power dissipated in the part, W. */
  readonly power: number;
  /** Values of the part's `visual.bindings`, in the order of the part file. */
  readonly bindings: readonly Scalar[];
  /** Values of the part's `visual.model3d.bindings`, in the order of the part file. */
  readonly solids: readonly Scalar[];
}

/**
 * The state of the whole circuit at one moment (SPEC 5: "the UI ... receives snapshots").
 * Plain data, so it can cross from the Worker to the page.
 */
export interface Snapshot {
  /** Simulation time, s. */
  readonly time: number;
  /** Voltage of every net that takes part in the circuit, V, by net id. */
  readonly nets: Readonly<Record<string, number>>;
  /** Current in every wire, A, from the wire's `from` end to its `to` end. */
  readonly wires: Readonly<Record<string, number>>;
  /** By part reference. Breadboards and parts that are not simulated are absent. */
  readonly parts: Readonly<Record<string, PartReading>>;
  /** Every problem met since the simulation started or was reset. */
  readonly issues: readonly Issue[];
}

/** A part that is on the bench but takes no part in the simulation yet. */
export interface UnsupportedPart {
  readonly instanceId: string;
  readonly reason: string;
}

/** Rule id of the issue raised when a part's model cannot be built from its values. */
export const PART_MODEL_ERROR = 'PART-MODEL-ERROR';

interface Watched {
  readonly expression: CompiledExpression;
  readonly windows: WindowState[];
  value: Scalar;
}

interface LivePart {
  readonly data: PartInstanceData;
  readonly part: LoadedPart;
  readonly instance: PartInstance;
  monitor: RuleMonitor;
  bindings: Watched[];
  solids: Watched[];
  /** True when a binding averages over time and so must be fed every step. */
  windowed: boolean;
}

const NOT_SIMULATED: Readonly<Record<string, string>> = {
  behavioral: 'Parts driven by a script are not simulated in this build yet.',
  hybrid: 'Parts driven by a script are not simulated in this build yet.',
  mcu: 'Microcontroller boards are not simulated in this build yet.',
  instrument: 'Instruments are not simulated in this build yet.',
};

/**
 * A project turned into a running circuit: every part's model attached to the solver,
 * its rules watched, its bindings evaluated. This is the whole simulation; it knows
 * nothing about clocks, Workers or the screen.
 */
export class Simulation {
  readonly project: Project;
  readonly unsupported: readonly UnsupportedPart[];

  private readonly nets: ProjectNetlist;
  private readonly circuit = new Circuit();
  private readonly solver: MnaSolver;
  private readonly live = new Map<string, LivePart>();
  private readonly wireCurrents: WireCurrents;
  /** Net id of every pin of every simulated part, worked out once. */
  private readonly electricalPins = new Map<string, readonly string[]>();
  private readonly buildIssues: Issue[] = [];
  private failed = false;

  constructor(project: Project, lookup: PartLookup, options: SolverOptions = {}) {
    this.project = project;
    this.nets = buildProjectNetlist(project, lookup);
    const unsupported: UnsupportedPart[] = [];
    const grounds: string[] = [];

    for (const data of project.parts) {
      const part = lookup(data.partId);
      if (part === undefined) {
        unsupported.push({
          instanceId: data.instanceId,
          reason: `The part "${data.partId}" is not in the library.`,
        });
        continue;
      }
      const { kind } = part.definition.model;
      if (kind === 'breadboard') continue;
      const reason = NOT_SIMULATED[kind];
      if (reason !== undefined) {
        unsupported.push({ instanceId: data.instanceId, reason });
        continue;
      }
      const netOfPin = (pinId: string): string =>
        this.nets.netOf({ instanceId: data.instanceId, pinId }) ??
        pinKey({ instanceId: data.instanceId, pinId });
      try {
        const instance = new PartInstance(part, {
          instanceId: data.instanceId,
          props: data.props,
          controls: data.controlValues,
          nodeOf: netOfPin,
        });
        instance.attach(this.circuit);
        this.live.set(data.instanceId, {
          data,
          part,
          instance,
          ...this.watch(part, instance),
        });
      } catch (error) {
        if (!(error instanceof PartRuntimeError)) throw error;
        this.buildIssues.push(
          createIssue({
            ruleId: PART_MODEL_ERROR,
            severity: 'error',
            phase: 'static',
            title: `${data.instanceId} cannot be simulated`,
            explanation: `${data.instanceId} (${part.definition.meta.name}): ${error.message}.`,
            suggestion: 'Correct the value in the inspector.',
            parts: [data.instanceId],
          }),
        );
        continue;
      }
      for (const pin of part.definition.pins) {
        if (pin.type === 'ground') grounds.push(netOfPin(pin.id));
      }
    }
    this.unsupported = unsupported;

    // Which part pins share each net, for the rules that ask about wiring.
    for (const net of this.nets.netlist.nets()) {
      const pins = net.pins.filter((key) => this.live.has(parsePinKey(key).instanceId));
      if (pins.length > 0) this.electricalPins.set(net.id, pins);
    }

    // A net with a ground pin is the 0 V of its part of the circuit.
    this.solver = new MnaSolver(this.circuit, { ...options, referenceNodes: grounds });
    this.wireCurrents = new WireCurrents(project, this.nets, lookup);
    this.checkStatic();
  }

  /** Simulation time, s. */
  get time(): number {
    return this.solver.time;
  }

  /** False once the circuit could not be solved; it stays where it stopped. */
  get ok(): boolean {
    return !this.failed;
  }

  private watch(
    part: LoadedPart,
    instance: PartInstance,
  ): Pick<LivePart, 'monitor' | 'bindings' | 'solids' | 'windowed'> {
    const watched = (expression: CompiledExpression): Watched => ({
      expression,
      windows: expression.createWindows(),
      value: 0,
    });
    const bindings = part.bindings.map(({ expr }) => watched(expr));
    const solids = part.solidBindings.map(({ expr }) => watched(expr));
    return {
      monitor: new RuleMonitor(instance, () => this.scopeOf(instance)),
      bindings,
      solids,
      windowed: [...bindings, ...solids].some((entry) => entry.windows.length > 0),
    };
  }

  /** What a part's expressions see: its own values and readings, and how it is wired. */
  private scopeOf(instance: PartInstance): Partial<ExpressionScope> {
    const others = (pinId: string): readonly string[] => {
      const self = pinKey({ instanceId: instance.instanceId, pinId });
      const net = this.nets.netOf({ instanceId: instance.instanceId, pinId });
      return (net === undefined ? [] : (this.electricalPins.get(net) ?? [])).filter(
        (key) => key !== self,
      );
    };
    const typeOf = (key: string): string | undefined => {
      const ref = parsePinKey(key);
      return this.live.get(ref.instanceId)?.part.definition.pins.find((pin) => pin.id === ref.pinId)
        ?.type;
    };
    return {
      ...instance.scope(this.solver),
      connected: (pin) => others(pin).length > 0,
      floating: (pin) => others(pin).length === 0,
      driven: (pin) =>
        others(pin).some((key) => {
          const type = typeOf(key);
          return type === 'power_out' || type === 'output' || type === 'ground';
        }),
      netHasType: (pin, type) =>
        typeOf(pinKey({ instanceId: instance.instanceId, pinId: pin })) === type ||
        others(pin).some((key) => typeOf(key) === type),
    };
  }

  private checkStatic(): void {
    for (const { monitor } of this.live.values()) monitor.checkStatic();
  }

  private evaluate(entry: Watched, scope: Partial<ExpressionScope>): void {
    try {
      entry.value = entry.expression.evaluate(scope, entry.windows);
    } catch {
      // A binding that cannot be evaluated right now keeps its last value; the drawing
      // is decoration and must never stop the circuit.
    }
  }

  /** After every accepted step: rules, and the bindings that average over time. */
  private afterStep(): void {
    for (const part of this.live.values()) {
      part.monitor.step(this.solver.time);
      if (!part.windowed) continue;
      const scope = part.instance.scope(this.solver);
      for (const entry of part.bindings) if (entry.windows.length > 0) this.evaluate(entry, scope);
      for (const entry of part.solids) if (entry.windows.length > 0) this.evaluate(entry, scope);
    }
  }

  /**
   * Runs the circuit forward to exactly `until`. Returns false when it cannot be solved;
   * the reason is then among the issues of the snapshot.
   */
  advance(until: number): boolean {
    if (this.failed) return false;
    while (this.solver.time < until) {
      if (!this.solver.step(until)) {
        this.failed = true;
        return false;
      }
      this.afterStep();
    }
    return true;
  }

  /** Back to t = 0, nothing powered, every rule forgotten. */
  reset(): void {
    this.solver.reset();
    this.failed = false;
    for (const part of this.live.values())
      Object.assign(part, this.watch(part.part, part.instance));
    this.checkStatic();
  }

  /** The user operated a control of a part: turned a knob, pressed a button. */
  setControl(instanceId: string, controlId: string, value: Scalar): void {
    this.live.get(instanceId)?.instance.setControl(controlId, value);
  }

  /** The user changed a property of a part in the inspector. */
  setProperty(instanceId: string, propertyId: string, value: Scalar): void {
    this.live.get(instanceId)?.instance.setProperty(propertyId, value);
  }

  /** The current flowing into a part at one of its pins, or 0 for a pin that carries none. */
  private into = (pin: PinRef): number =>
    this.live.get(pin.instanceId)?.instance.pinCurrent(pin.pinId) ?? 0;

  snapshot(): Snapshot {
    const nets: Record<string, number> = {};
    for (const net of this.electricalPins.keys()) {
      if (this.solver.hasNode(net)) nets[net] = this.solver.voltage(net);
    }

    const parts: Record<string, PartReading> = {};
    const issues: Issue[] = [...this.buildIssues, ...this.solver.issues];
    for (const [instanceId, part] of this.live) {
      const scope = part.instance.scope(this.solver);
      for (const entry of [...part.bindings, ...part.solids]) {
        // The ones that average over time were brought up to date by the last step.
        if (entry.windows.length === 0) this.evaluate(entry, scope);
      }
      const currents: Record<string, number> = {};
      for (const pin of part.part.definition.pins) {
        currents[pin.id] = part.instance.pinCurrent(pin.id);
      }
      parts[instanceId] = {
        currents,
        power: part.instance.power(),
        bindings: part.bindings.map((entry) => entry.value),
        solids: part.solids.map((entry) => entry.value),
      };
      issues.push(...part.monitor.raised.values());
    }

    return {
      time: this.solver.time,
      nets,
      wires: this.wireCurrents.compute(this.into),
      parts,
      issues,
    };
  }

  /**
   * What decides whether two projects are the same circuit: the parts, the wires, and
   * the net every part pin is on. Projects with the same key differ at most in property
   * and control values (and in where things are drawn), which a running simulation takes
   * in its stride.
   */
  static structureKey(project: Project, lookup: PartLookup): string {
    const nets = buildProjectNetlist(project, lookup);
    return JSON.stringify([
      project.parts.map((part) => {
        const definition = lookup(part.partId)?.definition;
        const board = definition?.model.kind === 'breadboard';
        return [
          part.instanceId,
          part.partId,
          part.partVersion,
          board || definition === undefined
            ? []
            : definition.pins.map((pin) =>
                nets.netOf({ instanceId: part.instanceId, pinId: pin.id }),
              ),
        ];
      }),
      project.wires.map((wire) => [wire.id, pinKey(wire.from), pinKey(wire.to)]),
    ]);
  }
}
