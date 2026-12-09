import { GROUND } from '../../constants.ts';
import { CircuitElement, requireNonNegative, requirePositive, volt } from '../element.ts';
import { LIMIT_EPSILON } from '../junction.ts';
import type { IterationStamper, MatrixStamper, NodeName, TopologyEdge } from '../types.ts';

export interface OpAmpParams {
  /** Open-loop voltage gain. Default 1e5. */
  readonly gain?: number;
  /** Output resistance, ohms. Default 0. */
  readonly rout?: number;
  /** How far below the positive rail the output saturates, V (railed form). Default 0. */
  readonly dropHigh?: number;
  /** How far above the negative rail the output saturates, V (railed form). Default 0. */
  readonly dropLow?: number;
}

/** Half output swing used when the supply is too low for the amplifier to work, V. */
const MINIMUM_SWING = 1e-3;
/** Output current at which the supply-pin split is half way between the rails, A. */
const RAIL_SPLIT_CURRENT = 1e-6;
/** The output counts as saturated when the normalised input |u| = gain * |vd| / swing exceeds this. */
const KNEE = 4;
/** Largest change of the normalised input per Newton iteration while crossing the linear region. */
const MAX_STEP = 2;

/**
 * An operational amplifier (SPEC 6.2), in two forms chosen by the number of terminals.
 *
 * Ideal, terminals [in+, in-, out]: out = gain * (in+ - in-), unbounded, linear. The
 * output current returns through ground.
 *
 * Railed, terminals [in+, in-, out, vcc, vee]: the output saturates smoothly between
 * (vee + dropLow) and (vcc - dropHigh), and the output current is drawn from vcc when
 * sourcing and returned to vee when sinking, so supply currents are real.
 *
 * The inputs draw no current in either form.
 */
export class OpAmp extends CircuitElement {
  readonly kind = 'opamp';
  private readonly railed: boolean;
  private readonly gain: number;
  private readonly rout: number;
  private readonly dropHigh: number;
  private readonly dropLow: number;

  private vdAccepted = 0;
  private vdIteration = 0;
  private inP = -1;
  private inN = -1;
  private out = -1;
  private vcc = -1;
  private vee = -1;
  private j = -1;

  constructor(id: string, terminals: readonly NodeName[], params: OpAmpParams = {}) {
    if (terminals.length !== 3 && terminals.length !== 5) {
      throw new RangeError(
        `${id}: an op-amp takes 3 terminals (in+, in-, out) or 5 (in+, in-, out, vcc, vee), got ${terminals.length}.`,
      );
    }
    const railed = terminals.length === 5;
    super(id, terminals, { terminals: terminals.length, branches: 1, nonlinear: railed });
    this.railed = railed;
    this.gain = requirePositive(id, 'gain', params.gain ?? 1e5);
    this.rout = requireNonNegative(id, 'output resistance', params.rout ?? 0);
    this.dropHigh = requireNonNegative(id, 'high-side saturation drop', params.dropHigh ?? 0);
    this.dropLow = requireNonNegative(id, 'low-side saturation drop', params.dropLow ?? 0);
  }

  protected override onBind(): void {
    this.inP = this.node(0);
    this.inN = this.node(1);
    this.out = this.node(2);
    this.vcc = this.railed ? this.node(3) : -1;
    this.vee = this.railed ? this.node(4) : -1;
    this.j = this.branch(0);
  }

  protected override onReset(): void {
    this.vdAccepted = 0;
    this.vdIteration = 0;
  }

  override stampLinear(stamper: MatrixStamper): void {
    // Branch equation: v(out) - rout * i - target = 0, with i the current into the output pin.
    stamper.add(this.out, this.j, 1);
    stamper.add(this.j, this.out, 1);
    stamper.add(this.j, this.j, -this.rout);
    if (!this.railed) {
      stamper.add(this.j, this.inP, -this.gain);
      stamper.add(this.j, this.inN, this.gain);
    }
  }

  override beginSolve(): void {
    this.vdIteration = this.vdAccepted;
  }

  /** Fraction of the output-pin current that returns to vee, and its slope. */
  private static sinkShare(current: number): { share: number; slope: number } {
    const t = Math.tanh(current / RAIL_SPLIT_CURRENT);
    return { share: 0.5 * (1 + t), slope: (0.5 * (1 - t * t)) / RAIL_SPLIT_CURRENT };
  }

  override stampIteration(stamper: IterationStamper, x: Float64Array): boolean {
    if (!this.railed) return false;
    const vcc = volt(x, this.vcc);
    const vee = volt(x, this.vee);
    const high = vcc - this.dropHigh;
    const low = vee + this.dropLow;
    const middle = (high + low) / 2;
    const rawSwing = (high - low) / 2;
    const powered = rawSwing > MINIMUM_SWING;
    const swing = powered ? rawSwing : MINIMUM_SWING;

    // In saturation the output does not depend on the input, so a raw Newton step taken
    // from there lands far on the other side and the iteration bounces between the rails
    // for ever. Work in the normalised input u = gain * vd / swing, where the transfer
    // curve is tanh(u): unless the iterate stays saturated on the same side, walk from
    // the edge of the linear region inwards in bounded steps, so the gain becomes visible.
    const rawVd = volt(x, this.inP) - volt(x, this.inN);
    const voltsPerUnit = swing / this.gain;
    const rawU = rawVd / voltsPerUnit;
    const oldU = this.vdIteration / voltsPerUnit;
    const saturatedSameSide = (oldU >= KNEE && rawU >= KNEE) || (oldU <= -KNEE && rawU <= -KNEE);
    let u = rawU;
    if (!saturatedSameSide) {
      const start = Math.min(Math.max(oldU, -KNEE), KNEE);
      u = Math.min(Math.max(rawU, start - MAX_STEP), start + MAX_STEP);
    }
    const vd = u * voltsPerUnit;
    this.vdIteration = vd;

    const t = Math.tanh(u);
    const sech2 = 1 - t * t;
    const target = middle + swing * t;
    const byVd = this.gain * sech2;
    const bySwing = powered ? t - u * sech2 : 0;
    const byVcc = 0.5 + 0.5 * bySwing;
    const byVee = 0.5 - 0.5 * bySwing;

    stamper.add(this.j, this.inP, -byVd);
    stamper.add(this.j, this.inN, byVd);
    stamper.add(this.j, this.vcc, -byVcc);
    stamper.add(this.j, this.vee, -byVee);
    stamper.addRhs(this.j, target - byVd * vd - byVcc * vcc - byVee * vee);

    // Return the output current through the supply pins.
    const i = volt(x, this.j);
    const { share, slope } = OpAmp.sinkShare(i);
    const toVee = i * share;
    const toVeeSlope = share + i * slope;
    const toVcc = i - toVee;
    const toVccSlope = 1 - toVeeSlope;
    stamper.add(this.vcc, this.j, -toVccSlope);
    stamper.addRhs(this.vcc, toVcc - toVccSlope * i);
    stamper.add(this.vee, this.j, -toVeeSlope);
    stamper.addRhs(this.vee, toVee - toVeeSlope * i);

    return Math.abs(vd - rawVd) > LIMIT_EPSILON;
  }

  protected commit(x: Float64Array): void {
    this.vdAccepted = volt(x, this.inP) - volt(x, this.inN);
    const i = volt(x, this.j);
    this.terminalCurrents[0] = 0;
    this.terminalCurrents[1] = 0;
    this.terminalCurrents[2] = i;
    if (this.railed) {
      const toVee = i * OpAmp.sinkShare(i).share;
      this.terminalCurrents[3] = -(i - toVee);
      this.terminalCurrents[4] = -toVee;
    }
  }

  override flowGroups(): NodeName[][] {
    const output = this.railed
      ? [this.terminal(2), this.terminal(3), this.terminal(4)]
      : [this.terminal(2), GROUND];
    return [[this.terminal(0)], [this.terminal(1)], output];
  }

  override topologyEdges(): TopologyEdge[] {
    const kind = this.rout === 0 ? 'voltage' : 'conductive';
    if (!this.railed) return [{ a: this.terminal(2), b: GROUND, kind }];
    // The output is held relative to the rails; with no output resistance it is as stiff
    // as a voltage source, which matters when two such outputs are tied together.
    return [
      { a: this.terminal(2), b: this.terminal(3), kind },
      { a: this.terminal(2), b: this.terminal(4), kind: 'conductive' },
    ];
  }
}
