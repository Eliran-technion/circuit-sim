import { describe, expect, it } from 'vitest';
import { expectWithin, record } from '../../tests/support/helpers.ts';
import { GROUND } from '../constants.ts';
import { Circuit } from './circuit.ts';
import type { CircuitElement } from './element.ts';
import { BehavioralSource } from './elements/behavioral.ts';
import { Capacitor, Inductor, Resistor, Switch } from './elements/passive.ts';
import { Bjt, Diode } from './elements/semiconductors.ts';
import { CurrentSource, VoltageSource } from './elements/sources.ts';
import { MnaSolver } from './mna-solver.ts';

function rcCircuit(v = 5, r = 1000, c = 1e-6): Circuit {
  const circuit = new Circuit();
  circuit.add(new VoltageSource('V1', ['in', GROUND], { v }));
  circuit.add(new Resistor('R1', ['in', 'out'], { r }));
  circuit.add(new Capacitor('C1', ['out', GROUND], { c }));
  return circuit;
}

describe('Circuit', () => {
  it('holds elements by id and counts structural changes', () => {
    const circuit = new Circuit();
    expect(circuit.version).toBe(0);
    const resistor = circuit.add(new Resistor('R1', ['a', 'b'], { r: 1 }));

    expect(circuit.size).toBe(1);
    expect(circuit.has('R1')).toBe(true);
    expect(circuit.get('R1')).toBe(resistor);
    expect(circuit.get('R2')).toBeUndefined();
    expect([...circuit]).toEqual([resistor]);
    expect(circuit.version).toBe(1);

    expect(circuit.remove('R1')).toBe(true);
    expect(circuit.remove('R1')).toBe(false);
    expect(circuit.version).toBe(2);
    expect(circuit.size).toBe(0);
  });

  it('rejects a second element with the same id', () => {
    const circuit = new Circuit();
    circuit.add(new Resistor('R1', ['a', 'b'], { r: 1 }));
    expect(() => circuit.add(new Resistor('R1', ['c', 'd'], { r: 1 }))).toThrow(
      'The circuit already has an element with id "R1".',
    );
  });
});

describe('MnaSolver options', () => {
  it.each([
    [{ dtMin: 0 }, 'dtMin'],
    [{ dtMax: -1 }, 'dtMax'],
    [{ lteRelTol: Number.NaN }, 'lteRelTol'],
    [{ gmin: -1e-12 }, 'gmin'],
    [{ dtMin: 1e-3, dtMax: 1e-6 }, 'dtMax must not be smaller than dtMin'],
    [{ maxIterations: 0 }, 'at least one Newton iteration'],
  ])('rejects %j', (options, message) => {
    expect(() => new MnaSolver(new Circuit(), options)).toThrow(message);
  });

  it('never steps below dtMin or above dtMax', () => {
    const solver = new MnaSolver(rcCircuit(), { dtMin: 2e-6, dtMax: 50e-6 });
    const times = record(solver, 2e-3, () => 0).map((sample) => sample.time);

    const steps = times.slice(1).map((time, i) => time - (times[i] ?? 0));
    // The very last step may be cut short to land on the requested end time.
    for (const step of steps.slice(0, -1)) {
      expect(step).toBeGreaterThanOrEqual(2e-6 * (1 - 1e-9));
      expect(step).toBeLessThanOrEqual(50e-6 * (1 + 1e-9));
    }
  });
});

describe('MnaSolver: nodes and references', () => {
  it('lists nodes and answers voltage queries, including between two nodes', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['in', GROUND], { v: 9 }));
    circuit.add(new Resistor('R1', ['in', 'mid'], { r: 2000 }));
    circuit.add(new Resistor('R2', ['mid', GROUND], { r: 1000 }));
    const solver = new MnaSolver(circuit);
    solver.solveDc();

    expect(solver.nodeNames()).toEqual(['in', GROUND, 'mid']);
    expect(solver.hasNode('mid')).toBe(true);
    expect(solver.hasNode('nope')).toBe(false);
    expect(solver.voltage(GROUND)).toBe(0);
    expectWithin(solver.voltage('in', 'mid'), 6, 1e-9);
    expect(() => solver.voltage('nope')).toThrow('The circuit has no node "nope".');
  });

  it('uses the negative terminal of a battery as 0 V when there is no ground', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('BAT', ['plus', 'minus'], { v: 9 }));
    circuit.add(new Resistor('R1', ['plus', 'mid'], { r: 1000 }));
    circuit.add(new Resistor('R2', ['mid', 'minus'], { r: 2000 }));
    const solver = new MnaSolver(circuit);

    expect(solver.solveDc()).toBe(true);
    expect(solver.voltage('minus')).toBe(0);
    expectWithin(solver.voltage('plus'), 9, 1e-12);
    expectWithin(solver.voltage('mid'), 6, 1e-9);
  });

  it('solves separate circuits side by side, each with its own reference', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('BAT1', ['p1', 'm1'], { v: 3 }));
    circuit.add(new Resistor('R1', ['p1', 'm1'], { r: 100 }));
    circuit.add(new VoltageSource('BAT2', ['p2', 'm2'], { v: 12 }));
    circuit.add(new Resistor('R2', ['p2', 'm2'], { r: 100 }));
    const solver = new MnaSolver(circuit);

    expect(solver.solveDc()).toBe(true);
    expect(solver.voltage('p1')).toBeCloseTo(3, 12);
    expect(solver.voltage('p2')).toBeCloseTo(12, 12);
    expect(solver.voltage('m1')).toBe(0);
    expect(solver.voltage('m2')).toBe(0);
  });

  it('honours a preferred reference node', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('BAT', ['plus', 'minus'], { v: 9 }));
    circuit.add(new Resistor('R1', ['plus', 'minus'], { r: 1000 }));
    const solver = new MnaSolver(circuit, { referenceNodes: ['plus'] });

    solver.solveDc();

    expect(solver.voltage('plus')).toBe(0);
    expectWithin(solver.voltage('minus'), -9, 1e-12);
  });

  it('does not mind a part lying around unconnected', () => {
    const circuit = rcCircuit();
    circuit.add(new Resistor('SPARE', ['x', 'y'], { r: 470 }));
    circuit.add(new Diode('LOOSE', ['p', 'q']));
    const solver = new MnaSolver(circuit);

    expect(solver.solveDc()).toBe(true);
    expect(solver.advanceTo(1e-3)).toBe(true);
    expect(solver.issues).toEqual([]);
    expect(solver.voltage('x')).toBe(0);
    expect(solver.voltage('y')).toBe(0);
  });

  it('handles an empty circuit', () => {
    const solver = new MnaSolver(new Circuit());

    expect(solver.solveDc()).toBe(true);
    expect(solver.advanceTo(1e-3)).toBe(true);
    expect(solver.time).toBe(1e-3);
    expect(solver.nodeNames()).toEqual([]);
  });
});

describe('MnaSolver: where a transient starts', () => {
  it('by default starts unpowered: the capacitor is empty at t = 0', () => {
    const solver = new MnaSolver(rcCircuit());

    solver.step();

    expect(solver.time).toBe(1e-6);
    expect(solver.voltage('out')).toBeLessThan(0.01);
  });

  it('can start from the DC operating point instead', () => {
    const circuit = rcCircuit();
    const solver = new MnaSolver(circuit, { initialState: 'dc' });

    solver.step();

    expectWithin(solver.voltage('out'), 5, 1e-6);
    expect(Math.abs(circuit.get('C1')?.current(0) ?? 1)).toBeLessThan(1e-9);
  });

  it('reset() returns to t = 0 and to the initial conditions', () => {
    const solver = new MnaSolver(rcCircuit());
    solver.advanceTo(3e-3);
    expect(solver.voltage('out')).toBeGreaterThan(4);

    solver.reset();

    expect(solver.time).toBe(0);
    expect(solver.voltage('out')).toBe(0);
    expect(solver.stats.steps).toBe(0);
    solver.advanceTo(1e-3);
    expectWithin(solver.voltage('out'), 5 * (1 - Math.exp(-1)), 0.01);
  });

  it('gives the same waveform after a reset as on the first run', () => {
    const solver = new MnaSolver(rcCircuit());
    const first = record(solver, 2e-3, () => solver.voltage('out'));
    solver.reset();
    const second = record(solver, 2e-3, () => solver.voltage('out'));

    expect(second).toEqual(first);
  });
});

describe('MnaSolver: time stepping', () => {
  it('lands exactly on the requested time and never passes it', () => {
    const solver = new MnaSolver(rcCircuit());

    for (const target of [0.37e-3, 1e-3, 1.000001e-3, 7.5e-3]) {
      expect(solver.advanceTo(target)).toBe(true);
      expect(solver.time).toBe(target);
    }
    // Asking for a time in the past is not an error and does nothing.
    expect(solver.advanceTo(1e-3)).toBe(true);
    expect(solver.step(1e-3)).toBe(true);
    expect(solver.time).toBe(7.5e-3);
  });

  it('is not slowed down by being asked for many closely spaced times', () => {
    // A co-simulation asks for a new end time every 100 µs.
    const chunked = new MnaSolver(rcCircuit(5, 1000, 100e-6));
    for (let k = 1; k <= 200; k++) chunked.advanceTo(k * 100e-6);
    const free = new MnaSolver(rcCircuit(5, 1000, 100e-6));
    free.advanceTo(20e-3);

    expect(chunked.time).toBeCloseTo(20e-3, 12);
    expectWithin(chunked.voltage('out'), free.voltage('out'), 1e-3);
    // One step per chunk, plus the handful at start-up: no pile-up of tiny steps.
    expect(chunked.stats.steps).toBeLessThan(230);
  });

  it('lands on the edges of a square wave and integrates across them accurately', () => {
    // 1 kHz, 0 to 5 V, into RC with tau = 0.1 ms: each half period is five time constants.
    const circuit = new Circuit();
    circuit.add(
      new VoltageSource('V1', ['in', GROUND], {
        waveform: { type: 'square', offset: 2.5, amplitude: 2.5, frequency: 1000 },
      }),
    );
    circuit.add(new Resistor('R1', ['in', 'out'], { r: 1000 }));
    circuit.add(new Capacitor('C1', ['out', GROUND], { c: 100e-9 }));
    const solver = new MnaSolver(circuit);
    const tau = 100e-6;

    const times = record(solver, 2.2e-3, () => 0).map((sample) => sample.time);
    for (const edge of [0.5e-3, 1e-3, 1.5e-3, 2e-3]) {
      expect(times.some((time) => Math.abs(time - edge) < 1e-12)).toBe(true);
    }

    // Analytic response, piecewise exponential.
    solver.reset();
    const top = 5 * (1 - Math.exp(-5));
    solver.advanceTo(0.5e-3);
    expectWithin(solver.voltage('out'), top, 0.01, 'end of first high half');
    solver.advanceTo(0.6e-3);
    expectWithin(
      solver.voltage('out'),
      top * Math.exp(-100e-6 / tau),
      0.01,
      'one tau after the falling edge',
    );
    solver.advanceTo(1.1e-3);
    const bottom = top * Math.exp(-5);
    expectWithin(
      solver.voltage('out'),
      5 + (bottom - 5) * Math.exp(-100e-6 / tau),
      0.01,
      'one tau after the rising edge',
    );
  });

  it('honours a breakpoint added by the caller', () => {
    const solver = new MnaSolver(rcCircuit(5, 1000, 1e-3));
    solver.addBreakpoint(0.4567e-3);
    solver.addBreakpoint(-1);

    const times = record(solver, 2e-3, () => 0).map((sample) => sample.time);

    expect(times).toContain(0.4567e-3);
    expect(() => {
      solver.addBreakpoint(Number.NaN);
    }).toThrow(RangeError);
  });

  it('treats breakpoints a rounding error apart as one instant', () => {
    // A timer every 5 ms, as a scripted part sets one: 6 * 0.005 is 0.030000000000000002,
    // while the square edge is at 0.03. A step of 3e-18 s between them is never taken.
    const circuit = new Circuit();
    circuit.add(
      new VoltageSource('V1', ['in', GROUND], {
        waveform: { type: 'square', offset: 2.5, amplitude: 2.5, frequency: 2000 },
      }),
    );
    circuit.add(new Resistor('R1', ['in', 'a'], { r: 16 }));
    circuit.add(new Inductor('L1', ['a', GROUND], { l: 3e-3 }));
    const solver = new MnaSolver(circuit);
    const times = [solver.time];
    let tick = 0;
    for (let k = 1; k <= 12; k++) {
      tick += 0.005;
      solver.addBreakpoint(tick);
      // The caller asks for the round number, a rounding error away from the timer.
      const target = Number((0.005 * k).toFixed(3));
      while (solver.time < target) {
        expect(solver.step(target)).toBe(true);
        times.push(solver.time);
      }
    }
    // The only moves shorter than a picosecond are onto the round targets themselves:
    // the solver takes them as reached instead of solving over 1e-17 s.
    const tiny = times
      .slice(1)
      .filter((time, i) => time - (times[i] ?? 0) <= 1e-12)
      .filter((time) => time !== Number(time.toFixed(3)));
    expect(tiny).toEqual([]);
    expect(solver.stats.steps).toBeGreaterThan(100);
    expect(solver.time).toBe(0.06);
  });

  it('shortens its steps where the solution bends and lengthens them where it is flat', () => {
    const solver = new MnaSolver(rcCircuit(5, 1000, 100e-9));
    const times = record(solver, 5e-3, () => 0).map((sample) => sample.time);
    const steps = times.slice(1).map((time, i) => time - (times[i] ?? 0));
    const early = steps.filter((_, i) => (times[i] ?? 0) < 0.2e-3);
    const late = steps.filter((_, i) => (times[i] ?? 0) > 2e-3);

    expect(Math.max(...early)).toBeLessThan(50e-6);
    expect(Math.max(...late)).toBeCloseTo(1e-3, 12);
  });

  it('reuses the matrix factorisation while a linear circuit steps evenly', () => {
    const solver = new MnaSolver(rcCircuit(5, 1000, 1e-3));

    solver.advanceTo(0.2);

    expect(solver.stats.steps).toBeGreaterThan(200);
    expect(solver.stats.factorizations).toBeLessThan(40);
    expect(solver.stats.iterations).toBe(solver.stats.steps + solver.stats.rejectedSteps);
  });

  it('is deterministic: two fresh runs agree to the last bit', () => {
    function run(): { time: number; value: number }[] {
      const circuit = new Circuit();
      circuit.add(
        new VoltageSource('V1', ['in', GROUND], {
          waveform: { type: 'sine', amplitude: 5, frequency: 1000 },
        }),
      );
      circuit.add(new Resistor('R1', ['in', 'a'], { r: 220 }));
      circuit.add(new Diode('D1', ['a', 'out'], { is: 1e-9, n: 1.8, rs: 1 }));
      circuit.add(new Capacitor('C1', ['out', GROUND], { c: 10e-6 }));
      circuit.add(new Resistor('RL', ['out', GROUND], { r: 1000 }));
      const solver = new MnaSolver(circuit);
      return record(solver, 3e-3, () => solver.voltage('out'));
    }

    const first = run();
    expect(first.length).toBeGreaterThan(100);
    expect(run()).toEqual(first);
  });
});

describe('MnaSolver: the circuit changes while it runs', () => {
  it('holds the charge when the charging resistor is removed (a part burned open)', () => {
    const circuit = rcCircuit();
    const solver = new MnaSolver(circuit);
    solver.advanceTo(1e-3);
    const charged = solver.voltage('out');

    circuit.remove('R1');
    solver.advanceTo(2e-3);

    expectWithin(solver.voltage('out'), charged, 1e-6);
    expect(solver.hasNode('in')).toBe(true);
  });

  it('discharges through a resistor added afterwards', () => {
    const circuit = rcCircuit();
    const solver = new MnaSolver(circuit);
    solver.advanceTo(1e-3);
    circuit.remove('R1');
    const charged = solver.voltage('out');

    circuit.add(new Resistor('RD', ['out', GROUND], { r: 2000 }));
    solver.advanceTo(3e-3);

    // One time constant of 2 kΩ * 1 µF.
    expectWithin(solver.voltage('out'), charged * Math.exp(-1), 0.01);
  });

  it('follows a switch flipped mid-run, with the new time constant', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['in', GROUND], { v: 5 }));
    circuit.add(new Resistor('R1', ['in', 'out'], { r: 1000 }));
    circuit.add(new Capacitor('C1', ['out', GROUND], { c: 1e-6 }));
    const bleed = circuit.add(new Switch('S1', ['out', 'x']));
    circuit.add(new Resistor('R2', ['x', GROUND], { r: 1000 }));
    const solver = new MnaSolver(circuit);
    solver.advanceTo(10e-3);
    expectWithin(solver.voltage('out'), 5, 1e-3);

    bleed.setClosed(true);
    solver.advanceTo(10.5e-3);

    // Thevenin: 2.5 V behind 500 Ω, so tau = 0.5 ms; one tau after the flip.
    expectWithin(solver.voltage('out'), 2.5 + 2.5 * Math.exp(-1), 0.01);
  });

  it('interrupts an inductor safely: the current finds its way through a flyback diode', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['vcc', GROUND], { v: 12 }));
    const coil = circuit.add(new Inductor('L1', ['vcc', 'sw'], { l: 50e-3 }));
    circuit.add(new Resistor('RCOIL', ['sw', 'd'], { r: 120 }));
    const driver = circuit.add(new Switch('S1', ['d', GROUND], { closed: true }));
    circuit.add(new Diode('DF', ['d', 'vcc'], { is: 1e-9, n: 1.8 }));
    const solver = new MnaSolver(circuit);
    solver.advanceTo(5e-3);
    expectWithin(coil.current(0), 0.1, 0.01);

    driver.setClosed(false);
    const peak = Math.max(...record(solver, 5.2e-3, () => solver.voltage('d')).map((s) => s.value));

    // The diode clamps the switch node one drop above the supply instead of kilovolts.
    expect(peak).toBeGreaterThan(12.3);
    expect(peak).toBeLessThan(13.5);
    expect(coil.current(0)).toBeGreaterThan(0);
    expect(coil.current(0)).toBeLessThan(0.1);
  });
});

describe('MnaSolver: conservation laws', () => {
  function mixedCircuit(): { circuit: Circuit; solver: MnaSolver } {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('VCC', ['vcc', GROUND], { v: 9 }));
    circuit.add(
      new VoltageSource('VIN', ['in', GROUND], {
        waveform: { type: 'sine', offset: 1.2, amplitude: 0.4, frequency: 2000 },
      }),
    );
    circuit.add(new Resistor('RB', ['in', 'b'], { r: 22_000 }));
    circuit.add(new Resistor('RC', ['vcc', 'c'], { r: 1500 }));
    circuit.add(new Resistor('RE', ['e', GROUND], { r: 220 }));
    circuit.add(new Capacitor('CE', ['e', GROUND], { c: 4.7e-6 }));
    circuit.add(new Bjt('Q1', ['c', 'b', 'e'], { type: 'npn', bf: 180 }));
    circuit.add(new Capacitor('CO', ['c', 'out'], { c: 1e-6 }));
    circuit.add(new Inductor('LO', ['out', 'load'], { l: 1e-3 }));
    circuit.add(new Resistor('RL', ['load', GROUND], { r: 10_000 }));
    circuit.add(new Diode('DCL', ['load', 'vcc'], { is: 1e-9 }));
    circuit.add(new CurrentSource('IB', ['vcc', 'b'], { i: 5e-6 }));
    return { circuit, solver: new MnaSolver(circuit) };
  }

  function currentIntoNode(elements: Iterable<CircuitElement>, node: string): number {
    let sum = 0;
    for (const element of elements) {
      element.terminals.forEach((name, k) => {
        if (name === node) sum -= element.current(k);
      });
    }
    return sum;
  }

  it("Kirchhoff's current law holds at every node, at DC and during a transient", () => {
    const { circuit, solver } = mixedCircuit();
    const check = (): void => {
      for (const node of solver.nodeNames()) {
        expect(Math.abs(currentIntoNode(circuit, node)), `node ${node}`).toBeLessThan(1e-9);
      }
    };

    expect(solver.solveDc()).toBe(true);
    check();
    solver.reset();
    for (const time of [0.1e-3, 0.37e-3, 1e-3, 2.2e-3]) {
      expect(solver.advanceTo(time)).toBe(true);
      check();
    }
  });

  it('power is conserved: what the sources deliver, the rest absorbs', () => {
    const { circuit, solver } = mixedCircuit();
    solver.advanceTo(1.3e-3);

    let total = 0;
    let delivered = 0;
    for (const element of circuit) {
      total += element.power();
      if (element.power() < 0) delivered -= element.power();
    }

    expect(delivered).toBeGreaterThan(1e-3);
    expect(Math.abs(total)).toBeLessThan(1e-9 * Math.max(1, delivered));
  });
});

describe('MnaSolver: when Newton needs help', () => {
  it('falls back to source stepping when the direct solve does not converge', () => {
    function ledString(maxDcIterations: number): MnaSolver {
      const circuit = new Circuit();
      circuit.add(new VoltageSource('V1', ['in', GROUND], { v: 24 }));
      circuit.add(new Resistor('R1', ['in', 'a'], { r: 330 }));
      circuit.add(new Diode('D1', ['a', 'b'], { is: 1e-18, n: 1.9, rs: 5 }));
      circuit.add(new Diode('D2', ['b', 'c'], { is: 1e-18, n: 1.9, rs: 5 }));
      circuit.add(new Diode('D3', ['c', GROUND], { is: 1e-18, n: 1.9, rs: 5 }));
      return new MnaSolver(circuit, { maxDcIterations });
    }
    const reference = ledString(200);
    expect(reference.solveDc()).toBe(true);
    const direct = reference.stats.iterations;

    // Too few iterations to get there in one go: only source stepping can succeed.
    const stepped = ledString(Math.floor(direct / 2));
    expect(stepped.solveDc()).toBe(true);

    expect(stepped.stats.iterations).toBeGreaterThan(direct);
    expectWithin(stepped.voltage('a'), reference.voltage('a'), 1e-6);
    expectWithin(stepped.voltage('c'), reference.voltage('c'), 1e-6);
  });

  it('damps trapezoidal ringing by falling back to backward Euler', () => {
    // A stiff circuit (tau = 1 µs, steps of 1 ms) hit by a jump the solver was not told
    // about. The capacitor voltage lands close to 5 V, but trapezoidal integration leaves
    // its current flipping between +10 mA and -10 mA on every step, when the true current
    // is zero. With the error control switched off, only the ringing detector can stop it.
    function leftoverCurrent(ringingFallback: boolean): number {
      const circuit = new Circuit();
      circuit.add(
        new BehavioralSource('B1', ['in', GROUND], {
          mode: 'voltage',
          fn: (_, time) => (time > 5.5e-3 ? 5 : 0),
        }),
      );
      circuit.add(new Resistor('R1', ['in', 'out'], { r: 1 }));
      const capacitor = circuit.add(new Capacitor('C1', ['out', GROUND], { c: 1e-6 }));
      const solver = new MnaSolver(circuit, { lteRelTol: 1e12, ringingFallback });
      solver.advanceTo(20e-3);
      expect(Math.abs(solver.voltage('out') - 5)).toBeLessThan(0.02);
      return Math.abs(capacitor.current(0));
    }

    expect(leftoverCurrent(false)).toBeGreaterThan(5e-3);
    expect(leftoverCurrent(true)).toBeLessThan(0.1e-3);
  });

  it('shortens the step when Newton runs out of iterations on a long one, and carries on', () => {
    function rectifier(maxIterations: number): MnaSolver {
      const circuit = new Circuit();
      circuit.add(
        new VoltageSource('V1', ['in', GROUND], {
          waveform: { type: 'sine', amplitude: 10, frequency: 500 },
        }),
      );
      circuit.add(new Resistor('R1', ['in', 'a'], { r: 100 }));
      circuit.add(new Diode('D1', ['a', 'out'], { is: 1e-9, n: 1.8 }));
      circuit.add(new Capacitor('C1', ['out', GROUND], { c: 1e-6 }));
      circuit.add(new Resistor('RL', ['out', GROUND], { r: 10_000 }));
      const solver = new MnaSolver(circuit, { maxIterations });
      expect(solver.advanceTo(5e-3)).toBe(true);
      return solver;
    }

    const generous = rectifier(50);
    // Too few iterations for a full-size step while the diode turns on or off: those
    // steps have to be retried shorter, where less changes and Newton gets there in time.
    const starved = rectifier(4);

    expect(starved.issues).toEqual([]);
    expect(starved.stats.rejectedSteps).toBeGreaterThan(generous.stats.rejectedSteps);
    expectWithin(starved.voltage('out'), generous.voltage('out'), 1e-3);
  });
});
