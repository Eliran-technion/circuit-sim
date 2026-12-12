import {
  Circuit,
  GROUND,
  MnaSolver,
  Netlist,
  VoltageSource,
  type CircuitElement,
  type Issue,
  type NodeName,
} from '@circuit-sim/core';
import type { PinType } from './contract.ts';
import {
  compileExpression,
  type CompiledExpression,
  type ExpressionScope,
  type WindowState,
} from './expression/compile.ts';
import {
  SELF_TEST_CAPABILITIES,
  selfTestPins,
  splitPinReference,
  unsupportedReason,
  type LoadedPart,
} from './loader.ts';
import { PartInstance } from './model/instance.ts';
import {
  COSIM_RULES,
  SCRIPTED_SOLVER_OPTIONS,
  ScriptedRuntime,
  describeScriptedPart,
} from './model/scripted.ts';
import { elementType } from './model/registry.ts';
import { RuleMonitor } from './rules.ts';
import { SCRIPT_RULES, type BehaviorSandbox } from './sandbox/host.ts';
import type { SelfTest, SelfTestMaster } from './types.ts';

export interface ExpectationResult {
  /** The expectation as written, e.g. `I('DUT.A')` or `issue LED-OVERCURRENT`. */
  readonly subject: string;
  readonly passed: boolean;
  /** What was found and what was expected, in words. */
  readonly detail: string;
}

export interface SelfTestResult {
  readonly name: string;
  /**
   * - `passed` / `failed`: the test ran and its expectations held or did not.
   * - `error`: the circuit could not be built or solved.
   * - `unsupported`: this kind of part cannot be simulated by this build yet.
   */
  readonly status: 'passed' | 'failed' | 'error' | 'unsupported';
  readonly expectations: readonly ExpectationResult[];
  /** Why the test could not run, for `error` and `unsupported`. */
  readonly message?: string;
  /** Issues raised by the part's rules during the test. */
  readonly issues: readonly Issue[];
}

/** Pin types of the stand-alone primitives, for `netHasType()` in static rules. */
function primitivePinType(primitive: string, pin: string): PinType {
  if (primitive === 'ground') return 'ground';
  if (primitive === 'vsource') return pin === '+' ? 'power_out' : 'ground';
  return 'passive';
}

function formatNumber(value: number): string {
  return String(Number(value.toPrecision(5)));
}

/** A test circuit, built and ready to run. */
interface Bench {
  readonly solver: MnaSolver;
  readonly instance: PartInstance;
  readonly monitor: RuleMonitor;
  readonly runtimes: readonly ScriptedRuntime[];
  readonly master: ScriptedRuntime | undefined;
  readonly dut: ScriptedRuntime | undefined;
  readonly sample: () => void;
  readonly watched: { value: number }[];
}

/** Why a test cannot run here, or undefined when it can. */
function cannotRun(part: LoadedPart, test: SelfTest, scripts: boolean): string | undefined {
  const { definition } = part;
  if (definition.model.kind === 'breadboard') {
    return 'a breadboard has no model of its own to test; it is tested by what is plugged into it';
  }
  const unsupported = unsupportedReason(part);
  if (unsupported !== undefined) return unsupported;
  const scripted =
    part.script !== undefined || test.circuit.parts.some((entry) => 'master' in entry);
  if (scripted && !scripts) {
    return 'a test with a script is run with runSelfTestsAsync, which has a sandbox for scripts';
  }
  return undefined;
}

function build(part: LoadedPart, test: SelfTest, sandbox: BehaviorSandbox | null): Bench {
  const { definition } = part;
  const selfEntry = test.circuit.parts.find((entry) => 'self' in entry);
  const selfRef = selfEntry?.ref ?? 'DUT';

  // ----- wiring -----
  const pinsByRef = selfTestPins(definition, test);
  const netlist = new Netlist();
  for (const [ref, pins] of pinsByRef) {
    for (const pin of pins) netlist.addPin(`${ref}.${pin}`);
  }
  test.circuit.nets.forEach((net, index) => {
    netlist.connect(`net${index}`, net);
  });
  (definition.internalConnections ?? []).forEach((group, index) => {
    netlist.connect(
      `internal${index}`,
      group.map((pin) => `${selfRef}.${pin}`),
    );
  });
  const groundNets = new Set(
    test.circuit.parts
      .filter((entry) => 'primitive' in entry && entry.primitive === 'ground')
      .map((entry) => netlist.netOf(`${entry.ref}.gnd`)),
  );
  const nodeOf = (pinKey: string): NodeName => {
    const net = netlist.netOf(pinKey);
    return groundNets.has(net) ? GROUND : net;
  };

  // ----- parts -----
  const circuit = new Circuit();
  const primitives = new Map<
    string,
    { element: CircuitElement; pins: readonly string[]; primitive: string }
  >();
  for (const entry of test.circuit.parts) {
    if (!('primitive' in entry) || entry.primitive === 'ground') continue;
    const type = elementType(entry.primitive);
    const pins = type?.pins;
    if (type === undefined || pins === undefined) continue;
    const element = type.create(
      entry.ref,
      pins.map((pin) => nodeOf(`${entry.ref}.${pin}`)),
      entry.params ?? {},
      {
        expressions: {},
        values: () => ({ prop: {}, ctl: {}, state: {} }),
        resolveNode: (name) => name,
      },
    );
    circuit.add(element);
    primitives.set(entry.ref, { element, pins, primitive: entry.primitive });
  }
  const instance = new PartInstance(part, {
    instanceId: selfRef,
    nodeOf: (pin) => nodeOf(`${selfRef}.${pin}`),
    ...(selfEntry !== undefined && 'self' in selfEntry && selfEntry.props !== undefined
      ? { props: selfEntry.props }
      : {}),
    ...(test.controls === undefined ? {} : { controls: test.controls }),
  });
  instance.attach(circuit);

  // ----- scripts: the part under test, and the test master -----
  const runtimes: ScriptedRuntime[] = [];
  let dut: ScriptedRuntime | undefined;
  let master: ScriptedRuntime | undefined;
  if (sandbox !== null) {
    if (part.script !== undefined) {
      dut = new ScriptedRuntime(
        describeScriptedPart(part, {
          instanceId: selfRef,
          nodeOf: (pin) => nodeOf(`${selfRef}.${pin}`),
          props: instance.prop,
          controls: instance.ctl,
        }),
        sandbox,
      );
      runtimes.push(dut);
    }
    const masterEntry = test.circuit.parts.find(
      (entry): entry is { ref: string; master: SelfTestMaster } => 'master' in entry,
    );
    if (masterEntry !== undefined) {
      const { ref } = masterEntry;
      const volts = masterEntry.master.volts ?? 5;
      const supply = `${ref}/vcc`;
      circuit.add(new VoltageSource(`${ref}/supply`, [supply, GROUND], { v: volts }));
      master = new ScriptedRuntime(
        {
          instanceId: ref,
          source: masterEntry.master.source,
          pins: masterEntry.master.pins.map((pin) => ({
            id: pin,
            node: nodeOf(`${ref}.${pin}`),
            supply,
            ground: GROUND,
            reference: supply,
            vil: 0.3,
            vih: 0.7,
            fractional: true,
            rOut: 25,
          })),
          pinIds: masterEntry.master.pins,
          props: {},
          controls: {},
          seed: 1,
        },
        sandbox,
      );
      runtimes.push(master);
    }
    // The part's own pins belong to the part, as in a simulation: its I() sees their
    // currents, and the state its script keeps reaches the parameters of its elements.
    if (dut !== undefined) {
      for (const { element, pins } of dut.pinElements) instance.adopt(element, pins);
      dut.onState = (state) => {
        try {
          instance.setState(state);
        } catch {
          // A value the state makes impossible leaves the model as it was; the part's
          // rules and the test's expectations report what is wrong.
        }
      };
    }
    for (const element of master?.elements ?? []) circuit.add(element);
  }
  const solver = new MnaSolver(circuit, runtimes.length > 0 ? SCRIPTED_SOLVER_OPTIONS : {});

  // ----- what expressions see -----
  const typeOfPin = (pinKey: string): PinType => {
    const { ref, pin } = splitPinReference(pinKey, selfRef);
    if (ref === selfRef) {
      return definition.pins.find((candidate) => candidate.id === pin)?.type ?? 'passive';
    }
    if (ref === master?.instanceId) return 'bidirectional';
    return primitivePinType(primitives.get(ref)?.primitive ?? 'ground', pin);
  };
  const netPins = (pin: string): readonly string[] => {
    const net = netlist.netOf(`${selfRef}.${pin}`);
    return netlist.nets().find((candidate) => candidate.id === net)?.pins ?? [];
  };
  const topology: Pick<ExpressionScope, 'connected' | 'floating' | 'driven' | 'netHasType'> = {
    connected: (pin) => netPins(pin).length > 1,
    floating: (pin) => netPins(pin).length <= 1,
    driven: (pin) =>
      netPins(pin).some((key) => {
        const type = typeOfPin(key);
        return type === 'power_out' || type === 'output' || type === 'ground';
      }),
    netHasType: (pin, type) => netPins(pin).some((key) => typeOfPin(key) === type),
  };
  const monitor = new RuleMonitor(instance, () => ({ ...instance.scope(solver), ...topology }));

  const testScope: Partial<ExpressionScope> = {
    prop: instance.prop,
    ctl: instance.ctl,
    voltage: (name, reference) => {
      const key = (pinName: string): string => {
        const { ref, pin } = splitPinReference(pinName, selfRef);
        return `${ref}.${pin}`;
      };
      return solver.voltage(
        nodeOf(key(name)),
        reference === undefined ? undefined : nodeOf(key(reference)),
      );
    },
    current: (name) => {
      const { ref, pin } = splitPinReference(name, selfRef);
      if (ref === selfRef) return instance.pinCurrent(pin);
      if (ref === master?.instanceId) return master.pin(pin)?.current(0) ?? 0;
      const primitive = primitives.get(ref);
      return primitive?.element.current(primitive.pins.indexOf(pin)) ?? 0;
    },
    power: () => instance.power(),
    time: () => solver.time,
  };
  const watched: { expression: CompiledExpression; windows: WindowState[]; value: number }[] = [];
  for (const expectation of test.expect) {
    if ('issue' in expectation) continue;
    const expression = compileExpression(expectation.expr, { allow: SELF_TEST_CAPABILITIES });
    watched.push({ expression, windows: expression.createWindows(), value: Number.NaN });
  }
  const sample = (): void => {
    monitor.step(solver.time);
    const scope = { ...testScope, state: dut?.state ?? {}, master: master?.state ?? {} };
    for (const entry of watched) entry.value = entry.expression.number(scope, entry.windows);
  };
  return { solver, instance, monitor, runtimes, master, dut, sample, watched };
}

/** Issues that mean a script failed, not that the part reported something. */
const SCRIPT_FAILURES: ReadonlySet<string> = new Set([
  SCRIPT_RULES.error,
  SCRIPT_RULES.timeout,
  COSIM_RULES.loop,
]);

function verdict(test: SelfTest, bench: Bench): SelfTestResult {
  const { solver, monitor, runtimes, watched } = bench;
  const raised = new Map(monitor.raised);
  for (const runtime of runtimes) {
    for (const issue of runtime.issues) raised.set(issue.ruleId, issue);
  }
  const issues = [...raised.values()];
  if (solver.issues.length > 0) {
    return {
      name: test.name,
      status: 'error',
      expectations: [],
      message: `the test circuit could not be solved: ${solver.issues.map((issue) => `${issue.title}. ${issue.explanation}`).join(' ')}`,
      issues,
    };
  }
  // A script that failed fails the test, with its own words.
  const scriptProblem = runtimes
    .flatMap((runtime) => runtime.issues)
    .find((issue) => SCRIPT_FAILURES.has(issue.ruleId));
  if (scriptProblem !== undefined) {
    return {
      name: test.name,
      status: 'error',
      expectations: [],
      message: `${scriptProblem.title}. ${scriptProblem.explanation}`,
      issues,
    };
  }

  let next = 0;
  const expectations = test.expect.map((expectation): ExpectationResult => {
    if ('issue' in expectation) {
      const wasRaised = raised.has(expectation.issue);
      return {
        subject: `issue ${expectation.issue}`,
        passed: wasRaised === expectation.present,
        detail: `${wasRaised ? 'was raised' : 'was not raised'}, expected ${expectation.present ? 'it to be raised' : 'no such issue'}`,
      };
    }
    const value = watched[next]?.value ?? Number.NaN;
    next += 1;
    const { min, max } = expectation;
    const passed =
      Number.isFinite(value) &&
      (min === undefined || value >= min) &&
      (max === undefined || value <= max);
    const range =
      min !== undefined && max !== undefined
        ? `between ${formatNumber(min)} and ${formatNumber(max)}`
        : min !== undefined
          ? `at least ${formatNumber(min)}`
          : `at most ${formatNumber(max ?? 0)}`;
    return {
      subject: expectation.expr,
      passed,
      detail: `is ${formatNumber(value)}, expected ${range}`,
    };
  });
  return {
    name: test.name,
    status: expectations.every((expectation) => expectation.passed) ? 'passed' : 'failed',
    expectations,
    issues,
  };
}

function failure(test: SelfTest, error: unknown): SelfTestResult {
  return {
    name: test.name,
    status: 'error',
    expectations: [],
    message: error instanceof Error ? error.message : String(error),
    issues: [],
  };
}

function runOne(part: LoadedPart, test: SelfTest): SelfTestResult {
  const reason = cannotRun(part, test, false);
  if (reason !== undefined) {
    return {
      name: test.name,
      status: 'unsupported',
      expectations: [],
      message: reason,
      issues: [],
    };
  }
  const bench = build(part, test, null);
  const { solver, monitor, sample } = bench;
  monitor.checkStatic();
  const solved = test.runFor === 0 ? solver.solveDc() : true;
  if (solved && test.runFor === 0) sample();
  while (solved && solver.time < test.runFor) {
    if (!solver.step(test.runFor)) break;
    sample();
  }
  return verdict(test, bench);
}

/** The next moment a step must end at: the end of the test, or a script's timer. */
function stopAt(runtimes: readonly ScriptedRuntime[], end: number): number {
  let stop = end;
  for (const runtime of runtimes) stop = Math.min(stop, runtime.nextBreakpoint());
  return stop;
}

/** Lets the scripts do everything due at this instant, including what that sets off. */
async function settle(runtimes: readonly ScriptedRuntime[], solver: MnaSolver): Promise<void> {
  for (;;) {
    const busy = runtimes.filter((runtime) => runtime.hasWork(solver.time));
    if (busy.length === 0) return;
    for (const runtime of busy) await runtime.process(solver);
  }
}

async function runOneAsync(
  part: LoadedPart,
  test: SelfTest,
  sandbox: BehaviorSandbox,
): Promise<SelfTestResult> {
  const reason = cannotRun(part, test, true);
  if (reason !== undefined) {
    return {
      name: test.name,
      status: 'unsupported',
      expectations: [],
      message: reason,
      issues: [],
    };
  }
  const bench = build(part, test, sandbox);
  const { solver, monitor, sample, runtimes } = bench;
  try {
    monitor.checkStatic();
    for (const runtime of runtimes) await runtime.start(solver);
    await settle(runtimes, solver);
    let solved = true;
    if (test.runFor === 0) {
      solved = solver.solveDc();
      // What the scripts make of the operating point, and the point they then give.
      for (let round = 0; solved && round < 10; round++) {
        let busy = false;
        for (const runtime of runtimes) {
          if (runtime.hasWork(solver.time)) {
            busy = true;
            await runtime.process(solver);
          }
        }
        if (!busy) break;
        solved = solver.solveDc();
      }
      if (solved) sample();
    }
    while (solved && solver.time < test.runFor) {
      if (!solver.step(stopAt(runtimes, test.runFor))) break;
      await settle(runtimes, solver);
      sample();
    }
    return verdict(test, bench);
  } finally {
    for (const runtime of runtimes) runtime.stop();
  }
}

/**
 * Runs the small circuits a part ships with (SPEC 8.8). A test starts from an unpowered
 * circuit and simulates `runFor` seconds, or solves the DC operating point when `runFor`
 * is 0; its expectations are then checked against the final state. A part's own rules
 * are watched throughout, so an expectation can also say that an issue must, or must
 * not, have been raised.
 *
 * A part with a script, or a test with a test master, needs a sandbox for the scripts:
 * here it is reported as not run; `runSelfTestsAsync` runs it.
 */
export function runSelfTests(part: LoadedPart): SelfTestResult[] {
  return (part.definition.selfTests ?? []).map((test) => {
    try {
      return runOne(part, test);
    } catch (error) {
      return failure(test, error);
    }
  });
}

/**
 * The same, with a sandbox for scripts: a scripted part under test and a test master
 * are co-simulated with the circuit (SPEC 9). Tests run one after another.
 */
export async function runSelfTestsAsync(
  part: LoadedPart,
  sandbox: BehaviorSandbox,
): Promise<SelfTestResult[]> {
  const results: SelfTestResult[] = [];
  for (const test of part.definition.selfTests ?? []) {
    try {
      results.push(await runOneAsync(part, test, sandbox));
    } catch (error) {
      results.push(failure(test, error));
    }
  }
  return results;
}
