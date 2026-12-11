import { CircuitElement, requireFinite, requirePositive, volt } from '../element.ts';
import type {
  MatrixStamper,
  NodeName,
  ReactiveElement,
  RhsStamper,
  StampContext,
  TopologyEdge,
} from '../types.ts';

export interface ResistorParams {
  /** Resistance, ohms. Must be positive. */
  readonly r: number;
}

/** An ideal resistor. Terminals: [1, 2]. */
export class Resistor extends CircuitElement {
  readonly kind = 'resistor';
  private r: number;
  private a = -1;
  private b = -1;

  constructor(id: string, terminals: readonly NodeName[], params: ResistorParams) {
    super(id, terminals, { terminals: 2 });
    this.r = requirePositive(id, 'resistance', params.r);
  }

  get resistance(): number {
    return this.r;
  }

  /** Changes the resistance while the simulation runs (a potentiometer, a sensor). */
  setResistance(ohms: number): void {
    const r = requirePositive(this.id, 'resistance', ohms);
    if (r === this.r) return;
    this.r = r;
    this.matrixChanged();
  }

  protected override onBind(): void {
    this.a = this.node(0);
    this.b = this.node(1);
  }

  override stampLinear(stamper: MatrixStamper): void {
    stamper.conductance(this.a, this.b, 1 / this.r);
  }

  protected commit(x: Float64Array): void {
    this.setThroughCurrent((volt(x, this.a) - volt(x, this.b)) / this.r);
  }

  override topologyEdges(): TopologyEdge[] {
    return [{ a: this.terminal(0), b: this.terminal(1), kind: 'conductive' }];
  }
}

export interface CapacitorParams {
  /** Capacitance, farads. Must be positive. */
  readonly c: number;
  /** Voltage across the capacitor (terminal 1 minus terminal 2) when the simulation starts. Default 0. */
  readonly ic?: number;
}

/**
 * An ideal capacitor. Terminals: [1, 2].
 *
 * Integrated with a companion model: a conductance in parallel with a history current.
 *   backward Euler:  i = (C/h) v - (C/h) v_prev
 *   trapezoidal:     i = (2C/h) v - (2C/h) v_prev - i_prev
 */
export class Capacitor extends CircuitElement implements ReactiveElement {
  readonly kind = 'capacitor';
  readonly lteQuantity = 'voltage';
  private c: number;
  private readonly ic: number;
  private v = 0;
  private i = 0;
  private a = -1;
  private b = -1;

  constructor(id: string, terminals: readonly NodeName[], params: CapacitorParams) {
    super(id, terminals, { terminals: 2 });
    this.c = requirePositive(id, 'capacitance', params.c);
    this.ic = requireFinite(id, 'initial voltage', params.ic ?? 0);
    this.v = this.ic;
  }

  get capacitance(): number {
    return this.c;
  }

  /** Changes the capacitance, keeping the voltage across the capacitor. */
  setCapacitance(farads: number): void {
    const c = requirePositive(this.id, 'capacitance', farads);
    if (c === this.c) return;
    this.c = c;
    this.discontinuity();
  }

  protected override onBind(): void {
    this.a = this.node(0);
    this.b = this.node(1);
  }

  protected override onReset(): void {
    this.v = this.ic;
    this.i = 0;
  }

  private companionConductance(context: StampContext): number {
    if (context.method === 'dc') return 0;
    return (context.method === 'trapezoidal' ? 2 * this.c : this.c) / context.dt;
  }

  private historyCurrent(context: StampContext, conductance: number): number {
    if (context.method === 'dc') return 0;
    const history = -conductance * this.v;
    return context.method === 'trapezoidal' ? history - this.i : history;
  }

  override stampLinear(stamper: MatrixStamper, context: StampContext): void {
    const conductance = this.companionConductance(context);
    if (conductance > 0) stamper.conductance(this.a, this.b, conductance);
  }

  override stampStep(stamper: RhsStamper, context: StampContext): void {
    if (context.method === 'dc') return;
    stamper.current(
      this.a,
      this.b,
      this.historyCurrent(context, this.companionConductance(context)),
    );
  }

  protected commit(x: Float64Array, context: StampContext): void {
    const v = volt(x, this.a) - volt(x, this.b);
    const conductance = this.companionConductance(context);
    const i = conductance * v + this.historyCurrent(context, conductance);
    this.v = v;
    this.i = i;
    this.setThroughCurrent(i);
  }

  lteState(x: Float64Array): number {
    return volt(x, this.a) - volt(x, this.b);
  }

  flow(): number {
    return this.i;
  }

  override topologyEdges(): TopologyEdge[] {
    return [{ a: this.terminal(0), b: this.terminal(1), kind: 'capacitive' }];
  }
}

export interface InductorParams {
  /** Inductance, henries. Must be positive. */
  readonly l: number;
  /** Current through the inductor (terminal 1 to terminal 2) when the simulation starts. Default 0. */
  readonly ic?: number;
}

/**
 * An ideal inductor. Terminals: [1, 2]. Its current is an unknown of its own, so the
 * element is an exact short circuit at DC.
 *
 *   backward Euler:  v - (L/h) i = -(L/h) i_prev
 *   trapezoidal:     v - (2L/h) i = -(2L/h) i_prev - v_prev
 */
export class Inductor extends CircuitElement implements ReactiveElement {
  readonly kind = 'inductor';
  readonly lteQuantity = 'current';
  private l: number;
  private readonly ic: number;
  private i = 0;
  private v = 0;
  private a = -1;
  private b = -1;
  private j = -1;

  constructor(id: string, terminals: readonly NodeName[], params: InductorParams) {
    super(id, terminals, { terminals: 2, branches: 1 });
    this.l = requirePositive(id, 'inductance', params.l);
    this.ic = requireFinite(id, 'initial current', params.ic ?? 0);
    this.i = this.ic;
  }

  get inductance(): number {
    return this.l;
  }

  /** Changes the inductance, keeping the current through the inductor. */
  setInductance(henries: number): void {
    const l = requirePositive(this.id, 'inductance', henries);
    if (l === this.l) return;
    this.l = l;
    this.discontinuity();
  }

  protected override onBind(): void {
    this.a = this.node(0);
    this.b = this.node(1);
    this.j = this.branch(0);
  }

  protected override onReset(): void {
    this.i = this.ic;
    this.v = 0;
  }

  private companionResistance(context: StampContext): number {
    if (context.method === 'dc') return 0;
    return (context.method === 'trapezoidal' ? 2 * this.l : this.l) / context.dt;
  }

  override stampLinear(stamper: MatrixStamper, context: StampContext): void {
    stamper.add(this.a, this.j, 1);
    stamper.add(this.b, this.j, -1);
    stamper.add(this.j, this.a, 1);
    stamper.add(this.j, this.b, -1);
    stamper.add(this.j, this.j, -this.companionResistance(context));
  }

  override stampStep(stamper: RhsStamper, context: StampContext): void {
    if (context.method === 'dc') return;
    const history = -this.companionResistance(context) * this.i;
    stamper.addRhs(this.j, context.method === 'trapezoidal' ? history - this.v : history);
  }

  protected commit(x: Float64Array): void {
    this.i = volt(x, this.j);
    this.v = volt(x, this.a) - volt(x, this.b);
    this.setThroughCurrent(this.i);
  }

  lteState(x: Float64Array): number {
    return volt(x, this.j);
  }

  flow(): number {
    return this.v;
  }

  override topologyEdges(): TopologyEdge[] {
    return [{ a: this.terminal(0), b: this.terminal(1), kind: 'inductive' }];
  }
}

export interface SwitchParams {
  /** Resistance when closed, ohms. Default 0.01. */
  readonly ron?: number;
  /** Resistance when open, ohms. Default 1e9. */
  readonly roff?: number;
  /** Initial state. Default open. */
  readonly closed?: boolean;
}

/** A two-state resistor that can be flipped while the simulation runs. Terminals: [1, 2]. */
export class Switch extends CircuitElement {
  readonly kind = 'switch';
  private readonly ron: number;
  private readonly roff: number;
  private isClosed: boolean;
  private a = -1;
  private b = -1;

  constructor(id: string, terminals: readonly NodeName[], params: SwitchParams = {}) {
    super(id, terminals, { terminals: 2 });
    this.ron = requirePositive(id, 'on resistance', params.ron ?? 0.01);
    this.roff = requirePositive(id, 'off resistance', params.roff ?? 1e9);
    if (this.roff <= this.ron) {
      throw new RangeError(`${id}: the off resistance must be larger than the on resistance.`);
    }
    this.isClosed = params.closed ?? false;
  }

  get closed(): boolean {
    return this.isClosed;
  }

  setClosed(closed: boolean): void {
    if (closed === this.isClosed) return;
    this.isClosed = closed;
    this.discontinuity();
  }

  /** Resistance between the contacts as they now stand, Ω. */
  get resistance(): number {
    return this.isClosed ? this.ron : this.roff;
  }

  protected override onBind(): void {
    this.a = this.node(0);
    this.b = this.node(1);
  }

  override stampLinear(stamper: MatrixStamper): void {
    stamper.conductance(this.a, this.b, 1 / this.resistance);
  }

  protected commit(x: Float64Array): void {
    this.setThroughCurrent((volt(x, this.a) - volt(x, this.b)) / this.resistance);
  }

  override topologyEdges(): TopologyEdge[] {
    return [{ a: this.terminal(0), b: this.terminal(1), kind: 'conductive' }];
  }
}

export type DriverLevel = 'high' | 'low' | 'hiz';

export interface DigitalDriverParams {
  /** Output resistance when driving high, ohms. Default 25. */
  readonly rHigh?: number;
  /** Output resistance when driving low, ohms. Default 25. */
  readonly rLow?: number;
  /** Initial state. Default high impedance. */
  readonly level?: DriverLevel;
}

/**
 * A push-pull digital output seen from the analog side (SPEC 6.3): a Thevenin driver.
 * Terminals: [out, vcc, gnd]. Driving high connects `out` to `vcc` through `rHigh`,
 * driving low connects it to `gnd` through `rLow`, and high impedance connects nothing.
 * The output current therefore really comes out of the supply pins.
 */
export class DigitalDriver extends CircuitElement {
  readonly kind = 'digital-driver';
  private readonly rHigh: number;
  private readonly rLow: number;
  private state: DriverLevel;
  private out = -1;
  private vcc = -1;
  private gnd = -1;

  constructor(id: string, terminals: readonly NodeName[], params: DigitalDriverParams = {}) {
    super(id, terminals, { terminals: 3 });
    this.rHigh = requirePositive(id, 'high-side output resistance', params.rHigh ?? 25);
    this.rLow = requirePositive(id, 'low-side output resistance', params.rLow ?? 25);
    this.state = params.level ?? 'hiz';
  }

  get level(): DriverLevel {
    return this.state;
  }

  setLevel(level: DriverLevel): void {
    if (level === this.state) return;
    this.state = level;
    this.discontinuity();
  }

  protected override onBind(): void {
    this.out = this.node(0);
    this.vcc = this.node(1);
    this.gnd = this.node(2);
  }

  override stampLinear(stamper: MatrixStamper): void {
    if (this.state === 'high') stamper.conductance(this.out, this.vcc, 1 / this.rHigh);
    if (this.state === 'low') stamper.conductance(this.out, this.gnd, 1 / this.rLow);
  }

  protected commit(x: Float64Array): void {
    const vOut = volt(x, this.out);
    const iHigh = this.state === 'high' ? (vOut - volt(x, this.vcc)) / this.rHigh : 0;
    const iLow = this.state === 'low' ? (vOut - volt(x, this.gnd)) / this.rLow : 0;
    this.terminalCurrents[0] = iHigh + iLow;
    this.terminalCurrents[1] = -iHigh;
    this.terminalCurrents[2] = -iLow;
  }

  override topologyEdges(): TopologyEdge[] {
    if (this.state === 'high') {
      return [{ a: this.terminal(0), b: this.terminal(1), kind: 'conductive' }];
    }
    if (this.state === 'low') {
      return [{ a: this.terminal(0), b: this.terminal(2), kind: 'conductive' }];
    }
    return [];
  }
}
