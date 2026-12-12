import type { Issue } from '../issues.ts';
import type { NodeName } from './types.ts';

export interface SolverOptions {
  /** Smallest time step, s. Default 1e-6 (SPEC 6.2). */
  readonly dtMin?: number;
  /**
   * Smallest time step tried when a step fails to converge, s. Default 1e-9. Below dtMin
   * only for the step that failed: it lets the solver follow an output that snaps over
   * in well under a microsecond, such as a comparator with positive feedback.
   */
  readonly dtRetryMin?: number;
  /** Largest time step, s. Default 1e-3 (SPEC 6.2). */
  readonly dtMax?: number;
  /** Conductance from every node to its reference, S. Default 1e-12. */
  readonly gmin?: number;
  /** Relative tolerance on the integration error of capacitor voltages and inductor currents. Default 1e-4. */
  readonly lteRelTol?: number;
  /** Relative tolerance of the Newton iteration. Default 1e-6. */
  readonly nrRelTol?: number;
  /** Absolute voltage tolerance, V. Default 1e-6. */
  readonly voltageAbsTol?: number;
  /** Absolute current tolerance, A. Default 1e-9. */
  readonly currentAbsTol?: number;
  /** Newton iterations allowed per time step before the step is shortened. Default 50. */
  readonly maxIterations?: number;
  /** Newton iterations allowed per stage of a DC solve. Default 200. */
  readonly maxDcIterations?: number;
  /** How precisely threshold crossings are located in time, s. Default: dtMin. */
  readonly eventTimeTol?: number;
  /**
   * State a transient starts from.
   * - `zero` (default): nothing has ever been powered. Capacitors and inductors hold
   *   their initial conditions (0 unless given) and the sources switch on at t = 0,
   *   like plugging in a real circuit.
   * - `dc`: the circuit has been on forever: start from the DC operating point.
   */
  readonly initialState?: 'zero' | 'dc';
  /** Nodes to prefer as the 0 V reference of an island that has no ground, in order. */
  readonly referenceNodes?: readonly NodeName[];
  /** Fall back to backward Euler when trapezoidal integration starts to ring. Default true. */
  readonly ringingFallback?: boolean;
}

export interface SolverStats {
  /** Accepted time steps. */
  steps: number;
  /** Steps solved and then discarded (integration error, event location, no convergence). */
  rejectedSteps: number;
  /** Linear solves, one per Newton iteration. */
  iterations: number;
  /** Matrix factorisations. */
  factorizations: number;
}

/**
 * The contract between the simulation and whatever engine solves the analog circuit
 * (SPEC 4.2). The real-time MNA engine implements it; an offline ngspice backend could
 * implement it later without the rest of the code noticing.
 */
export interface Solver {
  /** Simulation time, s. */
  readonly time: number;
  /** Problems found in the circuit or while solving it. Empty when all is well. */
  readonly issues: readonly Issue[];
  readonly stats: Readonly<SolverStats>;

  /** Back to t = 0 with every element in its initial state. */
  reset(): void;
  /**
   * Solves the DC operating point at the current time and adopts it as the state.
   * Returns false, with an entry in `issues`, when there is none.
   */
  solveDc(): boolean;
  /**
   * Advances by one accepted time step, never past `until`.
   * Returns false, with an entry in `issues`, when the circuit cannot be solved.
   */
  step(until?: number): boolean;
  /** Steps until the simulation time is exactly `time`. */
  advanceTo(time: number): boolean;
  /** Forces a step to end exactly at `time` and restarts the integration there. */
  addBreakpoint(time: number): void;

  /** Voltage of a node at the last accepted solution, relative to `reference` if given. */
  voltage(node: NodeName, reference?: NodeName): number;
  hasNode(node: NodeName): boolean;
  /** Every node name in the circuit, in first-use order. */
  nodeNames(): readonly NodeName[];
}
