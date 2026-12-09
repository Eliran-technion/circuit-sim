import { CircuitElement, requireFinite, volt } from '../element.ts';
import type {
  MatrixStamper,
  NodeName,
  RhsStamper,
  StampContext,
  TimedElement,
  TopologyEdge,
} from '../types.ts';
import {
  nextWaveformBreakpoint,
  validateWaveform,
  waveformMaxStep,
  waveformValue,
  type Waveform,
} from '../waveform.ts';

export interface VoltageSourceParams {
  /** DC voltage, volts. Shorthand for `waveform: { type: 'dc', value }`. */
  readonly v?: number;
  readonly waveform?: Waveform;
}

export interface CurrentSourceParams {
  /** DC current, amps. Shorthand for `waveform: { type: 'dc', value }`. */
  readonly i?: number;
  readonly waveform?: Waveform;
}

function resolveWaveform(
  id: string,
  dc: number | undefined,
  waveform: Waveform | undefined,
  quantity: string,
): Waveform {
  if (dc !== undefined && waveform !== undefined) {
    throw new RangeError(`${id}: give either a DC ${quantity} or a waveform, not both.`);
  }
  const resolved = waveform ?? { type: 'dc', value: requireFinite(id, quantity, dc ?? 0) };
  validateWaveform(resolved, id);
  return resolved;
}

/**
 * An ideal independent voltage source. Terminals: [+, -].
 * `current(0)` is the current flowing into the + terminal, so a source that powers a
 * load reports a negative current there and a negative `power()`.
 */
export class VoltageSource extends CircuitElement implements TimedElement {
  readonly kind = 'vsource';
  private shape: Waveform;
  private p = -1;
  private n = -1;
  private j = -1;

  constructor(id: string, terminals: readonly NodeName[], params: VoltageSourceParams) {
    super(id, terminals, { terminals: 2, branches: 1 });
    this.shape = resolveWaveform(id, params.v, params.waveform, 'voltage');
  }

  get waveform(): Waveform {
    return this.shape;
  }

  setWaveform(waveform: Waveform): void {
    validateWaveform(waveform, this.id);
    this.shape = waveform;
    this.discontinuity();
  }

  /** Sets a DC value; a bench supply knob. */
  setVoltage(volts: number): void {
    this.setWaveform({ type: 'dc', value: requireFinite(this.id, 'voltage', volts) });
  }

  valueAt(time: number): number {
    return waveformValue(this.shape, time);
  }

  protected override onBind(): void {
    this.p = this.node(0);
    this.n = this.node(1);
    this.j = this.branch(0);
  }

  override stampLinear(stamper: MatrixStamper): void {
    stamper.add(this.p, this.j, 1);
    stamper.add(this.n, this.j, -1);
    stamper.add(this.j, this.p, 1);
    stamper.add(this.j, this.n, -1);
  }

  override stampStep(stamper: RhsStamper, context: StampContext): void {
    stamper.addRhs(this.j, context.sourceScale * this.valueAt(context.time));
  }

  protected commit(x: Float64Array): void {
    this.setThroughCurrent(volt(x, this.j));
  }

  nextBreakpoint(time: number): number {
    return nextWaveformBreakpoint(this.shape, time);
  }

  maxStep(): number {
    return waveformMaxStep(this.shape);
  }

  override topologyEdges(): TopologyEdge[] {
    return [{ a: this.terminal(0), b: this.terminal(1), kind: 'voltage' }];
  }

  /** The negative terminal is the natural 0 V of a circuit drawn without a ground. */
  override referenceHint(): number {
    return 1;
  }
}

/**
 * An ideal independent current source. Terminals: [+, -].
 * A positive value flows from the + terminal, through the source, to the - terminal
 * (the SPICE convention), so it pushes current out of the - terminal into the circuit.
 */
export class CurrentSource extends CircuitElement implements TimedElement {
  readonly kind = 'isource';
  private shape: Waveform;
  private p = -1;
  private n = -1;
  private last = 0;

  constructor(id: string, terminals: readonly NodeName[], params: CurrentSourceParams) {
    super(id, terminals, { terminals: 2 });
    this.shape = resolveWaveform(id, params.i, params.waveform, 'current');
  }

  get waveform(): Waveform {
    return this.shape;
  }

  setWaveform(waveform: Waveform): void {
    validateWaveform(waveform, this.id);
    this.shape = waveform;
    this.discontinuity();
  }

  setCurrent(amps: number): void {
    this.setWaveform({ type: 'dc', value: requireFinite(this.id, 'current', amps) });
  }

  valueAt(time: number): number {
    return waveformValue(this.shape, time);
  }

  protected override onBind(): void {
    this.p = this.node(0);
    this.n = this.node(1);
  }

  override stampStep(stamper: RhsStamper, context: StampContext): void {
    this.last = context.sourceScale * this.valueAt(context.time);
    stamper.current(this.p, this.n, this.last);
  }

  protected commit(): void {
    this.setThroughCurrent(this.last);
  }

  nextBreakpoint(time: number): number {
    return nextWaveformBreakpoint(this.shape, time);
  }

  maxStep(): number {
    return waveformMaxStep(this.shape);
  }

  override topologyEdges(): TopologyEdge[] {
    return [{ a: this.terminal(0), b: this.terminal(1), kind: 'current' }];
  }
}
