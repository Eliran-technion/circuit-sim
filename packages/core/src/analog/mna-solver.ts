/* eslint-disable @typescript-eslint/no-non-null-assertion -- typed-array reads at indices this file allocates */
import { GROUND } from '../constants.ts';
import { SOLVER_RULES, createIssue, type Issue } from '../issues.ts';
import type { LinearSolver } from '../linalg/dense-lu.ts';
import { MatrixPattern, SparseLu } from '../linalg/sparse-lu.ts';
import { DisjointSet } from '../netlist/disjoint-set.ts';
import type { Circuit } from './circuit.ts';
import { hasEvents, isReactive, isTimed, type CircuitElement } from './element.ts';
import type { Solver, SolverOptions, SolverStats } from './solver.ts';
import { Stamper } from './stamper.ts';
import { diagnoseTopology } from './topology.ts';
import type {
  ElementHost,
  EventElement,
  IntegrationMethod,
  NodeName,
  ReactiveElement,
  StampContext,
  TimedElement,
} from './types.ts';

type ResolvedOptions = Required<SolverOptions>;

/** What one position in the vector of unknowns stands for. */
type UnknownLabel =
  | { readonly kind: 'node'; readonly key: string; readonly name: NodeName }
  | { readonly kind: 'internal'; readonly key: string; readonly element: string }
  | { readonly kind: 'branch'; readonly key: string; readonly element: string };

/**
 * How far, in units of the convergence tolerance, an unknown may still wander between
 * Newton passes for the wandering to be put down to rounding; and for how many passes in
 * a row. With the default tolerances that is 50 µV or 50 ppm.
 */
const NOISE_BAND = 50;
const NOISE_PASSES = 4;

type SolveOutcome = 'converged' | 'failed' | 'singular';

/** The time step is only lengthened when the error control allows at least this factor. */
const STEP_GROWTH_THRESHOLD = 1.25;

/**
 * Two instants closer than this are the same breakpoint, s: a timer computed as 6 * 0.005
 * and a source edge at 0.03 must not leave a step of 3e-18 s between them, which no
 * circuit with a capacitor or an inductor can be solved over.
 */
function sameInstant(time: number): number {
  return Math.max(1e-12, Math.abs(time) * 1e-14);
}

function resolveOptions(options: SolverOptions): ResolvedOptions {
  const dtMin = options.dtMin ?? 1e-6;
  const resolved: ResolvedOptions = {
    dtMin,
    dtRetryMin: Math.min(dtMin, options.dtRetryMin ?? 1e-9),
    dtMax: options.dtMax ?? 1e-3,
    gmin: options.gmin ?? 1e-12,
    lteRelTol: options.lteRelTol ?? 1e-4,
    nrRelTol: options.nrRelTol ?? 1e-6,
    voltageAbsTol: options.voltageAbsTol ?? 1e-6,
    currentAbsTol: options.currentAbsTol ?? 1e-9,
    maxIterations: options.maxIterations ?? 50,
    maxDcIterations: options.maxDcIterations ?? 200,
    eventTimeTol: options.eventTimeTol ?? dtMin,
    initialState: options.initialState ?? 'zero',
    referenceNodes: options.referenceNodes ?? [],
    ringingFallback: options.ringingFallback ?? true,
  };
  const positive: (keyof ResolvedOptions)[] = [
    'dtMin',
    'dtRetryMin',
    'dtMax',
    'lteRelTol',
    'nrRelTol',
    'voltageAbsTol',
    'currentAbsTol',
    'eventTimeTol',
  ];
  for (const name of positive) {
    const value = resolved[name];
    if (typeof value !== 'number' || !(value > 0) || !Number.isFinite(value)) {
      throw new RangeError(`Solver option ${name} must be a positive number.`);
    }
  }
  if (!(resolved.gmin >= 0)) throw new RangeError('Solver option gmin must not be negative.');
  if (resolved.dtMax < resolved.dtMin) {
    throw new RangeError('Solver option dtMax must not be smaller than dtMin.');
  }
  if (resolved.maxIterations < 1 || resolved.maxDcIterations < 1) {
    throw new RangeError('The solver needs at least one Newton iteration.');
  }
  return resolved;
}

function allFinite(values: Float64Array): boolean {
  for (const value of values) {
    if (!Number.isFinite(value)) return false;
  }
  return true;
}

function isError(issue: Issue): boolean {
  return issue.severity === 'error';
}

function formatSeconds(seconds: number): string {
  if (seconds === 0) return '0 s';
  const magnitude = Math.abs(seconds);
  if (magnitude >= 1) return `${seconds.toPrecision(4)} s`;
  if (magnitude >= 1e-3) return `${(seconds * 1e3).toPrecision(4)} ms`;
  if (magnitude >= 1e-6) return `${(seconds * 1e6).toPrecision(4)} µs`;
  return `${(seconds * 1e9).toPrecision(4)} ns`;
}

/**
 * The real-time analog engine: modified nodal analysis, Newton-Raphson and adaptive
 * trapezoidal integration (SPEC 6.2).
 *
 * Unknowns are the node voltages followed by the branch currents of voltage-source-like
 * elements. Each isolated island of the circuit gets its own 0 V reference: ground when
 * the island touches it, otherwise the negative terminal of its first voltage source.
 */
export class MnaSolver implements Solver {
  private readonly circuit: Circuit;
  private readonly options: ResolvedOptions;
  private readonly lu: LinearSolver = new SparseLu();
  /** Where the matrices of this circuit can be nonzero, recorded as the elements stamp. */
  private pattern = new MatrixPattern(0);
  private readonly stamper = new Stamper();
  private readonly host: ElementHost;

  // ----- structure, rebuilt whenever the circuit changes -----
  private builtVersion = -1;
  private elements: CircuitElement[] = [];
  private nonlinear: CircuitElement[] = [];
  private reactive: (CircuitElement & ReactiveElement)[] = [];
  private timed: (CircuitElement & TimedElement)[] = [];
  private eventful: (CircuitElement & EventElement)[] = [];
  private nodeOrder: NodeName[] = [];
  private nodeIndex = new Map<NodeName, number>();
  private labels: UnknownLabel[] = [];
  /** Number of unknowns. */
  private n = 0;
  /** The first `nodeUnknowns` unknowns are node voltages (terminals and internal nodes). */
  private nodeUnknowns = 0;

  // ----- the linear system -----
  private linearMatrix = new Float64Array(0);
  private matrix = new Float64Array(0);
  private stepRhs = new Float64Array(0);
  private rhs = new Float64Array(0);
  private x = new Float64Array(0);
  private accepted = new Float64Array(0);
  private matrixDirty = true;
  private linearFactored = false;
  private cachedDt = Number.NaN;
  private cachedMethod: IntegrationMethod | null = null;
  private singularIndex = -1;
  private worstUnknown = -1;

  // ----- time stepping -----
  private now = 0;
  private nextStep: number;
  private pendingDiscontinuity = true;
  private backwardEulerSteps = 0;
  private initialized = false;
  private halted = false;
  private userBreakpoints: number[] = [];

  /** Reactive states at the last three accepted time points, oldest first. */
  private history: [Float64Array, Float64Array, Float64Array] = [
    new Float64Array(0),
    new Float64Array(0),
    new Float64Array(0),
  ];
  private historyTimes: [number, number, number] = [0, 0, 0];
  private historyCount = 0;
  /** Companion quantities at the last four accepted time points, oldest first. */
  private flows: [Float64Array, Float64Array, Float64Array, Float64Array] = [
    new Float64Array(0),
    new Float64Array(0),
    new Float64Array(0),
    new Float64Array(0),
  ];
  private flowCount = 0;

  private structureIssues: Issue[] = [];
  private analysisIssues: Issue[] = [];
  private readonly counters: SolverStats = {
    steps: 0,
    rejectedSteps: 0,
    iterations: 0,
    factorizations: 0,
  };

  constructor(circuit: Circuit, options: SolverOptions = {}) {
    this.circuit = circuit;
    this.options = resolveOptions(options);
    this.nextStep = this.options.dtMin;
    this.host = {
      invalidateMatrix: () => {
        this.matrixDirty = true;
      },
      discontinuity: () => {
        this.pendingDiscontinuity = true;
      },
    };
  }

  // ----- Solver interface: reading ----------------------------------------------------------

  get time(): number {
    return this.now;
  }

  get issues(): readonly Issue[] {
    this.ensureBuilt();
    return [...this.structureIssues, ...this.analysisIssues];
  }

  get stats(): Readonly<SolverStats> {
    return this.counters;
  }

  hasNode(node: NodeName): boolean {
    this.ensureBuilt();
    return this.nodeIndex.has(node);
  }

  nodeNames(): readonly NodeName[] {
    this.ensureBuilt();
    return this.nodeOrder;
  }

  voltage(node: NodeName, reference?: NodeName): number {
    this.ensureBuilt();
    const value = this.nodeVoltage(node);
    return reference === undefined ? value : value - this.nodeVoltage(reference);
  }

  private nodeVoltage(node: NodeName): number {
    const index = this.nodeIndex.get(node);
    if (index === undefined) throw new RangeError(`The circuit has no node "${node}".`);
    return index < 0 ? 0 : this.accepted[index]!;
  }

  // ----- structure --------------------------------------------------------------------------

  private ensureBuilt(): void {
    if (this.builtVersion !== this.circuit.version) this.rebuild();
  }

  /** Numbers the unknowns and binds every element. Dynamic state lives in the elements and survives. */
  private rebuild(): void {
    const elements = [...this.circuit];

    // Nodes in first-use order, and the islands they form.
    const order: NodeName[] = [];
    const seen = new Set<NodeName>();
    const islands = new DisjointSet();
    const note = (name: NodeName): void => {
      if (seen.has(name)) return;
      seen.add(name);
      order.push(name);
      islands.add(name);
    };
    for (const element of elements) {
      for (const name of element.terminals) note(name);
      for (const group of element.flowGroups()) {
        const first = group[0];
        if (first === undefined) continue;
        for (const name of group) {
          note(name);
          islands.union(first, name);
        }
      }
    }

    // One 0 V reference per island.
    const referenceOfIsland = new Map<string, NodeName>();
    const claim = (name: NodeName | undefined): void => {
      if (name === undefined || !seen.has(name)) return;
      const island = islands.find(name);
      if (!referenceOfIsland.has(island)) referenceOfIsland.set(island, name);
    };
    claim(GROUND);
    for (const name of this.options.referenceNodes) claim(name);
    for (const element of elements) {
      const hint = element.referenceHint();
      if (hint !== undefined) claim(element.terminals[hint]);
    }
    for (const name of order) claim(name);
    const references = new Set(referenceOfIsland.values());

    // Keep the previous solution, by what each unknown stands for.
    const previous = new Map<string, number>();
    for (let i = 0; i < this.labels.length; i++) {
      previous.set(this.labels[i]!.key, this.accepted[i]!);
    }

    // Number the unknowns: node voltages, internal nodes, then branch currents.
    const labels: UnknownLabel[] = [];
    const nodeIndex = new Map<NodeName, number>();
    for (const name of order) {
      if (references.has(name)) {
        nodeIndex.set(name, -1);
      } else {
        nodeIndex.set(name, labels.length);
        labels.push({ kind: 'node', key: `node:${name}`, name });
      }
    }
    const internals = elements.map((element) => {
      const indices: number[] = [];
      for (let k = 0; k < element.internalNodeCount; k++) {
        indices.push(labels.length);
        labels.push({ kind: 'internal', key: `internal:${element.id}:${k}`, element: element.id });
      }
      return indices;
    });
    const nodeUnknowns = labels.length;
    const branches = elements.map((element) => {
      const indices: number[] = [];
      for (let k = 0; k < element.branchCount; k++) {
        indices.push(labels.length);
        labels.push({ kind: 'branch', key: `branch:${element.id}:${k}`, element: element.id });
      }
      return indices;
    });
    elements.forEach((element, position) => {
      element.bind(
        {
          nodes: element.terminals.map((name) => nodeIndex.get(name) ?? -1),
          internals: internals[position] ?? [],
          branches: branches[position] ?? [],
        },
        this.host,
      );
    });

    const n = labels.length;
    this.elements = elements;
    this.nonlinear = elements.filter((element) => element.nonlinear);
    this.reactive = elements.filter(isReactive);
    this.timed = elements.filter(isTimed);
    this.eventful = elements.filter(hasEvents);
    this.nodeOrder = order;
    this.nodeIndex = nodeIndex;
    this.labels = labels;
    this.n = n;
    this.nodeUnknowns = nodeUnknowns;

    this.linearMatrix = new Float64Array(n * n);
    this.matrix = new Float64Array(n * n);
    this.pattern = new MatrixPattern(n);
    for (let i = 0; i < this.nodeUnknowns; i++) this.pattern.mark(i * n + i);
    this.stepRhs = new Float64Array(n);
    this.rhs = new Float64Array(n);
    this.x = new Float64Array(n);
    this.accepted = new Float64Array(n);
    for (let i = 0; i < n; i++) this.accepted[i] = previous.get(labels[i]!.key) ?? 0;

    const states = this.reactive.length;
    this.history = [new Float64Array(states), new Float64Array(states), new Float64Array(states)];
    this.flows = [
      new Float64Array(states),
      new Float64Array(states),
      new Float64Array(states),
      new Float64Array(states),
    ];
    this.historyCount = 0;
    this.flowCount = 0;

    this.matrixDirty = true;
    this.linearFactored = false;
    this.pendingDiscontinuity = true;
    this.halted = false;
    this.analysisIssues = [];
    this.structureIssues = diagnoseTopology(elements, 'transient');
    this.builtVersion = this.circuit.version;
  }

  // ----- the nonlinear solve ----------------------------------------------------------------

  /** Rebuilds the constant part of the matrix when the step size, the method or a parameter changed. */
  private assembleLinear(context: StampContext): void {
    if (!this.matrixDirty && context.dt === this.cachedDt && context.method === this.cachedMethod) {
      return;
    }
    const n = this.n;
    this.linearMatrix.fill(0);
    for (let i = 0; i < this.nodeUnknowns; i++) this.linearMatrix[i * n + i] = this.options.gmin;
    this.stamper.target(this.linearMatrix, this.rhs, n, this.pattern);
    for (const element of this.elements) element.stampLinear(this.stamper, context);
    this.cachedDt = context.dt;
    this.cachedMethod = context.method;
    this.matrixDirty = false;
    this.linearFactored = false;
  }

  /** Solves the circuit equations for one time point, starting from the iterate in `x`. */
  private solve(context: StampContext, maxIterations: number): SolveOutcome {
    const n = this.n;
    this.assembleLinear(context);
    this.stepRhs.fill(0);
    this.stamper.target(this.matrix, this.stepRhs, n, this.pattern);
    for (const element of this.elements) element.stampStep(this.stamper, context);

    if (this.nonlinear.length === 0) {
      // Linear circuit: one solve, and the factorisation is reused until something changes.
      if (!this.linearFactored) {
        this.counters.factorizations += 1;
        const failedAt = this.lu.factor(this.linearMatrix, n, this.pattern);
        if (failedAt >= 0) {
          this.singularIndex = failedAt;
          return 'singular';
        }
        this.linearFactored = true;
      }
      this.x.set(this.stepRhs);
      this.lu.solve(this.x);
      this.counters.iterations += 1;
      return allFinite(this.x) ? 'converged' : 'failed';
    }

    for (const element of this.nonlinear) element.beginSolve();
    const { nrRelTol, voltageAbsTol, currentAbsTol } = this.options;
    /** Iterations in a row whose changes were all within the noise band. */
    let settled = 0;
    for (let iteration = 0; iteration < maxIterations; iteration++) {
      this.matrix.set(this.linearMatrix);
      this.rhs.set(this.stepRhs);
      this.stamper.target(this.matrix, this.rhs, n, this.pattern);
      let limited = false;
      for (const element of this.nonlinear) {
        if (element.stampIteration(this.stamper, this.x, context)) limited = true;
      }
      this.counters.factorizations += 1;
      const failedAt = this.lu.factor(this.matrix, n, this.pattern);
      if (failedAt >= 0) {
        // The circuit is only truly indeterminate if its linear part already is. Otherwise
        // a nonlinear element merely happened to be linearised at an unlucky point, and
        // that is a failure of this attempt, to be retried from elsewhere.
        this.counters.factorizations += 1;
        const structural = this.lu.factor(this.linearMatrix, n, this.pattern);
        if (structural < 0) return 'failed';
        this.singularIndex = structural;
        return 'singular';
      }
      this.lu.solve(this.rhs);
      this.counters.iterations += 1;
      if (!allFinite(this.rhs)) return 'failed';

      let converged = !limited;
      let worstExcess = 0;
      for (let i = 0; i < n; i++) {
        const next = this.rhs[i]!;
        const previous = this.x[i]!;
        const tolerance =
          nrRelTol * Math.max(Math.abs(next), Math.abs(previous)) +
          (i < this.nodeUnknowns ? voltageAbsTol : currentAbsTol);
        const excess = Math.abs(next - previous) / tolerance;
        if (excess > 1) converged = false;
        if (excess > worstExcess) {
          worstExcess = excess;
          this.worstUnknown = i;
        }
        this.x[i] = next;
      }
      if (converged) return 'converged';

      // A node held only by picoamperes (the base of a transistor whose drive has just
      // been switched off) is solved from the difference of currents a billion times
      // larger elsewhere in the same equations. Rounding then moves its voltage by
      // microvolts on every pass, for ever, and the tolerance above is never met although
      // the answer has long been found. Late in the iteration, a solution that has stopped
      // moving beyond that noise is the solution.
      settled = !limited && worstExcess <= NOISE_BAND ? settled + 1 : 0;
      if (settled >= NOISE_PASSES && iteration >= maxIterations / 2) return 'converged';
    }
    return 'failed';
  }

  // ----- DC operating point -----------------------------------------------------------------

  solveDc(): boolean {
    this.ensureBuilt();
    this.analysisIssues = [];
    this.halted = false;
    const structural = diagnoseTopology(this.elements, 'dc');
    if (structural.some(isError)) {
      // Problems that also exist in a transient are already listed in structureIssues.
      const known = new Set(this.structureIssues.map((issue) => issue.id));
      this.analysisIssues = structural.filter((issue) => !known.has(issue.id));
      return false;
    }

    const contextAt = (sourceScale: number): StampContext => ({
      time: this.now,
      dt: 0,
      method: 'dc',
      sourceScale,
    });
    const { maxDcIterations } = this.options;

    this.x.set(this.accepted);
    let outcome = this.solve(contextAt(1), maxDcIterations);
    if (outcome === 'failed') {
      // Source stepping (SPEC 6.2): turn the sources up gradually from zero, using each
      // solved stage as the starting point of the next.
      for (const element of this.elements) element.reset();
      const good = new Float64Array(this.n);
      let scale = 0;
      let increment = 0.1;
      while (scale < 1) {
        const trial = Math.min(1, scale + increment);
        this.x.set(good);
        outcome = this.solve(contextAt(trial), maxDcIterations);
        if (outcome === 'converged') {
          scale = trial;
          good.set(this.x);
          for (const element of this.elements) element.accept(this.x, contextAt(trial));
          increment = Math.min(increment * 2, 1);
        } else if (outcome === 'singular') {
          break;
        } else {
          increment /= 4;
          if (increment < 1e-6) break;
        }
      }
      if (outcome === 'converged' && scale < 1) outcome = 'failed';
    }

    if (outcome !== 'converged') {
      this.analysisIssues = [
        outcome === 'singular' ? this.singularIssue() : this.notConvergingIssue(null),
      ];
      return false;
    }

    this.accepted.set(this.x);
    const context = contextAt(1);
    for (const element of this.elements) element.accept(this.x, context);
    this.initialized = true;
    this.pendingDiscontinuity = true;
    this.historyCount = 0;
    this.flowCount = 0;
    return true;
  }

  // ----- transient --------------------------------------------------------------------------

  reset(): void {
    this.ensureBuilt();
    this.now = 0;
    this.x.fill(0);
    this.accepted.fill(0);
    for (const element of this.elements) element.reset();
    this.historyCount = 0;
    this.flowCount = 0;
    this.nextStep = this.options.dtMin;
    this.backwardEulerSteps = 0;
    this.pendingDiscontinuity = true;
    this.initialized = false;
    this.halted = false;
    this.analysisIssues = [];
    this.userBreakpoints = [];
    this.counters.steps = 0;
    this.counters.rejectedSteps = 0;
    this.counters.iterations = 0;
    this.counters.factorizations = 0;
  }

  addBreakpoint(time: number): void {
    if (!Number.isFinite(time)) throw new RangeError('A breakpoint needs a finite time.');
    if (time > this.now + sameInstant(this.now)) this.userBreakpoints.push(time);
  }

  advanceTo(time: number): boolean {
    while (this.now < time) {
      if (!this.step(time)) return false;
    }
    return true;
  }

  /** Makes the solver ready to take a transient step. False when the circuit cannot be simulated. */
  private prepare(): boolean {
    this.ensureBuilt();
    if (this.structureIssues.some(isError)) return false;
    if (!this.initialized) {
      if (this.options.initialState === 'dc' && !this.solveDc()) return false;
      this.initialized = true;
    }
    return !this.halted;
  }

  step(until = Infinity): boolean {
    if (!this.prepare()) return false;
    if (!(until > this.now)) return true;
    if (until - this.now <= sameInstant(this.now)) {
      // A rounding error short of the target: nothing can happen in that time, and a step
      // of 1e-17 s cannot be solved. The target counts as reached.
      this.now = until;
      return true;
    }

    const { dtMin, dtRetryMin, dtMax, eventTimeTol, maxIterations } = this.options;
    if (this.pendingDiscontinuity) {
      // Something changed abruptly: forget the slope history, damp the first step.
      this.pendingDiscontinuity = false;
      this.nextStep = dtMin;
      this.backwardEulerSteps = Math.max(this.backwardEulerSteps, 1);
      this.historyCount = Math.min(this.historyCount, 1);
      this.flowCount = 0;
    }

    const breakpoint = this.nextBreakpoint();
    const stop = Math.min(breakpoint, until);
    let h = Math.min(this.nextStep, dtMax, this.sourceMaxStep());
    /** The step the error control was content with, before any clipping to `stop`. */
    let planned = h;
    let eventRetries = 0;
    let end: number;
    let dt: number;
    let method: IntegrationMethod;
    let context: StampContext;
    let errorRatio: number;

    for (;;) {
      // Land exactly on a stop that is within reach, rather than leave a sliver behind it.
      end = this.now + h >= stop - 0.5 * Math.min(dtMin, h) ? stop : this.now + h;
      dt = end - this.now;
      method = this.backwardEulerSteps > 0 ? 'backward-euler' : 'trapezoidal';
      context = { time: end, dt, method, sourceScale: 1 };
      const atMinimum = dt <= dtMin * (1 + 1e-9);

      this.x.set(this.accepted);
      const outcome = this.solve(context, maxIterations);
      if (outcome === 'singular') return this.halt(this.singularIssue());
      if (outcome === 'failed') {
        if (dt <= dtRetryMin * (1 + 1e-9)) return this.halt(this.notConvergingIssue(end));
        h = Math.max(dtRetryMin, dt / 8);
        planned = h;
        this.backwardEulerSteps = Math.max(this.backwardEulerSteps, 1);
        this.counters.rejectedSteps += 1;
        continue;
      }

      // Locate threshold crossings: shorten the step until the earliest one sits at its end.
      const fraction = this.earliestEvent();
      if (fraction !== null && !atMinimum && (1 - fraction) * dt > eventTimeTol) {
        eventRetries += 1;
        h = Math.max(dtMin, eventRetries > 6 ? dt / 2 : fraction * dt + eventTimeTol / 2);
        this.counters.rejectedSteps += 1;
        continue;
      }

      errorRatio = this.integrationErrorRatio(end, dt, method);
      if (errorRatio > 1 && !atMinimum) {
        const order = method === 'trapezoidal' ? 3 : 2;
        h = Math.max(dtMin, dt * Math.max(0.1, 0.9 * Math.pow(errorRatio, -1 / order)));
        planned = h;
        this.counters.rejectedSteps += 1;
        continue;
      }
      break;
    }

    // ----- accept -----
    this.now = end;
    this.accepted.set(this.x);
    for (const element of this.elements) element.accept(this.x, context);
    this.recordHistory(end);
    if (this.backwardEulerSteps > 0) this.backwardEulerSteps -= 1;
    if (this.options.ringingFallback && this.isRinging()) {
      this.backwardEulerSteps = Math.max(this.backwardEulerSteps, 2);
    }

    const order = method === 'trapezoidal' ? 3 : 2;
    const allowed = errorRatio > 0 ? Math.min(2, 0.9 * Math.pow(errorRatio, -1 / order)) : 2;
    // Every change of step size costs a rebuild and a factorisation of the matrix, so a
    // step that could only grow a little stays as it is and the factorisation is reused.
    const growth = allowed >= 1 && allowed < STEP_GROWTH_THRESHOLD ? 1 : allowed;
    // A step cut short only to land on `stop` says nothing about the error: keep the plan.
    const next = Math.max(dt * growth, dt < planned ? planned : 0);
    this.nextStep = Math.min(dtMax, Math.max(dtMin, next));

    for (const element of this.eventful) element.commitEvent(end);
    if (end >= breakpoint) this.pendingDiscontinuity = true;
    if (this.userBreakpoints.length > 0) {
      const reached = end + sameInstant(end);
      this.userBreakpoints = this.userBreakpoints.filter((time) => time > reached);
    }
    this.counters.steps += 1;
    return true;
  }

  private halt(issue: Issue): boolean {
    this.analysisIssues = [issue];
    this.halted = true;
    return false;
  }

  private nextBreakpoint(): number {
    // A breakpoint a rounding error ahead counts as reached.
    const after = this.now + sameInstant(this.now);
    let next = Infinity;
    for (const element of this.timed) {
      const candidate = element.nextBreakpoint(after);
      if (candidate < next) next = candidate;
    }
    for (const time of this.userBreakpoints) {
      if (time > after && time < next) next = time;
    }
    return next;
  }

  private sourceMaxStep(): number {
    let limit = Infinity;
    for (const element of this.timed) {
      const candidate = element.maxStep();
      if (candidate < limit) limit = candidate;
    }
    return limit;
  }

  private earliestEvent(): number | null {
    let earliest: number | null = null;
    for (const element of this.eventful) {
      const fraction = element.detectEvent(this.x);
      if (fraction !== null && (earliest === null || fraction < earliest)) earliest = fraction;
    }
    return earliest;
  }

  /**
   * Local truncation error of the candidate step, as a multiple of the tolerance, taken
   * over every capacitor voltage and inductor current. Estimated from divided differences
   * of the accepted history; 0 when there is not enough history to tell.
   */
  private integrationErrorRatio(end: number, dt: number, method: IntegrationMethod): number {
    const needed = method === 'trapezoidal' ? 3 : 2;
    if (this.reactive.length === 0 || this.historyCount < needed) return 0;
    const [oldest, middle, newest] = this.history;
    const [t0, t1, t2] = this.historyTimes;
    const { lteRelTol, voltageAbsTol, currentAbsTol } = this.options;
    let worst = 0;
    for (let k = 0; k < this.reactive.length; k++) {
      const element = this.reactive[k]!;
      const x3 = element.lteState(this.x);
      const x2 = newest[k]!;
      const x1 = middle[k]!;
      const slope23 = (x3 - x2) / (end - t2);
      const slope12 = (x2 - x1) / (t2 - t1);
      const second123 = (slope23 - slope12) / (end - t1);
      let error: number;
      if (method === 'trapezoidal') {
        const x0 = oldest[k]!;
        const slope01 = (x1 - x0) / (t1 - t0);
        const second012 = (slope12 - slope01) / (t2 - t0);
        const third = (second123 - second012) / (end - t0);
        // Trapezoidal: h^3 / 12 * x''' with x''' = 6 * (third divided difference).
        error = (dt * dt * dt * Math.abs(third)) / 2;
      } else {
        // Backward Euler: h^2 / 2 * x'' with x'' = 2 * (second divided difference).
        error = dt * dt * Math.abs(second123);
      }
      const tolerance =
        lteRelTol * Math.max(Math.abs(x3), Math.abs(x2)) +
        (element.lteQuantity === 'voltage' ? voltageAbsTol : currentAbsTol);
      const ratio = error / tolerance;
      if (ratio > worst) worst = ratio;
    }
    return worst;
  }

  private recordHistory(time: number): void {
    const [oldest, middle, newest] = this.history;
    for (let k = 0; k < this.reactive.length; k++) {
      oldest[k] = this.reactive[k]!.lteState(this.accepted);
    }
    this.history = [middle, newest, oldest];
    this.historyTimes = [this.historyTimes[1], this.historyTimes[2], time];
    this.historyCount = Math.min(3, this.historyCount + 1);

    const [f0, f1, f2, f3] = this.flows;
    for (let k = 0; k < this.reactive.length; k++) f0[k] = this.reactive[k]!.flow();
    this.flows = [f1, f2, f3, f0];
    this.flowCount = Math.min(4, this.flowCount + 1);
  }

  /**
   * Trapezoidal integration can answer a sharp change with a companion quantity that
   * flips sign on every step without dying out. Three flips in a row give it away.
   */
  private isRinging(): boolean {
    if (this.flowCount < 4) return false;
    const [f0, f1, f2, f3] = this.flows;
    const { voltageAbsTol, currentAbsTol } = this.options;
    for (let k = 0; k < this.reactive.length; k++) {
      // The companion of a voltage state is a current, and the other way round.
      const floor =
        1e3 * (this.reactive[k]!.lteQuantity === 'voltage' ? currentAbsTol : voltageAbsTol);
      const a = f0[k]!;
      const b = f1[k]!;
      const c = f2[k]!;
      const d = f3[k]!;
      const flipping = a * b < 0 && b * c < 0 && c * d < 0;
      if (flipping && Math.min(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d)) > floor) {
        return true;
      }
    }
    return false;
  }

  // ----- issues -----------------------------------------------------------------------------

  private describeUnknown(index: number): { text: string; nets: string[]; parts: string[] } {
    const label = this.labels[index];
    if (label === undefined) return { text: 'the circuit', nets: [], parts: [] };
    if (label.kind === 'node') {
      return { text: `the voltage of node "${label.name}"`, nets: [label.name], parts: [] };
    }
    if (label.kind === 'internal') {
      return { text: `a voltage inside ${label.element}`, nets: [], parts: [label.element] };
    }
    return { text: `the current through ${label.element}`, nets: [], parts: [label.element] };
  }

  private singularIssue(): Issue {
    const where = this.describeUnknown(this.singularIndex);
    return createIssue({
      ruleId: SOLVER_RULES.singular,
      severity: 'error',
      phase: 'runtime',
      title: 'The circuit equations have no unique solution',
      explanation: `Nothing in the circuit determines ${where.text}: its equation repeats or contradicts another one.`,
      suggestion:
        'Look for parts whose outputs are tied together, or for a part connected only to itself.',
      nets: where.nets,
      parts: where.parts,
    });
  }

  private notConvergingIssue(time: number | null): Issue {
    const where = this.describeUnknown(this.worstUnknown);
    const when =
      time === null
        ? 'The DC operating point'
        : `At t = ${formatSeconds(time)}, even with the smallest time step (${formatSeconds(this.options.dtRetryMin)}), the circuit`;
    return createIssue({
      ruleId: SOLVER_RULES.notConverging,
      severity: 'error',
      phase: 'runtime',
      title: 'The simulation could not find a solution',
      explanation: `${when} did not settle: ${where.text} kept changing between attempts. This usually means a part is flipping between two states with nothing to slow it down.`,
      suggestion:
        'Check for feedback loops without any resistance or capacitance in them, and for parts driven far outside their ratings.',
      nets: where.nets,
      parts: where.parts,
    });
  }
}
