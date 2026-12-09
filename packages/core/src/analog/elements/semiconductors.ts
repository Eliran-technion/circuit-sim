import { THERMAL_VOLTAGE } from '../../constants.ts';
import {
  CircuitElement,
  requireFinite,
  requireNonNegative,
  requirePositive,
  volt,
} from '../element.ts';
import {
  Junction,
  LIMIT_EPSILON,
  criticalVoltage,
  limitJunctionVoltage,
  safeExp,
  safeExpSlope,
} from '../junction.ts';
import type { IterationStamper, MatrixStamper, NodeName, TopologyEdge } from '../types.ts';

/** Conductance placed across every junction so no junction is ever a perfect open circuit. */
const JUNCTION_GMIN = 1e-12;

// ----- Diode -------------------------------------------------------------------------------

export interface DiodeParams {
  /** Saturation current, A. Default 1e-14. */
  readonly is?: number;
  /** Emission coefficient. Default 1. */
  readonly n?: number;
  /** Series resistance, ohms. Default 0. */
  readonly rs?: number;
  /** Reverse breakdown voltage, V, as a positive number. Omit for no breakdown. */
  readonly bv?: number;
  /** Reverse current at the breakdown voltage, A. Default 1 mA. */
  readonly ibv?: number;
  /** Emission coefficient of the breakdown region; smaller is a sharper knee. Default 1. */
  readonly nbv?: number;
}

/**
 * A diode: Shockley equation, series resistance and reverse breakdown (SPEC 6.2).
 * Terminals: [A, K]. Also models LEDs and zener diodes through its parameters.
 */
export class Diode extends CircuitElement {
  readonly kind = 'diode';
  private readonly rs: number;
  private readonly junction: Junction;
  private vAccepted = 0;
  private vIteration = 0;
  private anode = -1;
  private cathode = -1;
  /** Anode side of the junction: the internal node when there is series resistance. */
  private inner = -1;

  constructor(id: string, terminals: readonly NodeName[], params: DiodeParams = {}) {
    super(id, terminals, {
      terminals: 2,
      internalNodes: (params.rs ?? 0) > 0 ? 1 : 0,
      nonlinear: true,
    });
    this.rs = requireNonNegative(id, 'series resistance', params.rs ?? 0);
    if (params.bv !== undefined) requirePositive(id, 'breakdown voltage', params.bv);
    this.junction = new Junction({
      is: requirePositive(id, 'saturation current', params.is ?? 1e-14),
      n: requirePositive(id, 'emission coefficient', params.n ?? 1),
      ibv: requirePositive(id, 'breakdown current', params.ibv ?? 1e-3),
      nbv: requirePositive(id, 'breakdown emission coefficient', params.nbv ?? 1),
      gmin: JUNCTION_GMIN,
      ...(params.bv === undefined ? {} : { bv: params.bv }),
    });
  }

  protected override onBind(): void {
    this.anode = this.node(0);
    this.cathode = this.node(1);
    this.inner = this.rs > 0 ? this.internal(0) : this.anode;
  }

  protected override onReset(): void {
    this.vAccepted = 0;
    this.vIteration = 0;
  }

  override stampLinear(stamper: MatrixStamper): void {
    if (this.rs > 0) stamper.conductance(this.anode, this.inner, 1 / this.rs);
  }

  override beginSolve(): void {
    this.vIteration = this.vAccepted;
  }

  override stampIteration(stamper: IterationStamper, x: Float64Array): boolean {
    const raw = volt(x, this.inner) - volt(x, this.cathode);
    const v = this.junction.limit(raw, this.vIteration);
    this.vIteration = v;
    this.junction.evaluate(v);
    const g = this.junction.conductance;
    stamper.conductance(this.inner, this.cathode, g);
    stamper.current(this.inner, this.cathode, this.junction.current - g * v);
    return Math.abs(v - raw) > LIMIT_EPSILON;
  }

  protected commit(x: Float64Array): void {
    this.vAccepted = volt(x, this.inner) - volt(x, this.cathode);
    this.junction.evaluate(this.vAccepted);
    this.setThroughCurrent(this.junction.current);
  }

  /** Voltage across the junction itself, excluding the series resistance. */
  junctionVoltage(): number {
    return this.vAccepted;
  }

  override topologyEdges(): TopologyEdge[] {
    return [{ a: this.terminal(0), b: this.terminal(1), kind: 'conductive' }];
  }
}

// ----- Bipolar transistor ------------------------------------------------------------------

export interface BjtParams {
  readonly type: 'npn' | 'pnp';
  /** Transport saturation current, A. Default 1e-14. */
  readonly is?: number;
  /** Forward current gain (beta). Default 100. */
  readonly bf?: number;
  /** Reverse current gain. Default 1. */
  readonly br?: number;
  /** Forward emission coefficient. Default 1. */
  readonly nf?: number;
  /** Reverse emission coefficient. Default 1. */
  readonly nr?: number;
}

/**
 * A bipolar transistor, Ebers-Moll model in transport form (SPEC 6.2).
 * Terminals: [C, B, E]. With vbe and vbc measured in the device's own polarity:
 *
 *   If = is * (exp(vbe / nfVt) - 1)        Ir = is * (exp(vbc / nrVt) - 1)
 *   Ic = If - Ir - Ir / br                 Ib = If / bf + Ir / br
 */
export class Bjt extends CircuitElement {
  readonly kind = 'bjt';
  private readonly polarity: 1 | -1;
  private readonly is: number;
  private readonly bf: number;
  private readonly br: number;
  private readonly nfVt: number;
  private readonly nrVt: number;
  private readonly vCriticalForward: number;
  private readonly vCriticalReverse: number;

  private vbeAccepted = 0;
  private vbcAccepted = 0;
  private vbeIteration = 0;
  private vbcIteration = 0;

  // Results of the last `evaluate`: currents into C, B, E and their partial derivatives.
  private ic = 0;
  private ib = 0;
  private gForward = 0;
  private gReverse = 0;
  private gBaseEmitter = 0;
  private gBaseCollector = 0;

  private c = -1;
  private b = -1;
  private e = -1;

  constructor(id: string, terminals: readonly NodeName[], params: BjtParams) {
    super(id, terminals, { terminals: 3, nonlinear: true });
    this.polarity = params.type === 'npn' ? 1 : -1;
    this.is = requirePositive(id, 'saturation current', params.is ?? 1e-14);
    this.bf = requirePositive(id, 'forward gain', params.bf ?? 100);
    this.br = requirePositive(id, 'reverse gain', params.br ?? 1);
    this.nfVt =
      requirePositive(id, 'forward emission coefficient', params.nf ?? 1) * THERMAL_VOLTAGE;
    this.nrVt =
      requirePositive(id, 'reverse emission coefficient', params.nr ?? 1) * THERMAL_VOLTAGE;
    this.vCriticalForward = criticalVoltage(this.nfVt, this.is);
    this.vCriticalReverse = criticalVoltage(this.nrVt, this.is);
  }

  protected override onBind(): void {
    this.c = this.node(0);
    this.b = this.node(1);
    this.e = this.node(2);
  }

  protected override onReset(): void {
    this.vbeAccepted = 0;
    this.vbcAccepted = 0;
    this.vbeIteration = 0;
    this.vbcIteration = 0;
  }

  private evaluate(vbe: number, vbc: number): void {
    const forward = vbe / this.nfVt;
    const reverse = vbc / this.nrVt;
    const iForward = this.is * (safeExp(forward) - 1);
    const iReverse = this.is * (safeExp(reverse) - 1);
    this.gForward = (this.is * safeExpSlope(forward)) / this.nfVt;
    this.gReverse = (this.is * safeExpSlope(reverse)) / this.nrVt;
    this.gBaseEmitter = this.gForward / this.bf + JUNCTION_GMIN;
    this.gBaseCollector = this.gReverse / this.br + JUNCTION_GMIN;
    const iBaseEmitter = iForward / this.bf + JUNCTION_GMIN * vbe;
    const iBaseCollector = iReverse / this.br + JUNCTION_GMIN * vbc;
    this.ic = iForward - iReverse - iBaseCollector;
    this.ib = iBaseEmitter + iBaseCollector;
  }

  override beginSolve(): void {
    this.vbeIteration = this.vbeAccepted;
    this.vbcIteration = this.vbcAccepted;
  }

  override stampIteration(stamper: IterationStamper, x: Float64Array): boolean {
    const p = this.polarity;
    const vb = volt(x, this.b);
    const rawVbe = p * (vb - volt(x, this.e));
    const rawVbc = p * (vb - volt(x, this.c));
    const vbe = limitJunctionVoltage(rawVbe, this.vbeIteration, this.nfVt, this.vCriticalForward);
    const vbc = limitJunctionVoltage(rawVbc, this.vbcIteration, this.nrVt, this.vCriticalReverse);
    this.vbeIteration = vbe;
    this.vbcIteration = vbc;
    this.evaluate(vbe, vbc);

    // Partial derivatives of the terminal currents with respect to vbe and vbc.
    const icByVbe = this.gForward;
    const icByVbc = -this.gReverse - this.gBaseCollector;
    const ibByVbe = this.gBaseEmitter;
    const ibByVbc = this.gBaseCollector;
    const ie = -this.ic - this.ib;
    const ieByVbe = -icByVbe - ibByVbe;
    const ieByVbc = -icByVbc - ibByVbc;

    this.stampTerminal(stamper, this.c, this.ic, icByVbe, icByVbc, vbe, vbc);
    this.stampTerminal(stamper, this.b, this.ib, ibByVbe, ibByVbc, vbe, vbc);
    this.stampTerminal(stamper, this.e, ie, ieByVbe, ieByVbc, vbe, vbc);

    return Math.abs(vbe - rawVbe) > LIMIT_EPSILON || Math.abs(vbc - rawVbc) > LIMIT_EPSILON;
  }

  /** Stamps the linearised current into one terminal as a function of the node voltages. */
  private stampTerminal(
    stamper: IterationStamper,
    row: number,
    current: number,
    byVbe: number,
    byVbc: number,
    vbe: number,
    vbc: number,
  ): void {
    stamper.add(row, this.b, byVbe + byVbc);
    stamper.add(row, this.e, -byVbe);
    stamper.add(row, this.c, -byVbc);
    stamper.addRhs(row, -this.polarity * (current - byVbe * vbe - byVbc * vbc));
  }

  protected commit(x: Float64Array): void {
    const p = this.polarity;
    const vb = volt(x, this.b);
    this.vbeAccepted = p * (vb - volt(x, this.e));
    this.vbcAccepted = p * (vb - volt(x, this.c));
    this.evaluate(this.vbeAccepted, this.vbcAccepted);
    this.terminalCurrents[0] = p * this.ic;
    this.terminalCurrents[1] = p * this.ib;
    this.terminalCurrents[2] = -p * (this.ic + this.ib);
  }

  override topologyEdges(): TopologyEdge[] {
    return [
      { a: this.terminal(1), b: this.terminal(2), kind: 'conductive' },
      { a: this.terminal(1), b: this.terminal(0), kind: 'conductive' },
    ];
  }
}

// ----- MOSFET ------------------------------------------------------------------------------

export interface MosfetParams {
  readonly type: 'nmos' | 'pmos';
  /**
   * Threshold voltage, V, in the device's own polarity: a positive number for an
   * enhancement device of either type.
   */
  readonly vto?: number;
  /** Transconductance parameter including W/L, A/V^2. Default 0.1. */
  readonly kp?: number;
  /** Channel-length modulation, 1/V. Default 0. */
  readonly lambda?: number;
  /** Body diode between source and drain, or false to leave it out. */
  readonly bodyDiode?: { readonly is?: number; readonly n?: number } | false;
}

/** SPICE `DEVfetlim`: limits the change of the gate voltage between iterations. */
function limitGateVoltage(vNew: number, vOld: number, vto: number): number {
  const stepHigh = Math.abs(2 * (vOld - vto)) + 2;
  const stepLow = stepHigh / 2 + 2;
  const vtox = vto + 3.5;
  const delta = vNew - vOld;
  if (vOld >= vto) {
    if (vOld >= vtox) {
      if (delta <= 0) {
        if (vNew >= vtox) return -delta > stepLow ? vOld - stepLow : vNew;
        return Math.max(vNew, vto + 2);
      }
      return delta >= stepHigh ? vOld + stepHigh : vNew;
    }
    return delta <= 0 ? Math.max(vNew, vto - 0.5) : Math.min(vNew, vto + 4);
  }
  if (delta <= 0) return -delta > stepHigh ? vOld - stepHigh : vNew;
  const edge = vto + 0.5;
  if (vNew <= edge) return delta > stepLow ? vOld + stepLow : vNew;
  return edge;
}

/** SPICE `DEVlimvds` for a non-negative previous drain voltage. */
function limitDrainVoltageForward(vNew: number, vOld: number): number {
  if (vOld >= 3.5) {
    if (vNew > vOld) return Math.min(vNew, 3 * vOld + 2);
    return vNew < 3.5 ? Math.max(vNew, 2) : vNew;
  }
  return vNew > vOld ? Math.min(vNew, 4) : Math.max(vNew, -0.5);
}

function limitDrainVoltage(vNew: number, vOld: number): number {
  return vOld >= 0 ? limitDrainVoltageForward(vNew, vOld) : -limitDrainVoltageForward(-vNew, -vOld);
}

/**
 * A MOSFET, level 1 (Shichman-Hodges), with the body tied to the source and a body
 * diode from source to drain (SPEC 6.2). Terminals: [D, G, S]. The gate draws no current.
 */
export class Mosfet extends CircuitElement {
  readonly kind = 'mosfet';
  private readonly polarity: 1 | -1;
  private readonly vto: number;
  private readonly kp: number;
  private readonly lambda: number;
  private readonly body: Junction | null;

  private vgsAccepted = 0;
  private vdsAccepted = 0;
  private vgsIteration = 0;
  private vdsIteration = 0;

  // Results of the last `evaluate`, in the device's own polarity.
  private iDrain = 0;
  private gm = 0;
  private gds = 0;

  private d = -1;
  private g = -1;
  private s = -1;

  constructor(id: string, terminals: readonly NodeName[], params: MosfetParams) {
    super(id, terminals, { terminals: 3, nonlinear: true });
    this.polarity = params.type === 'nmos' ? 1 : -1;
    this.vto = requireFinite(id, 'threshold voltage', params.vto ?? 2);
    this.kp = requirePositive(id, 'transconductance parameter', params.kp ?? 0.1);
    this.lambda = requireNonNegative(id, 'channel-length modulation', params.lambda ?? 0);
    const diode = params.bodyDiode ?? {};
    this.body =
      diode === false
        ? null
        : new Junction({
            is: requirePositive(id, 'body diode saturation current', diode.is ?? 1e-12),
            n: requirePositive(id, 'body diode emission coefficient', diode.n ?? 1),
            gmin: 0,
          });
  }

  protected override onBind(): void {
    this.d = this.node(0);
    this.g = this.node(1);
    this.s = this.node(2);
  }

  protected override onReset(): void {
    this.vgsAccepted = 0;
    this.vdsAccepted = 0;
    this.vgsIteration = 0;
    this.vdsIteration = 0;
  }

  /** Channel current for a non-negative drain-source voltage. Leaves iDrain, gm, gds set. */
  private channel(vgs: number, vds: number): void {
    const overdrive = vgs - this.vto;
    if (overdrive <= 0) {
      this.iDrain = 0;
      this.gm = 0;
      this.gds = 0;
      return;
    }
    const modulation = 1 + this.lambda * vds;
    if (vds < overdrive) {
      // Triode region.
      const core = overdrive * vds - (vds * vds) / 2;
      this.iDrain = this.kp * core * modulation;
      this.gm = this.kp * vds * modulation;
      this.gds = this.kp * (overdrive - vds) * modulation + this.kp * core * this.lambda;
    } else {
      // Saturation.
      const half = (this.kp / 2) * overdrive * overdrive;
      this.iDrain = half * modulation;
      this.gm = this.kp * overdrive * modulation;
      this.gds = half * this.lambda;
    }
  }

  private evaluate(vgs: number, vds: number): void {
    if (vds >= 0) {
      this.channel(vgs, vds);
    } else {
      // Source and drain swap roles: id(vgs, vds) = -f(vgs - vds, -vds).
      this.channel(vgs - vds, -vds);
      const gmReversed = this.gm;
      this.iDrain = -this.iDrain;
      this.gm = -gmReversed;
      this.gds = gmReversed + this.gds;
    }
    this.iDrain += JUNCTION_GMIN * vds;
    this.gds += JUNCTION_GMIN;
    if (this.body !== null) {
      // The diode's anode is the source, so it sees -vds and conducts against the channel.
      this.body.evaluate(-vds);
      this.iDrain -= this.body.current;
      this.gds += this.body.conductance;
    }
  }

  override beginSolve(): void {
    this.vgsIteration = this.vgsAccepted;
    this.vdsIteration = this.vdsAccepted;
  }

  override stampIteration(stamper: IterationStamper, x: Float64Array): boolean {
    const p = this.polarity;
    const vs = volt(x, this.s);
    const rawVgs = p * (volt(x, this.g) - vs);
    const rawVds = p * (volt(x, this.d) - vs);
    const vgs = limitGateVoltage(rawVgs, this.vgsIteration, this.vto);
    let vds = limitDrainVoltage(rawVds, this.vdsIteration);
    if (this.body !== null && vds < 0) vds = -this.body.limit(-vds, -this.vdsIteration);
    this.vgsIteration = vgs;
    this.vdsIteration = vds;
    this.evaluate(vgs, vds);

    const gm = this.gm;
    const gds = this.gds;
    const constant = p * (this.iDrain - gm * vgs - gds * vds);
    stamper.add(this.d, this.g, gm);
    stamper.add(this.d, this.d, gds);
    stamper.add(this.d, this.s, -(gm + gds));
    stamper.addRhs(this.d, -constant);
    stamper.add(this.s, this.g, -gm);
    stamper.add(this.s, this.d, -gds);
    stamper.add(this.s, this.s, gm + gds);
    stamper.addRhs(this.s, constant);

    return Math.abs(vgs - rawVgs) > LIMIT_EPSILON || Math.abs(vds - rawVds) > LIMIT_EPSILON;
  }

  protected commit(x: Float64Array): void {
    const p = this.polarity;
    const vs = volt(x, this.s);
    this.vgsAccepted = p * (volt(x, this.g) - vs);
    this.vdsAccepted = p * (volt(x, this.d) - vs);
    this.evaluate(this.vgsAccepted, this.vdsAccepted);
    this.terminalCurrents[0] = p * this.iDrain;
    this.terminalCurrents[1] = 0;
    this.terminalCurrents[2] = -p * this.iDrain;
  }

  override flowGroups(): NodeName[][] {
    return [[this.terminal(0), this.terminal(2)], [this.terminal(1)]];
  }

  override topologyEdges(): TopologyEdge[] {
    return [{ a: this.terminal(0), b: this.terminal(2), kind: 'conductive' }];
  }
}
