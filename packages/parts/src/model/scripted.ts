import {
  GROUND,
  LogicPin,
  createIssue,
  type CircuitElement,
  type Issue,
  type NodeName,
  type Solver,
} from '@circuit-sim/core';
import type { PinType } from '../contract.ts';
import type { LoadedPart } from '../loader.ts';
import { scriptIssue, type BehaviorSandbox, type CallOutcome } from '../sandbox/host.ts';
import type { PinView, ScriptEffect, ScriptSnapshot } from '../sandbox/protocol.ts';
import type { Scalar } from '../types.ts';
import type { CoSimulation } from './cosim.ts';

/**
 * The co-simulation of a part whose logic is a script (SPEC 6.3, 6.4, 9). Its logic
 * pins are elements of the circuit that drive and sense like real pins; between two
 * steps of the solver, at the moments its pins change level or its timers fall due, the
 * script is asked what to do, and the circuit goes on from that very moment with what it
 * asked for. Nothing else waits for the script, so a run is the same every time.
 */

/** One logic pin of a scripted part, as the circuit sees it. */
export interface ScriptedPinSpec {
  readonly id: string;
  /** The circuit node the pin is on. */
  readonly node: NodeName;
  /** The part's supply and ground: what the pin drives from, and measures against. */
  readonly supply: NodeName;
  readonly ground: NodeName;
  /** The node fractional thresholds are fractions of (usually the supply). */
  readonly reference: NodeName;
  readonly vil: number;
  readonly vih: number;
  readonly fractional: boolean;
  readonly rOut: number;
}

export interface ScriptedDescriptor {
  readonly instanceId: string;
  readonly source: string;
  readonly pins: readonly ScriptedPinSpec[];
  /** Every pin id the script may name, logic or not. */
  readonly pinIds: readonly string[];
  /**
   * The node of every pin and the node voltages are measured from (the part's ground),
   * so that a script reads the true voltage of supply and passive pins too.
   */
  readonly nodes?: Readonly<Record<string, NodeName>>;
  readonly ground?: NodeName;
  readonly props: Readonly<Record<string, Scalar>>;
  readonly controls: Readonly<Record<string, Scalar>>;
  readonly display?: { readonly width: number; readonly height: number };
  readonly seed: number;
  /** The part pins a logic pin's supply and ground terminals are, when it has them. */
  readonly supplyPin?: string;
  readonly groundPin?: string;
}

/** Pin types that a script drives or reads. Supplies, grounds and passive leads are not its business. */
const LOGIC_TYPES = new Set<PinType>([
  'input',
  'output',
  'bidirectional',
  'tri_state',
  'open_drain',
  'open_source',
  'analog_in',
  'analog_out',
]);

/** A stable number from a text, for the seed of a part's random generator. */
function hash(text: string): number {
  let value = 2166136261;
  for (let k = 0; k < text.length; k++) {
    value ^= text.charCodeAt(k);
    value = Math.imul(value, 16777619) >>> 0;
  }
  return value;
}

/** How a part file's scripted part becomes a co-simulation (SPEC 8.4: the pins' logic blocks). */
export function describeScriptedPart(
  part: LoadedPart,
  options: {
    readonly instanceId: string;
    readonly nodeOf: (pinId: string) => NodeName;
    readonly props: Readonly<Record<string, Scalar>>;
    readonly controls: Readonly<Record<string, Scalar>>;
  },
): ScriptedDescriptor {
  const { definition } = part;
  const supplyPin =
    definition.pins.find((pin) => pin.type === 'power_in') ??
    definition.pins.find((pin) => pin.type === 'power_out');
  const groundPin = definition.pins.find((pin) => pin.type === 'ground');
  const ground = groundPin === undefined ? GROUND : options.nodeOf(groundPin.id);
  const supply = supplyPin === undefined ? ground : options.nodeOf(supplyPin.id);
  const pins = definition.pins
    .filter((pin) => LOGIC_TYPES.has(pin.type))
    .map((pin): ScriptedPinSpec => {
      const logic = pin.logic;
      const absolute = logic?.vil !== undefined && logic.vih !== undefined;
      const fractional = !absolute || logic.relativeTo !== undefined;
      return {
        id: pin.id,
        node: options.nodeOf(pin.id),
        supply,
        ground,
        reference: logic?.relativeTo === undefined ? supply : options.nodeOf(logic.relativeTo),
        vil: absolute ? (logic.vil ?? 0) : 0.3,
        vih: absolute ? (logic.vih ?? 0) : 0.7,
        fractional,
        rOut: logic?.rOut ?? 25,
      };
    });
  const display = definition.visual.display;
  return {
    instanceId: options.instanceId,
    source: part.script ?? '',
    pins,
    pinIds: definition.pins.map((pin) => pin.id),
    nodes: Object.fromEntries(definition.pins.map((pin) => [pin.id, options.nodeOf(pin.id)])),
    ground,
    props: options.props,
    controls: options.controls,
    ...(display === undefined
      ? {}
      : { display: { width: display.widthPx, height: display.heightPx } }),
    seed: hash(`${definition.id}/${options.instanceId}`),
    ...(supplyPin === undefined ? {} : { supplyPin: supplyPin.id }),
    ...(groundPin === undefined ? {} : { groundPin: groundPin.id }),
  };
}

type Edge = 'rising' | 'falling' | 'both';

interface LivePin {
  readonly spec: ScriptedPinSpec;
  readonly element: LogicPin;
  /** Which edges the script asked to be told about. */
  watch: Edge | null;
  lastRise: number;
  lastFall: number;
  pwm: { duty: number; frequency: number } | undefined;
}

interface PinEvent {
  readonly pin: string;
  readonly level: boolean;
  readonly time: number;
}

interface Timer {
  readonly at: number;
  readonly run: () => Promise<void> | void;
}

/** Most consecutive rounds of script calls at one instant before a loop is assumed. */
const MAX_ROUNDS_PER_INSTANT = 200;
/** Lines of the script's log kept for the user. */
const MAX_LOG_LINES = 200;
/** Log lines kept for `takeLog` while nobody collects them. */
const MAX_UNREAD = 10_000;

/**
 * Solver options for a circuit with scripted parts: digital edges and bus timing need a
 * finer smallest step than analog circuits (1 µs), or every edge would land up to a
 * microsecond late.
 */
export const SCRIPTED_SOLVER_OPTIONS = { dtMin: 1e-9 } as const;

/** Rule ids raised by the co-simulation itself. */
export const COSIM_RULES = { loop: 'PART-SCRIPT-LOOP' } as const;

export class ScriptedRuntime implements CoSimulation {
  readonly instanceId: string;
  /** The script's `ctx.state`, as of its last callback. */
  state: Record<string, unknown> = {};
  /** The last picture the part showed on its screen, RGBA. */
  display: Uint8ClampedArray | null = null;
  /** Counts the pictures, so that a viewer knows when there is a new one. */
  displayRevision = 0;
  tone: { frequency: number; volume: number } = { frequency: 0, volume: 0 };
  readonly log: string[] = [];
  /** What the script logged since `takeLog` was last called. */
  private unread: string[] = [];

  private readonly descriptor: ScriptedDescriptor;
  private readonly sandbox: BehaviorSandbox;
  private readonly pins = new Map<string, LivePin>();
  private readonly issueById = new Map<string, Issue>();
  private events: PinEvent[] = [];
  private timers: Timer[] = [];
  private scriptTimers = new Map<number, number>();
  private tick: { period: number; next: number } | null = null;
  private controls: Record<string, Scalar>;
  /** Changes to the script's state are told to whoever listens (a part's expressions). */
  onState: ((state: Record<string, unknown>) => void) | null = null;
  private pendingControls: [string, Scalar][] = [];
  private readonly decoders: Decoder[] = [];
  private started = false;
  private dead = false;
  private solver: Solver | null = null;
  private lastInstant = Number.NaN;
  private roundsAtInstant = 0;

  constructor(descriptor: ScriptedDescriptor, sandbox: BehaviorSandbox) {
    this.descriptor = descriptor;
    this.sandbox = sandbox;
    this.instanceId = descriptor.instanceId;
    this.controls = { ...descriptor.controls };
    for (const spec of descriptor.pins) {
      const element = new LogicPin(
        `${descriptor.instanceId}/pin:${spec.id}`,
        [spec.node, spec.supply, spec.ground, spec.reference],
        {
          vil: spec.vil,
          vih: spec.vih,
          fractional: spec.fractional,
          rOut: spec.rOut,
          onChange: (level, time) => {
            this.events.push({ pin: spec.id, level, time });
          },
        },
      );
      this.pins.set(spec.id, {
        spec,
        element,
        watch: null,
        lastRise: Number.NaN,
        lastFall: Number.NaN,
        pwm: undefined,
      });
    }
  }

  /** The elements that stand for the logic pins in the circuit. */
  get elements(): readonly CircuitElement[] {
    return [...this.pins.values()].map((pin) => pin.element);
  }

  /**
   * The logic pins with the part pin each terminal stands for: the pin itself, then the
   * supply and ground it drives from. The threshold reference draws nothing.
   */
  get pinElements(): readonly {
    readonly element: CircuitElement;
    readonly pins: readonly (string | undefined)[];
  }[] {
    return [...this.pins.values()].map((pin) => ({
      element: pin.element,
      pins: [pin.spec.id, this.descriptor.supplyPin, this.descriptor.groundPin, undefined],
    }));
  }

  /** Problems the script or the co-simulation raised. */
  get issues(): readonly Issue[] {
    return [...this.issueById.values()];
  }

  /** True once the script failed: its pins have let go, and it is no longer called. */
  get failed(): boolean {
    return this.dead;
  }

  private key(): string {
    return this.descriptor.instanceId;
  }

  private snapshot(time: number): ScriptSnapshot {
    const solver = this.solver;
    const pins: Record<string, PinView> = {};
    const { nodes, ground } = this.descriptor;
    for (const id of this.descriptor.pinIds) {
      const node = nodes?.[id];
      const voltage =
        solver === null || node === undefined || !solver.hasNode(node)
          ? 0
          : solver.voltage(node) -
            (ground !== undefined && solver.hasNode(ground) ? solver.voltage(ground) : 0);
      pins[id] = { voltage, level: null };
    }
    for (const [id, pin] of this.pins) {
      const voltage =
        solver === null ? 0 : solver.voltage(pin.spec.node) - solver.voltage(pin.spec.ground);
      pins[id] = {
        voltage,
        level: pin.element.read(),
        ...(pin.pwm === undefined ? {} : { pwm: pin.pwm }),
      };
    }
    return { time, pins, controls: { ...this.controls } };
  }

  private raise(issue: Issue): void {
    this.issueById.set(issue.id, issue);
  }

  /** Lets go of every pin: the part is as good as unpowered. */
  private die(): void {
    this.dead = true;
    for (const pin of this.pins.values()) {
      pin.element.setMode('hi_z');
      pin.element.setPull('none');
    }
    this.timers = [];
    this.tick = null;
    this.events = [];
  }

  private async call(
    callback: 'init' | 'onPinChange' | 'onControl' | 'tick' | 'onReset' | 'timer' | 'helper',
    args: readonly unknown[],
    time: number,
    during: string,
  ): Promise<CallOutcome | null> {
    if (this.dead) return null;
    const outcome = await this.sandbox.call(this.key(), callback, args, this.snapshot(time));
    if (outcome.status !== 'ok') {
      this.raise(scriptIssue(this.instanceId, outcome, during));
      if (outcome.status === 'timeout') this.sandbox.restart();
      this.die();
      return null;
    }
    this.state = { ...outcome.state };
    this.onState?.(this.state);
    this.apply(outcome.effects, time);
    return outcome;
  }

  /** Loads the script and runs its `init`. Returns false when it does not load. */
  async start(solver: Solver): Promise<boolean> {
    this.solver = solver;
    if (this.started) return !this.dead;
    this.started = true;
    const loaded = await this.sandbox.load(this.key(), this.descriptor.source, {
      pins: this.descriptor.pinIds,
      props: this.descriptor.props,
      seed: this.descriptor.seed,
      ...(this.descriptor.display === undefined ? {} : { display: this.descriptor.display }),
    });
    if (loaded.status !== 'loaded') {
      this.raise(
        scriptIssue(
          this.instanceId,
          loaded.status === 'timeout' ? loaded : { status: 'error', message: loaded.message },
          'while loading',
        ),
      );
      if (loaded.status === 'timeout') this.sandbox.restart();
      this.die();
      return false;
    }
    await this.call('init', [], solver.time, 'in init()');
    return !this.dead;
  }

  /** Forgets the script: it is no longer called, and its pins are inputs again. */
  stop(): void {
    if (this.started) this.sandbox.unload(this.key());
    this.started = false;
    this.die();
    for (const pin of this.pins.values()) pin.element.release();
  }

  /** Back to before `start`, for a run from t = 0: the script is loaded afresh. */
  restart(): void {
    this.stop();
    this.dead = false;
    this.state = {};
    this.display = null;
    this.displayRevision = 0;
    this.tone = { frequency: 0, volume: 0 };
    this.log.length = 0;
    this.unread = [];
    this.issueById.clear();
    this.events = [];
    this.timers = [];
    this.scriptTimers.clear();
    this.tick = null;
    this.pendingControls = [];
    this.decoders.length = 0;
    this.busFree.clear();
    this.lastInstant = Number.NaN;
    this.roundsAtInstant = 0;
    for (const pin of this.pins.values()) {
      pin.watch = null;
      pin.lastRise = Number.NaN;
      pin.lastFall = Number.NaN;
      pin.pwm = undefined;
    }
  }

  /** The user operated a control: the script hears of it before the next step. */
  setControl(id: string, value: Scalar): void {
    this.controls = { ...this.controls, [id]: value };
    this.pendingControls.push([id, value]);
  }

  /** The earliest moment the solver must land on for this part, or Infinity. */
  nextBreakpoint(): number {
    let next = this.tick?.next ?? Infinity;
    for (const timer of this.timers) next = Math.min(next, timer.at);
    return next;
  }

  /** True when something must be done at `time` before the circuit goes on. */
  hasWork(time: number): boolean {
    if (this.dead) return false;
    return (
      this.events.length > 0 ||
      this.pendingControls.length > 0 ||
      this.nextBreakpoint() <= time + 1e-12
    );
  }

  /**
   * Does what is due at the solver's present time: tells the script and the bus
   * decoders about pin changes, runs timers and ticks, passes on control changes.
   */
  async process(solver: Solver): Promise<void> {
    this.solver = solver;
    const time = solver.time;
    if (time === this.lastInstant) {
      this.roundsAtInstant += 1;
      if (this.roundsAtInstant > MAX_ROUNDS_PER_INSTANT) {
        this.raise(
          createIssue({
            ruleId: COSIM_RULES.loop,
            severity: 'error',
            phase: 'runtime',
            title: `The script of ${this.instanceId} reacts to itself without end`,
            explanation: `At t = ${time} s the script of ${this.instanceId} changed its pins ${MAX_ROUNDS_PER_INSTANT} times in a row without simulation time going on: each change made it change them again. It was stopped.`,
            suggestion:
              'Check that the script does not answer a change of a pin by changing that same pin back.',
            parts: [this.instanceId],
          }),
        );
        this.die();
        return;
      }
    } else {
      this.lastInstant = time;
      this.roundsAtInstant = 0;
    }

    const events = this.events;
    this.events = [];
    for (const event of events) {
      const pin = this.pins.get(event.pin);
      if (pin === undefined) continue;
      this.measure(pin, event);
      for (const decoder of this.decoders) await decoder.edge(event);
      const wanted =
        pin.watch === 'both' ||
        (pin.watch === 'rising' && event.level) ||
        (pin.watch === 'falling' && !event.level);
      if (wanted) await this.call('onPinChange', [event.pin], event.time, 'in onPinChange()');
    }

    const controls = this.pendingControls;
    this.pendingControls = [];
    for (const [id, value] of controls) {
      await this.call('onControl', [id, value], time, 'in onControl()');
    }

    const due = this.timers.filter((timer) => timer.at <= time + 1e-12);
    this.timers = this.timers.filter((timer) => timer.at > time + 1e-12);
    for (const timer of due.sort((a, b) => a.at - b.at)) await timer.run();

    if (this.tick !== null && this.tick.next <= time + 1e-12) {
      const { period } = this.tick;
      this.tick = { period, next: this.tick.next + period };
      solver.addBreakpoint(this.tick.next);
      await this.call('tick', [period], time, 'in tick()');
    }
  }

  /** PWM as seen on a pin: frequency and duty of the last whole period. */
  private measure(pin: LivePin, event: PinEvent): void {
    if (event.level) {
      if (!Number.isNaN(pin.lastRise)) {
        const period = event.time - pin.lastRise;
        if (period > 0) {
          const high = pin.lastFall > pin.lastRise ? pin.lastFall - pin.lastRise : 0;
          pin.pwm = { duty: high / period, frequency: 1 / period };
        }
      }
      pin.lastRise = event.time;
    } else {
      pin.lastFall = event.time;
    }
  }

  /** Schedules `run` at `at`, making the solver land there. */
  schedule(at: number, run: () => Promise<void> | void): void {
    this.timers.push({ at, run });
    this.solver?.addBreakpoint(at);
  }

  /** The lines the script logged since the last call: a scripted board's serial output. */
  takeLog(): string[] {
    const lines = this.unread;
    this.unread = [];
    return lines;
  }

  /** What the decoders need of a pin. */
  pin(id: string): LogicPin | undefined {
    return this.pins.get(id)?.element;
  }

  /** The net a pin of the part is on. */
  nodeOf(id: string): NodeName {
    return this.pins.get(id)?.spec.node ?? this.descriptor.nodes?.[id] ?? id;
  }

  /** The I2C devices the script has set up, for a board's I2C peripheral (D105). */
  get i2cTargets(): I2cTarget[] {
    if (this.dead) return [];
    return this.decoders.filter((d): d is I2cDevice => d instanceof I2cDevice).map((d) => d.target);
  }

  /** The SPI devices the script has set up, for a board's SPI peripheral (D105). */
  get spiTargets(): SpiTarget[] {
    if (this.dead) return [];
    return this.decoders.filter((d): d is SpiDevice => d instanceof SpiDevice).map((d) => d.target);
  }

  /** Calls a protocol helper of the script, and returns what its handler gave back. */
  async helper(id: number, what: string, data: unknown, time: number): Promise<unknown> {
    const outcome = await this.call('helper', [id, what, data], time, 'in a protocol handler');
    return outcome?.status === 'ok' ? outcome.value : undefined;
  }

  /** When each bus this part masters is free again, by its clock pin. */
  private readonly busFree = new Map<string, number>();

  /**
   * Clocks out an I²C transfer: START, the address, the bytes to write, a repeated
   * START and the bytes to read when there are any, STOP. Lines are driven open-drain
   * and read back, so a device that does not acknowledge is noticed.
   */
  private i2cMaster(effect: Extract<ScriptEffect, { kind: 'i2cTransfer' }>, time: number): void {
    const sda = this.pin(effect.sda);
    const scl = this.pin(effect.scl);
    if (sda === undefined || scl === undefined) return;
    const quarter = 1 / effect.frequency / 4;
    let at = Math.max(time, this.busFree.get(effect.scl) ?? 0);
    const steps: { at: number; run: () => void }[] = [];
    const step = (run: () => void): void => {
      steps.push({ at, run });
      at += quarter;
    };
    const line = (pin: LogicPin, high: boolean) => (): void => {
      pin.setMode('open_drain');
      pin.write(high);
    };
    let ack = true;
    const received: number[] = [];
    const start = (): void => {
      step(line(sda, true));
      step(line(scl, true));
      step(line(sda, false));
      step(line(scl, false));
    };
    const sendByte = (byte: number): void => {
      for (let bit = 7; bit >= 0; bit--) {
        step(line(sda, ((byte >> bit) & 1) === 1));
        step(line(scl, true));
        step(() => undefined);
        step(line(scl, false));
      }
      step(line(sda, true));
      step(line(scl, true));
      step(() => {
        if (sda.level) ack = false;
      });
      step(line(scl, false));
    };
    const readByte = (last: boolean): void => {
      let value = 0;
      for (let bit = 7; bit >= 0; bit--) {
        step(line(sda, true));
        step(line(scl, true));
        step(() => {
          value = (value << 1) | (sda.level ? 1 : 0);
        });
        step(line(scl, false));
      }
      step(() => {
        received.push(value & 0xff);
        sda.setMode('open_drain');
        sda.write(last);
      });
      step(line(scl, true));
      step(() => undefined);
      step(line(scl, false));
    };
    if (effect.write.length > 0 || effect.read === 0) {
      start();
      sendByte(effect.address << 1);
      for (const byte of effect.write) sendByte(byte);
    }
    if (effect.read > 0) {
      start();
      sendByte((effect.address << 1) | 1);
      for (let k = 0; k < effect.read; k++) readByte(k === effect.read - 1);
    }
    step(line(sda, false));
    step(line(scl, true));
    step(line(sda, true));
    this.busFree.set(effect.scl, at);
    for (const { at: when, run } of steps) this.schedule(when, run);
    this.schedule(at, async () => {
      await this.helper(effect.helper, 'done', { ack, bytes: received }, at);
    });
  }

  /** Clocks out an SPI transfer in mode 0, most significant bit first. */
  private spiMaster(effect: Extract<ScriptEffect, { kind: 'spiTransfer' }>, time: number): void {
    const sck = this.pin(effect.sck);
    if (sck === undefined) return;
    const cs = effect.cs === null ? undefined : this.pin(effect.cs);
    const mosi = effect.mosi === null ? undefined : this.pin(effect.mosi);
    const miso = effect.miso === null ? undefined : this.pin(effect.miso);
    const half = 1 / effect.frequency / 2;
    let at = Math.max(time, this.busFree.get(effect.sck) ?? 0);
    const drive = (pin: LogicPin | undefined, high: boolean) => (): void => {
      if (pin === undefined) return;
      pin.setMode('output');
      pin.write(high);
    };
    const received: number[] = [];
    // Chip select idles high: a device starts listening at its falling edge.
    this.schedule(at, drive(sck, false));
    this.schedule(at, drive(cs, true));
    at += half;
    this.schedule(at, drive(cs, false));
    at += half;
    for (const byte of effect.bytes) {
      let value = 0;
      for (let bit = 7; bit >= 0; bit--) {
        this.schedule(at, drive(mosi, ((byte >> bit) & 1) === 1));
        at += half;
        this.schedule(at, () => {
          drive(sck, true)();
          value = (value << 1) | (miso?.level === true ? 1 : 0);
        });
        at += half;
        this.schedule(at, drive(sck, false));
      }
      const index = received.length;
      received.push(0);
      this.schedule(at, () => {
        received[index] = value & 0xff;
      });
    }
    at += half;
    this.schedule(at, drive(cs, true));
    this.busFree.set(effect.sck, at);
    this.schedule(at, async () => {
      await this.helper(effect.helper, 'done', { bytes: received }, at);
    });
  }

  private apply(effects: readonly ScriptEffect[], time: number): void {
    for (const effect of effects) {
      switch (effect.kind) {
        case 'pinMode':
          this.pins.get(effect.pin)?.element.setMode(effect.mode);
          break;
        case 'pinWrite':
          this.pins.get(effect.pin)?.element.write(effect.level);
          break;
        case 'pinAnalog':
          this.pins.get(effect.pin)?.element.writeAnalog(effect.volts);
          break;
        case 'pinPull':
          this.pins.get(effect.pin)?.element.setPull(effect.pull);
          break;
        case 'watch': {
          const pin = this.pins.get(effect.pin);
          const edge = effect.options.edge;
          if (pin !== undefined) {
            pin.watch = edge === 'rising' || edge === 'falling' ? edge : 'both';
          }
          break;
        }
        case 'timer': {
          const at = Math.max(effect.at, time);
          this.scriptTimers.set(effect.timerId, at);
          this.schedule(at, async () => {
            this.scriptTimers.delete(effect.timerId);
            await this.call('timer', [effect.timerId], at, 'in a ctx.after() callback');
          });
          break;
        }
        case 'tickPeriod':
          this.tick = { period: effect.seconds, next: time + effect.seconds };
          this.solver?.addBreakpoint(this.tick.next);
          break;
        case 'log':
          this.log.push(effect.text);
          if (this.unread.length < MAX_UNREAD) this.unread.push(effect.text);
          if (this.log.length > MAX_LOG_LINES) this.log.splice(0, this.log.length - MAX_LOG_LINES);
          break;
        case 'issue':
          this.raise(
            createIssue({
              ruleId: effect.ruleId,
              severity: effect.severity,
              phase: 'runtime',
              title: effect.title,
              explanation: effect.explanation,
              suggestion: effect.suggestion,
              parts: [this.instanceId],
            }),
          );
          break;
        case 'i2cDevice':
          this.decoders.push(new I2cDevice(this, effect));
          break;
        case 'spiDevice':
          this.decoders.push(new SpiDevice(this, effect));
          break;
        case 'uartPort':
          this.decoders.push(new UartPort(this, effect, time));
          break;
        case 'uartWrite':
          for (const decoder of this.decoders) {
            if (decoder instanceof UartPort && decoder.helperId === effect.helper) {
              decoder.send(effect.bytes, time);
            }
          }
          break;
        case 'i2cTransfer':
          this.i2cMaster(effect, time);
          break;
        case 'spiTransfer':
          this.spiMaster(effect, time);
          break;
        case 'display':
          this.display = effect.pixels;
          this.displayRevision += 1;
          break;
        case 'tone':
          this.tone = { frequency: effect.frequency, volume: effect.volume };
          break;
      }
    }
  }
}

// ----- the bus decoders (SPEC 9: protocol helpers) -----------------------------------------

interface Decoder {
  edge(event: PinEvent): Promise<void>;
}

/**
 * A scripted part's I2C device as a board's I2C peripheral meets it: whole bytes instead
 * of clock edges (D105). It behaves as the same device does on the wires: written bytes
 * reach the script together, at the next START or STOP; a read asks the script for each
 * byte.
 */
export interface I2cTarget {
  readonly instanceId: string;
  readonly address: number;
  /** The nets of its data and clock lines. */
  readonly sda: NodeName;
  readonly scl: NodeName;
  /** A START or repeated START on the bus. */
  start(time: number): Promise<void>;
  /** The address byte of a transfer: true when it is this device's, which acknowledges. */
  select(address: number, read: boolean): boolean;
  /** A byte written to it; true when acknowledged. */
  write(byte: number): boolean;
  /** The next byte it sends. */
  read(time: number): Promise<number>;
  /** A STOP on the bus. */
  stop(time: number): Promise<void>;
}

/** A scripted part's SPI device as a board's SPI peripheral meets it, byte by byte (D105). */
export interface SpiTarget {
  readonly instanceId: string;
  readonly cs: NodeName;
  readonly sck: NodeName;
  readonly mosi: NodeName | null;
  readonly miso: NodeName | null;
  /** True while its chip select is low. */
  readonly selected: boolean;
  /** Shifts one byte in; resolves to the byte it shifted out at the same time. */
  transfer(byte: number, time: number): Promise<number>;
}

/** Drives an open-drain line: low, or let go. */
function openDrain(pin: LogicPin | undefined, low: boolean): void {
  if (pin === undefined) return;
  pin.setMode('open_drain');
  pin.write(!low);
}

/**
 * An I²C device (`ctx.i2c.device`): it follows START and STOP, recognises its address,
 * acknowledges, takes the bytes written to it and gives the bytes read from it. Writes
 * are handed to the script together, at the end of each transfer; a read asks it for
 * each byte.
 */
class I2cDevice implements Decoder {
  private readonly runtime: ScriptedRuntime;
  private readonly address: number;
  private readonly helperId: number;
  private readonly sdaId: string;
  private readonly sclId: string;
  private scl = true;
  private sda = true;
  private phase: 'idle' | 'address' | 'write' | 'read' | 'ignore' = 'idle';
  private bits = 0;
  private byte = 0;
  /** After a byte: true while this device holds SDA low to acknowledge it. */
  private acking = false;
  private reading = false;
  private outgoing = 0;
  private written: number[] = [];

  constructor(runtime: ScriptedRuntime, effect: Extract<ScriptEffect, { kind: 'i2cDevice' }>) {
    this.runtime = runtime;
    this.address = effect.address;
    this.helperId = effect.helper;
    this.sdaId = effect.sda;
    this.sclId = effect.scl;
    this.scl = runtime.pin(this.sclId)?.level ?? true;
    this.sda = runtime.pin(this.sdaId)?.level ?? true;
    openDrain(runtime.pin(this.sdaId), false);
  }

  private release(): void {
    openDrain(this.runtime.pin(this.sdaId), false);
  }

  private async flush(time: number): Promise<void> {
    if (this.written.length === 0) return;
    const bytes = this.written;
    this.written = [];
    await this.runtime.helper(this.helperId, 'write', bytes, time);
  }

  async edge(event: PinEvent): Promise<void> {
    if (event.pin === this.sdaId) {
      const before = this.sda;
      this.sda = event.level;
      // SDA changing while SCL is high: START or STOP. Our own acknowledgement and data
      // bits change SDA only while SCL is low.
      if (!this.scl || before === event.level) return;
      if (!event.level) {
        await this.flush(event.time);
        this.phase = 'address';
        this.bits = 0;
        this.byte = 0;
        this.acking = false;
      } else {
        await this.flush(event.time);
        this.phase = 'idle';
        this.acking = false;
        this.release();
      }
      return;
    }
    if (event.pin !== this.sclId) return;
    this.scl = event.level;
    if (event.level) {
      // Rising: the bit on SDA is valid.
      if (this.acking) return;
      if (this.phase === 'address' || this.phase === 'write') {
        this.byte = ((this.byte << 1) | (this.sda ? 1 : 0)) & 0xff;
        this.bits += 1;
      } else if (this.phase === 'read') {
        this.bits += 1;
        if (this.bits === 9) {
          // The master's acknowledgement: low asks for another byte, high ends the read.
          this.reading = !this.sda;
        }
      }
      return;
    }
    // Falling: time to change SDA.
    if (this.acking) {
      this.acking = false;
      this.release();
      if (this.phase === 'read') {
        await this.sendByte(event.time);
      }
      return;
    }
    if ((this.phase === 'address' || this.phase === 'write') && this.bits === 8) {
      const byte = this.byte;
      this.bits = 0;
      this.byte = 0;
      if (this.phase === 'address') {
        if (byte >> 1 !== this.address) {
          this.phase = 'ignore';
          return;
        }
        this.phase = (byte & 1) === 1 ? 'read' : 'write';
        if (this.phase === 'read') await this.flush(event.time);
      } else {
        this.written.push(byte);
      }
      this.acking = true;
      openDrain(this.runtime.pin(this.sdaId), true);
      return;
    }
    if (this.phase === 'read') {
      if (this.bits < 8) {
        openDrain(this.runtime.pin(this.sdaId), ((this.outgoing >> (7 - this.bits)) & 1) === 0);
      } else if (this.bits === 8) {
        // Let go for the master's acknowledgement.
        this.release();
      } else if (this.bits === 9) {
        if (this.reading) {
          await this.sendByte(event.time);
        } else {
          this.phase = 'ignore';
          this.release();
        }
      }
    }
  }

  // ----- byte by byte, for a board's I2C peripheral (I2cTarget) -----

  get target(): I2cTarget {
    const nodeOf = (id: string): NodeName => this.runtime.nodeOf(id);
    return {
      instanceId: this.runtime.instanceId,
      address: this.address,
      sda: nodeOf(this.sdaId),
      scl: nodeOf(this.sclId),
      start: async (time) => {
        await this.flush(time);
        this.phase = 'address';
      },
      select: (address, read) => {
        if (this.phase !== 'address' || address !== this.address) {
          this.phase = 'ignore';
          return false;
        }
        this.phase = read ? 'read' : 'write';
        return true;
      },
      write: (byte) => {
        if (this.phase !== 'write') return false;
        this.written.push(byte & 0xff);
        return true;
      },
      read: async (time) => {
        if (this.phase !== 'read') return 0xff;
        const value = await this.runtime.helper(this.helperId, 'read', null, time);
        return typeof value === 'number' ? value & 0xff : 0xff;
      },
      stop: async (time) => {
        await this.flush(time);
        this.phase = 'idle';
      },
    };
  }

  private async sendByte(time: number): Promise<void> {
    const value = await this.runtime.helper(this.helperId, 'read', null, time);
    this.outgoing = typeof value === 'number' ? value & 0xff : 0xff;
    this.bits = 0;
    openDrain(this.runtime.pin(this.sdaId), (this.outgoing & 0x80) === 0);
  }
}

/** An SPI device in mode 0 (`ctx.spi.device`): bytes in on MOSI, out on MISO, while CS is low. */
class SpiDevice implements Decoder {
  private readonly runtime: ScriptedRuntime;
  private readonly helperId: number;
  private readonly cs: string;
  private readonly sck: string;
  private readonly mosi: string | null;
  private readonly miso: string | null;
  private selected = false;
  private bits = 0;
  private incoming = 0;
  private outgoing = 0xff;
  private mosiLevel = false;

  constructor(runtime: ScriptedRuntime, effect: Extract<ScriptEffect, { kind: 'spiDevice' }>) {
    this.runtime = runtime;
    this.helperId = effect.helper;
    this.cs = effect.cs;
    this.sck = effect.sck;
    this.mosi = effect.mosi;
    this.miso = effect.miso;
    if (this.miso !== null) runtime.pin(this.miso)?.setMode('hi_z');
  }

  get target(): SpiTarget {
    const nodeOf = (id: string | null): NodeName | null =>
      id === null ? null : this.runtime.nodeOf(id);
    return {
      instanceId: this.runtime.instanceId,
      cs: this.runtime.nodeOf(this.cs),
      sck: this.runtime.nodeOf(this.sck),
      mosi: nodeOf(this.mosi),
      miso: nodeOf(this.miso),
      selected: this.runtime.pin(this.cs)?.level === false,
      transfer: async (byte, time) => {
        const out = this.outgoing;
        const value = await this.runtime.helper(this.helperId, 'transfer', byte & 0xff, time);
        this.outgoing = typeof value === 'number' ? value & 0xff : 0xff;
        return out;
      },
    };
  }

  private drive(): void {
    if (this.miso === null) return;
    const pin = this.runtime.pin(this.miso);
    pin?.setMode('output');
    pin?.write(((this.outgoing >> (7 - this.bits)) & 1) === 1);
  }

  async edge(event: PinEvent): Promise<void> {
    if (event.pin === this.mosi) {
      this.mosiLevel = event.level;
      return;
    }
    if (event.pin === this.cs) {
      this.selected = !event.level;
      this.bits = 0;
      this.incoming = 0;
      if (this.selected) {
        this.drive();
      } else if (this.miso !== null) {
        this.runtime.pin(this.miso)?.setMode('hi_z');
      }
      return;
    }
    if (event.pin !== this.sck) return;
    // Selected while CS is low, whether or not its fall was seen (it may start low).
    const selected = this.runtime.pin(this.cs)?.level === false;
    if (!selected) return;
    if (!this.selected) {
      this.selected = true;
      this.bits = 0;
      this.incoming = 0;
    }
    if (event.level) {
      this.incoming = ((this.incoming << 1) | (this.mosiLevel ? 1 : 0)) & 0xff;
      this.bits += 1;
      return;
    }
    if (this.bits === 8) {
      const value = await this.runtime.helper(this.helperId, 'transfer', this.incoming, event.time);
      this.outgoing = typeof value === 'number' ? value & 0xff : 0xff;
      this.bits = 0;
      this.incoming = 0;
    }
    this.drive();
  }
}

/** A UART (`ctx.uart`): 8 data bits, no parity, one stop bit, idle high. */
class UartPort implements Decoder {
  readonly helperId: number;
  private readonly runtime: ScriptedRuntime;
  private readonly rx: string | null;
  private readonly tx: string | null;
  private readonly bit: number;
  private receiving = false;
  /** When the line to send is free again. */
  private sendingUntil = 0;

  constructor(
    runtime: ScriptedRuntime,
    effect: Extract<ScriptEffect, { kind: 'uartPort' }>,
    time: number,
  ) {
    this.runtime = runtime;
    this.helperId = effect.helper;
    this.rx = effect.rx;
    this.tx = effect.tx;
    this.bit = 1 / effect.baud;
    // The line idles high for a frame before the first byte, so that its start bit is an edge.
    this.sendingUntil = time + 10 * this.bit;
    if (this.tx !== null) {
      const pin = runtime.pin(this.tx);
      pin?.setMode('output');
      pin?.write(true);
    }
  }

  async edge(event: PinEvent): Promise<void> {
    if (event.pin !== this.rx || event.level || this.receiving) return;
    // A start bit: sample each data bit in its middle.
    this.receiving = true;
    const start = event.time;
    let byte = 0;
    for (let k = 0; k < 8; k++) {
      this.runtime.schedule(start + (1.5 + k) * this.bit, () => {
        if (this.runtime.pin(this.rx ?? '')?.level === true) byte |= 1 << k;
      });
    }
    this.runtime.schedule(start + 9.5 * this.bit, async () => {
      this.receiving = false;
      await this.runtime.helper(this.helperId, 'byte', byte, start + 9.5 * this.bit);
    });
    return Promise.resolve();
  }

  /** Sends bytes on TX, one after another, starting now or when the line is free. */
  send(bytes: readonly number[], time: number): void {
    if (this.tx === null) return;
    const pin = this.runtime.pin(this.tx);
    let at = Math.max(time, this.sendingUntil);
    for (const byte of bytes) {
      const levels = [false, ...Array.from({ length: 8 }, (_, k) => ((byte >> k) & 1) === 1), true];
      levels.forEach((level, k) => {
        this.runtime.schedule(at + k * this.bit, () => {
          pin?.write(level);
        });
      });
      at += 10 * this.bit;
    }
    this.sendingUntil = at;
  }
}
