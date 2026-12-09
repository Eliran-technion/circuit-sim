import { CircuitElement, requireFinite, volt } from '../element.ts';
import type { MatrixStamper, NodeName, TopologyEdge } from '../types.ts';

/**
 * The four linear controlled sources. All take terminals [out+, out-, ctrl+, ctrl-].
 *
 * Voltage-controlled sources only sense the control voltage and draw no control current.
 * Current-controlled sources insert a 0 V sense branch between ctrl+ and ctrl-: wire them
 * in series with the current to be measured, which flows in at ctrl+ and out at ctrl-.
 */

export interface GainParams {
  readonly gain: number;
}

/** Voltage-controlled voltage source: V(out+, out-) = gain * V(ctrl+, ctrl-). */
export class Vcvs extends CircuitElement {
  readonly kind = 'vcvs';
  private gain: number;

  constructor(id: string, terminals: readonly NodeName[], params: GainParams) {
    super(id, terminals, { terminals: 4, branches: 1 });
    this.gain = requireFinite(id, 'gain', params.gain);
  }

  setGain(gain: number): void {
    this.gain = requireFinite(this.id, 'gain', gain);
    this.matrixChanged();
  }

  override stampLinear(stamper: MatrixStamper): void {
    const [outP, outN, ctrlP, ctrlN] = [this.node(0), this.node(1), this.node(2), this.node(3)];
    const j = this.branch(0);
    stamper.add(outP, j, 1);
    stamper.add(outN, j, -1);
    stamper.add(j, outP, 1);
    stamper.add(j, outN, -1);
    stamper.add(j, ctrlP, -this.gain);
    stamper.add(j, ctrlN, this.gain);
  }

  protected commit(x: Float64Array): void {
    this.setThroughCurrent(volt(x, this.branch(0)));
  }

  override flowGroups(): NodeName[][] {
    return [[this.terminal(0), this.terminal(1)], [this.terminal(2)], [this.terminal(3)]];
  }

  override topologyEdges(): TopologyEdge[] {
    return [{ a: this.terminal(0), b: this.terminal(1), kind: 'voltage' }];
  }
}

export interface TransconductanceParams {
  /** Transconductance, siemens. */
  readonly gm: number;
}

/**
 * Voltage-controlled current source: a current of gm * V(ctrl+, ctrl-) flows from out+,
 * through the source, to out-.
 */
export class Vccs extends CircuitElement {
  readonly kind = 'vccs';
  private gm: number;

  constructor(id: string, terminals: readonly NodeName[], params: TransconductanceParams) {
    super(id, terminals, { terminals: 4 });
    this.gm = requireFinite(id, 'transconductance', params.gm);
  }

  setTransconductance(gm: number): void {
    this.gm = requireFinite(this.id, 'transconductance', gm);
    this.matrixChanged();
  }

  override stampLinear(stamper: MatrixStamper): void {
    const [outP, outN, ctrlP, ctrlN] = [this.node(0), this.node(1), this.node(2), this.node(3)];
    stamper.add(outP, ctrlP, this.gm);
    stamper.add(outP, ctrlN, -this.gm);
    stamper.add(outN, ctrlP, -this.gm);
    stamper.add(outN, ctrlN, this.gm);
  }

  protected commit(x: Float64Array): void {
    this.setThroughCurrent(this.gm * (volt(x, this.node(2)) - volt(x, this.node(3))));
  }

  override flowGroups(): NodeName[][] {
    return [[this.terminal(0), this.terminal(1)], [this.terminal(2)], [this.terminal(3)]];
  }

  override topologyEdges(): TopologyEdge[] {
    return [{ a: this.terminal(0), b: this.terminal(1), kind: 'current' }];
  }
}

/**
 * Current-controlled current source: a current of gain * I(ctrl) flows from out+,
 * through the source, to out-.
 */
export class Cccs extends CircuitElement {
  readonly kind = 'cccs';
  private gain: number;

  constructor(id: string, terminals: readonly NodeName[], params: GainParams) {
    super(id, terminals, { terminals: 4, branches: 1 });
    this.gain = requireFinite(id, 'gain', params.gain);
  }

  setGain(gain: number): void {
    this.gain = requireFinite(this.id, 'gain', gain);
    this.matrixChanged();
  }

  override stampLinear(stamper: MatrixStamper): void {
    const [outP, outN, ctrlP, ctrlN] = [this.node(0), this.node(1), this.node(2), this.node(3)];
    const sense = this.branch(0);
    stamper.add(ctrlP, sense, 1);
    stamper.add(ctrlN, sense, -1);
    stamper.add(sense, ctrlP, 1);
    stamper.add(sense, ctrlN, -1);
    stamper.add(outP, sense, this.gain);
    stamper.add(outN, sense, -this.gain);
  }

  protected commit(x: Float64Array): void {
    const control = volt(x, this.branch(0));
    this.terminalCurrents[0] = this.gain * control;
    this.terminalCurrents[1] = -this.gain * control;
    this.terminalCurrents[2] = control;
    this.terminalCurrents[3] = -control;
  }

  override flowGroups(): NodeName[][] {
    return [
      [this.terminal(0), this.terminal(1)],
      [this.terminal(2), this.terminal(3)],
    ];
  }

  override topologyEdges(): TopologyEdge[] {
    return [
      { a: this.terminal(0), b: this.terminal(1), kind: 'current' },
      { a: this.terminal(2), b: this.terminal(3), kind: 'voltage' },
    ];
  }
}

export interface TransresistanceParams {
  /** Transresistance, ohms. */
  readonly r: number;
}

/** Current-controlled voltage source: V(out+, out-) = r * I(ctrl). */
export class Ccvs extends CircuitElement {
  readonly kind = 'ccvs';
  private r: number;

  constructor(id: string, terminals: readonly NodeName[], params: TransresistanceParams) {
    super(id, terminals, { terminals: 4, branches: 2 });
    this.r = requireFinite(id, 'transresistance', params.r);
  }

  setTransresistance(ohms: number): void {
    this.r = requireFinite(this.id, 'transresistance', ohms);
    this.matrixChanged();
  }

  override stampLinear(stamper: MatrixStamper): void {
    const [outP, outN, ctrlP, ctrlN] = [this.node(0), this.node(1), this.node(2), this.node(3)];
    const sense = this.branch(0);
    const output = this.branch(1);
    stamper.add(ctrlP, sense, 1);
    stamper.add(ctrlN, sense, -1);
    stamper.add(sense, ctrlP, 1);
    stamper.add(sense, ctrlN, -1);
    stamper.add(outP, output, 1);
    stamper.add(outN, output, -1);
    stamper.add(output, outP, 1);
    stamper.add(output, outN, -1);
    stamper.add(output, sense, -this.r);
  }

  protected commit(x: Float64Array): void {
    const control = volt(x, this.branch(0));
    const output = volt(x, this.branch(1));
    this.terminalCurrents[0] = output;
    this.terminalCurrents[1] = -output;
    this.terminalCurrents[2] = control;
    this.terminalCurrents[3] = -control;
  }

  override flowGroups(): NodeName[][] {
    return [
      [this.terminal(0), this.terminal(1)],
      [this.terminal(2), this.terminal(3)],
    ];
  }

  override topologyEdges(): TopologyEdge[] {
    return [
      { a: this.terminal(0), b: this.terminal(1), kind: 'voltage' },
      { a: this.terminal(2), b: this.terminal(3), kind: 'voltage' },
    ];
  }
}
