import type {
  ElementHost,
  ElementLayout,
  EventElement,
  IterationStamper,
  MatrixStamper,
  NodeName,
  ReactiveElement,
  RhsStamper,
  StampContext,
  TimedElement,
  TopologyEdge,
} from './types.ts';

/** Voltage of the unknown at `index` in a solution vector; reference nodes are 0 V. */
export function volt(x: Float64Array, index: number): number {
  return index < 0 ? 0 : (x[index] ?? 0);
}

export function requireFinite(elementId: string, name: string, value: number): number {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${elementId}: ${name} must be a finite number, got ${value}.`);
  }
  return value;
}

export function requirePositive(elementId: string, name: string, value: number): number {
  if (!(value > 0) || !Number.isFinite(value)) {
    throw new RangeError(`${elementId}: ${name} must be a positive finite number, got ${value}.`);
  }
  return value;
}

export function requireNonNegative(elementId: string, name: string, value: number): number {
  if (!(value >= 0) || !Number.isFinite(value)) {
    throw new RangeError(`${elementId}: ${name} must be zero or positive, got ${value}.`);
  }
  return value;
}

export interface ElementShape {
  /** Number of terminals the element must be given. */
  readonly terminals: number;
  /** Extra unknowns for branch currents. */
  readonly branches?: number;
  /** Extra unknowns for nodes inside the element. */
  readonly internalNodes?: number;
  /** True when the element must be re-linearised on every Newton iteration. */
  readonly nonlinear?: boolean;
}

/**
 * A primitive of the analog engine (SPEC 6.2).
 *
 * The solver calls the stamping hooks in three tiers so that work is not repeated:
 * `stampLinear` when the matrix must be rebuilt, `stampStep` once per time step and
 * `stampIteration` once per Newton iteration (nonlinear elements only).
 *
 * Sign convention for every probe: a terminal current is the current flowing from the
 * circuit **into** the element at that terminal, so the currents of an element sum to
 * zero and `power()` is the power it dissipates (negative when it delivers power).
 */
export abstract class CircuitElement {
  abstract readonly kind: string;
  readonly id: string;
  readonly terminals: readonly NodeName[];
  readonly branchCount: number;
  readonly internalNodeCount: number;
  readonly nonlinear: boolean;

  private layout: ElementLayout = { nodes: [], internals: [], branches: [] };
  private host: ElementHost | null = null;
  private readonly terminalVoltages: number[];
  protected readonly terminalCurrents: number[];

  constructor(id: string, terminals: readonly NodeName[], shape: ElementShape) {
    if (id === '') throw new RangeError('An element needs a non-empty id.');
    if (terminals.length !== shape.terminals) {
      throw new RangeError(
        `${id}: expected ${shape.terminals} terminals, got ${terminals.length}.`,
      );
    }
    for (const name of terminals) {
      if (name === '') throw new RangeError(`${id}: a terminal has an empty node name.`);
    }
    this.id = id;
    this.terminals = [...terminals];
    this.branchCount = shape.branches ?? 0;
    this.internalNodeCount = shape.internalNodes ?? 0;
    this.nonlinear = shape.nonlinear ?? false;
    this.terminalVoltages = terminals.map(() => 0);
    this.terminalCurrents = terminals.map(() => 0);
  }

  // ----- wiring into a solver ------------------------------------------------------------

  /** Called by the solver whenever the unknowns are (re)numbered. */
  bind(layout: ElementLayout, host: ElementHost): void {
    this.layout = layout;
    this.host = host;
    this.onBind();
  }

  /** Subclasses cache their unknown indices here. */
  protected onBind(): void {
    // Nothing by default.
  }

  /** Unknown index of terminal `k`, -1 for a reference node or an unbound element. */
  protected node(k: number): number {
    return this.layout.nodes[k] ?? -1;
  }

  protected internal(k: number): number {
    return this.layout.internals[k] ?? -1;
  }

  protected branch(k: number): number {
    return this.layout.branches[k] ?? -1;
  }

  /** Name of terminal `k`. */
  protected terminal(k: number): NodeName {
    const name = this.terminals[k];
    if (name === undefined) throw new RangeError(`${this.id} has no terminal ${k}.`);
    return name;
  }

  protected matrixChanged(): void {
    this.host?.invalidateMatrix();
  }

  protected discontinuity(): void {
    this.host?.invalidateMatrix();
    this.host?.discontinuity();
  }

  // ----- stamping ------------------------------------------------------------------------

  /** Matrix entries that stay constant for a given step size and method. */
  stampLinear(_stamper: MatrixStamper, _context: StampContext): void {
    // Nothing by default.
  }

  /** Right-hand side entries for one step: source values and integration history. */
  stampStep(_stamper: RhsStamper, _context: StampContext): void {
    // Nothing by default.
  }

  /** Called before the Newton iterations of a solve: start again from the accepted state. */
  beginSolve(): void {
    // Nothing by default.
  }

  /**
   * Linearises a nonlinear element around the iterate `x`.
   * Returns true when a voltage had to be limited, which means the iterate is not yet trusted.
   */
  stampIteration(_stamper: IterationStamper, _x: Float64Array, _context: StampContext): boolean {
    return false;
  }

  // ----- state ---------------------------------------------------------------------------

  /** Back to the state of a circuit that has never been powered. */
  reset(): void {
    this.terminalVoltages.fill(0);
    this.terminalCurrents.fill(0);
    this.onReset();
  }

  protected onReset(): void {
    // Nothing by default.
  }

  /** The solution `x` was accepted: commit state and refresh the probes. */
  accept(x: Float64Array, context: StampContext): void {
    for (let k = 0; k < this.terminalVoltages.length; k++) {
      this.terminalVoltages[k] = volt(x, this.node(k));
    }
    this.commit(x, context);
  }

  /** Subclasses update their state and fill `terminalCurrents` here. */
  protected abstract commit(x: Float64Array, context: StampContext): void;

  /** For two-terminal elements: `amps` flows in at terminal 0 and out at terminal 1. */
  protected setThroughCurrent(amps: number): void {
    this.terminalCurrents[0] = amps;
    this.terminalCurrents[1] = -amps;
  }

  // ----- probes (SPEC 6.2: every element exposes V, I, P per terminal) --------------------

  /** Voltage of a terminal at the last accepted solution, relative to its island's reference. */
  voltage(terminal = 0): number {
    const value = this.terminalVoltages[terminal];
    if (value === undefined) throw new RangeError(`${this.id} has no terminal ${terminal}.`);
    return value;
  }

  /** Current flowing into the element at a terminal, at the last accepted solution. */
  current(terminal = 0): number {
    const value = this.terminalCurrents[terminal];
    if (value === undefined) throw new RangeError(`${this.id} has no terminal ${terminal}.`);
    // Adding zero turns a negative zero (the "other end" of a zero current) into plain zero.
    return value + 0;
  }

  /** Power dissipated in the element; negative when it delivers power to the circuit. */
  power(): number {
    let sum = 0;
    for (let k = 0; k < this.terminalVoltages.length; k++) {
      sum += (this.terminalVoltages[k] ?? 0) * (this.terminalCurrents[k] ?? 0);
    }
    return sum;
  }

  // ----- structure -----------------------------------------------------------------------

  /**
   * Groups of nodes between which this element can carry current. Nodes that only sense
   * a voltage form groups of one. The solver uses the groups to find isolated islands.
   */
  flowGroups(): NodeName[][] {
    return [[...this.terminals]];
  }

  /** Edges for structural diagnostics (loops of ideal sources, open current sources). */
  topologyEdges(): TopologyEdge[] {
    return [];
  }

  /** Terminal that makes a natural 0 V reference for an island without ground, if any. */
  referenceHint(): number | undefined {
    return undefined;
  }
}

export function isReactive(element: CircuitElement): element is CircuitElement & ReactiveElement {
  return typeof (element as Partial<ReactiveElement>).lteState === 'function';
}

export function isTimed(element: CircuitElement): element is CircuitElement & TimedElement {
  return typeof (element as Partial<TimedElement>).nextBreakpoint === 'function';
}

export function hasEvents(element: CircuitElement): element is CircuitElement & EventElement {
  return typeof (element as Partial<EventElement>).detectEvent === 'function';
}
