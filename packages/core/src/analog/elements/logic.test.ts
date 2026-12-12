import { describe, expect, it } from 'vitest';
import { GROUND } from '../../constants.ts';
import { Circuit } from '../circuit.ts';
import { MnaSolver } from '../mna-solver.ts';
import { LogicPin, type LogicPinParams } from './logic.ts';
import { Resistor } from './passive.ts';
import { VoltageSource } from './sources.ts';

/** A logic pin of a part powered from 5 V, its pin on node "p". */
function bench(params: Partial<LogicPinParams> = {}) {
  const circuit = new Circuit();
  circuit.add(new VoltageSource('VCC', ['vcc', GROUND], { v: 5 }));
  const changes: [boolean, number][] = [];
  const pin = circuit.add(
    new LogicPin('U1/D', ['p', 'vcc', GROUND, 'vcc'], {
      vil: 0.3,
      vih: 0.7,
      fractional: true,
      onChange: (level, time) => changes.push([level, time]),
      ...params,
    }),
  );
  return { circuit, pin, changes };
}

describe('LogicPin as an output', () => {
  it('drives high from its supply and low to its ground, through its output resistance', () => {
    const { circuit, pin } = bench();
    circuit.add(new Resistor('RL', ['p', GROUND], { r: 475 }));
    const solver = new MnaSolver(circuit);
    pin.setMode('output');
    pin.write(true);
    solver.advanceTo(1e-3);

    // 5 V across 25 Ω + 475 Ω: 10 mA, 4.75 V at the pin.
    expect(solver.voltage('p')).toBeCloseTo(4.75, 6);
    // The current comes out of the pin and is drawn from the supply terminal.
    expect(pin.current(0)).toBeCloseTo(-0.01, 9);
    expect(pin.current(1)).toBeCloseTo(0.01, 9);

    pin.write(false);
    solver.advanceTo(2e-3);
    expect(solver.voltage('p')).toBeCloseTo(0, 9);
  });

  it('as open drain pulls low and lets go, leaving the line to a pull-up', () => {
    const { circuit, pin } = bench();
    circuit.add(new Resistor('RP', ['vcc', 'p'], { r: 4700 }));
    const solver = new MnaSolver(circuit);
    pin.setMode('open_drain');
    pin.write(false);
    solver.advanceTo(1e-3);
    expect(solver.voltage('p')).toBeCloseTo((5 * 25) / 4725, 6);

    pin.write(true);
    solver.advanceTo(2e-3);
    expect(solver.voltage('p')).toBeCloseTo(5, 6);
  });

  it('drives an analogue voltage, and pulls up or down through 40 kΩ', () => {
    const { circuit, pin } = bench();
    circuit.add(new Resistor('RL', ['p', GROUND], { r: 40_000 }));
    const solver = new MnaSolver(circuit);
    pin.setMode('analog');
    pin.writeAnalog(2.5);
    solver.advanceTo(1e-3);
    expect(solver.voltage('p')).toBeCloseTo((2.5 * 40_000) / 40_025, 6);

    pin.setMode('input');
    pin.setPull('up');
    solver.advanceTo(2e-3);
    expect(solver.voltage('p')).toBeCloseTo(2.5, 6);
    pin.setPull('down');
    solver.advanceTo(3e-3);
    expect(solver.voltage('p')).toBeCloseTo(0, 9);
  });

  it('draws nothing as an input', () => {
    const { circuit, pin } = bench();
    circuit.add(new VoltageSource('V1', ['p', GROUND], { v: 3 }));
    const solver = new MnaSolver(circuit);
    solver.advanceTo(1e-3);

    expect([pin.current(0), pin.current(1), pin.current(2)]).toEqual([0, 0, 0]);
  });
});

describe('LogicPin as an input', () => {
  /** The pin driven by a ramp from 0 V at t = 0 to 5 V at t = 10 ms, and back down by 20 ms. */
  function ramp(params: Partial<LogicPinParams> = {}) {
    const setup = bench(params);
    setup.circuit.add(
      new VoltageSource('V1', ['p', GROUND], {
        waveform: {
          type: 'pwl',
          points: [
            [0, 0],
            [0.01, 5],
            [0.02, 0],
          ],
        },
      }),
    );
    return { ...setup, solver: new MnaSolver(setup.circuit) };
  }

  it('changes level where the input crosses the thresholds, located in time', () => {
    const { solver, pin, changes } = ramp();

    solver.advanceTo(0.02);

    // 0.7 x 5 V on the way up is reached at 7 ms; 0.3 x 5 V on the way down at 17 ms.
    expect(changes).toHaveLength(2);
    expect(changes[0]?.[0]).toBe(true);
    expect(changes[0]?.[1]).toBeCloseTo(0.007, 5);
    expect(changes[1]?.[0]).toBe(false);
    expect(changes[1]?.[1]).toBeCloseTo(0.017, 5);
    expect(pin.level).toBe(false);
  });

  it('reads undefined in the band between the thresholds, and keeps its level there', () => {
    const { solver, pin } = ramp();

    solver.advanceTo(0.005);
    expect(pin.read()).toBeNull();
    expect(pin.level).toBe(false);
    solver.advanceTo(0.009);
    expect(pin.read()).toBe(true);
    solver.advanceTo(0.014);
    // Back down to 3 V: in the band again, still high.
    expect(pin.read()).toBeNull();
    expect(pin.level).toBe(true);
    solver.advanceTo(0.019);
    expect(pin.read()).toBe(false);
  });

  it('takes absolute thresholds as volts', () => {
    const { solver, changes } = ramp({ vil: 0.8, vih: 2, fractional: false });

    solver.advanceTo(0.02);

    expect(changes[0]?.[1]).toBeCloseTo(0.004, 5);
    expect(changes[1]?.[1]).toBeCloseTo(0.0184, 5);
  });

  it('follows its reference: thresholds as fractions of a supply that changes', () => {
    const circuit = new Circuit();
    const supply = circuit.add(new VoltageSource('VCC', ['vcc', GROUND], { v: 5 }));
    circuit.add(new VoltageSource('V1', ['p', GROUND], { v: 3 }));
    const pin = circuit.add(
      new LogicPin('U1/D', ['p', 'vcc', GROUND, 'vcc'], { vil: 0.3, vih: 0.7, fractional: true }),
    );
    const solver = new MnaSolver(circuit);
    solver.advanceTo(1e-3);
    // 3 V is undefined on a 5 V part...
    expect(pin.read()).toBeNull();

    supply.setVoltage(3.3);
    solver.advanceTo(2e-3);
    // ...and high on a 3.3 V part.
    expect(pin.read()).toBe(true);
  });

  it('starts at the level the circuit puts it at, as an event at time zero', () => {
    const { circuit, changes } = bench();
    circuit.add(new VoltageSource('V1', ['p', GROUND], { v: 5 }));
    const solver = new MnaSolver(circuit);

    solver.advanceTo(1e-3);

    expect(changes).toHaveLength(1);
    expect(changes[0]?.[0]).toBe(true);
    expect(changes[0]?.[1]).toBeLessThan(1e-5);
  });

  it('refuses thresholds that make no sense', () => {
    expect(() => new LogicPin('X', ['a', 'b', 'c', 'd'], { vil: 3, vih: 2 })).toThrow(
      'X: vil must not be above vih.',
    );
    expect(() => new LogicPin('X', ['a', 'b', 'c', 'd'], { vil: 0, vih: 1, rOut: 0 })).toThrow(
      'X: output resistance must be a positive finite number',
    );
  });
});
