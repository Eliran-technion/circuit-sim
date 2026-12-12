import { CircuitElement, requirePositive, volt } from '../element.ts';
import type {
  EventElement,
  MatrixStamper,
  NodeName,
  RhsStamper,
  StampContext,
  TopologyEdge,
} from '../types.ts';

/**
 * How a logic pin drives its node (SPEC 9: `ctx.pin(id).mode(m)`):
 * - `input` and `hi_z`: not at all;
 * - `output`: push-pull, to its supply or its ground through `rOut`;
 * - `open_drain`: to ground when written low, not at all when written high;
 * - `analog`: to the voltage given by `writeAnalog`, above ground, through `rOut`.
 */
export type LogicMode = 'input' | 'output' | 'open_drain' | 'analog' | 'hi_z';

export type LogicPull = 'up' | 'down' | 'none';

/** What a logic input reads: high, low, or undefined between the thresholds. */
export type LogicLevel = boolean | null;

export interface LogicPinParams {
  /** Output resistance when driving, Ω. Default 25. */
  readonly rOut?: number;
  /** Resistance of the pull-up or pull-down, Ω. Default 40 kΩ. */
  readonly rPull?: number;
  /**
   * Highest input voltage read as low, and lowest read as high, above the ground
   * terminal. Absolute volts, or — with `fractional` — fractions of the voltage of the
   * reference terminal above ground (0.3 and 0.7 of VCC).
   */
  readonly vil: number;
  readonly vih: number;
  readonly fractional?: boolean;
  /** Called when the input level changes, with the simulation time of the crossing. */
  readonly onChange?: (level: boolean, time: number) => void;
}

/**
 * One pin of a part whose logic is a script (SPEC 6.3, the mixed-signal bridge).
 * Terminals: [pin, supply, ground, reference]. The pin is driven as a Thevenin source
 * from the part's own supply and ground, so the current it delivers really comes out of
 * the supply. It is read through two thresholds with hysteresis: it reads high above
 * `vih`, low below `vil`, and keeps its last level in between, where `read()` says it is
 * undefined. A change of level is an event the solver lands a step on.
 */
export class LogicPin extends CircuitElement implements EventElement {
  readonly kind = 'logic-pin';
  private readonly rOut: number;
  private readonly rPull: number;
  private readonly vil: number;
  private readonly vih: number;
  private readonly fractional: boolean;
  private readonly onChange: ((level: boolean, time: number) => void) | undefined;

  private modeNow: LogicMode = 'input';
  private written = false;
  private volts = 0;
  private pullNow: LogicPull = 'none';

  private high = false;
  private band = true;
  /** The margins at the last accepted solution (see `margins`). */
  private lastHigh = Number.NaN;
  private lastLow = Number.NaN;
  private pending: boolean | null = null;

  private p = -1;
  private vcc = -1;
  private gnd = -1;
  private ref = -1;

  constructor(id: string, terminals: readonly NodeName[], params: LogicPinParams) {
    super(id, terminals, { terminals: 4 });
    this.rOut = requirePositive(id, 'output resistance', params.rOut ?? 25);
    this.rPull = requirePositive(id, 'pull resistance', params.rPull ?? 40_000);
    if (!Number.isFinite(params.vil) || !Number.isFinite(params.vih)) {
      throw new RangeError(`${id}: the thresholds must be finite numbers.`);
    }
    if (params.vil > params.vih) {
      throw new RangeError(`${id}: vil must not be above vih.`);
    }
    this.vil = params.vil;
    this.vih = params.vih;
    this.fractional = params.fractional ?? false;
    this.onChange = params.onChange;
  }

  get mode(): LogicMode {
    return this.modeNow;
  }

  get pull(): LogicPull {
    return this.pullNow;
  }

  /** The level last written (for `output` and `open_drain`). */
  get writtenLevel(): boolean {
    return this.written;
  }

  /** The level read at the last accepted solution; null in the undefined band. */
  read(): LogicLevel {
    return this.band ? null : this.high;
  }

  /** The level with hysteresis: the last of high and low it was in. */
  get level(): boolean {
    return this.high;
  }

  setMode(mode: LogicMode): void {
    if (mode === this.modeNow) return;
    this.modeNow = mode;
    this.discontinuity();
  }

  write(level: boolean): void {
    if (level === this.written) return;
    this.written = level;
    if (this.modeNow === 'output' || this.modeNow === 'open_drain') this.discontinuity();
  }

  writeAnalog(volts: number): void {
    if (!Number.isFinite(volts)) throw new RangeError(`${this.id}: the voltage must be finite.`);
    if (volts === this.volts) return;
    this.volts = volts;
    if (this.modeNow === 'analog') this.discontinuity();
  }

  setPull(pull: LogicPull): void {
    if (pull === this.pullNow) return;
    this.pullNow = pull;
    this.discontinuity();
  }

  protected override onBind(): void {
    this.p = this.node(0);
    this.vcc = this.node(1);
    this.gnd = this.node(2);
    this.ref = this.node(3);
  }

  /**
   * Back to an input without pulls, as at power-up. The solver's own reset leaves the
   * set-up alone: it is the script's, and the script is restarted separately.
   */
  release(): void {
    this.modeNow = 'input';
    this.written = false;
    this.volts = 0;
    this.pullNow = 'none';
    this.discontinuity();
  }

  /** Forgets what the pin sensed: the circuit starts unpowered. */
  protected override onReset(): void {
    this.high = false;
    this.band = true;
    this.lastHigh = Number.NaN;
    this.lastLow = Number.NaN;
    this.pending = null;
  }

  /** The conductances the pin puts between its terminals now, as [from, to, siemens]. */
  private links(): [number, number, number][] {
    const links: [number, number, number][] = [];
    const drive = 1 / this.rOut;
    switch (this.modeNow) {
      case 'output':
        links.push(this.written ? [this.p, this.vcc, drive] : [this.p, this.gnd, drive]);
        break;
      case 'open_drain':
        if (!this.written) links.push([this.p, this.gnd, drive]);
        break;
      case 'analog':
        links.push([this.p, this.gnd, drive]);
        break;
      default:
        break;
    }
    if (this.pullNow === 'up') links.push([this.p, this.vcc, 1 / this.rPull]);
    if (this.pullNow === 'down') links.push([this.p, this.gnd, 1 / this.rPull]);
    return links;
  }

  override stampLinear(stamper: MatrixStamper): void {
    for (const [a, b, g] of this.links()) stamper.conductance(a, b, g);
  }

  override stampStep(stamper: RhsStamper, context: StampContext): void {
    // The analog drive is a voltage behind rOut: as a Norton source, into the pin from ground.
    if (this.modeNow === 'analog') {
      stamper.current(this.gnd, this.p, (context.sourceScale * this.volts) / this.rOut);
    }
  }

  protected commit(x: Float64Array, context: StampContext): void {
    const currents = [0, 0, 0, 0];
    const index = (node: number): number =>
      node === this.p ? 0 : node === this.vcc ? 1 : node === this.gnd ? 2 : 3;
    for (const [a, b, g] of this.links()) {
      const amps = (volt(x, a) - volt(x, b)) * g;
      currents[index(a)] = (currents[index(a)] ?? 0) + amps;
      currents[index(b)] = (currents[index(b)] ?? 0) - amps;
    }
    if (this.modeNow === 'analog') {
      const source = (context.sourceScale * this.volts) / this.rOut;
      currents[0] = (currents[0] ?? 0) - source;
      currents[2] = (currents[2] ?? 0) + source;
    }
    for (let k = 0; k < 4; k++) this.terminalCurrents[k] = currents[k] ?? 0;

    const margins = this.margins(x);
    this.band = margins.high < 0 && margins.low > 0;
    this.lastHigh = margins.high;
    this.lastLow = margins.low;
  }

  /**
   * How far the pin is above the high threshold, and above the low one, V: positive
   * means above. Fractional thresholds follow the reference terminal.
   */
  private margins(x: Float64Array): { high: number; low: number } {
    const input = volt(x, this.p) - volt(x, this.gnd);
    const scale = this.fractional ? volt(x, this.ref) - volt(x, this.gnd) : 1;
    return { high: input - this.vih * scale, low: input - this.vil * scale };
  }

  detectEvent(x: Float64Array): number | null {
    const margins = this.margins(x);
    // High: a fall below vil changes the level; low: a rise above vih.
    const now = this.high ? margins.low : margins.high;
    const crossed = this.high ? now < 0 : now > 0;
    if (!crossed) {
      this.pending = null;
      return null;
    }
    this.pending = !this.high;
    const before = this.high ? this.lastLow : this.lastHigh;
    const alreadyPast = Number.isNaN(before) || (this.high ? before < 0 : before > 0);
    if (alreadyPast || now === before) return 0;
    return Math.min(Math.max(before / (before - now), 0), 1);
  }

  commitEvent(time: number): void {
    if (this.pending === null) return;
    this.high = this.pending;
    this.pending = null;
    this.onChange?.(this.high, time);
  }

  /**
   * The pin, its supply and its ground are one island whatever the pin does: a real pin
   * has protection diodes to both rails, and a pin that starts as an input must be able
   * to drive later without the solver having fixed its node at 0 V as a floating island.
   * The threshold reference is only sensed. `topologyEdges` reports the actual paths.
   */
  override flowGroups(): NodeName[][] {
    return [[this.terminal(0), this.terminal(1), this.terminal(2)], [this.terminal(3)]];
  }

  override topologyEdges(): TopologyEdge[] {
    return this.links().map(([a, b]) => ({
      a: a === this.p ? this.terminal(0) : a === this.vcc ? this.terminal(1) : this.terminal(2),
      b: b === this.p ? this.terminal(0) : b === this.vcc ? this.terminal(1) : this.terminal(2),
      kind: 'conductive' as const,
    }));
  }
}
