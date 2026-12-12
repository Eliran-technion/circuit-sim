import { Circuit, GROUND, MnaSolver, Resistor, VoltageSource } from '@circuit-sim/core';
import { describe, expect, it } from 'vitest';
import { minimalPart, mustLoad, readLibraryPart } from '../tests/support/library.ts';
import { formatQuantity, quantityName } from './format.ts';
import { PartInstance, PartRuntimeError } from './model/instance.ts';
import { ELEMENT_TYPE_NAMES, elementType } from './model/registry.ts';
import { RuleMonitor } from './rules.ts';
import { runSelfTests } from './selftest.ts';
import type { PartDefinition, SelfTest } from './types.ts';
import { findJsonSyntaxProblem } from './validation/json-syntax.ts';

/** Puts a library part between a 5 V source (through `series` ohms) and ground. */
function onBench(
  id: string,
  pins: [string, string],
  options: {
    series?: number;
    volts?: number;
    props?: Record<string, number>;
    controls?: Record<string, number | boolean>;
  } = {},
) {
  const circuit = new Circuit();
  circuit.add(new VoltageSource('V1', ['vcc', GROUND], { v: options.volts ?? 5 }));
  circuit.add(new Resistor('RS', ['vcc', 'top'], { r: options.series ?? 1 }));
  const instance = new PartInstance(mustLoad(readLibraryPart(id)), {
    instanceId: 'U1',
    nodeOf: (pin) => (pin === pins[0] ? 'top' : pin === pins[1] ? GROUND : `U1.${pin}`),
    ...(options.props === undefined ? {} : { props: options.props }),
    ...(options.controls === undefined ? {} : { controls: options.controls }),
  });
  instance.attach(circuit);
  return { circuit, instance, solver: new MnaSolver(circuit) };
}

describe('PartInstance', () => {
  it('builds the engine elements of the model, named after the instance', () => {
    const { instance, circuit } = onBench('capacitor-electrolytic', ['+', '-']);

    expect(instance.elements.map((element) => element.id)).toEqual(['U1/esr', 'U1/c']);
    expect(instance.elements.map((element) => element.kind)).toEqual(['resistor', 'capacitor']);
    expect(circuit.has('U1/esr')).toBe(true);
    // Pins map to the circuit's nodes; internal nodes get a name private to the instance.
    expect(instance.node('+')).toBe('top');
    expect(instance.node('plate')).toBe('U1/plate');
  });

  it('starts from the defaults and takes overrides', () => {
    const defaults = onBench('resistor', ['1', '2']).instance;
    const custom = onBench('resistor', ['1', '2'], { props: { resistance: 220 } }).instance;

    expect(defaults.prop).toEqual({ resistance: 1000, powerRating: 0.25 });
    expect(custom.prop).toEqual({ resistance: 220, powerRating: 0.25 });
  });

  it('follows a property edited while the simulation runs', () => {
    const { instance, solver } = onBench('resistor', ['1', '2'], { series: 1000 });
    solver.advanceTo(1e-3);
    expect(solver.voltage('top')).toBeCloseTo(2.5, 6);

    instance.setProperty('resistance', 3000);
    solver.advanceTo(2e-3);

    expect(solver.voltage('top')).toBeCloseTo(3.75, 6);
  });

  it('follows a control moved while the simulation runs: a potentiometer', () => {
    const { instance, solver } = onBench('potentiometer', ['3', '1'], { series: 0.001 });
    const wiper = (): number => solver.voltage('U1.2');
    solver.advanceTo(1e-3);
    expect(wiper()).toBeCloseTo(2.5, 3);

    instance.setControl('position', 0.9);
    solver.advanceTo(2e-3);
    expect(wiper()).toBeCloseTo(4.5, 3);

    instance.setControl('position', 0);
    solver.advanceTo(3e-3);
    // The track never goes below 1 ohm, so the wiper is a hair above the end.
    expect(wiper()).toBeGreaterThan(0);
    expect(wiper()).toBeLessThan(0.001);
  });

  it('follows a control that flips switches: a push button', () => {
    const { instance, solver } = onBench('push-button-6mm', ['1L', '2L'], { series: 1000 });
    const current = (): number => instance.pinCurrent('1L');
    solver.advanceTo(1e-3);
    expect(Math.abs(current())).toBeLessThan(1e-6);

    instance.setControl('pressed', true);
    solver.advanceTo(2e-3);
    expect(current()).toBeCloseTo(0.005, 6);

    instance.setControl('pressed', false);
    solver.advanceTo(3e-3);
    expect(Math.abs(current())).toBeLessThan(1e-6);
  });

  it('reports the current into each pin and the power of the whole part', () => {
    const { instance, solver } = onBench('led-5mm-red', ['A', 'K'], { series: 150 });
    solver.solveDc();

    expect(instance.pinCurrent('A')).toBeGreaterThan(0.017);
    expect(instance.pinCurrent('K')).toBeCloseTo(-instance.pinCurrent('A'), 12);
    expect(instance.power()).toBeCloseTo(solver.voltage('top') * instance.pinCurrent('A'), 9);
  });

  it('gives its own expressions their scope', () => {
    const { instance, solver } = onBench('led-5mm-red', ['A', 'K'], { series: 150 });
    solver.solveDc();
    const scope = instance.scope(solver);
    const binding = instance.part.bindings[0]?.expr;

    expect(scope.voltage?.('A', 'K')).toBeCloseTo(solver.voltage('top'), 12);
    expect(scope.current?.('A')).toBe(instance.pinCurrent('A'));
    // 20 mA is full brightness: the glow is at its 0.85 ceiling.
    expect(binding?.number(scope)).toBeCloseTo(0.85, 2);
  });

  it('rebuilds an element whose parameter cannot be changed in place', () => {
    const definition = minimalPart();
    definition.model = {
      kind: 'subcircuit',
      elements: [{ id: 'd', type: 'diode', nodes: ['A', 'B'], params: { rs: 'prop.resistance' } }],
    };
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['a', GROUND], { v: 5 }));
    const instance = new PartInstance(mustLoad(definition), {
      instanceId: 'D1',
      props: { resistance: 100 },
      nodeOf: (pin) => (pin === 'A' ? 'a' : GROUND),
    });
    instance.attach(circuit);
    const solver = new MnaSolver(circuit);
    solver.advanceTo(1e-3);
    const before = instance.pinCurrent('A');
    const original = instance.elements[0];

    instance.setProperty('resistance', 1000);
    solver.advanceTo(2e-3);

    expect(instance.elements[0]).not.toBe(original);
    expect(circuit.size).toBe(2);
    expect(instance.pinCurrent('A')).toBeLessThan(before / 5);
  });

  it('drives a behavioral element from a control without rebuilding it', () => {
    const definition = minimalPart();
    definition.model = {
      kind: 'subcircuit',
      elements: [
        { id: 'load', type: 'resistor', nodes: ['A', 'B'], params: { r: 1000 } },
        {
          id: 'sink',
          type: 'bsource',
          nodes: ['A', 'B'],
          params: { mode: 'current', expr: "V('A', 'B') * ctl.level / 1000" },
        },
      ],
    };
    const circuit = new Circuit();
    circuit.add(new VoltageSource('V1', ['vcc', GROUND], { v: 6 }));
    circuit.add(new Resistor('RS', ['vcc', 'a'], { r: 1000 }));
    const instance = new PartInstance(mustLoad(definition), {
      instanceId: 'U1',
      controls: { level: 0 },
      nodeOf: (pin) => (pin === 'A' ? 'a' : GROUND),
    });
    instance.attach(circuit);
    const solver = new MnaSolver(circuit);
    solver.advanceTo(1e-3);
    expect(solver.voltage('a')).toBeCloseTo(3, 6);

    // At level 1 the source draws as much as the resistor: the part looks like 500 ohms.
    instance.setControl('level', 1);
    solver.advanceTo(2e-3);
    expect(solver.voltage('a')).toBeCloseTo(2, 6);
  });

  it('can be taken out of the circuit again', () => {
    const { instance, circuit } = onBench('resistor', ['1', '2']);
    expect(circuit.size).toBe(3);

    instance.detach();

    expect(circuit.size).toBe(2);
    expect(() => {
      instance.detach();
    }).not.toThrow();
  });

  it.each<[string, () => unknown, string]>([
    [
      'an unknown property',
      () => onBench('resistor', ['1', '2'], { props: { ohms: 1 } }),
      'the part has no property "ohms"',
    ],
    [
      'a property out of range',
      () => onBench('resistor', ['1', '2'], { props: { resistance: 0 } }),
      'property "resistance" must be between 0.1 and 100000000, got 0',
    ],
    [
      'an unknown control',
      () => onBench('potentiometer', ['1', '3'], { controls: { angle: 1 } }),
      'the part has no control "angle"',
    ],
    [
      'a control of the wrong kind',
      () => onBench('push-button-6mm', ['1L', '2L'], { controls: { pressed: 1 } }),
      'control "pressed" must be true or false, got 1',
    ],
  ])('rejects %s', (_, build, message) => {
    expect(build).toThrow(PartRuntimeError);
    expect(build).toThrow(message);
  });

  it('rejects a bad value at run time and keeps the old one', () => {
    const { instance } = onBench('potentiometer', ['3', '1']);

    expect(() => {
      instance.setControl('position', 1.5);
    }).toThrow('control "position" must be between 0 and 1, got 1.5');
    expect(instance.ctl.position).toBe(0.5);
    expect(() => {
      instance.setControl('speed', 1);
    }).toThrow('the part has no control "speed"');
  });

  it('explains which element a nonsensical parameter belongs to, and rolls back', () => {
    const definition = minimalPart();
    definition.properties![0]!.min = -10;
    const instance = new PartInstance(mustLoad(definition), {
      instanceId: 'R7',
      nodeOf: (pin) => pin,
    });

    expect(() => {
      instance.setProperty('resistance', -5);
    }).toThrow(
      'R7: element "resistor1" (resistor): R7/resistor1: resistance must be a positive finite number, got -5',
    );
    expect(instance.prop.resistance).toBe(1000);
  });

  it('refuses to be attached twice', () => {
    const { instance } = onBench('resistor', ['1', '2']);
    expect(() => {
      instance.attach(new Circuit());
    }).toThrow('U1 is already in a circuit');
  });
});

describe('PartInstance: sources set by controls (format 1.2)', () => {
  function withModel(elements: PartDefinition['model'] & { kind: 'subcircuit' }) {
    const definition = { ...minimalPart(), schemaVersion: '1.2', model: elements };
    definition.controls = [
      ...(definition.controls ?? []),
      { id: 'frequency', label: 'Frequency', type: 'slider', min: 1, max: 1e5, default: 1000 },
    ];
    const circuit = new Circuit();
    const instance = new PartInstance(mustLoad(definition), {
      instanceId: 'G1',
      nodeOf: (pin) => (pin === 'A' ? 'out' : GROUND),
    });
    instance.attach(circuit);
    const load = circuit.add(new Resistor('RL', ['out', GROUND], { r: 1000 }));
    return { instance, load, solver: new MnaSolver(circuit) };
  }

  it('retunes a signal source in place when its controls move', () => {
    const { instance, solver } = withModel({
      kind: 'subcircuit',
      elements: [
        {
          id: 'gen',
          type: 'vsource',
          nodes: ['A', 'B'],
          params: {
            waveform: { type: 'square', amplitude: 'ctl.level * 4', frequency: 'ctl.frequency' },
          },
        },
      ],
    });
    const [source] = instance.elements;
    // Half a millisecond into a 1 kHz square of ±2 V: still in its high half.
    solver.advanceTo(0.4e-3);
    expect(solver.voltage('out')).toBeCloseTo(2, 6);

    instance.setControl('level', 1);
    instance.setControl('frequency', 100);
    solver.advanceTo(2e-3);

    // The same element, now ±4 V at 100 Hz: 2 ms in, it is still high.
    expect(instance.elements[0]).toBe(source);
    expect(solver.voltage('out')).toBeCloseTo(4, 6);
    solver.advanceTo(7e-3);
    expect(solver.voltage('out')).toBeCloseTo(-4, 6);
  });

  it('refuses a control value that makes no waveform, and keeps the old one', () => {
    const { instance, solver } = withModel({
      kind: 'subcircuit',
      elements: [
        {
          id: 'gen',
          type: 'vsource',
          nodes: ['A', 'B'],
          params: {
            waveform: { type: 'sine', amplitude: 1, frequency: 'ctl.frequency * ctl.level' },
          },
        },
      ],
    });

    expect(() => {
      instance.setControl('level', 0);
    }).toThrow(PartRuntimeError);
    expect(instance.ctl.level).toBe(0.5);
    solver.advanceTo(0.5e-3);
    // 500 Hz, a quarter of a period in: at its peak.
    expect(solver.voltage('out')).toBeCloseTo(1, 3);
  });

  it('turns the knobs and the output switch of a supply', () => {
    const { instance, solver } = withModel({
      kind: 'subcircuit',
      elements: [
        {
          id: 'reg',
          type: 'supply',
          nodes: ['A', 'B'],
          params: { v: 'ctl.level * 30', ilimit: 0.005, on: 'ctl.enabled' },
        },
      ],
    });
    const [supply] = instance.elements;
    solver.advanceTo(1e-3);
    // Set to 15 V, limited to 5 mA into 1 kΩ: 5 V.
    expect(solver.voltage('out')).toBeCloseTo(5, 6);
    expect(instance.pinCurrent('A')).toBeCloseTo(-0.005, 9);

    instance.setControl('level', 0.1);
    solver.advanceTo(2e-3);
    expect(solver.voltage('out')).toBeCloseTo(3, 3);

    instance.setControl('enabled', false);
    solver.advanceTo(3e-3);
    expect(solver.voltage('out')).toBeCloseTo(0, 6);
    expect(instance.elements[0]).toBe(supply);
  });
});

describe('element registry', () => {
  it('knows every primitive of SPEC 6.2', () => {
    expect(ELEMENT_TYPE_NAMES).toEqual([
      'resistor',
      'capacitor',
      'inductor',
      'vsource',
      'isource',
      'supply',
      'diode',
      'bjt',
      'mosfet',
      'switch',
      'vcvs',
      'vccs',
      'cccs',
      'ccvs',
      'opamp',
      'driver',
      'bsource',
    ]);
    expect(elementType('resistor')?.pins).toEqual(['1', '2']);
    expect(elementType('nope')).toBeUndefined();
  });

  it('builds a working element of every type from part-file parameters', () => {
    const elements: PartDefinition['model'] = {
      kind: 'subcircuit',
      elements: [
        {
          type: 'vsource',
          nodes: ['A', 'B'],
          params: { waveform: { type: 'sine', amplitude: 1, frequency: 50 } },
        },
        { type: 'isource', nodes: ['A', 'B'], params: { i: 0.001 } },
        { type: 'resistor', nodes: ['A', 'n1'], params: { r: 100 } },
        { type: 'capacitor', nodes: ['n1', 'B'], params: { c: 1e-6, ic: 1 } },
        { type: 'inductor', nodes: ['A', 'n2'], params: { l: 1e-3 } },
        { type: 'diode', nodes: ['n2', 'B'], params: { is: 1e-12, n: 1.5, rs: 1, bv: 50 } },
        { type: 'bjt', nodes: ['A', 'n1', 'B'], params: { type: 'pnp', bf: 200 } },
        {
          type: 'mosfet',
          nodes: ['A', 'n1', 'B'],
          params: { type: 'pmos', vto: 1.5, kp: 0.2, bodyDiode: false },
        },
        {
          type: 'mosfet',
          nodes: ['A', 'n2', 'B'],
          params: { type: 'nmos', bodyDiode: { is: 1e-11, n: 1.2 } },
        },
        { type: 'switch', nodes: ['A', 'B'], params: { ron: 1, roff: 1e6, closed: 'ctl.enabled' } },
        { type: 'vcvs', nodes: ['n3', 'B', 'A', 'B'], params: { gain: 2 } },
        { type: 'vccs', nodes: ['n3', 'B', 'A', 'B'], params: { gm: 0.001 } },
        { type: 'cccs', nodes: ['n3', 'B', 'n4', 'B'], params: { gain: 1 } },
        { type: 'ccvs', nodes: ['n5', 'B', 'n4', 'n3'], params: { r: 10 } },
        { type: 'resistor', nodes: ['n5', 'B'], params: { r: 100 } },
        { type: 'opamp', nodes: ['A', 'n6', 'n6'], params: { gain: 1e4 } },
        { type: 'opamp', nodes: ['A', 'n7', 'n7', 'A', 'B'], params: { dropHigh: 1 } },
        { type: 'driver', nodes: ['n8', 'A', 'B'], params: { rHigh: 30, level: 'low' } },
        { type: 'resistor', nodes: ['n8', 'n6'], params: { r: 100 } },
        { type: 'resistor', nodes: ['n7', 'B'], params: { r: 100 } },
      ],
    };
    const part = mustLoad({ ...minimalPart(), model: elements });
    const instance = new PartInstance(part, { instanceId: 'X', nodeOf: (pin) => pin });

    expect(instance.elements.map((element) => element.kind)).toEqual([
      'vsource',
      'isource',
      'resistor',
      'capacitor',
      'inductor',
      'diode',
      'bjt',
      'mosfet',
      'mosfet',
      'switch',
      'vcvs',
      'vccs',
      'cccs',
      'ccvs',
      'resistor',
      'opamp',
      'opamp',
      'digital-driver',
      'resistor',
      'resistor',
    ]);
  });
});

describe('RuleMonitor', () => {
  it('raises a runtime rule with real numbers once its condition holds', () => {
    const { instance, solver } = onBench('led-5mm-red', ['A', 'K'], { series: 1 });
    const monitor = new RuleMonitor(instance, () => instance.scope(solver));
    const raisedAt: number[] = [];
    while (solver.time < 0.1) {
      solver.step(0.1);
      if (monitor.step(solver.time).length > 0) raisedAt.push(solver.time);
    }
    const issue = monitor.raised.get('LED-OVERCURRENT');

    // The 50 ms average crosses 30 mA a few milliseconds in, and the issue is raised once.
    expect(raisedAt).toHaveLength(1);
    expect(raisedAt[0]).toBeGreaterThan(0.001);
    expect(raisedAt[0]).toBeLessThan(0.01);
    expect(issue?.ruleId).toBe('LED-OVERCURRENT');
    expect(issue?.severity).toBe('error');
    expect(issue?.phase).toBe('runtime');
    expect(issue?.targets.parts).toEqual(['U1']);
    expect(issue?.targets.pins).toEqual([{ instanceId: 'U1', pinId: 'A' }]);
    expect(issue?.measured?.quantity).toBe('current');
    expect(issue?.measured?.unit).toBe('A');
    expect(issue?.measured?.limit).toBe(0.03);
    expect(issue?.measured?.value).toBeGreaterThan(0.3);
    expect(issue?.explanation).toMatch(
      /^The LED is carrying \d+ mA \(limit 30 mA\)\. It will overheat and fail\.$/,
    );
    expect(monitor.active.map((active) => active.ruleId)).toEqual(['LED-OVERCURRENT']);
    expect(monitor.activeFor('LED-OVERCURRENT', solver.time)).toBeGreaterThan(0.09);
  });

  it('stays quiet in a healthy circuit', () => {
    const { instance, solver } = onBench('led-5mm-red', ['A', 'K'], { series: 150 });
    const monitor = new RuleMonitor(instance, () => instance.scope(solver));
    while (solver.time < 0.1) {
      solver.step(0.1);
      monitor.step(solver.time);
    }

    expect(monitor.raised.size).toBe(0);
    expect(monitor.active).toEqual([]);
    expect(monitor.activeFor('LED-OVERCURRENT', solver.time)).toBe(0);
  });

  it('takes a limit written as an expression from the instance', () => {
    const { instance, solver } = onBench('resistor', ['1', '2'], {
      volts: 12,
      series: 0.001,
      props: { resistance: 100, powerRating: 1 },
    });
    const monitor = new RuleMonitor(instance, () => instance.scope(solver));
    while (solver.time < 0.1) {
      solver.step(0.1);
      monitor.step(solver.time);
    }
    const issue = monitor.raised.get('RESISTOR-OVERPOWER');

    expect(issue?.measured?.limit).toBe(1);
    expect(issue?.explanation).toContain('is dissipating 1.44 W, but it is rated for 1 W');
  });

  it('clears an issue when its condition stops holding, but remembers it was raised', () => {
    const { instance, solver, circuit } = onBench('capacitor-ceramic', ['1', '2'], {
      volts: 12,
      series: 100,
      props: { voltageRating: 6.3 },
    });
    const monitor = new RuleMonitor(instance, () => instance.scope(solver));
    const run = (until: number): void => {
      while (solver.time < until) {
        solver.step(until);
        monitor.step(solver.time);
      }
    };
    run(1e-3);
    expect(monitor.active).toHaveLength(1);

    (circuit.get('V1') as VoltageSource).setVoltage(3);
    run(2e-3);

    expect(monitor.active).toEqual([]);
    expect(monitor.raised.has('CAP-OVERVOLTAGE')).toBe(true);
  });

  it('checks static rules against the wiring, without simulating', () => {
    const definition = minimalPart();
    definition.rules = [
      {
        id: 'NO-SUPPLY',
        severity: 'warning',
        phase: 'static',
        when: "!netHasType('A', 'power_out') || floating('B')",
        title: 'Not powered',
        explanation: 'Pin A is not on a supply net.',
        suggestion: 'Connect pin A to a supply.',
      },
    ];
    const instance = new PartInstance(mustLoad(definition), {
      instanceId: 'U1',
      nodeOf: (pin) => pin,
    });
    const wired = {
      netHasType: () => true,
      floating: () => false,
      connected: () => true,
      driven: () => true,
    };
    const unwired = { ...wired, netHasType: () => false };

    expect(new RuleMonitor(instance, () => wired).checkStatic()).toEqual([]);
    const issues = new RuleMonitor(instance, () => unwired).checkStatic();
    expect(issues.map((issue) => issue.ruleId)).toEqual(['NO-SUPPLY']);
    expect(issues[0]?.phase).toBe('static');
    expect(issues[0]?.measured).toBeUndefined();
  });
});

describe('runSelfTests', () => {
  const ohm: SelfTest = {
    name: 'Ohm',
    circuit: {
      parts: [
        { ref: 'V1', primitive: 'vsource', params: { v: 5 } },
        { ref: 'DUT', self: true },
      ],
      nets: [
        ['V1.+', 'DUT.A'],
        ['DUT.B', 'V1.-'],
      ],
    },
    runFor: 0,
    expect: [{ expr: "I('DUT.A')", min: 0.0049, max: 0.0051 }],
  };
  const withTest = (test: SelfTest, change: (part: PartDefinition) => void = () => undefined) => {
    const part = minimalPart();
    change(part);
    part.selfTests = [test];
    return runSelfTests(mustLoad(part));
  };

  it('passes when the expectations hold, and says what it measured', () => {
    expect(withTest(ohm)).toEqual([
      {
        name: 'Ohm',
        status: 'passed',
        expectations: [
          {
            subject: "I('DUT.A')",
            passed: true,
            detail: 'is 0.005, expected between 0.0049 and 0.0051',
          },
        ],
        issues: [],
      },
    ]);
  });

  it('fails when a value is out of range, and says by how much', () => {
    const [result] = withTest({
      ...ohm,
      expect: [
        { expr: "I('DUT.A')", min: 0.01 },
        { expr: "V('DUT.A')", max: 3 },
      ],
    });

    expect(result?.status).toBe('failed');
    expect(result?.expectations).toEqual([
      { subject: "I('DUT.A')", passed: false, detail: 'is 0.005, expected at least 0.01' },
      { subject: "V('DUT.A')", passed: false, detail: 'is 5, expected at most 3' },
    ]);
  });

  it('reads pins of the part under test with or without its ref, and pins of the primitives', () => {
    const [result] = withTest({
      ...ohm,
      expect: [
        { expr: "V('A', 'B')", min: 4.99, max: 5.01 },
        { expr: "V('V1.+', 'V1.-')", min: 4.99, max: 5.01 },
        { expr: "I('V1.+')", min: -0.0051, max: -0.0049 },
        { expr: 'P()', min: 0.0249, max: 0.0251 },
        { expr: 'prop.resistance', min: 1000, max: 1000 },
      ],
    });

    expect(result?.status).toBe('passed');
  });

  it('applies the properties and controls the test asks for', () => {
    const [result] = withTest({
      ...ohm,
      circuit: {
        ...ohm.circuit,
        parts: [ohm.circuit.parts[0]!, { ref: 'DUT', self: true, props: { resistance: 250 } }],
      },
      controls: { level: 0.2 },
      expect: [
        { expr: "I('DUT.A')", min: 0.0199, max: 0.0201 },
        { expr: 'ctl.level', min: 0.2, max: 0.2 },
      ],
    });

    expect(result?.status).toBe('passed');
  });

  it('checks expectations about issues in both directions', () => {
    const rule = {
      id: 'TOO-MUCH',
      severity: 'error' as const,
      phase: 'runtime' as const,
      when: "I('A') > 0.001",
      title: 'Too much',
      explanation: 'Too much.',
      suggestion: 'Less.',
    };
    const results = withTest(
      {
        ...ohm,
        expect: [
          { issue: 'TOO-MUCH', present: true },
          { issue: 'TOO-MUCH', present: false },
        ],
      },
      (part) => (part.rules = [rule]),
    );

    expect(results[0]?.status).toBe('failed');
    expect(results[0]?.expectations).toEqual([
      { subject: 'issue TOO-MUCH', passed: true, detail: 'was raised, expected it to be raised' },
      { subject: 'issue TOO-MUCH', passed: false, detail: 'was raised, expected no such issue' },
    ]);
    expect(results[0]?.issues.map((issue) => issue.ruleId)).toEqual(['TOO-MUCH']);
  });

  it('runs a transient from an unpowered circuit and uses a ground when the test has one', () => {
    const part = minimalPart();
    part.model = {
      kind: 'subcircuit',
      elements: [{ type: 'capacitor', nodes: ['A', 'B'], params: { c: 1e-6 } }],
    };
    part.selfTests = [
      {
        name: 'RC',
        circuit: {
          parts: [
            { ref: 'V1', primitive: 'vsource', params: { v: 5 } },
            { ref: 'R1', primitive: 'resistor', params: { r: 1000 } },
            { ref: 'G', primitive: 'ground' },
            { ref: 'DUT', self: true },
          ],
          nets: [
            ['V1.+', 'R1.1'],
            ['R1.2', 'DUT.A'],
            ['DUT.B', 'V1.-', 'G.gnd'],
          ],
        },
        runFor: 0.001,
        expect: [
          { expr: "V('DUT.A')", min: 3.13, max: 3.19 },
          { expr: 't()', min: 0.001, max: 0.001 },
        ],
      },
    ];

    expect(runSelfTests(mustLoad(part))[0]?.status).toBe('passed');
  });

  it('reports a circuit that cannot be solved as an error, with the reason', () => {
    const [result] = withTest({
      ...ohm,
      circuit: {
        parts: [
          { ref: 'V1', primitive: 'vsource', params: { v: 5 } },
          { ref: 'V2', primitive: 'vsource', params: { v: 3 } },
          { ref: 'DUT', self: true },
        ],
        nets: [
          ['V1.+', 'V2.+', 'DUT.A'],
          ['V1.-', 'V2.-', 'DUT.B'],
        ],
      },
    });

    expect(result?.status).toBe('error');
    expect(result?.message).toContain(
      'the test circuit could not be solved: Ideal voltage sources form a loop.',
    );
  });

  it('reports a part that cannot be built as an error', () => {
    const [result] = withTest(
      ohm,
      (part) =>
        (part.model = {
          kind: 'subcircuit',
          elements: [
            { type: 'resistor', nodes: ['A', 'B'], params: { r: 'prop.resistance - 1000' } },
          ],
        }),
    );

    expect(result?.status).toBe('error');
    expect(result?.message).toContain('resistance must be a positive finite number, got 0');
  });

  it('leaves a part with a script to the runner that has a sandbox', () => {
    const [result] = withTest(
      ohm,
      (part) =>
        (part.model = {
          kind: 'behavioral',
          language: 'js',
          source: 'export default { init() {} }',
        }),
    );

    expect(result?.status).toBe('unsupported');
    expect(result?.message).toMatch(/runSelfTestsAsync/);
  });

  it('returns nothing for a part without self-tests', () => {
    expect(runSelfTests(mustLoad(minimalPart()))).toEqual([]);
  });
});

describe('formatQuantity', () => {
  it.each([
    [0.062, 'A', '62 mA'],
    [0.03, 'A', '30 mA'],
    [1.44, 'W', '1.44 W'],
    [4700, 'Ω', '4.7 kΩ'],
    [2.2e6, 'Ω', '2.2 MΩ'],
    [1e-7, 'F', '100 nF'],
    [4.7e-11, 'F', '47 pF'],
    [0.0000022, 'F', '2.2 µF'],
    [-0.0155, 'A', '-15.5 mA'],
    [0, 'V', '0 V'],
    [5, 'V', '5 V'],
    [999.96, 'Hz', '1 kHz'],
    [16e6, 'Hz', '16 MHz'],
    [3.33333, 'V', '3.33 V'],
    [85, '°C', '85 °C'],
    [0.5, '%', '0.5 %'],
    [12, '', '12'],
    [1e-15, 'A', '0.001 pA'],
    [-2.31e-291, 'V', '0 V'],
    [4e-16, 'A', '0 A'],
    [Infinity, 'V', 'Infinity V'],
  ])('%s %s -> %s', (value, unit, expected) => {
    expect(formatQuantity(value, unit)).toBe(expected);
  });

  it('names what a unit measures', () => {
    expect(quantityName('A')).toBe('current');
    expect(quantityName('V')).toBe('voltage');
    expect(quantityName('W')).toBe('power');
    expect(quantityName('lux')).toBe('value');
  });
});

describe('findJsonSyntaxProblem', () => {
  it('finds nothing wrong with valid JSON', () => {
    for (const text of [
      '{}',
      '[]',
      ' {"a": [1, -2.5e3, true, false, null, "x\\n\\u00e9"]} ',
      '"text"',
      '0',
    ]) {
      expect(findJsonSyntaxProblem(text), text).toBeUndefined();
    }
  });

  it.each([
    ['{"a": 1,}', 1, 9, 'there is a comma before this "}" with nothing after it'],
    ['[1, 2,]', 1, 7, 'there is a comma before this "]" with nothing after it'],
    ['{"a" 1}', 1, 6, 'expected ":" after the property name, found "1"'],
    ['{a: 1}', 1, 2, 'expected a property name in double quotes, found "a"'],
    ["{'a': 1}", 1, 2, 'expected a property name in double quotes, found "\'"'],
    ['{"a": \'x\'}', 1, 7, 'JSON text uses double quotes, not single quotes'],
    ['{"a": 1 "b": 2}', 1, 9, 'expected "," or "}", found """'],
    ['[1 2]', 1, 4, 'expected "," or "]", found "2"'],
    ['{"a": }', 1, 7, 'expected a value, found "}"'],
    ['{"a": 1', 1, 8, 'expected "," or "}", found the end of the file'],
    ['{"a": "unclosed', 1, 7, 'this text is never closed with a double quote'],
    ['{"a": "line\nbreak"}', 1, 12, 'a line break inside text; write it as \\n'],
    ['{"a": "C:\\path"}', 1, 10, '"\\p" is not a valid escape; write a backslash as \\\\'],
    ['{"a": 01}', 1, 8, 'expected "," or "}", found "1"'],
    ['{"a": 1} extra', 1, 10, 'unexpected "e" after the end of the JSON value'],
    ['{\n  "a": 1,\n  "b": undefined\n}', 3, 8, 'expected a value, found "u"'],
    ['', 1, 1, 'expected a value, found the end of the file'],
  ])('%j -> line %i, column %i: %s', (text, line, column, message) => {
    expect(findJsonSyntaxProblem(text)).toEqual({ line, column, message });
  });

  it('agrees with JSON.parse about what is valid', () => {
    const samples = [
      '{"a":[1,2,{"b":null}]}',
      '[',
      '{"a":1,,}',
      '[1,]',
      'nul',
      '-',
      '1e',
      '"\\x"',
      '{"a":"\t"}',
      '[1.5e+3]',
      '{"":0}',
      ' \n\t[ ] ',
    ];
    for (const text of samples) {
      let valid = true;
      try {
        JSON.parse(text);
      } catch {
        valid = false;
      }
      // A raw tab inside text is the one thing this scanner lets through and JSON.parse does not.
      if (text === '{"a":"\t"}') continue;
      expect(findJsonSyntaxProblem(text) === undefined, text).toBe(valid);
    }
  });
});
