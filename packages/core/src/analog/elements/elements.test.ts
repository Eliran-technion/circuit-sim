import { describe, expect, it } from 'vitest';
import { bisect, expectWithin, record } from '../../../tests/support/helpers.ts';
import { GROUND, THERMAL_VOLTAGE } from '../../constants.ts';
import { Circuit } from '../circuit.ts';
import { MnaSolver } from '../mna-solver.ts';
import { BehavioralSource, ThresholdSensor } from './behavioral.ts';
import { Cccs, Ccvs, Vccs, Vcvs } from './controlled.ts';
import { OpAmp } from './opamp.ts';
import { Capacitor, DigitalDriver, Inductor, Resistor, Switch } from './passive.ts';
import { Bjt, Diode, Mosfet } from './semiconductors.ts';
import { CurrentSource, RegulatedSource, VoltageSource } from './sources.ts';

const VT = THERMAL_VOLTAGE;

/** Solves the DC operating point and fails the test with the solver's own words if it cannot. */
function solveDc(circuit: Circuit): MnaSolver {
  const solver = new MnaSolver(circuit);
  const solved = solver.solveDc();
  expect(solved, solver.issues.map((issue) => issue.explanation).join(' | ')).toBe(true);
  return solver;
}

describe('every element', () => {
  it('rejects an empty id, a wrong terminal count and an empty node name', () => {
    expect(() => new Resistor('', ['a', 'b'], { r: 1 })).toThrow('non-empty id');
    expect(() => new Resistor('R1', ['a'], { r: 1 })).toThrow('R1: expected 2 terminals, got 1.');
    expect(() => new Resistor('R1', ['a', ''], { r: 1 })).toThrow('empty node name');
  });

  it('reports zero on every probe before anything was solved', () => {
    const resistor = new Resistor('R1', ['a', 'b'], { r: 1 });
    expect(resistor.voltage(0)).toBe(0);
    expect(resistor.current(1)).toBe(0);
    expect(resistor.power()).toBe(0);
    expect(() => resistor.voltage(2)).toThrow('R1 has no terminal 2.');
    expect(() => resistor.current(2)).toThrow(RangeError);
  });

  it('can be reconfigured before it belongs to a solver', () => {
    const resistor = new Resistor('R1', ['a', 'b'], { r: 1 });
    expect(() => {
      resistor.setResistance(2);
    }).not.toThrow();
    expect(resistor.resistance).toBe(2);
  });
});

describe('Resistor', () => {
  it.each([0, -1, Number.NaN, Infinity])('rejects a resistance of %s', (r) => {
    expect(() => new Resistor('R1', ['a', 'b'], { r })).toThrow(
      /R1: resistance must be a positive/,
    );
  });

  it('reports current into terminal 1, out of terminal 2, and the power it dissipates', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['a', GROUND], { v: 6 }));
    const resistor = circuit.add(new Resistor('R1', ['a', GROUND], { r: 3 }));
    solveDc(circuit);

    expectWithin(resistor.current(0), 2, 1e-9);
    expectWithin(resistor.current(1), -2, 1e-9);
    expectWithin(resistor.power(), 12, 1e-9);
    expect(resistor.voltage(0)).toBeCloseTo(6, 9);
  });

  it('follows a resistance changed while the simulation runs', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['in', GROUND], { v: 10 }));
    const pot = circuit.add(new Resistor('R1', ['in', 'out'], { r: 1000 }));
    circuit.add(new Resistor('R2', ['out', GROUND], { r: 1000 }));
    const solver = new MnaSolver(circuit);

    solver.advanceTo(1e-3);
    expect(solver.voltage('out')).toBeCloseTo(5, 6);

    pot.setResistance(3000);
    solver.advanceTo(2e-3);
    expect(solver.voltage('out')).toBeCloseTo(2.5, 6);
  });
});

describe('Capacitor', () => {
  it.each([0, -1e-6, Number.NaN])('rejects a capacitance of %s', (c) => {
    expect(() => new Capacitor('C1', ['a', 'b'], { c })).toThrow(/C1: capacitance/);
  });

  it('is an open circuit at DC', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['in', GROUND], { v: 9 }));
    circuit.add(new Resistor('R1', ['in', 'out'], { r: 1000 }));
    const capacitor = circuit.add(new Capacitor('C1', ['out', GROUND], { c: 1e-6 }));
    const solver = solveDc(circuit);

    expect(solver.voltage('out')).toBeCloseTo(9, 6);
    expect(capacitor.current(0)).toBe(0);
  });

  it('starts a transient from its initial voltage and discharges through a resistor', () => {
    const circuit = new Circuit();
    const capacitor = circuit.add(new Capacitor('C1', ['a', GROUND], { c: 1e-6, ic: 5 }));
    circuit.add(new Resistor('R1', ['a', GROUND], { r: 1000 }));
    const solver = new MnaSolver(circuit);

    solver.advanceTo(1e-3);

    expectWithin(solver.voltage('a'), 5 * Math.exp(-1), 0.01);
    // Discharging: current flows out of the capacitor's positive terminal.
    expect(capacitor.current(0)).toBeLessThan(0);
  });

  it('conserves charge between two capacitors joined by a resistor', () => {
    const circuit = new Circuit();
    circuit.add(new Capacitor('C1', ['a', GROUND], { c: 1e-6, ic: 6 }));
    circuit.add(new Capacitor('C2', ['b', GROUND], { c: 2e-6 }));
    circuit.add(new Resistor('R1', ['a', 'b'], { r: 100 }));
    const solver = new MnaSolver(circuit);

    solver.advanceTo(5e-3);

    // 6 µC shared between 3 µF.
    expectWithin(solver.voltage('a'), 2, 1e-3);
    expectWithin(solver.voltage('b'), 2, 1e-3);
  });
});

describe('Inductor', () => {
  it.each([0, -1, Infinity])('rejects an inductance of %s', (l) => {
    expect(() => new Inductor('L1', ['a', 'b'], { l })).toThrow(/L1: inductance/);
  });

  it('is a short circuit at DC', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['in', GROUND], { v: 5 }));
    circuit.add(new Resistor('R1', ['in', 'mid'], { r: 100 }));
    const inductor = circuit.add(new Inductor('L1', ['mid', GROUND], { l: 1e-3 }));
    const solver = solveDc(circuit);

    expect(solver.voltage('mid')).toBeCloseTo(0, 9);
    expectWithin(inductor.current(0), 0.05, 1e-9);
  });

  it('starts a transient from its initial current, which decays through a resistor', () => {
    const circuit = new Circuit();
    const inductor = circuit.add(new Inductor('L1', ['a', GROUND], { l: 0.1, ic: 0.2 }));
    circuit.add(new Resistor('R1', ['a', GROUND], { r: 100 }));
    const solver = new MnaSolver(circuit);

    solver.advanceTo(1e-3);

    expectWithin(inductor.current(0), 0.2 * Math.exp(-1), 0.01);
  });
});

describe('Switch', () => {
  it('rejects resistances that make no sense', () => {
    expect(() => new Switch('S1', ['a', 'b'], { ron: 0 })).toThrow(/on resistance/);
    expect(() => new Switch('S1', ['a', 'b'], { ron: 10, roff: 5 })).toThrow(
      'S1: the off resistance must be larger than the on resistance.',
    );
  });

  it('is open by default and closes on request', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['in', GROUND], { v: 5 }));
    const button = circuit.add(new Switch('S1', ['in', 'out']));
    circuit.add(new Resistor('R1', ['out', GROUND], { r: 1000 }));
    const solver = new MnaSolver(circuit);

    expect(button.closed).toBe(false);
    solver.advanceTo(1e-3);
    expect(solver.voltage('out')).toBeLessThan(1e-4);

    button.setClosed(true);
    solver.advanceTo(2e-3);
    expectWithin(solver.voltage('out'), 5, 1e-4);

    button.setClosed(false);
    solver.advanceTo(3e-3);
    expect(solver.voltage('out')).toBeLessThan(1e-4);
  });
});

describe('DigitalDriver', () => {
  function drive(level: 'high' | 'low' | 'hiz') {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['vcc', GROUND], { v: 5 }));
    const driver = circuit.add(
      new DigitalDriver('U1', ['out', 'vcc', GROUND], { rHigh: 50, rLow: 20, level }),
    );
    // A pull-up and a pull-down of 1 kΩ each.
    circuit.add(new Resistor('RU', ['vcc', 'out'], { r: 1000 }));
    circuit.add(new Resistor('RD', ['out', GROUND], { r: 1000 }));
    return { solver: solveDc(circuit), driver };
  }

  it('drives high through its high-side resistance, taking the current from vcc', () => {
    const { solver, driver } = drive('high');
    // out: 5 V through (50 || 1000) against 1000 to ground.
    const up = (50 * 1000) / 1050;
    expectWithin(solver.voltage('out'), (5 * 1000) / (1000 + up), 1e-6);
    expect(driver.current(1)).toBeGreaterThan(0);
    expectWithin(driver.current(0), -driver.current(1), 1e-9);
    expect(driver.current(2)).toBe(0);
  });

  it('drives low through its low-side resistance, returning the current to ground', () => {
    const { solver, driver } = drive('low');
    const down = (20 * 1000) / 1020;
    expectWithin(solver.voltage('out'), (5 * down) / (1000 + down), 1e-6);
    expect(driver.current(0)).toBeGreaterThan(0);
    expectWithin(driver.current(2), -driver.current(0), 1e-9);
    expect(driver.current(1)).toBe(0);
  });

  it('lets the pull resistors decide in high impedance', () => {
    const { solver, driver } = drive('hiz');
    expectWithin(solver.voltage('out'), 2.5, 1e-6);
    expect(driver.current(0)).toBe(0);
  });

  it('switches level during a transient', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['vcc', GROUND], { v: 3.3 }));
    const driver = circuit.add(new DigitalDriver('U1', ['out', 'vcc', GROUND], { level: 'low' }));
    circuit.add(new Resistor('RL', ['out', GROUND], { r: 10_000 }));
    const solver = new MnaSolver(circuit);

    solver.advanceTo(1e-3);
    expect(solver.voltage('out')).toBeCloseTo(0, 6);
    driver.setLevel('high');
    expect(driver.level).toBe('high');
    solver.advanceTo(2e-3);
    expectWithin(solver.voltage('out'), (3.3 * 10_000) / 10_025, 1e-6);
  });
});

describe('VoltageSource', () => {
  it('rejects a DC value together with a waveform', () => {
    expect(
      () => new VoltageSource('V1', ['a', 'b'], { v: 5, waveform: { type: 'dc', value: 5 } }),
    ).toThrow('V1: give either a DC voltage or a waveform, not both.');
  });

  it('rejects an invalid waveform at construction and when changed', () => {
    expect(
      () =>
        new VoltageSource('V1', ['a', 'b'], {
          waveform: { type: 'sine', amplitude: 1, frequency: 0 },
        }),
    ).toThrow(/V1: the frequency must be positive/);
    const source = new VoltageSource('V1', ['a', 'b'], { v: 1 });
    expect(() => {
      source.setVoltage(Number.NaN);
    }).toThrow(RangeError);
  });

  it('defaults to 0 V', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['a', GROUND], {}));
    circuit.add(new Resistor('R1', ['a', GROUND], { r: 1 }));
    expect(solveDc(circuit).voltage('a')).toBe(0);
  });

  it('reports negative current and power when it supplies a load', () => {
    const circuit = new Circuit();
    const source = circuit.add(new VoltageSource('V1', ['a', GROUND], { v: 5 }));
    circuit.add(new Resistor('R1', ['a', GROUND], { r: 100 }));
    solveDc(circuit);

    expectWithin(source.current(0), -0.05, 1e-9);
    expectWithin(source.power(), -0.25, 1e-9);
  });

  it('traces a sine with at least forty steps per period, hitting the peak', () => {
    const circuit = new Circuit();
    circuit.add(
      new VoltageSource('V1', ['a', GROUND], {
        waveform: { type: 'sine', offset: 1, amplitude: 2, frequency: 1000 },
      }),
    );
    circuit.add(new Resistor('R1', ['a', GROUND], { r: 1000 }));
    const solver = new MnaSolver(circuit);

    const samples = record(solver, 1e-3, () => solver.voltage('a'));

    expect(samples.length).toBeGreaterThanOrEqual(40);
    expectWithin(Math.max(...samples.map((s) => s.value)), 3, 0.005);
    expectWithin(Math.min(...samples.map((s) => s.value)), -1, 0.005);
  });

  it('can be retuned like a bench supply', () => {
    const circuit = new Circuit();
    const supply = circuit.add(new VoltageSource('V1', ['a', GROUND], { v: 5 }));
    circuit.add(new Resistor('R1', ['a', GROUND], { r: 100 }));
    const solver = new MnaSolver(circuit);

    solver.advanceTo(1e-3);
    expect(solver.voltage('a')).toBeCloseTo(5, 9);
    supply.setVoltage(12);
    solver.advanceTo(2e-3);
    expect(solver.voltage('a')).toBeCloseTo(12, 9);
    expect(supply.valueAt(0)).toBe(12);
  });
});

describe('RegulatedSource', () => {
  /** A supply set to 12 V and 0.5 A across a load. */
  function loaded(ohms: number, settings: { v?: number; iLimit?: number; on?: boolean } = {}) {
    const circuit = new Circuit();
    const supply = new RegulatedSource('PS', ['out', GROUND], {
      v: settings.v ?? 12,
      iLimit: settings.iLimit ?? 0.5,
      ...(settings.on === undefined ? {} : { on: settings.on }),
    });
    const load = new Resistor('RL', ['out', GROUND], { r: ohms });
    circuit.add(supply);
    circuit.add(load);
    return { circuit, supply, load, solver: solveDc(circuit) };
  }

  it('rejects settings that make no sense', () => {
    expect(() => new RegulatedSource('PS', ['a', 'b'], { v: -1, iLimit: 1 })).toThrow(
      'PS: voltage must be zero or positive',
    );
    expect(() => new RegulatedSource('PS', ['a', 'b'], { v: 5, iLimit: Number.NaN })).toThrow(
      'PS: current limit must be zero or positive',
    );
    expect(() => new RegulatedSource('PS', ['a', 'b'], { v: 5, iLimit: 1, rOut: 0 })).toThrow(
      'PS: output resistance must be a positive finite number',
    );
  });

  it('holds its voltage while the load asks for less than the limit', () => {
    // 12 V into 100 Ω is 120 mA, well under 0.5 A.
    const { supply, solver } = loaded(100);

    expect(supply.mode).toBe('cv');
    expectWithin(solver.voltage('out'), 12, 0.002);
    expectWithin(supply.current(0), -0.12, 1e-4);
    // It delivers power: negative dissipation.
    expectWithin(supply.power(), -1.44, 1e-3);
  });

  it('holds its current, and lets the voltage fall, when the load asks for more', () => {
    // 12 V into 10 Ω would be 1.2 A: the limit of 0.5 A leaves 5 V.
    const { supply, solver } = loaded(10);

    expect(supply.mode).toBe('cc');
    expect(supply.current(0)).toBe(-0.5);
    expectWithin(solver.voltage('out'), 5, 1e-9);
  });

  it('changes over exactly where the load draws the limit', () => {
    const justUnder = loaded(24.1);
    const justOver = loaded(23.9);

    expect(justUnder.supply.mode).toBe('cv');
    expect(justOver.supply.mode).toBe('cc');
    expectWithin(justUnder.solver.voltage('out'), 12, 0.006);
    expectWithin(justOver.solver.voltage('out'), 11.95, 1e-9);
  });

  it('delivers the limit into a short circuit, and no more', () => {
    const { supply, solver } = loaded(0.001);

    expect(supply.mode).toBe('cc');
    expect(supply.current(0)).toBe(-0.5);
    expectWithin(solver.voltage('out'), 0.0005, 1e-9);
  });

  it('is an open circuit when switched off, or set to nothing', () => {
    for (const settings of [{ on: false }, { v: 0 }, { iLimit: 0 }]) {
      const { supply, solver } = loaded(100, settings);

      expect(supply.mode).toBe('off');
      expect(supply.current(0)).toBe(0);
      expect(solver.voltage('out')).toBeCloseTo(0, 9);
    }
  });

  it('passes nothing when a higher voltage is forced on its output', () => {
    const circuit = new Circuit();
    const supply = new RegulatedSource('PS', ['out', GROUND], { v: 5, iLimit: 1 });
    circuit.add(supply);
    circuit.add(new VoltageSource('V1', ['hi', GROUND], { v: 9 }));
    circuit.add(new Resistor('R1', ['hi', 'out'], { r: 100 }));
    circuit.add(new Resistor('R2', ['out', GROUND], { r: 10_000 }));
    const solver = solveDc(circuit);

    expect(supply.mode).toBe('off');
    expect(supply.current(0)).toBe(0);
    expectWithin(solver.voltage('out'), (9 * 10_000) / 10_100, 1e-6);
  });

  it('limits the current through an LED without a resistor', () => {
    // The textbook use of a current limit: 20 mA through a diode, whatever its voltage.
    const circuit = new Circuit();
    const supply = new RegulatedSource('PS', ['a', GROUND], { v: 5, iLimit: 0.02 });
    const diode = new Diode('D1', ['a', GROUND], { is: 1e-18, n: 1.9, rs: 5 });
    circuit.add(supply);
    circuit.add(diode);
    const solver = solveDc(circuit);

    expect(supply.mode).toBe('cc');
    expectWithin(diode.current(0), 0.02, 1e-9);
    expect(solver.voltage('a')).toBeGreaterThan(1.7);
    expect(solver.voltage('a')).toBeLessThan(2.2);
  });

  it('follows its knobs and its output switch during a run', () => {
    const { supply, solver } = loaded(100);
    solver.advanceTo(0.001);
    expectWithin(solver.voltage('out'), 12, 0.002);

    supply.set({ v: 5 });
    solver.advanceTo(0.002);
    expectWithin(solver.voltage('out'), 5, 0.001);
    expect(supply.voltageSetting).toBe(5);

    supply.set({ iLimit: 0.01 });
    solver.advanceTo(0.003);
    expect(supply.mode).toBe('cc');
    expectWithin(solver.voltage('out'), 1, 1e-9);
    expect(supply.currentLimit).toBe(0.01);

    supply.set({ on: false });
    solver.advanceTo(0.004);
    expect(supply.isOn).toBe(false);
    expect(solver.voltage('out')).toBeCloseTo(0, 9);
  });

  it('charges a capacitor at its current limit, then holds its voltage', () => {
    // 1000 µF from a supply limited to 100 mA: 100 V/s until 5 V is reached at 50 ms.
    const circuit = new Circuit();
    const supply = new RegulatedSource('PS', ['out', GROUND], { v: 5, iLimit: 0.1 });
    circuit.add(supply);
    circuit.add(new Capacitor('C1', ['out', GROUND], { c: 1e-3 }));
    circuit.add(new Resistor('RL', ['out', GROUND], { r: 1e6 }));
    const solver = new MnaSolver(circuit);

    solver.advanceTo(0.025);
    expect(supply.mode).toBe('cc');
    expectWithin(solver.voltage('out'), 2.5, 0.01);

    solver.advanceTo(0.1);
    expect(supply.mode).toBe('cv');
    expectWithin(solver.voltage('out'), 5, 0.001);
  });
});

describe('CurrentSource', () => {
  it('pushes its current out of the - terminal', () => {
    const circuit = new Circuit();
    const source = circuit.add(new CurrentSource('I1', [GROUND, 'a'], { i: 2e-3 }));
    circuit.add(new Resistor('R1', ['a', GROUND], { r: 1000 }));
    const solver = solveDc(circuit);

    expectWithin(solver.voltage('a'), 2, 1e-8);
    expect(source.current(0)).toBe(2e-3);
    expect(source.current(1)).toBe(-2e-3);
    // It delivers power: the current leaves it at the higher potential.
    expectWithin(source.power(), -4e-3, 1e-8);
  });

  it('charges a capacitor linearly', () => {
    const circuit = new Circuit();
    circuit.add(new CurrentSource('I1', [GROUND, 'a'], { i: 1e-3 }));
    circuit.add(new Capacitor('C1', ['a', GROUND], { c: 1e-6 }));
    const solver = new MnaSolver(circuit);

    solver.advanceTo(2e-3);

    // V = I t / C
    expectWithin(solver.voltage('a'), 2, 1e-4);
  });

  it('follows a waveform and can be changed at run time', () => {
    const circuit = new Circuit();
    const source = circuit.add(
      new CurrentSource('I1', [GROUND, 'a'], {
        waveform: { type: 'square', offset: 1e-3, amplitude: 1e-3, frequency: 1000 },
      }),
    );
    circuit.add(new Resistor('R1', ['a', GROUND], { r: 1000 }));
    const solver = new MnaSolver(circuit);

    solver.advanceTo(0.25e-3);
    expectWithin(solver.voltage('a'), 2, 1e-6);
    solver.advanceTo(0.75e-3);
    expect(Math.abs(solver.voltage('a'))).toBeLessThan(1e-6);

    source.setCurrent(5e-3);
    solver.advanceTo(1e-3);
    expectWithin(solver.voltage('a'), 5, 1e-6);
  });
});

describe('controlled sources', () => {
  it('Vcvs: output voltage is gain times the control voltage, with no control current', () => {
    const circuit = new Circuit();
    const control = circuit.add(new VoltageSource('V1', ['c', GROUND], { v: 1.5 }));
    const amplifier = circuit.add(new Vcvs('E1', ['out', GROUND, 'c', GROUND], { gain: 3 }));
    circuit.add(new Resistor('RL', ['out', GROUND], { r: 100 }));
    const solver = solveDc(circuit);

    expectWithin(solver.voltage('out'), 4.5, 1e-9);
    expect(Math.abs(control.current(0))).toBeLessThan(1e-9);
    expectWithin(amplifier.current(0), -0.045, 1e-9);
  });

  it('Vccs: output current is gm times the control voltage', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['c', GROUND], { v: 2 }));
    circuit.add(new Vccs('G1', [GROUND, 'out', 'c', GROUND], { gm: 1e-3 }));
    circuit.add(new Resistor('RL', ['out', GROUND], { r: 1000 }));
    const solver = solveDc(circuit);

    // 2 mA flows from ground, through the source, into "out".
    expectWithin(solver.voltage('out'), 2, 1e-8);
  });

  it('Cccs: mirrors the current through its sense terminals', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['in', GROUND], { v: 5 }));
    circuit.add(new Resistor('R1', ['in', 's'], { r: 1000 }));
    const mirror = circuit.add(new Cccs('F1', [GROUND, 'out', 's', GROUND], { gain: 2 }));
    circuit.add(new Resistor('RL', ['out', GROUND], { r: 100 }));
    const solver = solveDc(circuit);

    // The sense branch is a short: 5 mA flows through it, 10 mA is forced into the load.
    expect(solver.voltage('s')).toBeCloseTo(0, 9);
    expectWithin(mirror.current(2), 5e-3, 1e-9);
    expectWithin(solver.voltage('out'), 1, 1e-8);
  });

  it('Ccvs: output voltage is r times the sensed current', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['in', GROUND], { v: 5 }));
    circuit.add(new Resistor('R1', ['in', 's'], { r: 1000 }));
    circuit.add(new Ccvs('H1', ['out', GROUND, 's', GROUND], { r: 400 }));
    circuit.add(new Resistor('RL', ['out', GROUND], { r: 100 }));
    const solver = solveDc(circuit);

    expectWithin(solver.voltage('out'), 2, 1e-9);
  });

  it('takes a new gain at run time', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['c', GROUND], { v: 1 }));
    const amplifier = circuit.add(new Vcvs('E1', ['out', GROUND, 'c', GROUND], { gain: 2 }));
    circuit.add(new Resistor('RL', ['out', GROUND], { r: 100 }));
    const solver = new MnaSolver(circuit);

    solver.advanceTo(1e-3);
    expectWithin(solver.voltage('out'), 2, 1e-9);
    amplifier.setGain(-7);
    solver.advanceTo(2e-3);
    expectWithin(solver.voltage('out'), -7, 1e-9);
  });
});

describe('Diode', () => {
  it('rejects parameters that are not physical', () => {
    expect(() => new Diode('D1', ['a', 'k'], { is: 0 })).toThrow(/D1: saturation current/);
    expect(() => new Diode('D1', ['a', 'k'], { n: -1 })).toThrow(/emission coefficient/);
    expect(() => new Diode('D1', ['a', 'k'], { rs: -1 })).toThrow(/series resistance/);
    expect(() => new Diode('D1', ['a', 'k'], { bv: 0 })).toThrow(/breakdown voltage/);
  });

  it('conducts forward with the default model, obeying the Shockley equation', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['in', GROUND], { v: 5 }));
    circuit.add(new Resistor('R1', ['in', 'a'], { r: 1000 }));
    const diode = circuit.add(new Diode('D1', ['a', GROUND]));
    const solver = solveDc(circuit);

    const expected = bisect((i) => i * 1000 + VT * Math.log(i / 1e-14 + 1) - 5, 0, 5e-3);
    expectWithin(diode.current(0), expected, 1e-6);
    expectWithin(solver.voltage('a'), VT * Math.log(expected / 1e-14 + 1), 1e-6);
  });

  it('drops part of its voltage across the series resistance', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['in', GROUND], { v: 5 }));
    circuit.add(new Resistor('R1', ['in', 'a'], { r: 100 }));
    const diode = circuit.add(new Diode('D1', ['a', GROUND], { rs: 10 }));
    const solver = solveDc(circuit);

    expectWithin(solver.voltage('a') - diode.junctionVoltage(), diode.current(0) * 10, 1e-6);
  });

  it('blocks in reverse until the breakdown voltage, then conducts', () => {
    function reverseCurrent(volts: number): number {
      const circuit = new Circuit();
      circuit.add(new VoltageSource('V1', ['k', GROUND], { v: volts }));
      const diode = circuit.add(new Diode('D1', [GROUND, 'k'], { bv: 6.2, ibv: 1e-3 }));
      solveDc(circuit);
      return -diode.current(0);
    }

    expect(reverseCurrent(3)).toBeLessThan(1e-9);
    // Exactly ibv (plus leakage) at the breakdown voltage.
    expectWithin(reverseCurrent(6.2), 1e-3, 1e-6);
    expect(reverseCurrent(6.3)).toBeGreaterThan(40e-3);
  });

  it('solves a hard-driven breakdown without help: 100 V across a zener and 1 kΩ', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['in', GROUND], { v: 100 }));
    circuit.add(new Resistor('R1', ['in', 'k'], { r: 1000 }));
    circuit.add(new Diode('DZ', [GROUND, 'k'], { bv: 12, ibv: 5e-3 }));
    const solver = solveDc(circuit);

    const expected = bisect(
      (v) => (100 - v) / 1000 - 5e-3 * Math.exp((v - 12) / VT) - 1e-14,
      0,
      100,
    );
    expectWithin(solver.voltage('k'), expected, 1e-6);
  });

  it('rectifies a sine wave', () => {
    const circuit = new Circuit();
    circuit.add(
      new VoltageSource('V1', ['in', GROUND], {
        waveform: { type: 'sine', amplitude: 10, frequency: 50 },
      }),
    );
    circuit.add(new Diode('D1', ['in', 'out'], { is: 1e-9, n: 1.8 }));
    circuit.add(new Resistor('RL', ['out', GROUND], { r: 1000 }));
    const solver = new MnaSolver(circuit);

    const samples = record(solver, 20e-3, () => solver.voltage('out')).map((s) => s.value);

    expect(Math.max(...samples)).toBeGreaterThan(9);
    expect(Math.max(...samples)).toBeLessThan(10);
    // The negative half-cycle is blocked: only leakage reaches the load.
    expect(Math.min(...samples)).toBeGreaterThan(-1e-3);
  });
});

describe('Bjt', () => {
  it('rejects parameters that are not physical', () => {
    expect(() => new Bjt('Q1', ['c', 'b', 'e'], { type: 'npn', bf: 0 })).toThrow(/forward gain/);
    expect(() => new Bjt('Q1', ['c', 'b', 'e'], { type: 'npn', is: -1 })).toThrow(
      /saturation current/,
    );
  });

  it('a PNP is the mirror image of an NPN', () => {
    function collectorCurrent(type: 'npn' | 'pnp'): { ic: number; ib: number; vc: number } {
      const sign = type === 'npn' ? 1 : -1;
      const circuit = new Circuit();
      circuit.add(new VoltageSource('VCC', ['vcc', GROUND], { v: sign * 5 }));
      circuit.add(new VoltageSource('VIN', ['in', GROUND], { v: sign * 5 }));
      circuit.add(new Resistor('RC', ['vcc', 'c'], { r: 1000 }));
      circuit.add(new Resistor('RB', ['in', 'b'], { r: 470_000 }));
      const transistor = circuit.add(new Bjt('Q1', ['c', 'b', GROUND], { type, bf: 150 }));
      const solver = solveDc(circuit);
      return { ic: transistor.current(0), ib: transistor.current(1), vc: solver.voltage('c') };
    }

    const npn = collectorCurrent('npn');
    const pnp = collectorCurrent('pnp');

    expect(npn.ic).toBeGreaterThan(0);
    expectWithin(pnp.ic, -npn.ic, 1e-9);
    expectWithin(pnp.ib, -npn.ib, 1e-9);
    expectWithin(pnp.vc, -npn.vc, 1e-9);
    expectWithin(npn.ic / npn.ib, 150, 0.01);
  });

  it('is cut off with no base drive: only leakage flows', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('VCC', ['vcc', GROUND], { v: 5 }));
    circuit.add(new Resistor('RC', ['vcc', 'c'], { r: 1000 }));
    circuit.add(new Resistor('RB', ['b', GROUND], { r: 10_000 }));
    const transistor = circuit.add(new Bjt('Q1', ['c', 'b', GROUND], { type: 'npn' }));
    const solver = solveDc(circuit);

    expect(Math.abs(transistor.current(0))).toBeLessThan(1e-9);
    expectWithin(solver.voltage('c'), 5, 1e-6);
  });

  it('works as an emitter follower: output one diode drop below the input', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('VCC', ['vcc', GROUND], { v: 9 }));
    circuit.add(new VoltageSource('VIN', ['b', GROUND], { v: 3 }));
    const transistor = circuit.add(new Bjt('Q1', ['vcc', 'b', 'e'], { type: 'npn' }));
    circuit.add(new Resistor('RE', ['e', GROUND], { r: 1000 }));
    const solver = solveDc(circuit);

    const drop = 3 - solver.voltage('e');
    expect(drop).toBeGreaterThan(0.55);
    expect(drop).toBeLessThan(0.75);
    expect(transistor.current(0) + transistor.current(1) + transistor.current(2)).toBeCloseTo(
      0,
      12,
    );
  });
});

describe('Mosfet', () => {
  const model = { vto: 2, kp: 0.5 };

  it('rejects parameters that are not physical', () => {
    expect(() => new Mosfet('M1', ['d', 'g', 's'], { type: 'nmos', kp: 0 })).toThrow(
      /transconductance parameter/,
    );
    expect(() => new Mosfet('M1', ['d', 'g', 's'], { type: 'nmos', lambda: -1 })).toThrow(
      /channel-length modulation/,
    );
  });

  it('a PMOS high-side switch mirrors an NMOS low-side switch', () => {
    const nmos = new Circuit();
    nmos.add(new VoltageSource('VDD', ['vdd', GROUND], { v: 12 }));
    nmos.add(new VoltageSource('VG', ['g', GROUND], { v: 5 }));
    nmos.add(new Resistor('RL', ['vdd', 'd'], { r: 100 }));
    const n = nmos.add(new Mosfet('M1', ['d', 'g', GROUND], { type: 'nmos', ...model }));
    const nSolver = solveDc(nmos);

    const pmos = new Circuit();
    pmos.add(new VoltageSource('VDD', ['vdd', GROUND], { v: 12 }));
    // Gate 5 V below the source.
    pmos.add(new VoltageSource('VG', ['g', GROUND], { v: 7 }));
    pmos.add(new Resistor('RL', ['d', GROUND], { r: 100 }));
    const p = pmos.add(new Mosfet('M1', ['d', 'g', 'vdd'], { type: 'pmos', ...model }));
    const pSolver = solveDc(pmos);

    expectWithin(p.current(0), -n.current(0), 1e-9);
    expectWithin(12 - pSolver.voltage('d'), nSolver.voltage('d'), 1e-9);
  });

  it('increases the saturation current with drain voltage when lambda is set', () => {
    function drainCurrent(vds: number): number {
      const circuit = new Circuit();
      circuit.add(new VoltageSource('VD', ['d', GROUND], { v: vds }));
      circuit.add(new VoltageSource('VG', ['g', GROUND], { v: 3 }));
      const transistor = circuit.add(
        new Mosfet('M1', ['d', 'g', GROUND], { type: 'nmos', ...model, lambda: 0.02 }),
      );
      solveDc(circuit);
      return transistor.current(0);
    }

    expectWithin(drainCurrent(5), 0.25 * (1 + 0.02 * 5), 1e-9);
    expectWithin(drainCurrent(10), 0.25 * (1 + 0.02 * 10), 1e-9);
  });

  it('conducts through its body diode when reverse biased with the channel off', () => {
    // Gate tied to the drain keeps the channel off in both directions.
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['s', GROUND], { v: 5 }));
    const transistor = circuit.add(
      new Mosfet('M1', ['d', 'd', 's'], { type: 'nmos', ...model, bodyDiode: { is: 1e-12, n: 1 } }),
    );
    circuit.add(new Resistor('RL', ['d', GROUND], { r: 1000 }));
    const solver = solveDc(circuit);

    const expected = bisect((i) => i * 1000 + VT * Math.log(i / 1e-12 + 1) - 5, 0, 5e-3);
    // Current enters at the source and leaves at the drain.
    expectWithin(transistor.current(2), expected, 1e-6);
    expectWithin(solver.voltage('d'), expected * 1000, 1e-6);
  });

  it('blocks reverse current without a body diode while the channel is off', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['s', GROUND], { v: 5 }));
    const transistor = circuit.add(
      new Mosfet('M1', ['d', 'd', 's'], { type: 'nmos', ...model, bodyDiode: false }),
    );
    circuit.add(new Resistor('RL', ['d', GROUND], { r: 1000 }));
    const solver = solveDc(circuit);

    expect(Math.abs(transistor.current(2))).toBeLessThan(1e-9);
    expect(Math.abs(solver.voltage('d'))).toBeLessThan(1e-6);
  });

  it('conducts in reverse through the channel when the gate is high (third quadrant)', () => {
    // Synchronous-rectifier use: current flows source to drain through the channel,
    // so the drop is far below a diode drop.
    const circuit = new Circuit();
    circuit.add(new VoltageSource('VS', ['s', GROUND], { v: 1 }));
    circuit.add(new VoltageSource('VG', ['g', GROUND], { v: 11 }));
    circuit.add(new Mosfet('M1', ['d', 'g', 's'], { type: 'nmos', ...model }));
    circuit.add(new Resistor('RL', ['d', GROUND], { r: 100 }));
    const solver = solveDc(circuit);

    expect(1 - solver.voltage('d')).toBeGreaterThan(0);
    expect(1 - solver.voltage('d')).toBeLessThan(0.05);
  });

  it('leaves a floating gate at 0 V instead of failing', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('VDD', ['vdd', GROUND], { v: 5 }));
    circuit.add(new Resistor('RL', ['vdd', 'd'], { r: 1000 }));
    circuit.add(new Mosfet('M1', ['d', 'g', GROUND], { type: 'nmos', ...model }));
    const solver = solveDc(circuit);

    expect(solver.voltage('g')).toBe(0);
    expectWithin(solver.voltage('d'), 5, 1e-6);
  });
});

describe('OpAmp', () => {
  it('rejects a terminal count that is neither form', () => {
    expect(() => new OpAmp('U1', ['a', 'b', 'c', 'd'])).toThrow(/3 terminals .* or 5/);
    expect(() => new OpAmp('U1', ['a', 'b', 'c'], { gain: 0 })).toThrow(/U1: gain/);
  });

  it('follows its input as a unity-gain buffer and draws no input current', () => {
    const circuit = new Circuit();
    const input = circuit.add(new VoltageSource('VIN', ['in', GROUND], { v: 2.5 }));
    circuit.add(new OpAmp('U1', ['in', 'out', 'out']));
    circuit.add(new Resistor('RL', ['out', GROUND], { r: 100 }));
    const solver = solveDc(circuit);

    expectWithin(solver.voltage('out'), 2.5, 2e-5);
    expect(Math.abs(input.current(0))).toBeLessThan(1e-9);
  });

  it('shows its output resistance when run open loop', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('VIN', ['in', GROUND], { v: 1 }));
    circuit.add(new OpAmp('U1', ['in', GROUND, 'out'], { gain: 1, rout: 100 }));
    circuit.add(new Resistor('RL', ['out', GROUND], { r: 100 }));
    const solver = solveDc(circuit);

    expectWithin(solver.voltage('out'), 0.5, 1e-9);
  });

  function comparator(vPlus: number, vMinus: number) {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('VCC', ['vcc', GROUND], { v: 5 }));
    circuit.add(new VoltageSource('VP', ['p', GROUND], { v: vPlus }));
    circuit.add(new VoltageSource('VM', ['m', GROUND], { v: vMinus }));
    const amplifier = circuit.add(
      new OpAmp('U1', ['p', 'm', 'out', 'vcc', GROUND], { dropHigh: 1.5, dropLow: 0.02 }),
    );
    circuit.add(new Resistor('RL', ['out', GROUND], { r: 10_000 }));
    return { solver: solveDc(circuit), amplifier };
  }

  it('saturates near the positive rail as a comparator, sourcing from vcc', () => {
    const { solver, amplifier } = comparator(2, 1);

    expectWithin(solver.voltage('out'), 3.5, 1e-6);
    // 0.35 mA leaves the output pin and enters at vcc.
    expectWithin(amplifier.current(2), -3.5 / 10_000, 1e-4);
    expectWithin(amplifier.current(3), 3.5 / 10_000, 1e-4);
    expect(Math.abs(amplifier.current(4))).toBeLessThan(1e-9);
  });

  it('saturates near the negative rail as a comparator', () => {
    const { solver } = comparator(1, 2);

    expectWithin(solver.voltage('out'), 0.02, 1e-4);
  });

  it('conserves current: what leaves the output pin enters at the supply pins', () => {
    const { amplifier } = comparator(2, 1);
    const sum = [0, 1, 2, 3, 4].reduce((total, k) => total + amplifier.current(k), 0);

    expect(Math.abs(sum)).toBeLessThan(1e-12);
  });

  it('recovers from saturation when the input comes back into range', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('VP', ['vcc', GROUND], { v: 12 }));
    circuit.add(new VoltageSource('VN', [GROUND, 'vee'], { v: 12 }));
    const input = circuit.add(new VoltageSource('VIN', ['in', GROUND], { v: 5 }));
    circuit.add(new Resistor('RIN', ['in', 'n'], { r: 1000 }));
    circuit.add(new Resistor('RF', ['n', 'out'], { r: 10_000 }));
    circuit.add(new OpAmp('U1', [GROUND, 'n', 'out', 'vcc', 'vee'], { dropHigh: 1, dropLow: 1 }));
    const solver = new MnaSolver(circuit);

    solver.advanceTo(1e-3);
    expectWithin(solver.voltage('out'), -11, 1e-4);

    input.setVoltage(-0.3);
    solver.advanceTo(2e-3);
    expectWithin(solver.voltage('out'), 3, 1e-3);

    input.setVoltage(-5);
    solver.advanceTo(3e-3);
    expectWithin(solver.voltage('out'), 11, 1e-4);
  });

  it('sits between its rails when it has no supply', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('VIN', ['in', GROUND], { v: 3 }));
    circuit.add(new OpAmp('U1', ['in', 'out', 'out', GROUND, GROUND]));
    circuit.add(new Resistor('RL', ['out', GROUND], { r: 1000 }));
    const solver = solveDc(circuit);

    expect(Math.abs(solver.voltage('out'))).toBeLessThan(1e-6);
  });

  it('does not drag a supply pin that is wired to nothing', () => {
    // A regulator whose input is left open: its amplifier is powered from that input, and
    // its output is held near ground. The open input must stay at 0 V, not follow the output.
    const circuit = new Circuit();
    circuit.add(new VoltageSource('REF', ['ref', GROUND], { v: 5 }));
    circuit.add(new OpAmp('U1', ['ref', 'out', 'drive', 'in', GROUND], { dropHigh: 1.1 }));
    circuit.add(new Resistor('RD', ['drive', 'out'], { r: 100 }));
    circuit.add(new Resistor('RL', ['out', GROUND], { r: 1e6 }));
    const solver = solveDc(circuit);

    expect(Math.abs(solver.voltage('in'))).toBeLessThan(1e-6);
    expect(Math.abs(solver.voltage('out'))).toBeLessThan(1e-6);
  });

  it('stays between its supply pins when the supply is below its saturation drops', () => {
    // 1 V supply, 1.5 V drop: the high and low limits cross. The output must not go below 0 V.
    const circuit = new Circuit();
    circuit.add(new VoltageSource('VCC', ['vcc', GROUND], { v: 1 }));
    circuit.add(new VoltageSource('VIN', ['in', GROUND], { v: 0.5 }));
    circuit.add(new OpAmp('U1', ['in', 'out', 'out', 'vcc', GROUND], { dropHigh: 1.5 }));
    circuit.add(new Resistor('RL', ['out', GROUND], { r: 1000 }));
    const solver = solveDc(circuit);

    expect(solver.voltage('out')).toBeGreaterThanOrEqual(-1e-6);
    expect(solver.voltage('out')).toBeLessThanOrEqual(1 + 1e-6);
  });

  it('with a gain-bandwidth: the same DC answer, reached in time like a real amplifier', () => {
    const build = (gbw?: number) => {
      const circuit = new Circuit();
      circuit.add(new VoltageSource('VCC', ['vcc', GROUND], { v: 9 }));
      circuit.add(new VoltageSource('VIN', ['in', GROUND], { v: 1 }));
      // Non-inverting, gain 2.
      circuit.add(
        new OpAmp('U1', ['in', 'n', 'out', 'vcc', GROUND], {
          dropHigh: 1.5,
          ...(gbw === undefined ? {} : { gbw }),
        }),
      );
      circuit.add(new Resistor('RF', ['out', 'n'], { r: 10_000 }));
      circuit.add(new Resistor('RG', ['n', GROUND], { r: 10_000 }));
      return circuit;
    };
    expectWithin(solveDc(build(1e6)).voltage('out'), solveDc(build()).voltage('out'), 1e-9);

    // Closed-loop bandwidth gbw / 2 = 500 kHz: a time constant of 0.32 µs. Within a few
    // microseconds of power-up the output has settled at 2 V.
    const solver = new MnaSolver(build(1e6));
    expect(solver.advanceTo(20e-6)).toBe(true);
    expectWithin(solver.voltage('out'), 2, 1e-3);
  });

  /** An inverting Schmitt trigger on 5 V around 2.5 V, driven by a 50 Hz sine of 2 V. */
  function schmitt(feedback: number, gbw?: number): Circuit {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('VCC', ['vcc', GROUND], { v: 5 }));
    circuit.add(
      new VoltageSource('VIN', ['in', GROUND], {
        waveform: { type: 'sine', offset: 2.5, amplitude: 2, frequency: 50 },
      }),
    );
    circuit.add(new Resistor('RA', ['vcc', 'ref'], { r: 10_000 }));
    circuit.add(new Resistor('RB', ['ref', GROUND], { r: 10_000 }));
    circuit.add(new Resistor('R1', ['ref', 'p'], { r: 10_000 }));
    circuit.add(new Resistor('R2', ['out', 'p'], { r: feedback }));
    circuit.add(
      new OpAmp('U1', ['p', 'in', 'out', 'vcc', GROUND], {
        dropHigh: 1.5,
        ...(gbw === undefined ? {} : { gbw }),
      }),
    );
    circuit.add(new Resistor('RL', ['out', GROUND], { r: 10_000 }));
    return circuit;
  }

  it('with a gain-bandwidth: positive feedback snaps between the rails with hysteresis', () => {
    for (const feedback of [100_000, 10_000]) {
      const solver = new MnaSolver(schmitt(feedback, 1e6));
      const flips: { time: number; input: number }[] = [];
      let high: boolean | undefined;
      for (let time = 1e-5; time <= 0.04 + 1e-9; time += 1e-5) {
        expect(solver.advanceTo(time), `R2 = ${feedback}`).toBe(true);
        const now = solver.voltage('out') > 1.75;
        if (high !== undefined && now !== high) flips.push({ time, input: solver.voltage('in') });
        high = now;
      }
      // The output goes high when the input falls through the lower threshold and low
      // when it rises through the upper one, each time it gets there.
      expect(flips.length, JSON.stringify(flips)).toBeGreaterThanOrEqual(3);
      const rising = flips.filter((flip) => flip.input > 2.5).map((flip) => flip.input);
      const falling = flips.filter((flip) => flip.input < 2.5).map((flip) => flip.input);
      expect(rising.length).toBeGreaterThan(0);
      expect(falling.length).toBeGreaterThan(0);
      // Thresholds: p = (2.5 * R2 + out * R1) / (R1 + R2) with out at 3.5 V or 0 V, where R1
      // includes the 5 kOhm the 2.5 V reference divider has behind it.
      const r1 = 15_000;
      const upper = (2.5 * feedback + 3.5 * r1) / (r1 + feedback);
      const lower = (2.5 * feedback) / (r1 + feedback);
      // Coming out of saturation with a small overdrive takes the amplifier some tens of
      // microseconds, as on a real one used as a comparator: the input has moved on a little.
      for (const input of rising) expect(Math.abs(input - upper)).toBeLessThan(0.05);
      for (const input of falling) expect(Math.abs(input - lower)).toBeLessThan(0.05);
      expect(solver.voltage('out')).toBeGreaterThan(-1e-3);
    }
  });

  it('with a gain-bandwidth: a relaxation oscillator oscillates at its RC period', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('VCC', ['vcc', 'vee'], { v: 10 }));
    circuit.add(new VoltageSource('VMID', [GROUND, 'vee'], { v: 5 }));
    // Symmetric rails at +-5 V, hysteresis a third of the output: T = 2 R C ln 2.
    circuit.add(new Resistor('RA', ['out', 'p'], { r: 20_000 }));
    circuit.add(new Resistor('RB', ['p', GROUND], { r: 10_000 }));
    circuit.add(new Resistor('RT', ['out', 'n'], { r: 10_000 }));
    // Perfectly balanced, it would rest at 0 V for ever, as in SPICE: a small charge starts it.
    circuit.add(new Capacitor('CT', ['n', GROUND], { c: 100e-9, ic: 0.1 }));
    circuit.add(new OpAmp('U1', ['p', 'n', 'out', 'vcc', 'vee'], { gbw: 1e6 }));
    const solver = new MnaSolver(circuit);
    const rises: number[] = [];
    let high: boolean | undefined;
    for (let time = 1e-6; time <= 10e-3 + 1e-12; time += 1e-6) {
      expect(solver.advanceTo(time)).toBe(true);
      const now = solver.voltage('out') > 0;
      if (high === false && now) rises.push(time);
      high = now;
    }
    expect(rises.length).toBeGreaterThanOrEqual(5);
    const periods = rises.slice(1).map((time, index) => time - (rises[index] ?? 0));
    for (const period of periods) expectWithin(period, 2 * 10_000 * 100e-9 * Math.log(2), 0.06);
  });

  it('with a slew rate: a large step comes out as a ramp at that rate', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('VCC', ['vcc', GROUND], { v: 9 }));
    const input = circuit.add(new VoltageSource('VIN', ['in', GROUND], { v: 1 }));
    circuit.add(
      new OpAmp('U1', ['in', 'out', 'out', 'vcc', GROUND], {
        dropHigh: 1.5,
        gbw: 1e6,
        slewRate: 0.5e6,
      }),
    );
    circuit.add(new Resistor('RL', ['out', GROUND], { r: 10_000 }));
    const solver = new MnaSolver(circuit);
    const out = (time: number): number => {
      expect(solver.advanceTo(time)).toBe(true);
      return solver.voltage('out');
    };
    // Powered up, the output first slews from the middle of its swing down to 1 V.
    expectWithin(out(2e-6), 2.75, 0.01);
    expectWithin(out(30e-6), 1, 1e-3);
    input.setVoltage(5);
    // 0.5 V/us: 4 V take 8 us.
    expectWithin(out(32e-6), 2, 0.01);
    expectWithin(out(34e-6), 3, 0.01);
    expectWithin(out(60e-6), 5, 1e-3);
    expect(() => new OpAmp('U2', ['a', 'b', 'c', 'd', 'e'], { slewRate: 1e6 })).toThrow(/gbw/);
  });

  it('with a slew rate: positive feedback still snaps over', () => {
    const circuit = schmitt(10_000, 1e6);
    circuit.remove('U1');
    circuit.add(
      new OpAmp('U1', ['p', 'in', 'out', 'vcc', GROUND], {
        dropHigh: 1.5,
        gbw: 1e6,
        slewRate: 0.3e6,
      }),
    );
    const solver = new MnaSolver(circuit);
    let flips = 0;
    let high: boolean | undefined;
    for (let time = 1e-5; time <= 0.04 + 1e-9; time += 1e-5) {
      expect(solver.advanceTo(time)).toBe(true);
      const now = solver.voltage('out') > 1.75;
      if (high !== undefined && now !== high) flips += 1;
      high = now;
    }
    expect(flips).toBeGreaterThanOrEqual(3);
  });

  it('without a gain-bandwidth, positive feedback is reported, not guessed', () => {
    const solver = new MnaSolver(schmitt(10_000));
    expect(solver.advanceTo(0.02)).toBe(false);
    expect(solver.issues.map((issue) => issue.ruleId)).toEqual(['SOLVER-NOT-CONVERGING']);
  });
});

describe('BehavioralSource', () => {
  it('rejects fewer than two terminals', () => {
    expect(() => new BehavioralSource('B1', ['a'], { mode: 'voltage', fn: () => 0 })).toThrow(
      /at least its two output terminals/,
    );
  });

  it('voltage mode: output is a function of a sensed voltage', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['in', GROUND], { v: 1.5 }));
    const source = circuit.add(
      new BehavioralSource('B1', ['out', GROUND, 'in'], {
        mode: 'voltage',
        fn: ([vin = 0]) => 2 * vin + 1,
      }),
    );
    circuit.add(new Resistor('RL', ['out', GROUND], { r: 1000 }));
    const solver = solveDc(circuit);

    expectWithin(solver.voltage('out'), 4, 1e-9);
    expect(source.value()).toBeCloseTo(4, 9);
    expectWithin(source.current(0), -4e-3, 1e-9);
  });

  it('current mode: solves an implicit nonlinear law, i = k v^2 on its own node', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['in', GROUND], { v: 5 }));
    circuit.add(new Resistor('R1', ['in', 'a'], { r: 1000 }));
    circuit.add(
      new BehavioralSource('B1', ['a', GROUND, 'a'], {
        mode: 'current',
        fn: ([v = 0]) => 1e-3 * v * v,
      }),
    );
    const solver = solveDc(circuit);

    // (5 - v) / 1000 = 1e-3 v^2  ->  v^2 + v - 5 = 0
    expectWithin(solver.voltage('a'), (-1 + Math.sqrt(21)) / 2, 1e-9);
  });

  it('can depend on time', () => {
    const circuit = new Circuit();
    circuit.add(
      new BehavioralSource('B1', ['out', GROUND], {
        mode: 'voltage',
        fn: (_, time) => 1000 * time,
      }),
    );
    circuit.add(new Resistor('RL', ['out', GROUND], { r: 1000 }));
    const solver = new MnaSolver(circuit);

    solver.advanceTo(2.5e-3);

    expectWithin(solver.voltage('out'), 2.5, 1e-9);
  });

  it('multiplies two signals', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('VA', ['a', GROUND], { v: 3 }));
    circuit.add(new VoltageSource('VB', ['b', GROUND], { v: -2 }));
    circuit.add(
      new BehavioralSource('B1', ['out', GROUND, 'a', 'b'], {
        mode: 'voltage',
        fn: ([a = 0, b = 0]) => a * b,
      }),
    );
    circuit.add(new Resistor('RL', ['out', GROUND], { r: 1000 }));

    expectWithin(solveDc(circuit).voltage('out'), -6, 1e-9);
  });
});

describe('ThresholdSensor', () => {
  it('rejects thresholds that are not ordered or not finite', () => {
    expect(() => new ThresholdSensor('S1', ['a', 'b'], { rising: 1, falling: 2 })).toThrow(
      'S1: the falling threshold must not be above the rising one.',
    );
    expect(() => new ThresholdSensor('S1', ['a', 'b'], { rising: Number.NaN })).toThrow(RangeError);
  });

  it('reports a crossing at the right time, far inside a large step', () => {
    // A 10 V ramp over 10 ms through a resistive divider: the solver takes 1 ms steps.
    const events: { high: boolean; time: number }[] = [];
    const circuit = new Circuit();
    circuit.add(
      new VoltageSource('V1', ['in', GROUND], {
        waveform: {
          type: 'pwl',
          points: [
            [0, 0],
            [10e-3, 10],
          ],
        },
      }),
    );
    circuit.add(new Resistor('R1', ['in', GROUND], { r: 1000 }));
    const sensor = circuit.add(
      new ThresholdSensor('S1', ['in', GROUND], {
        rising: 3.3,
        onChange: (high, time) => events.push({ high, time }),
      }),
    );
    const solver = new MnaSolver(circuit);

    solver.advanceTo(10e-3);

    expect(events).toHaveLength(1);
    expect(events[0]?.high).toBe(true);
    expect(Math.abs((events[0]?.time ?? 0) - 3.3e-3)).toBeLessThan(2e-6);
    expect(sensor.level).toBe(true);
  });

  it('applies hysteresis: separate thresholds going up and coming down', () => {
    const events: { high: boolean; time: number }[] = [];
    const circuit = new Circuit();
    circuit.add(
      new VoltageSource('V1', ['in', GROUND], {
        waveform: {
          type: 'triangle',
          offset: 2.5,
          amplitude: 2.5,
          frequency: 100,
          phase: -Math.PI / 2,
        },
      }),
    );
    circuit.add(new Resistor('R1', ['in', GROUND], { r: 1000 }));
    circuit.add(
      new ThresholdSensor('S1', ['in', GROUND], {
        rising: 3.5,
        falling: 1.5,
        onChange: (high, time) => events.push({ high, time }),
      }),
    );
    const solver = new MnaSolver(circuit);

    // The triangle starts at 0 V, peaks at 5 V after 5 ms and is back at 0 V after 10 ms.
    solver.advanceTo(10e-3);

    expect(events.map((event) => event.high)).toEqual([true, false]);
    expect(Math.abs((events[0]?.time ?? 0) - 3.5e-3)).toBeLessThan(2e-6);
    expect(Math.abs((events[1]?.time ?? 0) - 8.5e-3)).toBeLessThan(2e-6);
  });

  it('reports a level that is already past the threshold when the simulation starts', () => {
    const events: boolean[] = [];
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['in', GROUND], { v: 5 }));
    circuit.add(new Resistor('R1', ['in', GROUND], { r: 1000 }));
    circuit.add(
      new ThresholdSensor('S1', ['in', GROUND], {
        rising: 2,
        onChange: (high) => events.push(high),
      }),
    );
    const solver = new MnaSolver(circuit);

    solver.advanceTo(1e-3);

    expect(events).toEqual([true]);
  });

  it('draws no current and does not disturb the circuit it watches', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['in', GROUND], { v: 5 }));
    circuit.add(new Resistor('R1', ['in', 'mid'], { r: 1e9 }));
    circuit.add(new Resistor('R2', ['mid', GROUND], { r: 1e9 }));
    const sensor = circuit.add(new ThresholdSensor('S1', ['mid', GROUND], { rising: 1 }));
    const solver = new MnaSolver(circuit);

    solver.advanceTo(1e-3);

    expectWithin(solver.voltage('mid'), 2.5, 1e-3);
    expect(sensor.current(0)).toBe(0);
  });
});

describe('changing parameters while the simulation runs', () => {
  it('Capacitor: a new capacitance keeps the voltage and changes the time constant', () => {
    const circuit = new Circuit();
    const capacitor = circuit.add(new Capacitor('C1', ['a', GROUND], { c: 1e-6, ic: 4 }));
    circuit.add(new Resistor('R1', ['a', GROUND], { r: 1000 }));
    const solver = new MnaSolver(circuit);
    solver.advanceTo(1e-3);
    const before = solver.voltage('a');

    capacitor.setCapacitance(10e-6);
    expect(capacitor.capacitance).toBe(10e-6);
    solver.advanceTo(1.001e-3);
    expectWithin(solver.voltage('a'), before, 1e-3);

    // One of the new time constants (10 ms) later.
    solver.advanceTo(11e-3);
    expectWithin(solver.voltage('a'), before * Math.exp(-1), 0.01);
    expect(() => {
      capacitor.setCapacitance(0);
    }).toThrow(RangeError);
  });

  it('Inductor: a new inductance keeps the current', () => {
    const circuit = new Circuit();
    const inductor = circuit.add(new Inductor('L1', ['a', GROUND], { l: 0.1, ic: 0.3 }));
    circuit.add(new Resistor('R1', ['a', GROUND], { r: 100 }));
    const solver = new MnaSolver(circuit);
    solver.advanceTo(0.5e-3);
    const before = inductor.current(0);

    inductor.setInductance(1);
    expect(inductor.inductance).toBe(1);
    solver.advanceTo(0.501e-3);
    expectWithin(inductor.current(0), before, 1e-3);

    solver.advanceTo(10.5e-3);
    expectWithin(inductor.current(0), before * Math.exp(-1), 0.01);
  });

  it('Vccs and Ccvs take new coefficients', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['c', GROUND], { v: 2 }));
    circuit.add(new Resistor('RS', ['c', 's'], { r: 1000 }));
    const transconductor = circuit.add(new Vccs('G1', [GROUND, 'a', 'c', GROUND], { gm: 1e-3 }));
    circuit.add(new Resistor('RA', ['a', GROUND], { r: 1000 }));
    const transresistor = circuit.add(new Ccvs('H1', ['b', GROUND, 's', GROUND], { r: 100 }));
    circuit.add(new Resistor('RB', ['b', GROUND], { r: 1000 }));
    const solver = new MnaSolver(circuit);

    solver.advanceTo(1e-3);
    expectWithin(solver.voltage('a'), 2, 1e-8);
    expectWithin(solver.voltage('b'), 0.2, 1e-8);

    transconductor.setTransconductance(2.5e-3);
    transresistor.setTransresistance(-500);
    solver.advanceTo(2e-3);
    expectWithin(solver.voltage('a'), 5, 1e-8);
    expectWithin(solver.voltage('b'), -1, 1e-8);
  });

  it('sources reject an invalid new waveform and keep the old one', () => {
    const voltage = new VoltageSource('V1', ['a', 'b'], { v: 3 });
    const current = new CurrentSource('I1', ['a', 'b'], { i: 1e-3 });

    expect(() => {
      voltage.setWaveform({ type: 'square', amplitude: 1, frequency: 1, duty: 2 });
    }).toThrow(/V1: the duty cycle/);
    expect(() => {
      current.setWaveform({ type: 'pwl', points: [] });
    }).toThrow(/I1: a PWL waveform needs at least one point/);
    expect(voltage.waveform).toEqual({ type: 'dc', value: 3 });
    expect(current.waveform).toEqual({ type: 'dc', value: 1e-3 });
    expect(current.valueAt(5)).toBe(1e-3);
  });
});
