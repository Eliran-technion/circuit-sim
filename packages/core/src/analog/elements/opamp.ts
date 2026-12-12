import { GROUND } from '../../constants.ts';
import { CircuitElement, requireNonNegative, requirePositive, volt } from '../element.ts';
import { LIMIT_EPSILON } from '../junction.ts';
import type {
  IterationStamper,
  MatrixStamper,
  NodeName,
  StampContext,
  TopologyEdge,
} from '../types.ts';

export interface OpAmpParams {
  /** Open-loop voltage gain. Default 1e5. */
  readonly gain?: number;
  /** Output resistance, ohms. Default 0. */
  readonly rout?: number;
  /** How far below the positive rail the output saturates, V (railed form). Default 0. */
  readonly dropHigh?: number;
  /** How far above the negative rail the output saturates, V (railed form). Default 0. */
  readonly dropLow?: number;
  /**
   * Gain-bandwidth product, Hz (railed form). When given, the amplifier has the dominant
   * pole of a real op-amp at gbw / gain: its output moves in time instead of jumping, which
   * is what lets positive feedback (Schmitt triggers, oscillators) snap from one rail to
   * the other. Without it the amplifier is instantaneous.
   */
  readonly gbw?: number;
  /**
   * Largest rate of change of the output, V/s (railed form, with `gbw`). A large input
   * step then moves the output along a ramp, as the internal stage of a real op-amp
   * can only charge its compensation capacitor so fast. Default: no limit.
   */
  readonly slewRate?: number;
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
 * How far past the edge of its swing the internal node of an amplifier with a gain-bandwidth
 * can go, in units of the half swing. A real amplifier's internal stage saturates too, which
 * is why it leaves a rail within microseconds instead of first unwinding a huge voltage.
 */
const STATE_LIMIT = 3;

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
  /** Time constant of the dominant pole, s; 0 for an instantaneous amplifier. */
  private readonly tau: number;
  /** Largest rate of change of the internal node, V/s; Infinity for none. */
  private readonly slewRate: number;

  private vdAccepted = 0;
  /** The internal node, in volts of output swing around the middle, at the last accepted step. */
  private stateAccepted = 0;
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
    const gbw =
      params.gbw === undefined ? undefined : requirePositive(id, 'gain-bandwidth', params.gbw);
    this.tau = gbw === undefined ? 0 : this.gain / (2 * Math.PI * gbw);
    if (params.slewRate !== undefined && gbw === undefined) {
      throw new RangeError(`${id}: a slew rate needs a gain-bandwidth (gbw) as well.`);
    }
    this.slewRate =
      params.slewRate === undefined ? Infinity : requirePositive(id, 'slew rate', params.slewRate);
  }

  /**
   * The output at the end of a step whose differential input is vd, relative to the
   * middle of the swing, when the slew rate limits it: where the pole alone would take it
   * in this step, approached by at most slewRate * dt (smoothly). Also returns how fast
   * that output moves with vd and the internal node that produces it.
   */
  private slewedOutput(
    vd: number,
    swing: number,
    context: StampContext,
  ): { output: number; slope: number; state: number } {
    const k = context.dt / this.tau;
    const reach = this.slewRate * context.dt;
    const free = this.stateAccepted + (k / (1 + k)) * (this.gain * vd - this.stateAccepted);
    const before = swing * Math.tanh(this.stateAccepted / swing);
    const freeRatio = Math.tanh(free / swing);
    const ratio = Math.tanh((swing * freeRatio - before) / reach);
    const ceiling = swing * Math.tanh(STATE_LIMIT);
    const output = Math.min(Math.max(before + reach * ratio, -ceiling), ceiling);
    return {
      output,
      slope: (1 - ratio * ratio) * (1 - freeRatio * freeRatio) * ((this.gain * k) / (1 + k)),
      state: swing * Math.atanh(output / swing),
    };
  }

  /** Whether this step is limited by the slew rate (only with a pole, during a transient). */
  private slewing(context: StampContext): boolean {
    return this.tau > 0 && this.slewRate < Infinity && context.dt > 0;
  }

  /**
   * The amplifier over one step: u = (offset + gain * vd) / swing, where the dominant pole
   * (solved by backward Euler) lowers the gain to what can happen within the step and
   * carries the state of the step before. Instantaneous when there is no pole or no step.
   */
  private stepGain(context: StampContext): { gain: number; offset: number } {
    if (this.tau === 0 || !(context.dt > 0)) return { gain: this.gain, offset: 0 };
    const k = context.dt / this.tau;
    return { gain: (this.gain * k) / (1 + k), offset: this.stateAccepted / (1 + k) };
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
    this.stateAccepted = 0;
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

  /**
   * Where the output sits between the rails, and how it moves with each rail. Unpowered,
   * the two saturation points cross; the output then stays between the supply pins
   * instead of being driven outside them.
   */
  private static centre(
    vcc: number,
    vee: number,
    high: number,
    low: number,
  ): { middle: number; byVcc: number; byVee: number } {
    const middle = (high + low) / 2;
    const top = Math.max(vcc, vee);
    const bottom = Math.min(vcc, vee);
    if (middle > top) return { middle: top, byVcc: vcc >= vee ? 1 : 0, byVee: vcc >= vee ? 0 : 1 };
    if (middle < bottom) {
      return { middle: bottom, byVcc: vcc >= vee ? 0 : 1, byVee: vcc >= vee ? 1 : 0 };
    }
    return { middle, byVcc: 0.5, byVee: 0.5 };
  }

  override stampIteration(
    stamper: IterationStamper,
    x: Float64Array,
    context: StampContext,
  ): boolean {
    if (!this.railed) return false;
    const vcc = volt(x, this.vcc);
    const vee = volt(x, this.vee);
    const high = vcc - this.dropHigh;
    const low = vee + this.dropLow;
    const rawSwing = (high - low) / 2;
    const powered = rawSwing > MINIMUM_SWING;
    const swing = powered ? rawSwing : MINIMUM_SWING;
    const centre = powered
      ? { middle: (high + low) / 2, byVcc: 0.5, byVee: 0.5 }
      : OpAmp.centre(vcc, vee, high, low);
    const middle = centre.middle;
    // Below the minimum swing the output's reach shrinks with the supply, to nothing with no
    // supply at all: an amplifier that is not powered drives nothing, and its supply pin is
    // not pulled about by where its output happens to be held.
    const reach = powered ? 1 : Math.min(1, Math.max(0, rawSwing / MINIMUM_SWING));
    /** How the output moves with the half swing, per unit of the normalised output t. */
    const reachBySwing = (t: number, u: number): number =>
      powered ? t - u * (1 - t * t) : rawSwing > 0 ? t : 0;
    const { gain, offset } = this.stepGain(context);

    // In saturation the output does not depend on the input, so a raw Newton step taken
    // from there lands far on the other side and the iteration bounces between the rails
    // for ever. Work in the normalised input u = gain * vd / swing, where the transfer
    // curve is tanh(u): unless the iterate stays saturated on the same side, walk from
    // the edge of the linear region inwards in bounded steps, so the gain becomes visible.
    const rawVd = volt(x, this.inP) - volt(x, this.inN);
    if (this.slewing(context)) {
      // The output can only move so far in this step: no bounce to guard against.
      this.vdIteration = rawVd;
      const { output, slope, state } = this.slewedOutput(rawVd, swing, context);
      const t = output / swing;
      const bySwing = reachBySwing(t, state / swing);
      this.stampOutput(stamper, x, {
        target: middle + reach * output,
        byVd: reach * slope,
        vd: rawVd,
        byVcc: centre.byVcc + 0.5 * bySwing,
        byVee: centre.byVee - 0.5 * bySwing,
        vcc,
        vee,
      });
      return false;
    }
    const voltsPerUnit = swing / gain;
    const offsetU = offset / swing;
    const rawU = offsetU + rawVd / voltsPerUnit;
    const oldU = offsetU + this.vdIteration / voltsPerUnit;
    const saturatedSameSide = (oldU >= KNEE && rawU >= KNEE) || (oldU <= -KNEE && rawU <= -KNEE);
    let u = rawU;
    if (!saturatedSameSide) {
      const start = Math.min(Math.max(oldU, -KNEE), KNEE);
      u = Math.min(Math.max(rawU, start - MAX_STEP), start + MAX_STEP);
    }
    const vd = (u - offsetU) * voltsPerUnit;
    this.vdIteration = vd;

    const t = Math.tanh(u);
    const sech2 = 1 - t * t;
    const target = middle + reach * swing * t;
    const byVd = reach * gain * sech2;
    const bySwing = reachBySwing(t, u);
    const byVcc = centre.byVcc + 0.5 * bySwing;
    const byVee = centre.byVee - 0.5 * bySwing;

    this.stampOutput(stamper, x, { target, byVd, vd, byVcc, byVee, vcc, vee });
    return Math.abs(vd - rawVd) > LIMIT_EPSILON;
  }

  /** Stamps the linearised output equation and returns the output current through the rails. */
  private stampOutput(
    stamper: IterationStamper,
    x: Float64Array,
    line: {
      target: number;
      byVd: number;
      vd: number;
      byVcc: number;
      byVee: number;
      vcc: number;
      vee: number;
    },
  ): void {
    const { target, byVd, vd, byVcc, byVee, vcc, vee } = line;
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
  }

  protected commit(x: Float64Array, context: StampContext): void {
    this.vdAccepted = volt(x, this.inP) - volt(x, this.inN);
    if (this.railed && this.tau > 0) {
      const swing = Math.max(
        MINIMUM_SWING,
        (volt(x, this.vcc) - this.dropHigh - volt(x, this.vee) - this.dropLow) / 2,
      );
      const state = this.slewing(context)
        ? this.slewedOutput(this.vdAccepted, swing, context).state
        : this.stepGain(context).offset + this.stepGain(context).gain * this.vdAccepted;
      this.stateAccepted = Math.min(Math.max(state, -STATE_LIMIT * swing), STATE_LIMIT * swing);
    }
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
