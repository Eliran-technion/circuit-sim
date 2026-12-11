import {
  CircuitElement,
  requireFinite,
  requireNonNegative,
  requirePositive,
  volt,
} from '../element.ts';
import type {
  EventElement,
  IterationStamper,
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

export interface RegulatedSourceParams {
  /** The voltage it is set to, volts. */
  readonly v: number;
  /** The most current it delivers, amps. */
  readonly iLimit: number;
  /** Output resistance while it regulates the voltage, ohms. Default 10 mΩ. */
  readonly rOut?: number;
  /** Whether the output is switched on. Default true. */
  readonly on?: boolean;
}

/** What a regulated supply is doing: holding its voltage, holding its current, or nothing. */
export type RegulationMode = 'off' | 'cv' | 'cc';

/**
 * A bench power supply (SPEC 13): it holds its output at the voltage it is set to for
 * as long as the load asks for less than the current limit ("constant voltage"), and
 * holds the current at the limit, letting the voltage fall, when the load asks for more
 * ("constant current"). Terminals: [+, -].
 *
 * It only delivers: with a higher voltage forced on its output it passes nothing, as a
 * real supply behind its output diode. Switched off it is an open circuit.
 *
 * The change from one behaviour to the other is an event the solver lands a step on, so
 * that a capacitor charged at the current limit stops at the set voltage and not a step
 * beyond it.
 */
export class RegulatedSource extends CircuitElement implements EventElement {
  readonly kind = 'supply';
  private volts: number;
  private limit: number;
  private readonly rOut: number;
  private on: boolean;
  private p = -1;
  private n = -1;
  /** The region the last iteration linearised in, to notice when the iterate changes region. */
  private region: RegulationMode | 'blocking' = 'off';
  /** The region of the last accepted solution, where the next solve starts from. */
  private resting: RegulationMode | 'blocking' = 'off';
  /** Voltage across the terminals at the last accepted solution; NaN before the first. */
  private acrossBefore = Number.NaN;
  private changing = false;
  private delivering: RegulationMode = 'off';

  constructor(id: string, terminals: readonly NodeName[], params: RegulatedSourceParams) {
    super(id, terminals, { terminals: 2, nonlinear: true });
    this.volts = requireNonNegative(id, 'voltage', params.v);
    this.limit = requireNonNegative(id, 'current limit', params.iLimit);
    this.rOut = requirePositive(id, 'output resistance', params.rOut ?? 0.01);
    this.on = params.on ?? true;
  }

  /** The voltage the supply is set to, V. */
  get voltageSetting(): number {
    return this.volts;
  }

  /** The current the supply is limited to, A. */
  get currentLimit(): number {
    return this.limit;
  }

  get isOn(): boolean {
    return this.on;
  }

  /** Output resistance while it regulates the voltage, Ω. */
  get outputResistance(): number {
    return this.rOut;
  }

  /** What the supply was doing at the last accepted solution. */
  get mode(): RegulationMode {
    return this.delivering;
  }

  /** Turns the knobs, or the output switch. */
  set(settings: { v?: number; iLimit?: number; on?: boolean }): void {
    if (settings.v !== undefined) this.volts = requireNonNegative(this.id, 'voltage', settings.v);
    if (settings.iLimit !== undefined) {
      this.limit = requireNonNegative(this.id, 'current limit', settings.iLimit);
    }
    if (settings.on !== undefined) this.on = settings.on;
    this.discontinuity();
  }

  protected override onBind(): void {
    this.p = this.node(0);
    this.n = this.node(1);
  }

  /** The region the supply works in with `across` volts between its terminals. */
  private regionAt(across: number, scale: number): RegulationMode | 'blocking' {
    const volts = scale * this.volts;
    const limit = scale * this.limit;
    if (!this.on || volts === 0 || limit === 0) return 'off';
    if (across >= volts) return 'blocking';
    return (volts - across) / this.rOut >= limit ? 'cc' : 'cv';
  }

  override beginSolve(): void {
    this.region = this.resting;
  }

  override stampIteration(
    stamper: IterationStamper,
    x: Float64Array,
    context: StampContext,
  ): boolean {
    let region = this.regionAt(volt(x, this.p) - volt(x, this.n), context.sourceScale);
    // The stretch in which the voltage is regulated is only millivolts wide, and an
    // iterate can leap over it from either side, for ever. Coming from the far side it
    // is therefore tried first: the regions are taken one at a time.
    if (
      (region === 'blocking' && this.region === 'cc') ||
      (region === 'cc' && this.region === 'blocking')
    ) {
      region = 'cv';
    }
    const changed = region !== this.region;
    this.region = region;
    if (region === 'cv') {
      // A voltage behind the output resistance, written as a current beside a conductance.
      stamper.conductance(this.p, this.n, 1 / this.rOut);
      stamper.current(this.n, this.p, (context.sourceScale * this.volts) / this.rOut);
    } else if (region === 'cc') {
      stamper.current(this.n, this.p, context.sourceScale * this.limit);
    }
    // A change of region means this iterate was solved with the wrong straight line.
    return changed;
  }

  protected commit(x: Float64Array, context: StampContext): void {
    const across = volt(x, this.p) - volt(x, this.n);
    const region = this.regionAt(across, context.sourceScale);
    const delivered =
      region === 'cv'
        ? (context.sourceScale * this.volts - across) / this.rOut
        : region === 'cc'
          ? context.sourceScale * this.limit
          : 0;
    this.resting = region;
    this.acrossBefore = across;
    this.delivering = region === 'cv' || region === 'cc' ? region : 'off';
    // What it delivers leaves by the + terminal.
    this.setThroughCurrent(-delivered);
  }

  protected override onReset(): void {
    this.region = 'off';
    this.resting = 'off';
    this.acrossBefore = Number.NaN;
    this.changing = false;
    this.delivering = 'off';
  }

  /** Where in the step the supply went from one behaviour to another, if it did. */
  detectEvent(x: Float64Array): number | null {
    this.changing = false;
    const now = volt(x, this.p) - volt(x, this.n);
    const region = this.regionAt(now, 1);
    const before = this.acrossBefore;
    if (region === this.resting || region === 'off' || this.resting === 'off') return null;
    if (Number.isNaN(before) || now === before) return null;
    // The voltage at which it leaves the behaviour it was in, in the direction it moved.
    const knee = this.volts - this.limit * this.rOut;
    const boundary =
      this.resting === 'cc'
        ? knee
        : this.resting === 'blocking' || now > before
          ? this.volts
          : knee;
    const fraction = (boundary - before) / (now - before);
    // Already past it when the step began (a knob was turned): nothing to locate.
    if (!(fraction > 0 && fraction <= 1)) return null;
    this.changing = true;
    return fraction;
  }

  commitEvent(): void {
    if (!this.changing) return;
    this.changing = false;
    // The slope of everything changes here: the next step starts small and damped.
    this.discontinuity();
  }

  override topologyEdges(): TopologyEdge[] {
    return [{ a: this.terminal(0), b: this.terminal(1), kind: 'conductive' }];
  }

  /** The negative terminal is the natural 0 V of a circuit drawn without a ground. */
  override referenceHint(): number {
    return 1;
  }
}
