/** Name of a circuit node. `GROUND` ("0") is the global reference. */
export type NodeName = string;

/**
 * How the step being solved treats energy-storage elements.
 * - `dc`: operating point. Capacitors are open, inductors are shorts.
 * - `backward-euler`: first order, strongly damped. Used right after a discontinuity.
 * - `trapezoidal`: second order. The normal method.
 */
export type IntegrationMethod = 'dc' | 'backward-euler' | 'trapezoidal';

export interface StampContext {
  /** Time at the end of the step being solved, in seconds. */
  readonly time: number;
  /** Step size in seconds; 0 for a DC solve. */
  readonly dt: number;
  readonly method: IntegrationMethod;
  /** Multiplier on independent sources, below 1 only while source stepping. */
  readonly sourceScale: number;
}

/**
 * Indices passed to the stampers are positions in the vector of unknowns.
 * A negative index is a reference node (0 V); stamps touching it are dropped.
 */
export interface MatrixStamper {
  add(row: number, column: number, value: number): void;
  /** Stamps a conductance of `siemens` between two nodes. */
  conductance(a: number, b: number, siemens: number): void;
}

export interface RhsStamper {
  addRhs(row: number, value: number): void;
  /** Stamps a known current of `amps` flowing from node `from`, through the element, to node `to`. */
  current(from: number, to: number, amps: number): void;
}

export type IterationStamper = MatrixStamper & RhsStamper;

/**
 * What an element contributes to the circuit graph, for structural diagnostics.
 * - `voltage`: fixes the voltage between its ends (ideal source).
 * - `inductive`: a short at DC, an ordinary branch in a transient.
 * - `conductive`: carries a current that depends on the voltage across it.
 * - `capacitive`: open at DC, conductive in a transient.
 * - `current`: forces a current regardless of voltage.
 */
export type EdgeKind = 'voltage' | 'inductive' | 'conductive' | 'capacitive' | 'current';

export interface TopologyEdge {
  readonly a: NodeName;
  readonly b: NodeName;
  readonly kind: EdgeKind;
}

/** Positions of an element's unknowns, assigned by the solver. */
export interface ElementLayout {
  /** Unknown index of each terminal, -1 for a reference node. */
  readonly nodes: readonly number[];
  /** Unknown indices of the element's internal nodes. */
  readonly internals: readonly number[];
  /** Unknown indices of the element's branch currents. */
  readonly branches: readonly number[];
}

/** How an element tells the solver that something about it changed between steps. */
export interface ElementHost {
  /** A parameter changed: the matrix must be rebuilt. */
  invalidateMatrix(): void;
  /** The circuit changed abruptly: restart the integration with a small damped step. */
  discontinuity(): void;
}

/** An element with a state variable whose integration error controls the time step. */
export interface ReactiveElement {
  /** The state variable in the given solution: capacitor voltage or inductor current. */
  lteState(x: Float64Array): number;
  readonly lteQuantity: 'voltage' | 'current';
  /** The companion quantity at the last accepted step (capacitor current, inductor voltage). */
  flow(): number;
}

/** An element whose value has corners or jumps in time that a step must land on. */
export interface TimedElement {
  /** The first breakpoint strictly after `time`, or Infinity. */
  nextBreakpoint(time: number): number;
  /** Largest step that still resolves the element's waveform, or Infinity. */
  maxStep(): number;
}

/** An element that reports a discrete event inside a step so the solver can locate it in time. */
export interface EventElement {
  /**
   * Looks at a candidate solution. Returns the fraction (0..1) of the step at which an
   * event happens, or null when none does.
   */
  detectEvent(x: Float64Array): number | null;
  /** The step containing the event was accepted: apply it. */
  commitEvent(time: number): void;
}
