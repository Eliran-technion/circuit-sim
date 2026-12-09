import { THERMAL_VOLTAGE } from '../constants.ts';

/** Above this argument the exponential is continued as a straight line to avoid overflow. */
const EXP_LIMIT = 80;
const EXP_AT_LIMIT = Math.exp(EXP_LIMIT);

/** exp(x), continued linearly beyond x = 80 so that Newton iterates can never overflow. */
export function safeExp(x: number): number {
  return x > EXP_LIMIT ? EXP_AT_LIMIT * (1 + x - EXP_LIMIT) : Math.exp(x);
}

/** Derivative of {@link safeExp}. */
export function safeExpSlope(x: number): number {
  return x > EXP_LIMIT ? EXP_AT_LIMIT : Math.exp(x);
}

/**
 * Voltage above which a junction's exponential is too steep for an unguarded Newton
 * step (the SPICE "vcrit"). Never below one emission-scaled thermal voltage, so the
 * logarithm in {@link limitJunctionVoltage} always has a positive argument.
 */
export function criticalVoltage(nVt: number, saturationCurrent: number): number {
  return Math.max(nVt * Math.log(nVt / (Math.SQRT2 * saturationCurrent)), nVt);
}

/**
 * Limits the change of a junction voltage between Newton iterations (SPICE `pnjlim`).
 * A raw Newton step can ask for several volts across a diode, where the exponential
 * overflows; this walks the voltage up logarithmically instead.
 */
export function limitJunctionVoltage(
  vNew: number,
  vOld: number,
  nVt: number,
  vCritical: number,
): number {
  if (vNew > vCritical && Math.abs(vNew - vOld) > 2 * nVt) {
    if (vOld > 0) {
      const argument = 1 + (vNew - vOld) / nVt;
      return argument > 0 ? vOld + nVt * Math.log(argument) : vCritical;
    }
    return nVt * Math.log(vNew / nVt);
  }
  return vNew;
}

export interface JunctionParams {
  /** Saturation current, A. */
  readonly is: number;
  /** Emission coefficient. */
  readonly n: number;
  /** Reverse breakdown voltage, V (positive). Omit for no breakdown. */
  readonly bv?: number;
  /** Reverse current at the breakdown voltage, A. */
  readonly ibv?: number;
  /** Emission coefficient of the breakdown exponential. */
  readonly nbv?: number;
  /** Conductance in parallel with the junction, S. */
  readonly gmin: number;
}

/**
 * A p-n junction: Shockley equation, optional reverse breakdown, parallel gmin.
 *
 *   i(v) = is * (exp(v / nVt) - 1) - ibv * exp(-(v + bv) / nbvVt) + gmin * v
 *
 * so the reverse current equals `ibv` (plus leakage) exactly at v = -bv.
 * `evaluate` leaves its results in `current` and `conductance` to avoid allocating.
 */
export class Junction {
  current = 0;
  conductance = 0;

  private readonly is: number;
  private readonly nVt: number;
  private readonly vCritical: number;
  private readonly bv: number | undefined;
  private readonly ibv: number;
  private readonly nbvVt: number;
  private readonly vCriticalBreakdown: number;
  private readonly gmin: number;

  constructor(params: JunctionParams) {
    this.is = params.is;
    this.nVt = params.n * THERMAL_VOLTAGE;
    this.vCritical = criticalVoltage(this.nVt, this.is);
    this.bv = params.bv;
    this.ibv = params.ibv ?? 1e-3;
    this.nbvVt = (params.nbv ?? 1) * THERMAL_VOLTAGE;
    this.vCriticalBreakdown = criticalVoltage(this.nbvVt, this.ibv);
    this.gmin = params.gmin;
  }

  /** Limits a proposed junction voltage against the one used in the previous iteration. */
  limit(vNew: number, vOld: number): number {
    const bv = this.bv;
    if (bv !== undefined && vNew < Math.min(0, -bv + 10 * this.nbvVt)) {
      // In breakdown the steep exponential is in -(v + bv): limit in that variable.
      const limited = limitJunctionVoltage(
        -(vNew + bv),
        -(vOld + bv),
        this.nbvVt,
        this.vCriticalBreakdown,
      );
      return -(limited + bv);
    }
    return limitJunctionVoltage(vNew, vOld, this.nVt, this.vCritical);
  }

  evaluate(v: number): void {
    const forward = v / this.nVt;
    let current = this.is * (safeExp(forward) - 1) + this.gmin * v;
    let conductance = (this.is * safeExpSlope(forward)) / this.nVt + this.gmin;
    const bv = this.bv;
    if (bv !== undefined) {
      const reverse = -(v + bv) / this.nbvVt;
      current -= this.ibv * safeExp(reverse);
      conductance += (this.ibv * safeExpSlope(reverse)) / this.nbvVt;
    }
    this.current = current;
    this.conductance = conductance;
  }
}

/** Limiting counts as applied when it moved the voltage by more than this, in volts. */
export const LIMIT_EPSILON = 1e-12;
