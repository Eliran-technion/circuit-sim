/**
 * The instruments of SPEC 13 at work on circuits built from the part library: the bench
 * supply, the signal generator, the multimeter and the oscilloscope, and the functions
 * an oscilloscope screen is made of.
 */
import type { Scalar } from '@circuit-sim/parts';
import { describe, expect, it } from 'vitest';
import {
  Simulation,
  SimulationServer,
  TraceMemory,
  addPart,
  addWire,
  checkProject,
  createProject,
  findSweep,
  lastCrossing,
  measureTrace,
  scaleSteps,
  setPartControl,
  sweepCsv,
  valueAt,
  type Frame,
  type Project,
  type SimulationHost,
  type TraceChunk,
} from '../index.ts';
import { definitionOf, lookup } from '../../tests/support/library.ts';

// ----- circuits wired pin to pin, the way free-standing instruments are -----

interface Placed {
  readonly partId: string;
  readonly props?: Record<string, Scalar>;
  readonly controls?: Record<string, Scalar>;
}

/** Puts parts on the bench (their references follow from their kind) and wires pins together. */
function bench(parts: readonly Placed[], wires: readonly [string, string][]): Project {
  let project = createProject('p');
  parts.forEach((placed, index) => {
    const added = addPart(
      project,
      definitionOf(placed.partId),
      { x: 80 * index, y: 0 },
      placed.props === undefined ? {} : { props: placed.props },
    );
    project = added.project;
    for (const [controlId, value] of Object.entries(placed.controls ?? {})) {
      project = setPartControl(project, added.instanceId, controlId, value, lookup);
    }
  });
  const ref = (key: string) => {
    const [instanceId = '', pinId = ''] = key.split('.');
    return { instanceId, pinId };
  };
  for (const [from, to] of wires) {
    project = addWire(project, ref(from), ref(to), '#1565c0').project;
  }
  return project;
}

function run(simulation: Simulation, until: number) {
  expect(simulation.advance(until)).toBe(true);
  return simulation.snapshot();
}

const readouts = (project: Project, instanceId: string, seconds = 0.5) =>
  run(new Simulation(project, lookup), seconds).parts[instanceId]?.readouts ?? {};

// ----- bench power supply -----

describe('bench power supply', () => {
  const ledOn = (controls: Record<string, Scalar>, resistance?: number): Project =>
    resistance === undefined
      ? bench(
          [{ partId: 'bench-supply', controls }, { partId: 'led-5mm-red' }],
          [
            ['PS1.+', 'LED1.A'],
            ['LED1.K', 'PS1.-'],
          ],
        )
      : bench(
          [
            { partId: 'bench-supply', controls },
            { partId: 'resistor', props: { resistance } },
            { partId: 'led-5mm-red' },
          ],
          [
            ['PS1.+', 'R1.1'],
            ['R1.2', 'LED1.A'],
            ['LED1.K', 'PS1.-'],
          ],
        );

  it('is named PS1 and powers a circuit at the voltage it is set to', () => {
    const project = ledOn({ voltage: 5 }, 330);
    expect(project.parts.map((part) => part.instanceId)).toEqual(['PS1', 'R1', 'LED1']);
    expect(checkProject(project, lookup)).toEqual([]);

    const snapshot = run(new Simulation(project, lookup), 0.3);

    expect(snapshot.issues).toEqual([]);
    expect(snapshot.parts.PS1?.readouts?.volts).toBeCloseTo(5, 3);
    // (5 V - about 1.85 V) / 330 Ω.
    expect(snapshot.parts.PS1?.readouts?.amps).toBeGreaterThan(0.009);
    expect(snapshot.parts.PS1?.readouts?.amps).toBeLessThan(0.01);
    expect(snapshot.parts.PS1?.readouts?.amps).toBeCloseTo(snapshot.parts.LED1?.currents.A ?? 0, 6);
  });

  it('lights an LED without a resistor when its current limit is set to 20 mA', () => {
    const project = ledOn({ voltage: 5, currentLimit: 0.02 });
    // The current knob is what limits the current: no complaint from the wiring check.
    expect(checkProject(project, lookup)).toEqual([]);

    const snapshot = run(new Simulation(project, lookup), 2);

    expect(snapshot.parts.LED1?.currents.A).toBeCloseTo(0.02, 6);
    expect(snapshot.parts.LED1?.damage).toBeUndefined();
    expect(snapshot.parts.PS1?.readouts?.amps).toBeCloseTo(0.02, 6);
    // In constant current the voltage is whatever the LED takes.
    expect(snapshot.parts.PS1?.readouts?.volts).toBeGreaterThan(1.8);
    expect(snapshot.parts.PS1?.readouts?.volts).toBeLessThan(2.2);
    expect(snapshot.issues).toEqual([]);
  });

  it('burns the same LED when the limit is left at half an ampere, as the wiring check foretold', () => {
    const project = ledOn({ voltage: 5 });
    const [issue] = checkProject(project, lookup);
    expect(issue?.ruleId).toBe('LED-NO-SERIES-RESISTANCE');
    expect(issue?.explanation).toContain("the supply's limit of 500 mA would flow");

    const snapshot = run(new Simulation(project, lookup), 1);

    expect(snapshot.parts.LED1?.damage?.state).toBe('destroyed');
  });

  it('follows its knobs and its output switch while the circuit runs', () => {
    const simulation = new Simulation(ledOn({ voltage: 5 }, 1000), lookup);
    expect(run(simulation, 0.2).parts.PS1?.readouts?.volts).toBeCloseTo(5, 3);

    simulation.setControl('PS1', 'voltage', 12);
    expect(run(simulation, 0.5).parts.PS1?.readouts?.volts).toBeCloseTo(12, 3);

    simulation.setControl('PS1', 'output', false);
    const off = run(simulation, 0.8);
    expect(off.parts.PS1?.readouts?.volts).toBeCloseTo(0, 3);
    expect(off.parts.LED1?.currents.A).toBeCloseTo(0, 9);
  });

  it('tells the wiring check which rail it is', () => {
    // 12 V on an electrolytic capacitor the wrong way round.
    const project = bench(
      [{ partId: 'bench-supply', controls: { voltage: 12 } }, { partId: 'capacitor-electrolytic' }],
      [
        ['PS1.+', 'C1.-'],
        ['C1.+', 'PS1.-'],
      ],
    );

    expect(checkProject(project, lookup).map((issue) => issue.ruleId)).toEqual(['PART-REVERSED']);
  });
});

// ----- signal generator and oscilloscope -----

/** A generator into R and C in series, the oscilloscope on the input (CH1) and across C (CH2). */
function lowPass(controls: Record<string, Scalar>, resistance = 1000, capacitance = 1e-6): Project {
  return bench(
    [
      { partId: 'signal-generator', controls },
      { partId: 'resistor', props: { resistance } },
      { partId: 'capacitor-ceramic', props: { capacitance } },
      { partId: 'oscilloscope' },
    ],
    [
      ['FG1.OUT', 'R1.1'],
      ['R1.2', 'C1.1'],
      ['C1.2', 'FG1.GND'],
      ['OSC1.CH1', 'R1.1'],
      ['OSC1.CH2', 'C1.1'],
      ['OSC1.GND', 'FG1.GND'],
    ],
  );
}

/** Runs a circuit, lets it settle, then records `seconds` of the oscilloscope OSC1. */
function record(project: Project, settle: number, seconds: number): TraceMemory {
  const simulation = new Simulation(project, lookup);
  expect(simulation.advance(settle)).toBe(true);
  simulation.takeTraces();
  expect(simulation.advance(settle + seconds)).toBe(true);
  const chunk = simulation.takeTraces().OSC1;
  if (chunk === undefined) throw new Error('the oscilloscope recorded nothing');
  const memory = new TraceMemory(chunk.names);
  memory.append(chunk);
  return memory;
}

const measured = (memory: TraceMemory, channel: string) => {
  const result = measureTrace(
    memory.times,
    memory.values(channel),
    memory.start ?? 0,
    memory.end ?? 0,
  );
  if (result === undefined) throw new Error(`nothing to measure on ${channel}`);
  return result;
};

describe('signal generator and oscilloscope', () => {
  it('are named FG1 and OSC1, and a circuit fed by a generator alone counts as powered', () => {
    const project = lowPass({});

    expect(project.parts.map((part) => part.instanceId)).toEqual(['FG1', 'R1', 'C1', 'OSC1']);
    expect(checkProject(project, lookup)).toEqual([]);
  });

  it.each([
    ['sine', 1000, 2, 0, 4, Math.SQRT1_2 * 2, 0.5],
    ['square', 250, 1.5, 0, 3, 1.5, 0.5],
    ['triangle', 400, 3, 0, 6, 3 / Math.sqrt(3), 0.5],
  ] as const)(
    'shows a %s of %i Hz as it is: frequency, peak to peak, RMS and duty',
    (shape, frequency, amplitude, offset, peakToPeak, rms, duty) => {
      // 100 kΩ in front of nothing: CH1 sees the generator's own output.
      const project = lowPass({ shape, frequency, amplitude, offset }, 100_000, 1e-9);

      const result = measured(record(project, 0.01, 12 / frequency), 'CH1');

      expect(result.frequency).toBeCloseTo(frequency, 0);
      expect(result.peakToPeak / peakToPeak).toBeCloseTo(1, 2);
      expect(result.rms / rms).toBeCloseTo(1, 2);
      expect(result.mean).toBeCloseTo(offset, 2);
      expect(result.duty).toBeCloseTo(duty, 2);
      expect(result.cycles).toBeGreaterThanOrEqual(10);
    },
  );

  it('shows PWM between the offset and the offset plus the amplitude, high for the duty cycle', () => {
    const project = lowPass(
      { shape: 'pwm', frequency: 500, amplitude: 5, offset: 0, duty: 30 },
      100_000,
      1e-9,
    );

    const result = measured(record(project, 0.01, 0.03), 'CH1');

    expect(result.min).toBeCloseTo(0, 2);
    expect(result.max).toBeCloseTo(5, 2);
    expect(result.duty).toBeCloseTo(0.3, 2);
    expect(result.mean).toBeCloseTo(1.5, 1);
    expect(result.frequency).toBeCloseTo(500, 0);
  });

  it('shows a square wave through the low-pass with rounded edges, and no higher than it went in', () => {
    // 100 Hz into 1 kΩ and 1 µF: the capacitor has five time constants per half period.
    const memory = record(lowPass({ shape: 'square', frequency: 100, amplitude: 2 }), 0.05, 0.05);

    const input = measured(memory, 'CH1');
    const output = measured(memory, 'CH2');

    // What comes out of a low-pass never swings further than what went in.
    expect(output.max).toBeLessThan(input.max);
    expect(output.min).toBeGreaterThan(input.min);
    // The highest sample is the highest point: just before an edge nothing is rounded off.
    expect(output.max).toBe(Math.max(...memory.values('CH2')));
    // 2 V less the last e^-5 of the way, on a generator pulled down a little by its 50 Ω.
    expect(output.peakToPeak).toBeGreaterThan(3.9);
    expect(output.peakToPeak).toBeLessThan(3.99);
    expect(output.frequency).toBeCloseTo(100, 1);
  });

  it('follows the generator when its controls are changed during a run', () => {
    const simulation = new Simulation(lowPass({ frequency: 100 }, 100_000, 1e-9), lookup);
    expect(simulation.advance(0.05)).toBe(true);
    simulation.takeTraces();

    simulation.setControl('FG1', 'frequency', 2000);
    simulation.setControl('FG1', 'amplitude', 3);
    simulation.setControl('FG1', 'shape', 'square');
    expect(simulation.advance(0.06)).toBe(true);
    const chunk = simulation.takeTraces().OSC1;
    const memory = new TraceMemory(chunk?.names ?? []);
    if (chunk !== undefined) memory.append(chunk);

    const result = measured(memory, 'CH1');
    expect(result.frequency).toBeCloseTo(2000, -1);
    expect(result.peakToPeak).toBeCloseTo(6, 1);

    simulation.setControl('FG1', 'output', false);
    expect(simulation.advance(0.08)).toBe(true);
    expect(simulation.snapshot().parts.FG1?.currents.OUT).toBeCloseTo(0, 9);
  });

  /**
   * SPEC 18, milestone M6: "RC low-pass cutoff measured on the scope within 3 %".
   * 1 kΩ and 1 µF: the cutoff is 1 / (2π R C) = 159.15 Hz. It is found the way one
   * finds it on a bench: the generator is tuned until the oscilloscope shows the output
   * at 1/√2 of the input.
   */
  it('measures the cutoff of an RC low-pass within 3 %', () => {
    const cutoff = 1 / (2 * Math.PI * 1000 * 1e-6);
    const gainAt = (frequency: number): number => {
      const memory = record(lowPass({ frequency, amplitude: 2 }), 0.02, 10 / frequency);
      return measured(memory, 'CH2').peakToPeak / measured(memory, 'CH1').peakToPeak;
    };

    // Well below the cutoff the output follows the input; well above, it has all but gone.
    expect(gainAt(10)).toBeGreaterThan(0.99);
    expect(gainAt(5000)).toBeLessThan(0.04);

    let low = 20;
    let high = 2000;
    for (let turn = 0; turn < 14; turn++) {
      const middle = Math.sqrt(low * high);
      if (gainAt(middle) > Math.SQRT1_2) {
        low = middle;
      } else {
        high = middle;
      }
    }
    const found = Math.sqrt(low * high);

    expect(Math.abs(found - cutoff) / cutoff).toBeLessThan(0.03);
    // In fact far closer than the milestone asks.
    expect(Math.abs(found - cutoff) / cutoff).toBeLessThan(0.01);
    // At the cutoff the two amplitudes are in the ratio 1/√2, by RMS as by peak.
    const memory = record(lowPass({ frequency: cutoff, amplitude: 2 }), 0.02, 10 / cutoff);
    expect(measured(memory, 'CH2').rms / measured(memory, 'CH1').rms).toBeCloseTo(Math.SQRT1_2, 2);
    expect(measured(memory, 'CH1').frequency).toBeCloseTo(cutoff, 0);
  });

  it('loads what it measures with 1 MΩ, like the real thing', () => {
    // A divider of two 1 MΩ resistors: the channel across the lower one makes it 500 kΩ.
    const project = bench(
      [
        { partId: 'battery-9v' },
        { partId: 'resistor', props: { resistance: 1e6 } },
        { partId: 'resistor', props: { resistance: 1e6 } },
        { partId: 'oscilloscope' },
      ],
      [
        ['BAT1.+', 'R1.1'],
        ['R1.2', 'R2.1'],
        ['R2.2', 'BAT1.-'],
        ['OSC1.CH1', 'R2.1'],
        ['OSC1.GND', 'BAT1.-'],
      ],
    );
    const simulation = new Simulation(project, lookup);
    expect(simulation.advance(0.01)).toBe(true);
    const chunk = simulation.takeTraces().OSC1;

    expect(chunk?.names).toEqual(['CH1', 'CH2', 'CH3', 'CH4']);
    expect(chunk?.values[0]?.at(-1)).toBeCloseTo(3, 3);
    // A channel that is not connected reads nothing.
    expect(chunk?.values[2]?.at(-1)).toBe(0);
  });
});

// ----- multimeter -----

describe('multimeter', () => {
  /** A 9 V battery across two resistors in series, with the meter wired as given. */
  const divider = (mode: string, wires: readonly [string, string][], upper = 10_000): Project =>
    bench(
      [
        { partId: 'battery-9v' },
        { partId: 'resistor', props: { resistance: upper } },
        { partId: 'resistor', props: { resistance: 10_000 } },
        { partId: 'multimeter', controls: { mode } },
      ],
      [['BAT1.+', 'R1.1'], ['R2.2', 'BAT1.-'], ...wires],
    );
  const loneResistor = (mode: string, resistance: number): Project =>
    bench(
      [
        { partId: 'resistor', props: { resistance } },
        { partId: 'multimeter', controls: { mode } },
      ],
      [
        ['DMM1.V', 'R1.1'],
        ['R1.2', 'DMM1.COM'],
      ],
    );

  it('reads a DC voltage, loading the circuit with its 10 MΩ', () => {
    const project = divider('vdc', [
      ['R1.2', 'R2.1'],
      ['DMM1.V', 'R2.1'],
      ['DMM1.COM', 'BAT1.-'],
    ]);
    expect(project.parts[3]?.instanceId).toBe('DMM1');
    expect(checkProject(project, lookup)).toEqual([]);

    const reading = readouts(project, 'DMM1');

    // Half of 9 V less the battery's own drop, pulled down a hair by the meter.
    expect(reading.vdc).toBeGreaterThan(4.49);
    expect(reading.vdc).toBeLessThan(4.5);
    expect(reading.vac).toBeCloseTo(0, 4);
  });

  it('reads a current in series, through its shunt', () => {
    // The meter between the two resistors: 9 V over 20 kΩ.
    const project = divider('adc', [
      ['R1.2', 'DMM1.A'],
      ['DMM1.COM', 'R2.1'],
    ]);

    const reading = readouts(project, 'DMM1');

    expect(reading.adc).toBeCloseTo(9 / 20_001.8, 7);
    expect(reading.aac).toBeCloseTo(0, 6);
  });

  it.each([10, 4700, 100_000, 1e6])('reads a resistance of %i Ω within 1 %%', (resistance) => {
    const reading = readouts(loneResistor('ohm', resistance), 'DMM1');

    expect(Math.abs((reading.ohms ?? 0) - resistance) / resistance).toBeLessThan(0.01);
  });

  it('reads an open circuit as a very large resistance, and a wire as next to nothing', () => {
    const open = bench([{ partId: 'multimeter', controls: { mode: 'ohm' } }], []);
    const shorted = bench(
      [{ partId: 'multimeter', controls: { mode: 'cont' } }],
      [['DMM1.V', 'DMM1.COM']],
    );

    expect(readouts(open, 'DMM1').ohms).toBeGreaterThan(1e8);
    expect(readouts(shorted, 'DMM1').ohms).toBeLessThan(0.1);
  });

  it('shows the forward voltage of a diode, and none the other way round', () => {
    const diode = (reversed: boolean): Project =>
      bench(
        [{ partId: 'diode-1n4148' }, { partId: 'multimeter', controls: { mode: 'diode' } }],
        reversed
          ? [
              ['DMM1.V', 'D1.K'],
              ['D1.A', 'DMM1.COM'],
            ]
          : [
              ['DMM1.V', 'D1.A'],
              ['D1.K', 'DMM1.COM'],
            ],
      );

    const forward = readouts(diode(false), 'DMM1').vf ?? 0;
    expect(forward).toBeGreaterThan(0.55);
    expect(forward).toBeLessThan(0.75);
    // Reversed, the whole test voltage stays on the terminals: "OL" on the display.
    expect(readouts(diode(true), 'DMM1').vf).toBeGreaterThan(2.9);
  });

  it('reads the true RMS of an alternating voltage, apart from its DC part', () => {
    const project = bench(
      [
        { partId: 'signal-generator', controls: { frequency: 50, amplitude: 2, offset: 1 } },
        { partId: 'multimeter', controls: { mode: 'vac' } },
      ],
      [
        ['FG1.OUT', 'DMM1.V'],
        ['DMM1.COM', 'FG1.GND'],
      ],
    );

    const reading = readouts(project, 'DMM1', 1);

    expect(reading.vac).toBeCloseTo(2 * Math.SQRT1_2, 2);
    expect(reading.vdc).toBeCloseTo(1, 2);
  });

  it('blows its fuse when the A socket is put across a battery', () => {
    const project = bench(
      [{ partId: 'battery-9v', props: { internalResistance: 0.1 } }, { partId: 'multimeter' }],
      [
        ['BAT1.+', 'DMM1.A'],
        ['DMM1.COM', 'BAT1.-'],
      ],
    );

    const snapshot = run(new Simulation(project, lookup), 0.5);

    expect(snapshot.parts.DMM1?.damage).toMatchObject({ state: 'destroyed', mode: 'fuse' });
    expect(snapshot.parts.DMM1?.currents.A).toBe(0);
    // A dead meter shows nothing.
    expect(snapshot.parts.DMM1?.readouts).toBeUndefined();
    expect(snapshot.issues.map((issue) => issue.ruleId)).toContain('PART-DESTROYED');
  });

  it('switches function during a run', () => {
    const simulation = new Simulation(loneResistor('vdc', 2200), lookup);
    expect(run(simulation, 0.3).parts.DMM1?.readouts?.vdc).toBeCloseTo(0, 6);

    simulation.setControl('DMM1', 'mode', 'ohm');
    const reading = run(simulation, 0.8).parts.DMM1?.readouts?.ohms ?? 0;

    expect(Math.abs(reading - 2200) / 2200).toBeLessThan(0.01);
  });
});

// ----- what an oscilloscope screen is made of -----

/** A trace sampled unevenly, as the simulation samples. */
function sampled(fn: (t: number) => number, seconds: number, step: number): TraceChunk {
  const times: number[] = [];
  const values: number[] = [];
  for (
    let t = step;
    t <= seconds;
    t += step * (0.6 + 0.8 * ((times.length * 7919) % 13) * (1 / 13))
  ) {
    times.push(t);
    values.push(fn(t));
  }
  return { names: ['A'], times, values: [values] };
}

describe('trace memory', () => {
  it('keeps what it is given, in order, by trace name', () => {
    const memory = new TraceMemory(['CH1', 'CH2']);
    memory.append({
      names: ['CH1', 'CH2'],
      times: [1, 2],
      values: [
        [10, 20],
        [-1, -2],
      ],
    });
    memory.append({ names: ['CH2', 'CH1'], times: [3], values: [[-3], [30]] });

    expect(memory.times).toEqual([1, 2, 3]);
    expect(memory.values('CH1')).toEqual([10, 20, 30]);
    expect(memory.values('CH2')).toEqual([-1, -2, -3]);
    expect(memory.values('CH9')).toEqual([]);
    expect([memory.start, memory.end]).toEqual([1, 3]);
  });

  it('starts afresh when time goes back: the circuit was reset', () => {
    const memory = new TraceMemory(['A']);
    memory.append({ names: ['A'], times: [1, 2], values: [[1, 2]] });
    memory.append({ names: ['A'], times: [0.5, 0.6], values: [[7, 8]] });

    expect(memory.times).toEqual([0.5, 0.6]);
    expect(memory.values('A')).toEqual([7, 8]);
    memory.append({ names: ['A'], times: [], values: [[]] });
    expect(memory.end).toBe(0.6);
  });

  it('hands out a stretch of itself, with a sample to spare on each side', () => {
    const memory = new TraceMemory(['A']);
    memory.append({ names: ['A'], times: [1, 2, 3, 4, 5, 6], values: [[10, 20, 30, 40, 50, 60]] });

    const part = memory.slice(2.5, 4.5);

    expect(part.times).toEqual([2, 3, 4, 5]);
    expect(part.values('A')).toEqual([20, 30, 40, 50]);
    // It is a copy: what is recorded later does not reach it.
    memory.append({ names: ['A'], times: [7], values: [[70]] });
    expect(part.end).toBe(5);
    expect(memory.slice(0, 1.5).times).toEqual([1, 2]);
    expect(memory.slice(6.5, 9).times).toEqual([6, 7]);
  });

  it('drops the oldest samples once it holds very many', () => {
    const memory = new TraceMemory(['A']);
    const block = 100_000;
    for (let n = 0; n < 6; n++) {
      const times = Array.from({ length: block }, (_, k) => n * block + k + 1);
      memory.append({ names: ['A'], times, values: [times] });
    }

    expect(memory.times.length).toBeLessThanOrEqual(500_000);
    expect(memory.end).toBe(600_000);
    expect(memory.values('A').length).toBe(memory.times.length);
    expect(memory.values('A')[0]).toBe(memory.start);
  });
});

describe('reading a trace', () => {
  const times = [0, 1, 2, 4];
  const values = [0, 10, 0, -20];

  it('reads between samples along the straight line that joins them', () => {
    expect(valueAt(times, values, 0.5)).toBe(5);
    expect(valueAt(times, values, 3)).toBe(-10);
    expect(valueAt(times, values, 2)).toBe(0);
    // Outside what was recorded there is only the nearest sample.
    expect(valueAt(times, values, -1)).toBe(0);
    expect(valueAt(times, values, 9)).toBe(-20);
  });

  it('finds the last crossing of a level in a direction', () => {
    const wave = sampled((t) => Math.sin(2 * Math.PI * 10 * t), 0.5, 0.001);
    const [trace = []] = wave.values;

    const rising = lastCrossing(wave.times, trace, 0, 'rising', 0, 0.45);
    const falling = lastCrossing(wave.times, trace, 0, 'falling', 0, 0.46);
    const high = lastCrossing(wave.times, trace, 0.5, 'rising', 0, 0.45);

    // Rising through zero every 0.1 s; falling half a period later.
    expect(rising).toBeCloseTo(0.4, 5);
    expect(falling).toBeCloseTo(0.45, 4);
    // sin = 0.5 a twelfth of a period after the zero crossing.
    expect(high).toBeCloseTo(0.4 + 0.1 / 12, 4);
    expect(lastCrossing(wave.times, trace, 2, 'rising', 0, 0.45)).toBeUndefined();
    expect(lastCrossing(wave.times, trace, 0, 'rising', 0.41, 0.45)).toBeUndefined();
  });
});

describe('sweep', () => {
  const memoryOf = (chunk: TraceChunk): TraceMemory => {
    const memory = new TraceMemory(chunk.names);
    memory.append(chunk);
    return memory;
  };
  const settings = {
    secondsPerDivision: 0.01,
    source: 'A',
    level: 0,
    edge: 'rising',
    mode: 'auto',
  } as const;

  it('starts a fifth of the screen before the last trigger that has its whole sweep behind it', () => {
    const memory = memoryOf(sampled((t) => Math.sin(2 * Math.PI * 20 * t), 1, 0.0005));

    const sweep = findSweep(memory, settings);

    // The screen is 0.1 s wide: the trigger must be at least 0.08 s before the end.
    expect(sweep?.triggeredAt).toBeCloseTo(0.9, 4);
    expect(sweep?.from).toBeCloseTo(0.88, 4);
    expect(sweep?.to).toBeCloseTo(0.98, 4);
    // On the screen the trace passes the level, going up, at the trigger position.
    expect(valueAt(memory.times, memory.values('A'), sweep?.triggeredAt ?? 0)).toBeCloseTo(0, 3);
  });

  it('in auto mode shows the latest stretch when nothing triggers; in normal mode it waits', () => {
    const memory = memoryOf(sampled(() => 3, 1, 0.001));

    const auto = findSweep(memory, settings);
    const normal = findSweep(memory, { ...settings, mode: 'normal' });

    expect(auto?.triggeredAt).toBeUndefined();
    expect(auto?.to).toBe(memory.end);
    expect((auto?.to ?? 0) - (auto?.from ?? 0)).toBeCloseTo(0.1, 9);
    expect(normal).toBeUndefined();
  });

  it('rolls on a slow time base', () => {
    const memory = memoryOf(sampled((t) => Math.sin(2 * Math.PI * 2 * t), 5, 0.001));

    const sweep = findSweep(memory, { ...settings, secondsPerDivision: 0.2 });

    expect(sweep).toEqual({ from: (memory.end ?? 0) - 2, to: memory.end });
  });

  it('has nothing to show before anything was recorded', () => {
    expect(findSweep(new TraceMemory(['A']), settings)).toBeUndefined();
  });

  it('writes a sweep as a table, time counted from its start', () => {
    const memory = new TraceMemory(['CH1', 'CH2']);
    memory.append({
      names: ['CH1', 'CH2'],
      times: [0.5, 1, 1.25, 1.5, 2],
      values: [
        [1, 2, 3, 4, 5],
        [0, -0.5, -1, -1.5, -2],
      ],
    });

    expect(sweepCsv(memory, ['CH1', 'CH2'], { from: 1, to: 1.5 })).toBe(
      'time_s,CH1,CH2\n0,2,-0.5\n0.25,3,-1\n0.5,4,-1.5\n',
    );
  });

  it('offers scales in steps of 1, 2 and 5', () => {
    expect(scaleSteps(0.01, 5)).toEqual([0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5]);
    expect(scaleSteps(20e-6, 100e-6)).toEqual([20e-6, 50e-6, 100e-6]);
  });
});

describe('measurements', () => {
  const of = (fn: (t: number) => number, seconds: number, step: number) => {
    const chunk = sampled(fn, seconds, step);
    const result = measureTrace(chunk.times, chunk.values[0] ?? [], 0, seconds);
    if (result === undefined) throw new Error('nothing measured');
    return result;
  };

  it('measures a sine: frequency, peak to peak, RMS, mean and duty', () => {
    // 1.5 V of offset, 2 V of amplitude, 50 Hz, sampled about forty times a period.
    const result = of((t) => 1.5 + 2 * Math.sin(2 * Math.PI * 50 * t + 0.4), 0.2, 0.0005);

    expect(result.frequency).toBeCloseTo(50, 2);
    expect(result.period).toBeCloseTo(0.02, 6);
    expect(result.peakToPeak).toBeCloseTo(4, 2);
    expect(result.max).toBeCloseTo(3.5, 2);
    expect(result.min).toBeCloseTo(-0.5, 2);
    expect(result.mean).toBeCloseTo(1.5, 2);
    expect(result.rms).toBeCloseTo(Math.sqrt(1.5 ** 2 + 2), 2);
    expect(result.duty).toBeCloseTo(0.5, 2);
    expect(result.cycles).toBe(9);
  });

  it('measures the duty cycle of a pulse train', () => {
    const result = of((t) => ((t * 100) % 1 < 0.25 ? 5 : 0), 0.1, 0.00002);

    expect(result.frequency).toBeCloseTo(100, 0);
    expect(result.duty).toBeCloseTo(0.25, 2);
    expect(result.peakToPeak).toBeCloseTo(5, 6);
    expect(result.mean).toBeCloseTo(1.25, 1);
    expect(result.rms).toBeCloseTo(2.5, 1);
  });

  it('gives no frequency for a level that does not repeat', () => {
    const flat = of(() => 3.3, 0.1, 0.001);
    const ramp = of((t) => 10 * t, 0.1, 0.001);

    expect(flat).toMatchObject({ min: 3.3, max: 3.3, peakToPeak: 0, cycles: 0 });
    expect(flat.mean).toBeCloseTo(3.3, 12);
    expect(flat.rms).toBeCloseTo(3.3, 12);
    expect(flat.frequency).toBeUndefined();
    expect(ramp.frequency).toBeUndefined();
    expect(ramp.cycles).toBe(0);
    expect(ramp.mean).toBeCloseTo(0.5, 2);
  });

  it('does not take the ripple on a flat top for a period', () => {
    const result = of(
      (t) => (Math.sin(2 * Math.PI * 10 * t) > 0 ? 1 : -1) + 0.05 * Math.sin(2 * Math.PI * 900 * t),
      0.5,
      0.0001,
    );

    expect(result.frequency).toBeCloseTo(10, 1);
    // Rising through the middle at 0.1, 0.2, 0.3 and 0.4 s: three whole periods.
    expect(result.cycles).toBe(3);
  });

  it('needs at least two samples', () => {
    expect(measureTrace([0, 1, 2], [1, 2, 3], 5, 6)).toBeUndefined();
    expect(measureTrace([0, 1, 2], [1, 2, 3], 0.5, 1.2)).toBeUndefined();
    expect(measureTrace([], [], 0, 1)).toBeUndefined();
  });
});

// ----- the run loop -----

class TestHost implements SimulationHost {
  time = 0;
  readonly frames: Frame[] = [];
  private queue: (() => void)[] = [];

  now(): number {
    return this.time;
  }

  post(message: Frame): void {
    this.frames.push(message);
  }

  defer(callback: () => void): void {
    this.queue.push(callback);
  }

  pass(ms: number, every = 4): void {
    const end = this.time + ms;
    while (this.time < end) {
      this.time = Math.min(end, this.time + every);
      const due = this.queue;
      this.queue = [];
      for (const callback of due) callback();
    }
  }
}

describe('the run loop and the instruments', () => {
  it('hands over every sample of the oscilloscope with the frames, each once', () => {
    const project = lowPass({ frequency: 200 });
    const host = new TestHost();
    const server = new SimulationServer(host);
    server.receive({
      type: 'definitions',
      definitions: project.parts.map((part) => definitionOf(part.partId)),
    });
    server.receive({ type: 'project', project });
    expect(host.frames.at(-1)?.traces).toEqual({});

    server.receive({ type: 'run' });
    host.pass(500);

    const memory = new TraceMemory(['CH1', 'CH2', 'CH3', 'CH4']);
    let samples = 0;
    for (const frame of host.frames) {
      const chunk = frame.traces.OSC1;
      if (chunk === undefined) continue;
      // Each frame continues where the one before stopped.
      expect(chunk.times[0]).toBeGreaterThan(memory.end ?? -1);
      memory.append(chunk);
      samples += chunk.times.length;
    }
    expect(memory.times.length).toBe(samples);
    expect(memory.end).toBeCloseTo(host.frames.at(-1)?.snapshot?.time ?? 0, 9);
    // A 200 Hz sine needs at least forty steps a period: 8000 a second.
    expect(samples).toBeGreaterThan(3500);
    const result = measureTrace(memory.times, memory.values('CH1'), 0.1, 0.5);
    expect(result?.frequency).toBeCloseTo(200, 0);

    // After a reset the recording starts again from the beginning.
    server.receive({ type: 'reset' });
    server.receive({ type: 'run' });
    host.pass(100);
    const afterReset = host.frames.at(-1)?.traces.OSC1;
    expect(afterReset?.times[0]).toBeLessThan(0.2);
  });
});
