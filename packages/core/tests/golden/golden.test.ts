/**
 * Golden tests of docs/SPEC.md section 6.6: the engine against analytic results.
 * Tolerance is 1 % unless the specification says otherwise (555: 5 %).
 *
 * Where a circuit has a closed-form answer the test states it. Where it only has an
 * implicit equation (anything with a diode in it), the test solves that equation itself
 * by bisection, sharing no code with the engine.
 */
import { describe, expect, it } from 'vitest';
import {
  Bjt,
  Capacitor,
  Circuit,
  Diode,
  GROUND,
  Inductor,
  MnaSolver,
  Mosfet,
  OpAmp,
  Resistor,
  THERMAL_VOLTAGE,
  VoltageSource,
} from '../../src/index.ts';
import { bisect, expectWithin, meanPeriod, record, risingCrossings } from '../support/helpers.ts';
import { addNe555 } from '../support/ne555.ts';

const ONE_PERCENT = 0.01;
const VT = THERMAL_VOLTAGE;

/**
 * Checks the quantity that dies away in a first-order step response: the capacitor's
 * current, the inductor's voltage. It equals initial * exp(-t / tau).
 *
 * Up to three time constants it is held to 1 % of its own value. Later it is less than
 * 5 % of where it started, and the solver, which controls the error of the stored
 * quantity (the charge curve itself), no longer tracks the last percent of what is left;
 * there the check is against the starting value instead: within 0.1 % of it.
 */
function expectTail(actual: number, initial: number, timeConstants: number, label: string): void {
  const expected = initial * Math.exp(-timeConstants);
  if (timeConstants <= 3) {
    expectWithin(actual, expected, ONE_PERCENT, label);
  } else {
    expect(Math.abs(actual - expected), label).toBeLessThanOrEqual(1e-3 * Math.abs(initial));
  }
}

describe('golden: voltage divider', () => {
  it('divides 10 V across 1 kΩ and 2 kΩ', () => {
    const circuit = new Circuit();
    const source = circuit.add(new VoltageSource('V1', ['in', GROUND], { v: 10 }));
    const r1 = circuit.add(new Resistor('R1', ['in', 'out'], { r: 1000 }));
    circuit.add(new Resistor('R2', ['out', GROUND], { r: 2000 }));
    const solver = new MnaSolver(circuit);

    expect(solver.solveDc()).toBe(true);

    expectWithin(solver.voltage('out'), (10 * 2000) / 3000, 1e-9, 'V(out)');
    // The current is exact to about one part in a billion: gmin (1e-12 S from every node
    // to ground, SPEC 6.2) diverts 7 pA of the 3.3 mA.
    expectWithin(r1.current(0), 10 / 3000, 1e-8, 'I(R1)');
    expectWithin(source.power(), -(10 * 10) / 3000, 1e-8, 'P(V1)');
  });
});

describe('golden: RC charge curve', () => {
  it('follows V (1 - exp(-t / RC)) from an uncharged capacitor', () => {
    const [v, r, c] = [5, 1000, 1e-6];
    const tau = r * c;
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['in', GROUND], { v }));
    circuit.add(new Resistor('R1', ['in', 'out'], { r }));
    const capacitor = circuit.add(new Capacitor('C1', ['out', GROUND], { c }));
    const solver = new MnaSolver(circuit);

    for (const multiple of [0.1, 0.5, 1, 2, 3, 5]) {
      const time = multiple * tau;
      expect(solver.advanceTo(time)).toBe(true);
      expect(solver.time).toBe(time);
      const expected = v * (1 - Math.exp(-multiple));
      expectWithin(solver.voltage('out'), expected, ONE_PERCENT, `V(out) at ${multiple} tau`);
      expectTail(capacitor.current(0), v / r, multiple, `I(C1) at ${multiple} tau`);
    }
  });
});

describe('golden: RL step', () => {
  it('follows (V / R) (1 - exp(-t R / L)) from zero current', () => {
    const [v, r, l] = [5, 100, 0.1];
    const tau = l / r;
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['in', GROUND], { v }));
    circuit.add(new Resistor('R1', ['in', 'mid'], { r }));
    const inductor = circuit.add(new Inductor('L1', ['mid', GROUND], { l }));
    const solver = new MnaSolver(circuit);

    for (const multiple of [0.1, 0.5, 1, 2, 3, 5]) {
      expect(solver.advanceTo(multiple * tau)).toBe(true);
      const expected = (v / r) * (1 - Math.exp(-multiple));
      expectWithin(inductor.current(0), expected, ONE_PERCENT, `I(L1) at ${multiple} tau`);
      expectTail(inductor.voltage(0), v, multiple, `V(L1) at ${multiple} tau`);
    }
  });
});

describe('golden: RLC resonance frequency', () => {
  it('rings at sqrt(1 / LC - (R / 2L)^2) / 2 pi after a step', () => {
    const [v, r, l, c] = [5, 10, 10e-3, 1e-6];
    const expected = Math.sqrt(1 / (l * c) - (r / (2 * l)) ** 2) / (2 * Math.PI);
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['in', GROUND], { v }));
    circuit.add(new Resistor('R1', ['in', 'a'], { r }));
    circuit.add(new Inductor('L1', ['a', 'out'], { l }));
    circuit.add(new Capacitor('C1', ['out', GROUND], { c }));
    const solver = new MnaSolver(circuit);

    const samples = record(solver, 5e-3, () => solver.voltage('out'));
    const crossings = risingCrossings(samples, v);

    expect(crossings.length).toBeGreaterThanOrEqual(6);
    expectWithin(1 / meanPeriod(crossings), expected, ONE_PERCENT, 'ringing frequency');
  });
});

describe('golden: LED and resistor operating point', () => {
  it('matches the Shockley equation with series resistance', () => {
    // The LED of the specification's own example (section 8.6), 5 V through 150 Ω.
    const [v, r] = [5, 150];
    const led = { is: 1e-18, n: 1.9, rs: 5 };
    const expectedCurrent = bisect(
      (i) => i * (r + led.rs) + led.n * VT * Math.log(i / led.is + 1) - v,
      0,
      v / r,
    );
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['in', GROUND], { v }));
    circuit.add(new Resistor('R1', ['in', 'a'], { r }));
    const diode = circuit.add(new Diode('D1', ['a', GROUND], led));
    const solver = new MnaSolver(circuit);

    expect(solver.solveDc()).toBe(true);

    expectWithin(diode.current(0), expectedCurrent, ONE_PERCENT, 'I(LED)');
    expectWithin(solver.voltage('a'), v - expectedCurrent * r, ONE_PERCENT, 'V(LED)');
    // The specification's self-test window for this very circuit.
    expect(diode.current(0)).toBeGreaterThan(0.017);
    expect(diode.current(0)).toBeLessThan(0.022);
  });
});

describe('golden: diode clamp', () => {
  const diodeParams = { is: 2.52e-9, n: 1.752, rs: 0.568 };
  const r = 1000;

  function clamp(vin: number) {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['in', GROUND], { v: vin }));
    circuit.add(new Resistor('R1', ['in', 'out'], { r }));
    const diode = circuit.add(new Diode('D1', ['out', GROUND], diodeParams));
    const solver = new MnaSolver(circuit);
    expect(solver.solveDc()).toBe(true);
    return { solver, diode };
  }

  it('clamps a positive input to one diode drop', () => {
    const vin = 10;
    const expectedCurrent = bisect(
      (i) => i * (r + diodeParams.rs) + diodeParams.n * VT * Math.log(i / diodeParams.is + 1) - vin,
      0,
      vin / r,
    );
    const { solver, diode } = clamp(vin);

    expectWithin(solver.voltage('out'), vin - expectedCurrent * r, ONE_PERCENT, 'V(out)');
    expectWithin(diode.current(0), expectedCurrent, ONE_PERCENT, 'I(D1)');
    expect(solver.voltage('out')).toBeLessThan(0.8);
  });

  it('passes a negative input, with only leakage flowing', () => {
    const { solver, diode } = clamp(-10);

    expectWithin(solver.voltage('out'), -10, ONE_PERCENT, 'V(out)');
    expect(Math.abs(diode.current(0))).toBeLessThan(1e-8);
  });
});

describe('golden: zener regulator', () => {
  it('holds the output at the breakdown voltage under load', () => {
    const [vin, rSeries, rLoad] = [12, 470, 1000];
    const zener = { is: 1e-14, n: 1, bv: 5.1, ibv: 5e-3, nbv: 1 };
    // Reverse current of the zener as a function of the voltage across it.
    const reverseCurrent = (v: number): number =>
      zener.ibv * Math.exp((v - zener.bv) / (zener.nbv * VT)) + zener.is * (1 - Math.exp(-v / VT));
    const expected = bisect((v) => (vin - v) / rSeries - v / rLoad - reverseCurrent(v), 0, vin);

    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['in', GROUND], { v: vin }));
    circuit.add(new Resistor('RS', ['in', 'out'], { r: rSeries }));
    circuit.add(new Resistor('RL', ['out', GROUND], { r: rLoad }));
    const diode = circuit.add(new Diode('DZ', [GROUND, 'out'], zener));
    const solver = new MnaSolver(circuit);

    expect(solver.solveDc()).toBe(true);

    expectWithin(solver.voltage('out'), expected, ONE_PERCENT, 'V(out)');
    expectWithin(-diode.current(0), reverseCurrent(expected), ONE_PERCENT, 'I(zener)');
    // Sanity: it really is regulating, a little above the nominal 5.1 V.
    expect(solver.voltage('out')).toBeGreaterThan(5.1);
    expect(solver.voltage('out')).toBeLessThan(5.2);
  });
});

describe('golden: BJT switch', () => {
  const model = { is: 1e-14, bf: 100, br: 1 };

  function commonEmitter(rBase: number) {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('VCC', ['vcc', GROUND], { v: 5 }));
    circuit.add(new VoltageSource('VIN', ['in', GROUND], { v: 5 }));
    circuit.add(new Resistor('RC', ['vcc', 'c'], { r: 1000 }));
    circuit.add(new Resistor('RB', ['in', 'b'], { r: rBase }));
    const transistor = circuit.add(new Bjt('Q1', ['c', 'b', GROUND], { type: 'npn', ...model }));
    const solver = new MnaSolver(circuit);
    expect(solver.solveDc()).toBe(true);
    return {
      vbe: solver.voltage('b'),
      vce: solver.voltage('c'),
      ic: transistor.current(0),
      ib: transistor.current(1),
      ie: transistor.current(2),
    };
  }

  it('saturates when overdriven, at the Ebers-Moll saturation voltage', () => {
    const { vbe, vce, ic, ib, ie } = commonEmitter(10_000);

    // The circuit around the transistor.
    expectWithin(ic, (5 - vce) / 1000, 1e-6, 'collector resistor current');
    expectWithin(ib, (5 - vbe) / 10_000, 1e-6, 'base resistor current');
    expect(ic + ib + ie).toBeCloseTo(0, 12);

    // The transistor itself: textbook saturation voltage for the measured Ic / Ib.
    const alphaR = model.br / (1 + model.br);
    const ratio = ic / ib;
    const expectedVce = VT * Math.log((1 / alphaR + ratio / model.br) / (1 - ratio / model.bf));
    expectWithin(vce, expectedVce, ONE_PERCENT, 'V(CE) in saturation');

    // And the base current from the two junction voltages.
    const expectedIb =
      (model.is / model.bf) * (Math.exp(vbe / VT) - 1) +
      (model.is / model.br) * (Math.exp((vbe - vce) / VT) - 1);
    expectWithin(ib, expectedIb, ONE_PERCENT, 'I(B)');

    // Saturated means the collector current is limited by the circuit, not by beta.
    expect(ratio).toBeLessThan(model.bf / 5);
    expect(vce).toBeLessThan(0.2);
    expectWithin(ic, 5 / 1000, 0.05, 'I(C), about VCC / RC');
  });

  it('amplifies the base current by beta when not saturated', () => {
    const { vce, ic, ib } = commonEmitter(1_000_000);

    expect(vce).toBeGreaterThan(1);
    expectWithin(ic / ib, model.bf, ONE_PERCENT, 'I(C) / I(B)');
  });
});

describe('golden: MOSFET low-side switch', () => {
  const model = { vto: 2, kp: 0.5, lambda: 0 };
  const [vdd, rLoad] = [12, 100];

  function lowSide(vGate: number) {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('VDD', ['vdd', GROUND], { v: vdd }));
    circuit.add(new VoltageSource('VG', ['g', GROUND], { v: vGate }));
    circuit.add(new Resistor('RL', ['vdd', 'd'], { r: rLoad }));
    const transistor = circuit.add(
      new Mosfet('M1', ['d', 'g', GROUND], { type: 'nmos', ...model }),
    );
    const solver = new MnaSolver(circuit);
    expect(solver.solveDc()).toBe(true);
    return { vd: solver.voltage('d'), id: transistor.current(0), ig: transistor.current(1) };
  }

  it('pulls the load down when the gate is driven hard (triode region)', () => {
    const overdrive = 5 - model.vto;
    // (vdd - v) / R = kp (overdrive v - v^2 / 2), a quadratic in v.
    const a = model.kp / 2;
    const b = -(model.kp * overdrive + 1 / rLoad);
    const c = vdd / rLoad;
    const expectedVd = (-b - Math.sqrt(b * b - 4 * a * c)) / (2 * a);

    const { vd, id, ig } = lowSide(5);

    expect(expectedVd).toBeLessThan(overdrive);
    expectWithin(vd, expectedVd, ONE_PERCENT, 'V(D)');
    expectWithin(id, (vdd - expectedVd) / rLoad, ONE_PERCENT, 'I(D)');
    expect(ig).toBe(0);
  });

  it('limits the current to kp / 2 (vgs - vto)^2 in saturation', () => {
    const expectedId = (model.kp / 2) * (2.5 - model.vto) ** 2;

    const { vd, id } = lowSide(2.5);

    expectWithin(id, expectedId, ONE_PERCENT, 'I(D)');
    expectWithin(vd, vdd - expectedId * rLoad, ONE_PERCENT, 'V(D)');
  });

  it('lets the load float up to the supply when the gate is low', () => {
    const { vd, id } = lowSide(0);

    expectWithin(vd, vdd, 1e-6, 'V(D)');
    expect(Math.abs(id)).toBeLessThan(1e-9);
  });
});

describe('golden: op-amp gain', () => {
  const gain = 1e5;
  const [rIn, rFeedback] = [1000, 10_000];

  it('inverting amplifier, ideal op-amp: -Rf / Rin', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('VIN', ['in', GROUND], { v: 1 }));
    circuit.add(new Resistor('RIN', ['in', 'n'], { r: rIn }));
    circuit.add(new Resistor('RF', ['n', 'out'], { r: rFeedback }));
    circuit.add(new OpAmp('U1', [GROUND, 'n', 'out'], { gain }));
    const solver = new MnaSolver(circuit);

    expect(solver.solveDc()).toBe(true);

    const ideal = -rFeedback / rIn;
    const withFiniteGain = ideal / (1 + (1 + rFeedback / rIn) / gain);
    expectWithin(solver.voltage('out'), ideal, ONE_PERCENT, 'V(out) against the ideal gain');
    expectWithin(solver.voltage('out'), withFiniteGain, 1e-9, 'V(out) against the exact gain');
  });

  it('non-inverting amplifier, ideal op-amp: 1 + Rf / Rg', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('VIN', ['in', GROUND], { v: 1 }));
    circuit.add(new Resistor('RG', ['n', GROUND], { r: rIn }));
    circuit.add(new Resistor('RF', ['n', 'out'], { r: rFeedback }));
    circuit.add(new OpAmp('U1', ['in', 'n', 'out'], { gain }));
    const solver = new MnaSolver(circuit);

    expect(solver.solveDc()).toBe(true);

    const ideal = 1 + rFeedback / rIn;
    const withFiniteGain = ideal / (1 + ideal / gain);
    expectWithin(solver.voltage('out'), ideal, ONE_PERCENT, 'V(out) against the ideal gain');
    expectWithin(solver.voltage('out'), withFiniteGain, 1e-9, 'V(out) against the exact gain');
  });

  function railedInverting(vin: number) {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('VP', ['vcc', GROUND], { v: 12 }));
    circuit.add(new VoltageSource('VN', [GROUND, 'vee'], { v: 12 }));
    circuit.add(new VoltageSource('VIN', ['in', GROUND], { v: vin }));
    circuit.add(new Resistor('RIN', ['in', 'n'], { r: rIn }));
    circuit.add(new Resistor('RF', ['n', 'out'], { r: rFeedback }));
    circuit.add(new Resistor('RL', ['out', GROUND], { r: 2000 }));
    const amplifier = circuit.add(
      new OpAmp('U1', [GROUND, 'n', 'out', 'vcc', 'vee'], { gain, dropHigh: 1.5, dropLow: 1.5 }),
    );
    const solver = new MnaSolver(circuit);
    expect(solver.solveDc()).toBe(true);
    return { solver, amplifier };
  }

  it('inverting amplifier, railed op-amp: same gain inside the rails', () => {
    const { solver, amplifier } = railedInverting(0.5);

    expectWithin(solver.voltage('out'), -5, ONE_PERCENT, 'V(out)');
    // The output sinks the feedback current and the load current, and returns both to vee.
    const sunk = 5 / rFeedback + 0.5 / rIn - 0.5 / rIn + 5 / 2000;
    expectWithin(amplifier.current(2), sunk, ONE_PERCENT, 'I(out)');
    expectWithin(amplifier.current(4), -sunk, ONE_PERCENT, 'I(vee)');
    expect(Math.abs(amplifier.current(3))).toBeLessThan(1e-6);
  });

  it('inverting amplifier, railed op-amp: clips at the rail minus its drop', () => {
    const { solver } = railedInverting(2);

    expectWithin(solver.voltage('out'), -(12 - 1.5), ONE_PERCENT, 'V(out)');
  });
});

describe('golden: 555 astable frequency', () => {
  it('oscillates at 1 / (ln 2 (Ra + 2 Rb) C), within 5 %', () => {
    const [ra, rb, c] = [1000, 10_000, 100e-9];
    const expected = 1 / (Math.LN2 * (ra + 2 * rb) * c);
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['vcc', GROUND], { v: 5 }));
    circuit.add(new Resistor('RA', ['vcc', 'dis'], { r: ra }));
    circuit.add(new Resistor('RB', ['dis', 'cap'], { r: rb }));
    circuit.add(new Capacitor('C1', ['cap', GROUND], { c }));
    addNe555(circuit, 'U1', {
      gnd: GROUND,
      trigger: 'cap',
      output: 'out',
      control: 'ctrl',
      threshold: 'cap',
      discharge: 'dis',
      vcc: 'vcc',
    });
    const solver = new MnaSolver(circuit);

    const samples = record(solver, 20e-3, () => solver.voltage('out'));
    // Skip the first cycle: the capacitor starts from 0 V rather than from Vcc / 3.
    const edges = risingCrossings(samples, 2.5).slice(1);

    expect(edges.length).toBeGreaterThanOrEqual(8);
    expectWithin(1 / meanPeriod(edges), expected, 0.05, 'astable frequency');
  });

  it('swings the timing capacitor between one third and two thirds of the supply', () => {
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['vcc', GROUND], { v: 5 }));
    circuit.add(new Resistor('RA', ['vcc', 'dis'], { r: 1000 }));
    circuit.add(new Resistor('RB', ['dis', 'cap'], { r: 10_000 }));
    circuit.add(new Capacitor('C1', ['cap', GROUND], { c: 100e-9 }));
    addNe555(circuit, 'U1', {
      gnd: GROUND,
      trigger: 'cap',
      output: 'out',
      control: 'ctrl',
      threshold: 'cap',
      discharge: 'dis',
      vcc: 'vcc',
    });
    const solver = new MnaSolver(circuit);

    solver.advanceTo(5e-3);
    const settled = record(solver, 20e-3, () => solver.voltage('cap')).map((s) => s.value);

    expectWithin(Math.max(...settled), (2 * 5) / 3, ONE_PERCENT, 'upper turning point');
    expectWithin(Math.min(...settled), 5 / 3, ONE_PERCENT, 'lower turning point');
  });
});
