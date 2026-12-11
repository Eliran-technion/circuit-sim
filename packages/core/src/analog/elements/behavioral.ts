import { CircuitElement, volt } from '../element.ts';
import type {
  EventElement,
  IterationStamper,
  MatrixStamper,
  NodeName,
  StampContext,
  TopologyEdge,
} from '../types.ts';

/**
 * Value of a behavioral source. `controls[k]` is the voltage of the k-th control node
 * relative to its island's reference; `time` is the simulation time in seconds.
 * Must be a pure function: the solver calls it many times per step.
 */
export type BehavioralFunction = (controls: readonly number[], time: number) => number;

export interface BehavioralSourceParams {
  /** Whether the function's value is the source's voltage or its current. */
  readonly mode: 'voltage' | 'current';
  readonly fn: BehavioralFunction;
}

/**
 * A source whose value is an arbitrary function of node voltages and time (SPEC 6.2:
 * "behavioral current/voltage source driven by an expression").
 * Terminals: [out+, out-, ...controls]. In current mode the value flows from out+,
 * through the source, to out-. Control nodes are only sensed.
 *
 * The function is solved implicitly: its slope with respect to each control voltage is
 * measured numerically on every Newton iteration.
 */
export class BehavioralSource extends CircuitElement {
  readonly kind = 'behavioral';
  private readonly mode: 'voltage' | 'current';
  private readonly fn: BehavioralFunction;
  private readonly controlCount: number;
  private readonly scratch: number[];
  private readonly slopes: number[];
  private lastValue = 0;

  constructor(id: string, terminals: readonly NodeName[], params: BehavioralSourceParams) {
    if (terminals.length < 2) {
      throw new RangeError(`${id}: a behavioral source needs at least its two output terminals.`);
    }
    super(id, terminals, {
      terminals: terminals.length,
      branches: params.mode === 'voltage' ? 1 : 0,
      nonlinear: true,
    });
    this.mode = params.mode;
    this.fn = params.fn;
    this.controlCount = terminals.length - 2;
    this.scratch = new Array<number>(this.controlCount).fill(0);
    this.slopes = new Array<number>(this.controlCount).fill(0);
  }

  override stampLinear(stamper: MatrixStamper): void {
    if (this.mode !== 'voltage') return;
    const j = this.branch(0);
    stamper.add(this.node(0), j, 1);
    stamper.add(this.node(1), j, -1);
    stamper.add(j, this.node(0), 1);
    stamper.add(j, this.node(1), -1);
  }

  private readControls(x: Float64Array): void {
    for (let k = 0; k < this.controlCount; k++) this.scratch[k] = volt(x, this.node(k + 2));
  }

  /** Evaluates the function and its slopes at the control voltages in `x`. */
  private linearise(x: Float64Array, time: number): number {
    this.readControls(x);
    const value = this.fn(this.scratch, time);
    for (let k = 0; k < this.controlCount; k++) {
      const centre = this.scratch[k] ?? 0;
      const delta = 1e-6 * Math.max(1, Math.abs(centre));
      this.scratch[k] = centre + delta;
      const above = this.fn(this.scratch, time);
      this.scratch[k] = centre - delta;
      const below = this.fn(this.scratch, time);
      this.scratch[k] = centre;
      this.slopes[k] = (above - below) / (2 * delta);
    }
    return value;
  }

  override stampIteration(
    stamper: IterationStamper,
    x: Float64Array,
    context: StampContext,
  ): boolean {
    const value = this.linearise(x, context.time);
    let constant = value;
    for (let k = 0; k < this.controlCount; k++) {
      constant -= (this.slopes[k] ?? 0) * (this.scratch[k] ?? 0);
    }
    const outP = this.node(0);
    const outN = this.node(1);
    if (this.mode === 'voltage') {
      const j = this.branch(0);
      for (let k = 0; k < this.controlCount; k++) {
        stamper.add(j, this.node(k + 2), -(this.slopes[k] ?? 0));
      }
      stamper.addRhs(j, constant);
    } else {
      for (let k = 0; k < this.controlCount; k++) {
        const slope = this.slopes[k] ?? 0;
        stamper.add(outP, this.node(k + 2), slope);
        stamper.add(outN, this.node(k + 2), -slope);
      }
      stamper.current(outP, outN, constant);
    }
    return false;
  }

  protected commit(x: Float64Array, context: StampContext): void {
    this.readControls(x);
    this.lastValue = this.fn(this.scratch, context.time);
    const through = this.mode === 'voltage' ? volt(x, this.branch(0)) : this.lastValue;
    this.terminalCurrents[0] = through;
    this.terminalCurrents[1] = -through;
  }

  /**
   * Tells the solver that something the function depends on, other than node voltages
   * and time, has just changed (a control was moved, a property was edited).
   */
  markChanged(): void {
    this.discontinuity();
  }

  /** The function's value at the last accepted solution. */
  value(): number {
    return this.lastValue;
  }

  override flowGroups(): NodeName[][] {
    const groups: NodeName[][] = [[this.terminal(0), this.terminal(1)]];
    for (let k = 2; k < this.terminals.length; k++) groups.push([this.terminal(k)]);
    return groups;
  }

  override topologyEdges(): TopologyEdge[] {
    return [
      {
        a: this.terminal(0),
        b: this.terminal(1),
        kind: this.mode === 'voltage' ? 'voltage' : 'current',
      },
    ];
  }
}

export interface ThresholdSensorParams {
  /** The sensor goes high when V(+) - V(-) rises above this, V. */
  readonly rising: number;
  /** The sensor goes low when V(+) - V(-) falls below this, V. Default: same as `rising`. */
  readonly falling?: number;
  /** Called when the level changes, with the simulation time of the crossing. */
  readonly onChange?: (high: boolean, time: number) => void;
}

/**
 * Watches the voltage between two nodes and reports when it crosses a threshold, with
 * hysteresis. Terminals: [+, -]. It draws no current.
 *
 * This is the analog side of a digital input (SPEC 6.3): the solver shortens the step
 * until the crossing lies within its event tolerance, so the reported time is accurate
 * however large the surrounding steps are.
 */
export class ThresholdSensor extends CircuitElement implements EventElement {
  readonly kind = 'threshold-sensor';
  private readonly rising: number;
  private readonly falling: number;
  private readonly onChange: ((high: boolean, time: number) => void) | undefined;
  private high = false;
  private previous = Number.NaN;
  private pending: boolean | null = null;

  constructor(id: string, terminals: readonly NodeName[], params: ThresholdSensorParams) {
    super(id, terminals, { terminals: 2 });
    this.rising = params.rising;
    this.falling = params.falling ?? params.rising;
    if (!Number.isFinite(this.rising) || !Number.isFinite(this.falling)) {
      throw new RangeError(`${id}: thresholds must be finite numbers.`);
    }
    if (this.falling > this.rising) {
      throw new RangeError(`${id}: the falling threshold must not be above the rising one.`);
    }
    this.onChange = params.onChange;
  }

  /** The level at the last accepted solution. */
  get level(): boolean {
    return this.high;
  }

  protected override onReset(): void {
    this.high = false;
    this.previous = Number.NaN;
    this.pending = null;
  }

  private difference(x: Float64Array): number {
    return volt(x, this.node(0)) - volt(x, this.node(1));
  }

  detectEvent(x: Float64Array): number | null {
    const now = this.difference(x);
    const threshold = this.high ? this.falling : this.rising;
    const crossed = this.high ? now < threshold : now > threshold;
    if (!crossed) {
      this.pending = null;
      return null;
    }
    this.pending = !this.high;
    const before = this.previous;
    // Already past the threshold when the step began (first solution, or the circuit
    // changed under the sensor): the event belongs at the very start of the step.
    const alreadyPast =
      Number.isNaN(before) || (this.high ? before < threshold : before > threshold);
    if (alreadyPast || now === before) return 0;
    return Math.min(Math.max((threshold - before) / (now - before), 0), 1);
  }

  commitEvent(time: number): void {
    if (this.pending === null) return;
    this.high = this.pending;
    this.pending = null;
    this.onChange?.(this.high, time);
  }

  protected commit(x: Float64Array): void {
    this.previous = this.difference(x);
  }

  override flowGroups(): NodeName[][] {
    return [[this.terminal(0)], [this.terminal(1)]];
  }
}
