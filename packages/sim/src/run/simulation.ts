import {
  Circuit,
  MnaSolver,
  RuntimeRules,
  createIssue,
  formatQuantity,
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
  SCRIPTED_SOLVER_OPTIONS,
  ScriptedRuntime,
  describeScriptedPart,
  unsupportedReason,
  type BehaviorSandbox,
  type BusDirectory,
  type CoSimulation,
  type CompiledExpression,
  type I2cTarget,
  type SpiTarget,
  type ExpressionScope,
  type LoadedPart,
  type Scalar,
  type WindowState,
} from '@circuit-sim/parts';
import {
  AVR_CORES,
  AvrRuntime,
  HexError,
  PanelRuntime,
  SERIAL_CONTROL,
  SKETCH_FILE,
  describeAvrBoard,
  describeBoardPins,
  describeScriptedBoard,
  isAvrCore,
  parseIntelHex,
  type PanelPinReading,
} from '@circuit-sim/mcu';
import { partControls } from '../project/edits.ts';
import { buildProjectNetlist, type ProjectNetlist } from '../project/netlist.ts';
import {
  PANEL_CONTROL,
  type DamageState,
  type PartInstanceData,
  type PartLookup,
  type Project,
} from '../project/types.ts';
import { describeCircuit } from './erc-input.ts';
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
  /** How the part has fared (SPEC 11). Absent while it is fine. */
  readonly damage?: PartDamage;
  /** What an instrument measures (SPEC 13), by the names of its `model.readouts`. */
  readonly readouts?: Readonly<Record<string, number>>;
  /** The picture on the part's screen, for a part with `visual.display` that has drawn one. */
  readonly screen?: ScreenReading;
  /** For a board: how it runs, and its pins as the pin panel shows them. */
  readonly board?: BoardReading;
}

/**
 * How a board runs (SPEC 7): `program` emulates the compiled firmware, `scripted` runs a
 * JavaScript sketch (not real firmware), `panel` has no code: its pins are set by hand.
 */
export type BoardMode = 'program' | 'scripted' | 'panel';

export interface BoardReading {
  readonly mode: BoardMode;
  /** For the pin panel: every pin's setting and what is read on it. */
  readonly panel?: Readonly<Record<string, PanelPinReading>>;
}

/** Rule id of the issue raised when the board's program cannot be read. */
export const MCU_PROGRAM_INVALID = 'MCU-PROGRAM-INVALID';
/** Rule id of the note that a board's firmware is not emulated and what runs instead. */
export const MCU_NOT_EMULATED = 'MCU-NOT-EMULATED';

/** A picture a part's script drew on its screen (`ctx.display.flush`). */
export interface ScreenReading {
  readonly width: number;
  readonly height: number;
  /** Counts the pictures: a new number is a new picture. */
  readonly revision: number;
  /** RGBA, row by row, `width × height × 4` bytes. */
  readonly pixels: Uint8ClampedArray;
}

/**
 * What an instrument recorded since it was last asked: one sample per step of the
 * simulation, for each of its `model.traces` (SPEC 13, the oscilloscope).
 */
export interface TraceChunk {
  /** Names of the traces, in the order of `values`. */
  readonly names: readonly string[];
  /** Simulation time of each sample, s, increasing. */
  readonly times: readonly number[];
  /** For each trace, its value at each of `times`. */
  readonly values: readonly (readonly number[])[];
}

/** What overstress has done to a part during this run (SPEC 11). */
export interface PartDamage {
  /** `stressed`: a rating is being exceeded right now. `destroyed`: the part has failed. */
  readonly state: Exclude<DamageState, 'ok'>;
  /** For a destroyed part: the failure mode of its `damage` block, e.g. "burn". */
  readonly mode?: string;
  /** Id of the rule that is, or was, broken. */
  readonly ruleId: string;
  /** For a destroyed part: the simulation time at which it failed, s. */
  readonly at?: number;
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
  /** Ids of those among `issues` whose cause is present right now. */
  readonly active: readonly string[];
}

/** A part that is on the bench but takes no part in the simulation yet. */
export interface UnsupportedPart {
  readonly instanceId: string;
  readonly reason: string;
}

/** Rule id of the entry that records a part's destruction and its cause (SPEC 11). */
export const PART_DESTROYED = 'PART-DESTROYED';

/** Rule id of the issue raised when a part's model cannot be built from its values. */
export const PART_MODEL_ERROR = 'PART-MODEL-ERROR';

interface Watched {
  readonly expression: CompiledExpression;
  readonly windows: WindowState[];
  value: Scalar;
}

interface LivePart {
  data: PartInstanceData;
  readonly part: LoadedPart;
  readonly instance: PartInstance;
  /** Set once the part has failed; it stays failed until the simulation is reset. */
  destroyed: PartDamage | undefined;
  /** The entry for the Problems panel that says what destroyed the part. */
  obituary: Issue | undefined;
  monitor: RuleMonitor;
  bindings: Watched[];
  solids: Watched[];
  /** True when a binding averages over time and so must be fed every step. */
  windowed: boolean;
  /** The instrument's readouts, in the order of the part file. */
  readouts: Watched[];
  /** The instrument's traces, with the samples nobody has collected yet. */
  traces: Watched[];
  traceTimes: number[];
  traceValues: number[][];
  /** The co-simulation of the part's behavior script or of the board, for a part that has one. */
  runtime: CoSimulation | undefined;
  /** For a board: how it runs. */
  boardMode: BoardMode | undefined;
}

/** Samples a trace keeps while nobody collects them; older ones are dropped. */
const MAX_PENDING_SAMPLES = 200_000;

/**
 * A project turned into a running circuit: every part's model attached to the solver,
 * its rules watched, its bindings evaluated. This is the whole simulation; it knows
 * nothing about clocks, Workers or the screen.
 */
export class Simulation {
  /** The project being run, with the property values as they now stand. */
  project: Project;
  readonly unsupported: readonly UnsupportedPart[];

  private readonly lookup: PartLookup;
  private readonly nets: ProjectNetlist;
  private readonly circuit = new Circuit();
  private readonly solver: MnaSolver;
  private readonly live = new Map<string, LivePart>();
  private readonly wireCurrents: WireCurrents;
  /** Net id of every pin of every simulated part, worked out once. */
  private readonly electricalPins = new Map<string, readonly string[]>();
  private readonly buildIssues: Issue[] = [];
  /** The generic rules, driven by the ratings of pins and parts (SPEC 10.4). */
  private ratings: RuntimeRules;
  private failed = false;
  /** Where the parts' behavior scripts run; without one, parts with scripts are left out. */
  private readonly sandbox: BehaviorSandbox | undefined;
  private scriptsStarted = false;
  /** SPEC 11, "Realistic damage": when off, overstressed parts complain but survive. */
  realisticDamage: boolean;

  constructor(
    project: Project,
    lookup: PartLookup,
    options: SolverOptions = {},
    sandbox?: BehaviorSandbox,
  ) {
    this.sandbox = sandbox;
    this.project = project;
    this.realisticDamage = project.settings.realisticDamage;
    this.lookup = lookup;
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
      const reason =
        unsupportedReason(part) ??
        (part.script !== undefined && sandbox === undefined
          ? 'Parts driven by a script need the app to run them.'
          : undefined);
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
          controls: partControls(data.controlValues),
          nodeOf: netOfPin,
        });
        instance.attach(this.circuit);
        const board =
          part.definition.model.kind === 'mcu' ? this.boardOf(data, part, instance) : undefined;
        this.live.set(data.instanceId, {
          data,
          part,
          instance,
          destroyed: undefined,
          obituary: undefined,
          runtime: board?.runtime ?? this.scriptOf(part, instance),
          boardMode: board?.mode,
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

    // A net with a ground pin is the 0 V of its part of the circuit. Scripts need finer
    // steps than analog parts alone.
    this.solver = new MnaSolver(this.circuit, {
      ...(this.scripted ? SCRIPTED_SOLVER_OPTIONS : {}),
      ...options,
      referenceNodes: grounds,
    });
    this.wireCurrents = new WireCurrents(project, this.nets, lookup);
    this.ratings = this.watchRatings();
    this.checkStatic();
  }

  /** The co-simulation of a part's script, its logic pins part of the part's model. */
  private scriptOf(part: LoadedPart, instance: PartInstance): ScriptedRuntime | undefined {
    if (part.script === undefined || this.sandbox === undefined) return undefined;
    const runtime = new ScriptedRuntime(
      describeScriptedPart(part, {
        instanceId: instance.instanceId,
        nodeOf: (pinId) => instance.node(pinId),
        props: instance.prop,
        controls: instance.ctl,
      }),
      this.sandbox,
    );
    this.connectRuntime(runtime, instance);
    return runtime;
  }

  /**
   * The co-simulation of a board (SPEC 7). The board the firmware is for (the project's
   * `firmware.board`, else its first board) runs the compiled program, or the scripted
   * sketch in scripted mode; every other board, and one with nothing to run, is driven
   * from its pin panel.
   */
  private boardOf(
    data: PartInstanceData,
    part: LoadedPart,
    instance: PartInstance,
  ): { runtime: CoSimulation; mode: BoardMode } | undefined {
    const model = part.definition.model;
    if (model.kind !== 'mcu') return undefined;
    const { instanceId } = data;
    const nodeOf = (pinId: string): string => instance.node(pinId);
    const firmware = this.project.firmware;
    const target =
      firmware.board ??
      this.project.parts.find(
        (candidate) => this.lookup(candidate.partId)?.definition.model.kind === 'mcu',
      )?.instanceId;
    const pins = describeBoardPins(part, { instanceId, nodeOf });
    if (pins === undefined) return undefined;
    const name = part.definition.meta.name;
    const note = (
      ruleId: string,
      severity: 'error' | 'info',
      title: string,
      explanation: string,
      suggestion: string,
    ): void => {
      this.buildIssues.push(
        createIssue({
          ruleId,
          severity,
          phase: 'static',
          title,
          explanation,
          suggestion,
          parts: [instanceId],
        }),
      );
    };
    const panel = (): { runtime: CoSimulation; mode: BoardMode } => {
      const runtime = new PanelRuntime(pins);
      for (const [key, value] of Object.entries(data.controlValues)) {
        if (key.startsWith(PANEL_CONTROL))
          runtime.setControl(key.slice(PANEL_CONTROL.length), value);
      }
      this.connectRuntime(runtime, instance);
      return { runtime, mode: 'panel' };
    };
    if (instanceId !== target) return panel();

    if (firmware.mode === 'scripted') {
      const sketch = firmware.files.find((file) => file.name === SKETCH_FILE)?.content;
      if (sketch === undefined || this.sandbox === undefined) {
        note(
          MCU_NOT_EMULATED,
          'info',
          `${instanceId} has no sketch to run`,
          sketch === undefined
            ? `Scripted mode runs ${SKETCH_FILE}, and the project has none. ${instanceId}'s pins are set from its pin panel.`
            : `Scripted sketches run in the app. ${instanceId}'s pins are set from its pin panel.`,
          `Write the sketch in the Code tab, or set the pins of ${instanceId} by hand.`,
        );
        return panel();
      }
      const runtime = new ScriptedRuntime(
        describeScriptedBoard(part, pins, sketch, {
          nodeOf,
          seed: seedOf(`${part.definition.id}/${instanceId}`),
        }),
        this.sandbox,
      );
      this.connectRuntime(runtime, instance);
      return { runtime, mode: 'scripted' };
    }

    const program = firmware.program;
    if (program === undefined) return panel();
    if (!isAvrCore(model.core)) {
      note(
        MCU_NOT_EMULATED,
        'info',
        `The firmware of ${instanceId} is not emulated`,
        `This build emulates the ATmega328P boards' firmware only; the ${name}'s chip is not emulated (SPEC 7.3). ${instanceId}'s pins are set from its pin panel.`,
        'Use scripted mode to run a sketch on this board, or set its pins by hand.',
      );
      return panel();
    }
    const avr = describeAvrBoard(part, { instanceId, nodeOf });
    if (avr === undefined) return panel();
    let image: Uint8Array;
    try {
      image = parseIntelHex(program.hex, AVR_CORES[avr.core].flashBytes).bytes;
    } catch (error) {
      if (!(error instanceof HexError)) throw error;
      note(
        MCU_PROGRAM_INVALID,
        'error',
        `The program of ${instanceId} cannot be read`,
        `${program.name}, ${error.message}.`,
        'Build the sketch again, or upload the .hex file the build made.',
      );
      return panel();
    }
    const runtime = new AvrRuntime(
      avr,
      image,
      this.busDirectory,
      this.lonelyPins(instanceId, instance, Object.keys(model.pinMap)),
    );
    this.connectRuntime(runtime, instance);
    return { runtime, mode: 'program' };
  }

  /** The pins of a board that nothing else in the circuit is connected to. */
  private lonelyPins(
    instanceId: string,
    instance: PartInstance,
    pinIds: readonly string[],
  ): Set<string> {
    const lonely = new Set<string>();
    for (const pinId of pinIds) {
      if (instance.elementsAt(pinId) > 0) continue;
      const self = pinKey({ instanceId, pinId });
      const others = this.nets.pinsOnNetOf({ instanceId, pinId }).filter((key) => {
        if (key === self) return false;
        const owner = this.project.parts.find(
          (part) => part.instanceId === parsePinKey(key).instanceId,
        );
        return (
          owner === undefined || this.lookup(owner.partId)?.definition.model.kind !== 'breadboard'
        );
      });
      if (others.length === 0) lonely.add(pinId);
    }
    return lonely;
  }

  /** The devices on the buses, for a board's I2C and SPI: the parts whose scripts run. */
  private readonly busDirectory: BusDirectory = {
    i2c: () => {
      const targets: I2cTarget[] = [];
      for (const runtime of this.runningScripts()) {
        if (runtime instanceof ScriptedRuntime) targets.push(...runtime.i2cTargets);
      }
      return targets;
    },
    spi: () => {
      const targets: SpiTarget[] = [];
      for (const runtime of this.runningScripts()) {
        if (runtime instanceof ScriptedRuntime) targets.push(...runtime.spiTargets);
      }
      return targets;
    },
  };

  private connectRuntime(runtime: CoSimulation, instance: PartInstance): void {
    for (const { element, pins } of runtime.pinElements) instance.adopt(element, pins);
    runtime.onState = (state) => {
      try {
        instance.setState(state);
      } catch {
        // A value the script's state makes impossible leaves the model as it was; the
        // part's rules report what is wrong.
      }
    };
  }

  /** True when a part's behavior script takes part: the circuit is then run with `advanceAsync`. */
  get scripted(): boolean {
    for (const part of this.live.values()) if (part.runtime !== undefined) return true;
    return false;
  }

  /** The scripts and boards that are still running: a destroyed part's has stopped. */
  private runningScripts(): CoSimulation[] {
    const runtimes: CoSimulation[] = [];
    for (const part of this.live.values()) {
      if (part.runtime !== undefined && part.destroyed === undefined) runtimes.push(part.runtime);
    }
    return runtimes;
  }

  /**
   * Lets the scripts and boards do everything due now, including what that sets off. The
   * parts' scripts go first; a processor then runs ahead of the circuit, but never past
   * the next moment another script or board has something to do (SPEC 6.4).
   */
  private async settle(runtimes: readonly CoSimulation[]): Promise<void> {
    for (;;) {
      const time = this.solver.time;
      const busy = runtimes.filter((runtime) => runtime.hasWork(time));
      if (busy.length === 0) return;
      for (const runtime of busy) {
        if (runtime instanceof AvrRuntime) continue;
        await runtime.process(this.solver);
      }
      for (const runtime of busy) {
        if (!(runtime instanceof AvrRuntime)) continue;
        let limit = Infinity;
        for (const other of runtimes) {
          if (other !== runtime) limit = Math.min(limit, other.nextBreakpoint());
        }
        await runtime.process(this.solver, limit);
      }
    }
  }

  /**
   * What the boards wrote on their serial port since this was last called, by part
   * reference: the Serial Monitor's text (SPEC 7.2).
   */
  takeSerial(): Record<string, string> {
    const chunks: Record<string, string> = {};
    for (const [instanceId, part] of this.live) {
      const runtime = part.runtime;
      let text = '';
      if (runtime instanceof AvrRuntime) text = runtime.takeSerial();
      else if (runtime instanceof ScriptedRuntime && part.boardMode === 'scripted') {
        text = runtime.takeLog().join('');
      }
      if (text !== '') chunks[instanceId] = text;
    }
    return chunks;
  }

  /** Text typed in the Serial Monitor, sent to a board's serial port. */
  sendSerial(instanceId: string, text: string): void {
    const part = this.live.get(instanceId);
    const runtime = part?.runtime;
    if (runtime instanceof AvrRuntime) runtime.sendSerial(text);
    else if (runtime instanceof ScriptedRuntime && part?.boardMode === 'scripted') {
      runtime.setControl(SERIAL_CONTROL, text);
    }
  }

  /** The board's reset button: its program or sketch starts again; the circuit runs on. */
  async resetBoard(instanceId: string): Promise<void> {
    const part = this.live.get(instanceId);
    const runtime = part?.runtime;
    if (part?.boardMode === undefined || runtime === undefined || part.destroyed !== undefined)
      return;
    if (runtime instanceof AvrRuntime) {
      runtime.reset();
      return;
    }
    runtime.restart();
    if (this.scriptsStarted) await runtime.start(this.solver);
  }

  private watchRatings(): RuntimeRules {
    return new RuntimeRules(
      describeCircuit(
        this.project,
        this.lookup,
        new Map([...this.live].map(([instanceId, part]) => [instanceId, part.instance])),
      ),
    );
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
  ): Pick<
    LivePart,
    | 'monitor'
    | 'bindings'
    | 'solids'
    | 'windowed'
    | 'readouts'
    | 'traces'
    | 'traceTimes'
    | 'traceValues'
  > {
    const watched = (expression: CompiledExpression): Watched => ({
      expression,
      windows: expression.createWindows(),
      value: 0,
    });
    const bindings = part.bindings.map(({ expr }) => watched(expr));
    const solids = part.solidBindings.map(({ expr }) => watched(expr));
    const readouts = part.readouts.map(({ expr }) => watched(expr));
    const traces = part.traces.map(({ expr }) => watched(expr));
    return {
      monitor: new RuleMonitor(instance, () => this.scopeOf(instance)),
      bindings,
      solids,
      readouts,
      traces,
      traceTimes: [],
      traceValues: traces.map(() => []),
      windowed:
        traces.length > 0 ||
        [...bindings, ...solids, ...readouts].some((entry) => entry.windows.length > 0),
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

  /**
   * What overstress does (SPEC 11): a part whose rule names a failure mode fails once the
   * rule has been broken for as long as the rule allows, and from then on behaves as its
   * `damage` block says. With "realistic damage" off, parts only complain.
   */
  private applyDamage(part: LivePart): void {
    if (part.destroyed !== undefined || !this.realisticDamage) return;
    const active = new Set(part.monitor.active.map((issue) => issue.ruleId));
    const time = this.solver.time;
    for (const { rule } of part.part.rules) {
      const effect = rule.effect;
      if (effect === undefined || !active.has(rule.id)) continue;
      if (part.monitor.activeFor(rule.id, time) < (effect.afterSeconds ?? 0)) continue;
      const cause = part.monitor.raised.get(rule.id);
      part.instance.failAs(effect.damage);
      // A destroyed part's script stops: its pins went with the rest of the model.
      part.runtime?.stop();
      part.destroyed = { state: 'destroyed', mode: effect.damage, ruleId: rule.id, at: time };
      part.obituary = this.obituary(part, effect.damage, time, cause);
      return;
    }
  }

  /** The Problems entry for a part that has just failed: what did it, and what it is now. */
  private obituary(part: LivePart, mode: string, time: number, cause: Issue | undefined): Issue {
    const { instanceId } = part.data;
    const name = part.part.definition.meta.name;
    const becomes = part.part.damage[mode]?.mode.becomes;
    const now =
      becomes === 'open'
        ? 'is now an open circuit: no current passes through it'
        : becomes === 'short'
          ? 'is now a short circuit: its pins are joined as if by a piece of wire'
          : 'no longer behaves as it did';
    return createIssue({
      ruleId: PART_DESTROYED,
      severity: 'error',
      phase: 'runtime',
      title: `${instanceId} destroyed`,
      explanation:
        `${instanceId} (${name}) was destroyed ${formatQuantity(time, 's')} into the run` +
        (cause === undefined ? '.' : `. Cause: ${cause.title}. ${cause.explanation}`) +
        ` ${instanceId} ${now}.`,
      suggestion:
        (cause === undefined ? '' : `${cause.suggestion} `) +
        `Then press Reset: that gives you a whole ${name} again.`,
      parts: [instanceId],
      pins: cause?.targets.pins ?? [],
      ...(cause?.measured === undefined ? {} : { measured: cause.measured }),
    });
  }

  /** After every accepted step: rules, damage, and the bindings that average over time. */
  private afterStep(): void {
    const time = this.solver.time;
    this.ratings.sample(time, {
      voltage: (pin) => {
        const net = this.nets.netOf(pin);
        return net !== undefined && this.solver.hasNode(net) ? this.solver.voltage(net) : 0;
      },
      current: this.into,
      power: (instanceId) => this.live.get(instanceId)?.instance.power() ?? 0,
    });
    for (const part of this.live.values()) {
      // A part that has failed is no longer judged: it has no ratings left to break.
      if (part.destroyed === undefined) {
        part.monitor.step(time);
        this.applyDamage(part);
      }
      if (!part.windowed) continue;
      const scope = part.instance.scope(this.solver);
      for (const entry of part.bindings) if (entry.windows.length > 0) this.evaluate(entry, scope);
      for (const entry of part.solids) if (entry.windows.length > 0) this.evaluate(entry, scope);
      for (const entry of part.readouts) if (entry.windows.length > 0) this.evaluate(entry, scope);
      if (part.traces.length > 0) this.record(part, scope, time);
    }
  }

  /** Takes one sample of every trace of an instrument. */
  private record(part: LivePart, scope: Partial<ExpressionScope>, time: number): void {
    if (part.traceTimes.length >= MAX_PENDING_SAMPLES) {
      // Nobody is looking: keep the newer half.
      const keep = MAX_PENDING_SAMPLES / 2;
      part.traceTimes = part.traceTimes.slice(-keep);
      part.traceValues = part.traceValues.map((values) => values.slice(-keep));
    }
    part.traceTimes.push(time);
    part.traces.forEach((entry, index) => {
      this.evaluate(entry, scope);
      part.traceValues[index]?.push(typeof entry.value === 'number' ? entry.value : 0);
    });
  }

  /**
   * What the instruments recorded since this was last called, by part reference: the
   * samples are handed over and forgotten here.
   */
  takeTraces(): Record<string, TraceChunk> {
    const chunks: Record<string, TraceChunk> = {};
    for (const [instanceId, part] of this.live) {
      if (part.traces.length === 0 || part.traceTimes.length === 0) continue;
      chunks[instanceId] = {
        names: part.part.traces.map((trace) => trace.name),
        times: part.traceTimes,
        values: part.traceValues,
      };
      part.traceTimes = [];
      part.traceValues = part.traces.map(() => []);
    }
    return chunks;
  }

  /**
   * Runs the circuit forward to exactly `until`. Returns false when it cannot be solved;
   * the reason is then among the issues of the snapshot.
   */
  advance(until: number): boolean {
    if (this.scripted) throw new Error('A circuit with scripts is run with advanceAsync.');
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

  /**
   * The same for a circuit with behavior scripts (SPEC 6.4): the circuit stops at every
   * moment a script must hear of, waits for its answer, and goes on from there. The
   * scripts are loaded and their `init` run the first time.
   */
  async advanceAsync(until: number): Promise<boolean> {
    if (this.failed) return false;
    const runtimes = this.runningScripts();
    if (!this.scriptsStarted) {
      this.scriptsStarted = true;
      for (const runtime of runtimes) await runtime.start(this.solver);
    }
    await this.settle(runtimes);
    while (this.solver.time < until) {
      let stop = until;
      for (const runtime of runtimes) stop = Math.min(stop, runtime.nextBreakpoint());
      if (!(stop > this.solver.time)) stop = until;
      if (!this.solver.step(stop)) {
        this.failed = true;
        return false;
      }
      await this.settle(runtimes);
      this.afterStep();
    }
    return true;
  }

  /** Stops the scripts and lets the sandbox forget them. The simulation is not used again. */
  dispose(): void {
    for (const part of this.live.values()) part.runtime?.stop();
  }

  /** Back to t = 0, nothing powered, every rule forgotten. */
  reset(): void {
    this.solver.reset();
    this.failed = false;
    this.scriptsStarted = false;
    for (const part of this.live.values()) part.runtime?.restart();
    this.rebuildFailedParts();
    for (const part of this.live.values())
      Object.assign(part, this.watch(part.part, part.instance));
    this.ratings = this.watchRatings();
    this.checkStatic();
  }

  /** Makes whole again every part that failed: a reset undoes all damage (SPEC 11). */
  private rebuildFailedParts(): void {
    for (const [instanceId, part] of this.live) {
      if (part.destroyed === undefined) continue;
      part.instance.detach();
      const instance = new PartInstance(part.part, {
        instanceId,
        props: part.data.props,
        controls: { ...part.instance.ctl },
        nodeOf: (pinId) => this.nets.netOf({ instanceId, pinId }) ?? pinKey({ instanceId, pinId }),
      });
      instance.attach(this.circuit);
      if (part.runtime !== undefined) this.connectRuntime(part.runtime, instance);
      this.live.set(instanceId, {
        data: part.data,
        part: part.part,
        instance,
        destroyed: undefined,
        obituary: undefined,
        runtime: part.runtime,
        boardMode: part.boardMode,
        ...this.watch(part.part, instance),
      });
    }
  }

  /** The user operated a control of a part: turned a knob, pressed a button. */
  setControl(instanceId: string, controlId: string, value: Scalar): void {
    const part = this.live.get(instanceId);
    if (controlId.startsWith(PANEL_CONTROL)) {
      // The pin panel of a board: its pins, not a control of the part file.
      if (part?.boardMode === 'panel')
        part.runtime?.setControl(controlId.slice(PANEL_CONTROL.length), value);
      return;
    }
    part?.instance.setControl(controlId, value);
    part?.runtime?.setControl(controlId, value);
  }

  /** The user changed a property of a part in the inspector. */
  setProperty(instanceId: string, propertyId: string, value: Scalar): void {
    const part = this.live.get(instanceId);
    if (part === undefined) return;
    part.instance.setProperty(propertyId, value);
    // A rating may be a property: the generic rules are read afresh from the new values.
    part.data = { ...part.data, props: { ...part.data.props, [propertyId]: value } };
    this.project = {
      ...this.project,
      parts: this.project.parts.map((data) => (data.instanceId === instanceId ? part.data : data)),
    };
    this.ratings = this.watchRatings();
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
    const generic = this.ratings.raised;
    const issues: Issue[] = [...this.buildIssues, ...this.solver.issues, ...generic];
    const active: string[] = [
      ...this.buildIssues.map((issue) => issue.id),
      ...this.solver.issues.map((issue) => issue.id),
      ...this.ratings.active,
    ];
    for (const [instanceId, part] of this.live) {
      const scope = part.instance.scope(this.solver);
      for (const entry of [...part.bindings, ...part.solids, ...part.readouts]) {
        // The ones that average over time were brought up to date by the last step.
        if (entry.windows.length === 0) this.evaluate(entry, scope);
      }
      // A destroyed instrument measures nothing.
      const readouts =
        part.readouts.length === 0 || part.destroyed !== undefined
          ? undefined
          : Object.fromEntries(
              part.part.readouts.map(({ name }, index) => {
                const value = part.readouts[index]?.value;
                return [name, typeof value === 'number' ? value : 0];
              }),
            );
      const currents: Record<string, number> = {};
      for (const pin of part.part.definition.pins) {
        currents[pin.id] = part.instance.pinCurrent(pin.id);
      }
      const stressing =
        part.monitor.active[0] ??
        generic.find(
          (issue) => this.ratings.active.has(issue.id) && issue.targets.parts.includes(instanceId),
        );
      const damage: PartDamage | undefined =
        part.destroyed ??
        (stressing === undefined ? undefined : { state: 'stressed', ruleId: stressing.ruleId });
      const screen = this.screenOf(part);
      const board: BoardReading | undefined =
        part.boardMode === undefined
          ? undefined
          : {
              mode: part.boardMode,
              ...(part.runtime instanceof PanelRuntime ? { panel: part.runtime.panel } : {}),
            };
      parts[instanceId] = {
        currents,
        power: part.instance.power(),
        bindings: part.bindings.map((entry) => entry.value),
        solids: part.solids.map((entry) => entry.value),
        ...(damage === undefined ? {} : { damage }),
        ...(readouts === undefined ? {} : { readouts }),
        ...(screen === undefined ? {} : { screen }),
        ...(board === undefined ? {} : { board }),
      };
      if (part.runtime !== undefined) {
        // A script's problems last: a script that failed stays stopped until a reset.
        for (const issue of part.runtime.issues) {
          issues.push(issue);
          active.push(issue.id);
        }
      }
      if (part.destroyed === undefined || part.obituary === undefined) {
        issues.push(...part.monitor.raised.values());
        active.push(...part.monitor.active.map((issue) => issue.id));
      } else {
        // What destroyed the part is told once, by the entry that records its end.
        const cause = part.destroyed.ruleId;
        issues.push(part.obituary);
        active.push(part.obituary.id);
        for (const issue of part.monitor.raised.values()) {
          if (issue.ruleId !== cause) issues.push(issue);
        }
      }
    }

    return {
      time: this.solver.time,
      nets,
      wires: this.wireCurrents.compute(this.into),
      parts,
      issues,
      active,
    };
  }

  /** The last picture of a part's screen; nothing for a destroyed part, whose screen is dark. */
  private screenOf(part: LivePart): ScreenReading | undefined {
    const display = part.part.definition.visual.display;
    const runtime = part.runtime;
    const pixels = runtime?.display ?? null;
    if (
      display === undefined ||
      runtime === undefined ||
      pixels === null ||
      part.destroyed !== undefined
    ) {
      return undefined;
    }
    return {
      width: display.widthPx,
      height: display.heightPx,
      revision: runtime.displayRevision,
      pixels,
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
      // A new program, another mode or another board is another run, as on the bench
      // when the board is flashed. An edited sketch waits for the next run (as Wokwi does).
      [
        project.firmware.mode ?? 'program',
        project.firmware.board ?? '',
        project.firmware.program === undefined ? '' : seedOf(project.firmware.program.hex),
      ],
    ]);
  }
}

/** The values of a part's own controls, without the settings of a board's pin panel. */
/** A stable number from a text, for the seed of a sketch's random generator. */
function seedOf(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index++) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  }
  return hash >>> 0;
}
