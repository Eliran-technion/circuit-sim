import {
  Circuit,
  GROUND,
  MnaSolver,
  Netlist,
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
import { elementType } from './model/registry.ts';
import { RuleMonitor } from './rules.ts';
import type { SelfTest } from './types.ts';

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

function runOne(part: LoadedPart, test: SelfTest): SelfTestResult {
  const { definition } = part;
  const unsupported = unsupportedReason(part);
  if (unsupported !== undefined || definition.model.kind === 'breadboard') {
    return {
      name: test.name,
      status: 'unsupported',
      expectations: [],
      message:
        unsupported ??
        'a breadboard has no model of its own to test; it is tested by what is plugged into it',
      issues: [],
    };
  }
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
      .filter((entry) => !('self' in entry) && entry.primitive === 'ground')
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
    if ('self' in entry || entry.primitive === 'ground') continue;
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
  const solver = new MnaSolver(circuit);

  // ----- what expressions see -----
  const typeOfPin = (pinKey: string): PinType => {
    const { ref, pin } = splitPinReference(pinKey, selfRef);
    if (ref === selfRef)
      return definition.pins.find((candidate) => candidate.id === pin)?.type ?? 'passive';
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
    for (const entry of watched) entry.value = entry.expression.number(testScope, entry.windows);
  };

  // ----- run -----
  monitor.checkStatic();
  const solved = test.runFor === 0 ? solver.solveDc() : true;
  if (solved && test.runFor === 0) sample();
  while (solved && solver.time < test.runFor) {
    if (!solver.step(test.runFor)) break;
    sample();
  }
  const issues = [...monitor.raised.values()];
  if (solver.issues.length > 0) {
    return {
      name: test.name,
      status: 'error',
      expectations: [],
      message: `the test circuit could not be solved: ${solver.issues.map((issue) => `${issue.title}. ${issue.explanation}`).join(' ')}`,
      issues,
    };
  }

  // ----- verdict -----
  let next = 0;
  const expectations = test.expect.map((expectation): ExpectationResult => {
    if ('issue' in expectation) {
      const raised = monitor.raised.has(expectation.issue);
      return {
        subject: `issue ${expectation.issue}`,
        passed: raised === expectation.present,
        detail: `${raised ? 'was raised' : 'was not raised'}, expected ${expectation.present ? 'it to be raised' : 'no such issue'}`,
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

/**
 * Runs the small circuits a part ships with (SPEC 8.8). A test starts from an unpowered
 * circuit and simulates `runFor` seconds, or solves the DC operating point when `runFor`
 * is 0; its expectations are then checked against the final state. A part's own rules
 * are watched throughout, so an expectation can also say that an issue must, or must
 * not, have been raised.
 */
export function runSelfTests(part: LoadedPart): SelfTestResult[] {
  return (part.definition.selfTests ?? []).map((test) => {
    try {
      return runOne(part, test);
    } catch (error) {
      return {
        name: test.name,
        status: 'error',
        expectations: [],
        message: error instanceof Error ? error.message : String(error),
        issues: [],
      };
    }
  });
}
