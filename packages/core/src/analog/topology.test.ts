/**
 * One failing and one passing circuit for each rule id the solver raises (SPEC 10.6).
 */
import { describe, expect, it } from 'vitest';
import { GROUND } from '../constants.ts';
import { SOLVER_RULES, type Issue } from '../issues.ts';
import { Circuit } from './circuit.ts';
import { BehavioralSource } from './elements/behavioral.ts';
import { Cccs, Vcvs } from './elements/controlled.ts';
import { OpAmp } from './elements/opamp.ts';
import { Capacitor, Inductor, Resistor } from './elements/passive.ts';
import { CurrentSource, VoltageSource } from './elements/sources.ts';
import { MnaSolver } from './mna-solver.ts';
import { diagnoseTopology } from './topology.ts';

function ruleIds(issues: readonly Issue[]): string[] {
  return issues.map((issue) => issue.ruleId);
}

/** Every issue must say what, where, why and how to fix it (SPEC 10.1). */
function expectWellFormed(issue: Issue): void {
  expect(issue.title.length).toBeGreaterThan(10);
  expect(issue.explanation.length).toBeGreaterThan(40);
  expect(issue.suggestion.length).toBeGreaterThan(20);
  expect(issue.id).toContain(issue.ruleId);
  expect(issue.targets.parts.length + issue.targets.nets.length).toBeGreaterThan(0);
}

describe(SOLVER_RULES.voltageLoop, () => {
  it('fails: two ideal sources in parallel', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['a', GROUND], { v: 5 }));
    circuit.add(new VoltageSource('V2', ['a', GROUND], { v: 3.3 }));
    circuit.add(new Resistor('R1', ['a', GROUND], { r: 1000 }));
    const solver = new MnaSolver(circuit);

    expect(solver.solveDc()).toBe(false);
    expect(solver.step()).toBe(false);
    expect(solver.time).toBe(0);

    const [issue] = solver.issues;
    expect(ruleIds(solver.issues)).toEqual([SOLVER_RULES.voltageLoop]);
    expect(issue?.severity).toBe('error');
    expect(issue?.targets.parts).toEqual(['V1', 'V2']);
    expect(issue?.targets.nets).toEqual(expect.arrayContaining(['a', GROUND]));
    expect(issue?.explanation).toContain('V1 and V2');
    if (issue !== undefined) expectWellFormed(issue);
  });

  it('passes: the same sources with a resistor between them', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['a', GROUND], { v: 5 }));
    circuit.add(new VoltageSource('V2', ['b', GROUND], { v: 3.3 }));
    circuit.add(new Resistor('R1', ['a', 'b'], { r: 10 }));
    const solver = new MnaSolver(circuit);

    expect(solver.solveDc()).toBe(true);
    expect(solver.issues).toEqual([]);
  });

  it('fails: a loop through three sources, naming all of them', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['a', GROUND], { v: 5 }));
    circuit.add(new VoltageSource('V2', ['b', 'a'], { v: 5 }));
    circuit.add(new VoltageSource('V3', ['b', GROUND], { v: 9 }));
    const issues = diagnoseTopology([...circuit], 'transient');

    expect(ruleIds(issues)).toEqual([SOLVER_RULES.voltageLoop]);
    expect([...(issues[0]?.targets.parts ?? [])].sort()).toEqual(['V1', 'V2', 'V3']);
  });

  it('fails: a source with both terminals on one node', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['a', 'a'], { v: 5 }));
    circuit.add(new Resistor('R1', ['a', GROUND], { r: 1000 }));
    const solver = new MnaSolver(circuit);

    expect(solver.solveDc()).toBe(false);
    expect(solver.issues[0]?.title).toBe('V1 is short-circuited');
    expect(solver.issues[0]?.targets.parts).toEqual(['V1']);
  });

  it('fails at DC only: an inductor straight across a source', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['a', GROUND], { v: 5 }));
    const inductor = circuit.add(new Inductor('L1', ['a', GROUND], { l: 1 }));
    const solver = new MnaSolver(circuit);

    // No operating point: the current would be infinite.
    expect(solver.solveDc()).toBe(false);
    expect(ruleIds(solver.issues)).toEqual([SOLVER_RULES.voltageLoop]);
    expect(solver.issues[0]?.explanation).toContain('short circuit at DC');

    // But a perfectly good transient: the current ramps at V / L.
    solver.reset();
    expect(solver.advanceTo(10e-3)).toBe(true);
    expect(solver.issues).toEqual([]);
    expect(inductor.current(0)).toBeCloseTo(0.05, 6);
  });

  it('fails: the output of an ideal op-amp tied to a voltage source', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['out', GROUND], { v: 5 }));
    circuit.add(new VoltageSource('VIN', ['in', GROUND], { v: 1 }));
    circuit.add(new OpAmp('U1', ['in', GROUND, 'out']));

    expect(ruleIds(diagnoseTopology([...circuit], 'dc'))).toEqual([SOLVER_RULES.voltageLoop]);
  });

  it('fails: the sense terminals of a current-controlled source shorted together', () => {
    const circuit = new Circuit();
    circuit.add(new Cccs('F1', [GROUND, 'out', 's', 's'], { gain: 1 }));
    circuit.add(new Resistor('R1', ['out', GROUND], { r: 1 }));

    expect(ruleIds(diagnoseTopology([...circuit], 'dc'))).toEqual([SOLVER_RULES.voltageLoop]);
  });
});

describe(SOLVER_RULES.currentCutset, () => {
  it('fails: a current source feeding a node nothing else is connected to', () => {
    const circuit = new Circuit();
    circuit.add(new CurrentSource('I1', [GROUND, 'a'], { i: 1e-3 }));
    circuit.add(new Resistor('R1', ['b', GROUND], { r: 1000 }));
    const solver = new MnaSolver(circuit);

    expect(solver.solveDc()).toBe(false);
    expect(solver.step()).toBe(false);

    const [issue] = solver.issues;
    expect(ruleIds(solver.issues)).toEqual([SOLVER_RULES.currentCutset]);
    expect(issue?.targets.parts).toEqual(['I1']);
    expect(issue?.targets.nets).toEqual([GROUND, 'a']);
    if (issue !== undefined) expectWellFormed(issue);
  });

  it('passes: the same source with a resistor to return through', () => {
    const circuit = new Circuit();
    circuit.add(new CurrentSource('I1', [GROUND, 'a'], { i: 1e-3 }));
    circuit.add(new Resistor('R1', ['a', GROUND], { r: 1000 }));
    const solver = new MnaSolver(circuit);

    expect(solver.solveDc()).toBe(true);
    expect(solver.issues).toEqual([]);
    expect(solver.voltage('a')).toBeCloseTo(1, 6);
  });

  it('fails at DC only: a current source charging a capacitor', () => {
    const circuit = new Circuit();
    circuit.add(new CurrentSource('I1', [GROUND, 'a'], { i: 1e-3 }));
    circuit.add(new Capacitor('C1', ['a', GROUND], { c: 1e-6 }));
    const solver = new MnaSolver(circuit);

    // An integrator has no resting point...
    expect(solver.solveDc()).toBe(false);
    expect(ruleIds(solver.issues)).toEqual([SOLVER_RULES.currentCutset]);
    expect(solver.issues[0]?.explanation).toContain('a capacitor blocks direct current');

    // ...but it integrates happily.
    solver.reset();
    expect(solver.advanceTo(1e-3)).toBe(true);
    expect(solver.issues).toEqual([]);
    expect(solver.voltage('a')).toBeCloseTo(1, 3);
  });

  it('fails: a behavioral current source with an open output', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['c', GROUND], { v: 1 }));
    circuit.add(new Resistor('R1', ['c', GROUND], { r: 1000 }));
    circuit.add(
      new BehavioralSource('B1', [GROUND, 'open', 'c'], { mode: 'current', fn: ([v = 0]) => v }),
    );

    expect(ruleIds(diagnoseTopology([...circuit], 'transient'))).toEqual([
      SOLVER_RULES.currentCutset,
    ]);
  });
});

describe(SOLVER_RULES.singular, () => {
  it('fails: a source whose output is defined only in terms of itself', () => {
    // V(out) = 1 * V(out): true for any voltage, so nothing determines it.
    const circuit = new Circuit();
    circuit.add(new Vcvs('E1', ['out', GROUND, 'out', GROUND], { gain: 1 }));
    circuit.add(new Resistor('R1', ['out', GROUND], { r: 1000 }));
    const solver = new MnaSolver(circuit);

    expect(solver.solveDc()).toBe(false);

    const [issue] = solver.issues;
    expect(ruleIds(solver.issues)).toEqual([SOLVER_RULES.singular]);
    expect(issue?.severity).toBe('error');
    if (issue !== undefined) expectWellFormed(issue);
  });

  it('fails the same way in a transient, and stops the clock', () => {
    const circuit = new Circuit();
    circuit.add(new Vcvs('E1', ['out', GROUND, 'out', GROUND], { gain: 1 }));
    circuit.add(new Resistor('R1', ['out', GROUND], { r: 1000 }));
    const solver = new MnaSolver(circuit);

    expect(solver.advanceTo(1e-3)).toBe(false);
    expect(solver.time).toBe(0);
    expect(ruleIds(solver.issues)).toEqual([SOLVER_RULES.singular]);
  });

  it('passes: the same source with a gain that pins the output to zero', () => {
    const circuit = new Circuit();
    circuit.add(new Vcvs('E1', ['out', GROUND, 'out', GROUND], { gain: 0.5 }));
    circuit.add(new Resistor('R1', ['out', GROUND], { r: 1000 }));
    const solver = new MnaSolver(circuit);

    expect(solver.solveDc()).toBe(true);
    expect(solver.issues).toEqual([]);
    expect(solver.voltage('out')).toBe(0);
  });
});

describe(SOLVER_RULES.notConverging, () => {
  /** A source told to hold v = exp(v) on its own output: no voltage satisfies that. */
  function impossibleInverter(): Circuit {
    const circuit = new Circuit();
    circuit.add(
      new BehavioralSource('B1', ['out', GROUND, 'out'], {
        mode: 'voltage',
        fn: ([v = 0]) => Math.exp(v),
      }),
    );
    circuit.add(new Resistor('R1', ['out', GROUND], { r: 1000 }));
    return circuit;
  }

  it('fails at DC: no operating point exists', () => {
    const solver = new MnaSolver(impossibleInverter());

    expect(solver.solveDc()).toBe(false);

    const [issue] = solver.issues;
    expect(ruleIds(solver.issues)).toEqual([SOLVER_RULES.notConverging]);
    expect(issue?.phase).toBe('runtime');
    expect(issue?.explanation).toContain('The DC operating point did not settle');
    if (issue !== undefined) expectWellFormed(issue);
  });

  it('fails in a transient: stops, says when and where, and stays stopped', () => {
    const solver = new MnaSolver(impossibleInverter());

    expect(solver.advanceTo(1e-3)).toBe(false);

    expect(ruleIds(solver.issues)).toEqual([SOLVER_RULES.notConverging]);
    // The failed step is retried down to a nanosecond before the solver gives up.
    expect(solver.issues[0]?.explanation).toContain('At t = 1.000 ns');
    expect(solver.issues[0]?.explanation).toContain('smallest time step (1.000 ns)');
    const stoppedAt = solver.time;
    expect(solver.step()).toBe(false);
    expect(solver.time).toBe(stoppedAt);
  });

  it('recovers once the circuit is repaired and the simulation is reset', () => {
    const circuit = impossibleInverter();
    const solver = new MnaSolver(circuit);
    expect(solver.advanceTo(1e-3)).toBe(false);

    circuit.remove('B1');
    circuit.add(new VoltageSource('V1', ['out', GROUND], { v: 2 }));
    solver.reset();

    expect(solver.advanceTo(1e-3)).toBe(true);
    expect(solver.issues).toEqual([]);
    expect(solver.voltage('out')).toBe(2);
  });

  it('passes: an ideal comparator in negative feedback settles on its threshold', () => {
    // out = (out > 0 ? -1 : +1) looks impossible too, but it is what a comparator wired
    // as an inverter does: it balances at the switching point.
    const circuit = new Circuit();
    circuit.add(
      new BehavioralSource('B1', ['out', GROUND, 'out'], {
        mode: 'voltage',
        fn: ([v = 0]) => (v > 0 ? -1 : 1),
      }),
    );
    circuit.add(new Resistor('R1', ['out', GROUND], { r: 1000 }));
    const solver = new MnaSolver(circuit);

    expect(solver.solveDc()).toBe(true);
    expect(Math.abs(solver.voltage('out'))).toBeLessThan(1e-5);
  });

  it('passes: an inverter with a consistent answer', () => {
    const circuit = new Circuit();
    circuit.add(
      new BehavioralSource('B1', ['out', GROUND, 'out'], {
        mode: 'voltage',
        fn: ([v = 0]) => 1 - v,
      }),
    );
    circuit.add(new Resistor('R1', ['out', GROUND], { r: 1000 }));
    const solver = new MnaSolver(circuit);

    expect(solver.solveDc()).toBe(true);
    expect(solver.issues).toEqual([]);
    expect(solver.voltage('out')).toBeCloseTo(0.5, 9);
  });
});

describe('diagnoseTopology', () => {
  it('finds nothing wrong with an ordinary circuit, in either mode', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['in', GROUND], { v: 5 }));
    circuit.add(new Resistor('R1', ['in', 'out'], { r: 1000 }));
    circuit.add(new Capacitor('C1', ['out', GROUND], { c: 1e-6 }));
    circuit.add(new Inductor('L1', ['out', 'x'], { l: 1e-3 }));
    circuit.add(new Resistor('R2', ['x', GROUND], { r: 50 }));

    expect(diagnoseTopology([...circuit], 'dc')).toEqual([]);
    expect(diagnoseTopology([...circuit], 'transient')).toEqual([]);
  });

  it('reports each problem once, with a stable id', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['a', GROUND], { v: 5 }));
    circuit.add(new VoltageSource('V2', ['a', GROUND], { v: 5 }));
    circuit.add(new CurrentSource('I1', [GROUND, 'open'], { i: 1 }));

    const first = diagnoseTopology([...circuit], 'dc');
    const second = diagnoseTopology([...circuit], 'dc');

    expect(ruleIds(first)).toEqual([SOLVER_RULES.voltageLoop, SOLVER_RULES.currentCutset]);
    expect(second.map((issue) => issue.id)).toEqual(first.map((issue) => issue.id));
    expect(new Set(first.map((issue) => issue.id)).size).toBe(2);
  });
});
