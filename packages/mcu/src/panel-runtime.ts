import {
  LogicPin,
  createIssue,
  type CircuitElement,
  type Issue,
  type NodeName,
  type Solver,
} from '@circuit-sim/core';
import type { CoSimulation, Scalar } from '@circuit-sim/parts';
import type { BoardPin, BoardPins } from './board.ts';

/** What the user set a pin to in the pin panel (SPEC 7.3). */
export type PanelMode = 'input' | 'input_pullup' | 'input_pulldown' | 'output' | 'pwm';

export const PANEL_MODES: readonly PanelMode[] = [
  'input',
  'input_pullup',
  'input_pulldown',
  'output',
  'pwm',
];

export interface PanelSetting {
  readonly mode: PanelMode;
  /** The level an output drives. */
  readonly level: boolean;
  /** The high fraction of a PWM period, 0 to 1. */
  readonly duty: number;
  /** PWM frequency, Hz. */
  readonly frequency: number;
}

/** A pin as the panel shows it: its setting and what the chip would read on it. */
export interface PanelPinReading extends PanelSetting {
  readonly inputOnly: boolean;
  /** The logic level read on the pin; null between the thresholds. */
  readonly read: boolean | null;
  /** The voltage of the pin, V, from the board's ground. */
  readonly voltage: number;
  /** The analog-to-digital converter's reading, for a pin that has one. */
  readonly adc?: number;
}

/** Rule ids raised by the pin panel. */
export const PANEL_RULES = { capability: 'MCU-PIN-CAPABILITY' } as const;

const EPS = 1e-12;
const DEFAULT: PanelSetting = { mode: 'input', level: false, duty: 0.5, frequency: 1000 };

interface LivePin {
  readonly spec: BoardPin;
  readonly element: LogicPin;
  setting: PanelSetting;
  /** For PWM: the level now driven and when it changes next. */
  high: boolean;
  nextEdge: number;
}

/**
 * A board without a program, its pins set by hand (SPEC 7.3, the pin panel): each pin an
 * input (with the chip's pull-up or pull-down), an output at a level, or a PWM output.
 * It is how a wiring is checked before there is firmware; on boards whose firmware is not
 * emulated (the ESP32) it is the electrical model on its own.
 *
 * At power-up every pin is an input with the pull the chip has at reset, so strapping
 * pins read as the real chip reads them.
 */
export class PanelRuntime implements CoSimulation {
  readonly instanceId: string;
  state: Record<string, unknown> = {};
  display: Uint8ClampedArray | null = null;
  displayRevision = 0;
  onState: ((state: Record<string, unknown>) => void) | null = null;

  private readonly board: BoardPins;
  private readonly pins = new Map<string, LivePin>();
  private readonly issueById = new Map<string, Issue>();
  private solver: Solver | null = null;
  private pending: [string, Scalar][] = [];
  private started = false;

  constructor(board: BoardPins) {
    this.board = board;
    this.instanceId = board.instanceId;
    for (const spec of board.pins) {
      const element = new LogicPin(
        `${board.instanceId}/pin:${spec.id}`,
        [spec.node, spec.supply, spec.ground, spec.reference],
        {
          vil: spec.vil,
          vih: spec.vih,
          fractional: spec.fractional,
          rOut: spec.rOut,
          rPull: board.pullOhms,
        },
      );
      const live: LivePin = { spec, element, setting: DEFAULT, high: false, nextEdge: Infinity };
      this.pins.set(spec.id, live);
      this.applyReset(live);
    }
  }

  private applyReset(pin: LivePin): void {
    pin.setting = DEFAULT;
    pin.high = false;
    pin.nextEdge = Infinity;
    pin.element.setMode('input');
    pin.element.setPull(pin.spec.resetPull ?? 'none');
  }

  get pinElements(): readonly {
    readonly element: CircuitElement;
    readonly pins: readonly (string | undefined)[];
  }[] {
    return [...this.pins.values()].map((pin) => ({
      element: pin.element,
      pins: [pin.spec.id, undefined, undefined, undefined],
    }));
  }

  get issues(): readonly Issue[] {
    return [...this.issueById.values()];
  }

  private voltage(node: NodeName): number {
    const solver = this.solver;
    if (!solver?.hasNode(node)) return 0;
    const ground = this.board.ground;
    return solver.voltage(node) - (solver.hasNode(ground) ? solver.voltage(ground) : 0);
  }

  /** Every pin as the panel shows it. */
  get panel(): Readonly<Record<string, PanelPinReading>> {
    const readings: Record<string, PanelPinReading> = {};
    const reference =
      typeof this.board.adcReference === 'number'
        ? this.board.adcReference
        : this.voltage(this.board.adcReference);
    const top = 2 ** this.board.adcBits - 1;
    for (const [id, pin] of this.pins) {
      const voltage = this.voltage(pin.spec.node);
      const adc =
        pin.spec.adc && reference > 0
          ? Math.min(top, Math.max(0, Math.round((voltage / reference) * top)))
          : undefined;
      readings[id] = {
        ...pin.setting,
        inputOnly: pin.spec.inputOnly,
        read: pin.element.read(),
        voltage,
        ...(adc === undefined ? {} : { adc }),
      };
    }
    return readings;
  }

  /**
   * A change in the panel, as `<pin>.<field>` (`mode`, `level`, `duty`, `frequency`). An
   * input-only pin set to drive is refused, and the refusal is reported.
   */
  setControl(id: string, value: Scalar): void {
    this.pending.push([id, value]);
  }

  private apply(id: string, value: Scalar, time: number): void {
    const dot = id.lastIndexOf('.');
    const pin = this.pins.get(id.slice(0, dot));
    if (pin === undefined) return;
    const field = id.slice(dot + 1);
    const setting = { ...pin.setting };
    switch (field) {
      case 'mode':
        if (typeof value !== 'string' || !(PANEL_MODES as readonly string[]).includes(value))
          return;
        setting.mode = value as PanelMode;
        break;
      case 'level':
        setting.level = value === true || value === 1;
        break;
      case 'duty':
        if (typeof value !== 'number' || !Number.isFinite(value)) return;
        setting.duty = Math.min(1, Math.max(0, value));
        break;
      case 'frequency':
        if (typeof value !== 'number' || !(value > 0) || value > 1e6) return;
        setting.frequency = value;
        break;
      default:
        return;
    }
    if (pin.spec.inputOnly && (setting.mode === 'output' || setting.mode === 'pwm')) {
      this.issueById.set(
        `${PANEL_RULES.capability}:${this.instanceId}:${pin.spec.id}`,
        createIssue({
          ruleId: PANEL_RULES.capability,
          severity: 'error',
          phase: 'runtime',
          title: `${pin.spec.id} of ${this.instanceId} cannot be an output`,
          explanation: `${pin.spec.id} (${pin.spec.chipPin}) can only read: the chip has no output driver on it. It stays an input.`,
          suggestion: `Use a pin of ${this.instanceId} that can be an output.`,
          parts: [this.instanceId],
          pins: [{ instanceId: this.instanceId, pinId: pin.spec.id }],
        }),
      );
      return;
    }
    if (pin.spec.inputOnly && setting.mode !== 'input') setting.mode = 'input';
    pin.setting = setting;
    this.drive(pin, time);
  }

  private drive(pin: LivePin, time: number): void {
    const { element, setting } = pin;
    pin.nextEdge = Infinity;
    switch (setting.mode) {
      case 'input':
      case 'input_pullup':
      case 'input_pulldown':
        element.setMode('input');
        element.setPull(
          setting.mode === 'input_pullup'
            ? 'up'
            : setting.mode === 'input_pulldown'
              ? 'down'
              : 'none',
        );
        return;
      case 'output':
        element.setPull('none');
        element.setMode('output');
        element.write(setting.level);
        return;
      case 'pwm': {
        element.setPull('none');
        element.setMode('output');
        if (setting.duty <= 0 || setting.duty >= 1) {
          pin.high = setting.duty >= 1;
          element.write(pin.high);
          return;
        }
        pin.high = true;
        element.write(true);
        pin.nextEdge = time + setting.duty / setting.frequency;
        this.solver?.addBreakpoint(pin.nextEdge);
      }
    }
  }

  async start(solver: Solver): Promise<boolean> {
    this.solver = solver;
    this.started = true;
    await Promise.resolve();
    return true;
  }

  stop(): void {
    this.started = false;
    for (const pin of this.pins.values()) pin.element.release();
  }

  restart(): void {
    this.issueById.clear();
    this.pending = [];
    for (const pin of this.pins.values()) this.applyReset(pin);
  }

  nextBreakpoint(): number {
    let next = Infinity;
    for (const pin of this.pins.values()) next = Math.min(next, pin.nextEdge);
    return next;
  }

  hasWork(time: number): boolean {
    return this.started && (this.pending.length > 0 || this.nextBreakpoint() <= time + EPS);
  }

  async process(solver: Solver): Promise<void> {
    this.solver = solver;
    const time = solver.time;
    const pending = this.pending;
    this.pending = [];
    for (const [id, value] of pending) this.apply(id, value, time);
    for (const pin of this.pins.values()) {
      if (pin.nextEdge > time + EPS) continue;
      const { duty, frequency } = pin.setting;
      pin.high = !pin.high;
      pin.element.write(pin.high);
      pin.nextEdge += (pin.high ? duty : 1 - duty) / frequency;
      solver.addBreakpoint(pin.nextEdge);
    }
    await Promise.resolve();
  }
}
