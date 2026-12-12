/**
 * The acceptance test of milestone M2: "a bad file yields precise errors". Each case
 * breaks a valid part in one way and states the exact message that must come back.
 */
import { describe, expect, it } from 'vitest';
import { errorsOf, minimalPart, mustLoad, readLibraryPart } from '../tests/support/library.ts';
import { loadPart, loadPartFromText } from './loader.ts';
import type { PartDefinition } from './types.ts';

/** A valid part changed by `change`. */
function broken(change: (part: PartDefinition) => void): PartDefinition {
  const part = minimalPart();
  change(part);
  return part;
}

function warningsOf(definition: unknown): string[] {
  return loadPart(definition).warnings.map((warning) => `${warning.path}: ${warning.message}`);
}

describe('loadPart: a valid part', () => {
  it('loads the minimal part with nothing to say', () => {
    const result = loadPart(minimalPart());

    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it('gives back the definition, the parsed drawing and the compiled model', () => {
    const part = mustLoad(minimalPart());

    expect(part.definition.id).toBe('test-part');
    expect([...part.pinIds]).toEqual(['A', 'B']);
    expect(part.svg.ids.has('body')).toBe(true);
    expect(part.elements).toHaveLength(1);
    expect(part.elements[0]?.type.name).toBe('resistor');
    expect(part.elements[0]?.id).toBe('resistor1');
    expect(Object.keys(part.elements[0]?.dynamic ?? {})).toEqual(['r']);
    expect(part.script).toBeUndefined();
  });

  it('accepts schema version 1.0', () => {
    expect(loadPart({ ...minimalPart(), schemaVersion: '1.0' }).ok).toBe(true);
  });

  it('reads JSON text', () => {
    expect(loadPartFromText(JSON.stringify(minimalPart())).ok).toBe(true);
  });
});

describe('loadPart: the example of SPEC 8.10', () => {
  it('pins[3].limits.vMax: expected number', () => {
    const part = minimalPart();
    part.pins.push(
      { id: 'C', name: 'C', type: 'passive', position: { x: 1, y: 1 } },
      {
        id: 'D',
        name: 'D',
        type: 'passive',
        position: { x: 1, y: 1 },
        limits: { vMax: '6.0' as unknown as number },
      },
    );

    expect(errorsOf(part)).toEqual(['pins[3].limits.vMax: expected number, got string']);
  });
});

describe('loadPart: JSON that does not parse', () => {
  it('says where', () => {
    const result = loadPartFromText('{\n  "schemaVersion": "1.1",\n  "id": \n}');

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]?.path).toBe('');
      expect(result.errors[0]?.message).toMatch(
        /^the file is not valid JSON \(line 4, column 1\): expected a value, found "}"$/,
      );
    }
  });

  it('tolerates comments, and still says where the JSON goes wrong', () => {
    const part = JSON.stringify(minimalPart(), null, 2).replace(
      '"id": "test-part",',
      '// The id never changes.\n  "id": "test-part", /* kebab-case */',
    );
    expect(part).toContain('// The id never changes.');
    expect(loadPartFromText(part).ok).toBe(true);
    // A slash inside a string is not a comment.
    const url = JSON.stringify({
      ...minimalPart(),
      meta: { ...minimalPart().meta, datasheetUrl: 'https://example.com/a//b' },
    });
    const loaded = loadPartFromText(url);
    expect(loaded.ok && loaded.part.definition.meta.datasheetUrl).toBe('https://example.com/a//b');

    // A comma before a closing bracket is forgiven too.
    expect(
      loadPartFromText(
        part.replace('"version": "1.0.0",', '"version": "1.0.0",').replace(/\n}$/, ',\n}'),
      ).ok,
    ).toBe(true);

    const broken = loadPartFromText('{\n  // a comment\n  "id": \n}');
    expect(broken.ok ? '' : broken.errors[0]?.message).toMatch(/\(line 4, column 1\)/);
  });

  it('rejects something that is not an object', () => {
    expect(errorsOf([])).toEqual([': expected object, got array']);
    expect(loadPartFromText('"hello"').ok).toBe(false);
  });
});

describe('loadPart: schema errors', () => {
  it.each<[string, (part: PartDefinition) => void, string[]]>([
    [
      'a missing required field',
      (p) => delete (p as Partial<PartDefinition>).version,
      ['version: is required'],
    ],
    [
      'an id that is not kebab-case',
      (p) => (p.id = 'LED_Red'),
      [
        'id: "LED_Red" is not valid: expected kebab-case: lower-case letters, digits and single dashes, e.g. "led-5mm-red"',
      ],
    ],
    [
      'a misspelled field',
      (p) => ((p.pins[0] as unknown as Record<string, unknown>).limit = {}),
      ['pins[0].limit: unknown property (did you mean "limits"?)'],
    ],
    [
      'a misspelled category',
      (p) => ((p.meta as { category: string }).category = 'pasive'),
      [
        'meta.category: expected one of "power", "passive", "semiconductor", "optoelectronics", "switches-input", "sensors", "actuators", "displays", "ics-logic", "ics-analog", "microcontrollers", "modules", "connectors", "instruments", "breadboards", got "pasive" (did you mean "passive"?)',
      ],
    ],
    [
      'an unsupported schema version',
      (p) => (p.schemaVersion = '2.0'),
      ['schemaVersion: expected one of "1.0", "1.1", "1.2", "1.3", "1.4", got "2.0"'],
    ],
    [
      'a 3D model in a 1.0 file',
      (p) => {
        p.schemaVersion = '1.0';
        p.visual.model3d = {
          solids: [{ shape: 'sphere', center: [0, 0, 0], radius: 1, color: '#000000' }],
        };
      },
      ['visual: visual.model3d needs schemaVersion "1.1"'],
    ],
    [
      'a model of the wrong shape for its kind',
      (p) =>
        (p.model = { kind: 'behavioral', language: 'js' } as unknown as PartDefinition['model']),
      ['model.source: is required'],
    ],
  ])('%s', (_, change, expected) => {
    expect(errorsOf(broken(change))).toEqual(expected);
  });

  it('reports every schema error at once', () => {
    const part = broken((p) => {
      p.id = 'Bad Id';
      p.version = '1';
      (p.pins[1] as { type: string }).type = 'power';
    });

    expect(errorsOf(part)).toHaveLength(3);
  });
});

describe('loadPart: semantic errors', () => {
  it.each<[string, (part: PartDefinition) => void, string[]]>([
    [
      'two pins with the same id',
      (p) =>
        p.pins.push({ id: 'A', name: 'A again', type: 'no_connect', position: { x: 1, y: 1 } }),
      ['pins[2].id: the pin id "A" is already used by pins[0].id'],
    ],
    [
      'two properties with the same id',
      (p) => p.properties?.push({ id: 'resistance', label: 'Again', type: 'number', default: 1 }),
      ['properties[1].id: the property id "resistance" is already used by properties[0].id'],
    ],
    [
      'a property default outside its range',
      (p) => (p.properties![0]!.default = 5e6),
      ['properties[0].default: 5000000 is outside the range 1 to 1000000'],
    ],
    [
      'a property range that is upside down',
      (p) => (p.properties![0]!.max = 0.5),
      [
        'properties[0].max: must be greater than min (1), got 0.5',
        'properties[0].default: 1000 is outside the range 1 to 0.5',
      ],
    ],
    [
      'an enum property without options',
      (p) => p.properties?.push({ id: 'color', label: 'Colour', type: 'enum', default: 'red' }),
      ['properties[1]: a property of type "enum" needs "options"'],
    ],
    [
      'an enum default that is not an option',
      (p) =>
        p.properties?.push({
          id: 'color',
          label: 'Colour',
          type: 'enum',
          default: 'pink',
          options: ['red', 'green'],
        }),
      ['properties[1].default: "pink" is not one of the options ("red", "green")'],
    ],
    [
      'a boolean property with a number as default',
      (p) => p.properties?.push({ id: 'on', label: 'On', type: 'boolean', default: 1 }),
      ['properties[1].default: expected true or false, got 1'],
    ],
    [
      'a slider without a range',
      (p) => delete p.controls![0]!.max,
      ['controls[0]: a slider needs both "min" and "max"'],
    ],
    [
      'a toggle with a number as default',
      (p) => (p.controls![1]!.default = 1),
      ['controls[1].default: expected true or false for a toggle, got 1'],
    ],
    [
      'a control attached to something that is not in the drawing',
      (p) => (p.controls![0]!.attachTo = '#knob'),
      [
        'controls[0].attachTo: "#knob" matches nothing in the drawing (ids in the drawing: body, dot)',
      ],
    ],
    [
      'pin limits that are upside down',
      (p) => (p.pins[0]!.limits = { vMin: 5, vMax: -0.3 }),
      ['pins[0].limits.vMax: must be greater than vMin (5), got -0.3'],
    ],
    [
      'a recommended range beyond the absolute maximum',
      (p) => {
        p.pins[0]!.limits = { vMin: -0.3, vMax: 3.6 };
        p.pins[0]!.operating = { vMin: 1.8, vMax: 5.5 };
      },
      [
        'pins[0].operating.vMax: the recommended maximum (5.5 V) is above the absolute maximum limits.vMax (3.6 V)',
      ],
    ],
    [
      'logic levels relative to a pin that does not exist',
      (p) => (p.pins[0]!.logic = { vil: 0.3, vih: 0.7, relativeTo: 'VCC' }),
      ['pins[0].logic.relativeTo: the part has no pin "VCC" (pins: A, B)'],
    ],
    [
      'an internal connection to a pin that does not exist',
      (p) => (p.internalConnections = [['A', 'a']]),
      ['internalConnections[0][1]: the part has no pin "a" (did you mean "A"?) (pins: A, B)'],
    ],
    [
      'a breadboard part whose pins are off the grid',
      (p) => {
        p.visual.placement = { breadboard: true };
        p.pins[1]!.position.x = 3.6;
      },
      [
        'pins[1].position.x: a breadboard part needs its pins on the 2.54 mm grid: 3.6 is 2.600 mm from pin "A", which is not a multiple of 2.54',
      ],
    ],
  ])('%s', (_, change, expected) => {
    expect(errorsOf(broken(change))).toEqual(expected);
  });
});

describe('loadPart: the model', () => {
  it.each<[string, PartDefinition['model'], string[]]>([
    [
      'an unknown element type',
      { kind: 'subcircuit', elements: [{ type: 'resister', nodes: ['A', 'B'] }] },
      [
        'model.elements[0].type: unknown element type "resister" (did you mean "resistor"?) (known: resistor, capacitor, inductor, vsource, isource, supply, diode, bjt, mosfet, switch, vcvs, vccs, cccs, ccvs, opamp, driver, bsource)',
      ],
    ],
    [
      'the wrong number of nodes',
      {
        kind: 'subcircuit',
        elements: [{ type: 'bjt', nodes: ['A', 'B'], params: { type: 'npn' } }],
      },
      ['model.elements[0].nodes: a bjt takes 3 nodes (collector, base, emitter), got 2'],
    ],
    [
      'a missing required parameter',
      { kind: 'subcircuit', elements: [{ type: 'resistor', nodes: ['A', 'B'] }] },
      ['model.elements[0].params.r: is required for a resistor'],
    ],
    [
      'a misspelled parameter',
      {
        kind: 'subcircuit',
        elements: [{ type: 'diode', nodes: ['A', 'B'], params: { iss: 1e-14 } }],
      },
      [
        'model.elements[0].params.iss: a diode has no parameter "iss" (it has: is, n, rs, bv, ibv, nbv)',
      ],
    ],
    [
      'a parameter of the wrong kind',
      {
        kind: 'subcircuit',
        elements: [{ type: 'resistor', nodes: ['A', 'B'], params: { r: true } }],
      },
      ['model.elements[0].params.r: expected a number, or an expression in quotes, got true'],
    ],
    [
      'an enum parameter with an unknown word',
      {
        kind: 'subcircuit',
        elements: [{ type: 'mosfet', nodes: ['A', 'B', 'A'], params: { type: 'nmoss' } }],
      },
      [
        'model.elements[0].params.type: expected one of "nmos" or "pmos", got "nmoss" (did you mean "nmos"?)',
      ],
    ],
    [
      'an expression that does not parse',
      {
        kind: 'subcircuit',
        elements: [{ type: 'resistor', nodes: ['A', 'B'], params: { r: 'prop.resistance *' } }],
      },
      [
        'model.elements[0].params.r: the expression ends too early (column 18) in "prop.resistance *"',
      ],
    ],
    [
      'an expression naming a property that does not exist',
      {
        kind: 'subcircuit',
        elements: [{ type: 'resistor', nodes: ['A', 'B'], params: { r: 'prop.ohms' } }],
      },
      [
        'model.elements[0].params.r: the part has no property "ohms" (it has: resistance) (column 1) in "prop.ohms"',
      ],
    ],
    [
      'a parameter trying to read a voltage',
      {
        kind: 'subcircuit',
        elements: [{ type: 'resistor', nodes: ['A', 'B'], params: { r: "V('A') * 100" } }],
      },
      [
        `model.elements[0].params.r: V(), I() and P() cannot be used in this place (column 1) in "V('A') * 100"`,
      ],
    ],
    [
      'a misspelled pin, which would otherwise become a dangling internal node',
      { kind: 'subcircuit', elements: [{ type: 'resistor', nodes: ['A', 'b'], params: { r: 1 } }] },
      [
        'model.elements[0].nodes[1]: "b" is not a pin and nothing else connects to it (did you mean "B"?); an internal node must join at least two things',
      ],
    ],
    [
      'a bad waveform',
      {
        kind: 'subcircuit',
        elements: [
          {
            type: 'vsource',
            nodes: ['A', 'B'],
            params: { waveform: { type: 'sine', amplitude: 1, frequency: 0 } },
          },
        ],
      },
      ['model.elements[0].params.waveform: the frequency must be positive.'],
    ],
    [
      'both a DC value and a waveform',
      {
        kind: 'subcircuit',
        elements: [
          {
            type: 'vsource',
            nodes: ['A', 'B'],
            params: { v: 1, waveform: { type: 'dc', value: 1 } },
          },
        ],
      },
      ['model.elements[0].params: give either "v" or "waveform", not both'],
    ],
    [
      'a behavioral source reading a current',
      {
        kind: 'subcircuit',
        elements: [
          { type: 'bsource', nodes: ['A', 'B'], params: { mode: 'current', expr: "I('A') * 2" } },
        ],
      },
      ['model.elements[0].params.expr: I() cannot be used in this place'],
    ],
    [
      'two elements with the same name',
      {
        kind: 'subcircuit',
        elements: [
          { id: 'r', type: 'resistor', nodes: ['A', 'B'], params: { r: 1 } },
          { id: 'r', type: 'resistor', nodes: ['A', 'B'], params: { r: 1 } },
        ],
      },
      ['model.elements[1]: the element name "r" is already used by model.elements[0]'],
    ],
    [
      'a script without a default export',
      { kind: 'behavioral', language: 'js', source: 'const part = { init() {} };' },
      ['model.source: a behavior script must contain "export default { ... }" with its callbacks'],
    ],
    [
      'a script that tries to load other code',
      {
        kind: 'behavioral',
        language: 'js',
        source: "import fs from 'node:fs'; export default { init() {} };",
      },
      [
        'model.source: a behavior script must not contain the word "import": it cannot load other code',
      ],
    ],
    [
      'a pin map naming a pin the board does not have',
      { kind: 'mcu', core: 'avr-atmega328p', clockHz: 16e6, pinMap: { D13: 'PB5' } },
      ['model.pinMap.D13: the part has no pin "D13" (pins: A, B)'],
    ],
  ])('%s', (_, model, expected) => {
    expect(errorsOf({ ...minimalPart(), model })).toEqual(expected);
  });

  it('accepts internal nodes that join two elements, and every kind of model', () => {
    const models: PartDefinition['model'][] = [
      {
        kind: 'subcircuit',
        elements: [
          { type: 'resistor', nodes: ['A', 'mid'], params: { r: 10 } },
          { type: 'capacitor', nodes: ['mid', 'B'], params: { c: 1e-6 } },
        ],
      },
      {
        kind: 'subcircuit',
        elements: [
          { type: 'resistor', nodes: ['A', 'B'], params: { r: 10 } },
          {
            type: 'bsource',
            nodes: ['A', 'B'],
            params: { mode: 'current', expr: "V('A', 'B') * ctl.level / 100" },
          },
        ],
      },
      { kind: 'behavioral', language: 'js', source: 'export default { init(ctx) {} }' },
      {
        kind: 'hybrid',
        elements: [{ type: 'resistor', nodes: ['A', 'B'], params: { r: 10 } }],
        language: 'js',
        source: 'export default { tick(ctx) {} }',
      },
      { kind: 'mcu', core: 'avr-atmega328p', clockHz: 16e6, pinMap: { A: 'PB5' } },
      {
        kind: 'instrument',
        instrument: 'multimeter',
        elements: [{ type: 'resistor', nodes: ['A', 'B'], params: { r: 1e7 } }],
      },
    ];
    for (const model of models) {
      expect(errorsOf({ ...minimalPart(), model }), model.kind).toEqual([]);
    }
    expect(mustLoad({ ...minimalPart(), model: models[2] }).script).toContain('export default');
  });

  it('warns about a pin the model never touches, and about a breadboard that joins nothing', () => {
    const part = minimalPart();
    part.pins.push({ id: 'C', name: 'C', type: 'passive', position: { x: 1, y: 1 } });
    expect(warningsOf(part)).toEqual([
      'pins[2]: pin "C" is not connected to anything in the model',
    ]);

    part.pins[2]!.type = 'no_connect';
    expect(warningsOf(part)).toEqual([]);

    expect(warningsOf({ ...minimalPart(), model: { kind: 'breadboard' } })).toEqual([
      'internalConnections: a breadboard with no internal connections joins nothing',
    ]);
  });

  it('warns about a pin drawn outside the drawing', () => {
    const part = broken((p) => (p.pins[0]!.position = { x: 9, y: 1 }));
    expect(warningsOf(part)).toEqual([
      'pins[0].position: (9, 1) is outside the drawing, which is 5 by 2 mm',
    ]);
  });
});

describe('loadPart: what format 1.2 added for instruments', () => {
  /** A part in format 1.2 with one control more: a frequency. */
  function part12(model: PartDefinition['model']): PartDefinition {
    const part = { ...minimalPart(), schemaVersion: '1.2', model };
    part.controls = [
      ...(part.controls ?? []),
      { id: 'frequency', label: 'Frequency', type: 'slider', min: 1, max: 1e5, default: 1000 },
    ];
    return part;
  }
  const generator: PartDefinition['model'] = {
    kind: 'subcircuit',
    elements: [
      {
        type: 'vsource',
        nodes: ['A', 'B'],
        params: {
          waveform: {
            type: 'sine',
            amplitude: 'ctl.level * 5',
            frequency: 'ctl.frequency',
            offset: 1,
          },
        },
      },
    ],
  };
  const supply: PartDefinition['model'] = {
    kind: 'subcircuit',
    elements: [
      {
        type: 'supply',
        nodes: ['A', 'B'],
        params: { v: 'ctl.level * 30', ilimit: 0.5, on: 'ctl.enabled' },
      },
    ],
  };
  const meter: PartDefinition['model'] = {
    kind: 'instrument',
    instrument: 'multimeter',
    elements: [{ type: 'resistor', nodes: ['A', 'B'], params: { r: 1e7 } }],
    readouts: { vdc: "avg(V('A', 'B'), 0.1)", vac: "rms(V('A', 'B'), 0.1)" },
    traces: { CH1: "V('A', 'B')" },
  };

  it('takes expressions for the numbers of a waveform', () => {
    const loaded = mustLoad(part12(generator));
    const [element] = loaded.elements;

    expect(Object.keys(element?.dynamic ?? {})).toEqual([
      'waveform.amplitude',
      'waveform.frequency',
    ]);
    // What is kept as the constant is the waveform with every default filled in.
    expect(element?.constants.waveform).toEqual({
      type: 'sine',
      amplitude: 2.5,
      frequency: 1000,
      offset: 1,
    });
  });

  it('checks such a waveform with every control at its default', () => {
    const model = structuredClone(generator);
    model.elements[0]!.params = {
      waveform: { type: 'sine', amplitude: 1, frequency: 'ctl.frequency - 1000' },
    };
    expect(errorsOf(part12(model))).toEqual([
      'model.elements[0].params.waveform: the frequency must be positive.',
    ]);

    model.elements[0]!.params = {
      waveform: { type: 'sine', amplitude: 1, frequency: 'ctl.pitch' },
    };
    expect(errorsOf(part12(model))).toEqual([
      'model.elements[0].params.waveform.frequency: the part has no control "pitch" (it has: level, enabled, frequency) (column 1) in "ctl.pitch"',
    ]);
  });

  it('knows the supply primitive', () => {
    const loaded = mustLoad(part12(supply));

    expect(loaded.elements[0]?.type.name).toBe('supply');
    expect(
      errorsOf(
        part12({
          kind: 'subcircuit',
          elements: [{ type: 'supply', nodes: ['A', 'B'], params: { v: 5 } }],
        }),
      ),
    ).toEqual(['model.elements[0].params.ilimit: is required for a supply']);
  });

  it('compiles the readouts and traces of an instrument', () => {
    const loaded = mustLoad(part12(meter));

    expect(loaded.readouts.map((readout) => readout.name)).toEqual(['vdc', 'vac']);
    expect(loaded.traces.map((trace) => trace.name)).toEqual(['CH1']);
    expect(mustLoad(minimalPart()).readouts).toEqual([]);

    const wrong = structuredClone(meter);
    wrong.readouts = { vdc: "V('C')", 'not a name': '1' };
    expect(errorsOf(part12(wrong))).toEqual([
      'model.readouts["not a name"]: name "not a name" is not valid: expected a name made of letters, digits and underscores that does not start with a digit, e.g. "powerRating"',
    ]);
    wrong.readouts = { vdc: "V('C')" };
    expect(errorsOf(part12(wrong))).toEqual([
      'model.readouts.vdc: the part has no pin "C" (pins: A, B) (column 3) in "V(\'C\')"',
    ]);
  });

  it('counts a pin an instrument only measures at as connected', () => {
    const part = part12({
      kind: 'instrument',
      instrument: 'oscilloscope',
      elements: [{ type: 'resistor', nodes: ['A', 'B'], params: { r: 1e6 } }],
      traces: { CH1: "V('A', 'B')", CH2: "V('C', 'B')" },
    });
    part.pins.push({ id: 'C', name: 'C', type: 'analog_in', position: { x: 1, y: 1 } });

    expect(warningsOf(part)).toEqual([]);
  });

  it.each<[string, PartDefinition['model'], string]>([
    [
      'a supply',
      supply,
      'model.elements[0].type: the element type "supply" needs schemaVersion "1.2"',
    ],
    [
      'an expression in a waveform',
      generator,
      'model.elements[0].params.waveform.amplitude: an expression inside a waveform needs schemaVersion "1.2"',
    ],
    ['readouts', meter, 'model.readouts: "readouts" needs schemaVersion "1.2"'],
  ])('asks for schemaVersion 1.2 in a file that uses %s', (_, model, expected) => {
    const errors = errorsOf({ ...part12(model), schemaVersion: '1.1' });

    expect(errors[0]).toBe(expected);
  });

  it('asks for schemaVersion 1.4 in a file that gives an op-amp a gain-bandwidth or a slew rate', () => {
    const amplifier = (params: Record<string, number>): PartDefinition['model'] => ({
      kind: 'subcircuit',
      elements: [{ type: 'opamp', nodes: ['A', 'B', 'B'], params }],
    });
    expect(
      errorsOf({ ...minimalPart(), schemaVersion: '1.3', model: amplifier({ gbw: 1e6 }) }),
    ).toEqual([
      'model.elements[0].params.gbw: the opamp parameter "gbw" needs schemaVersion "1.4"',
    ]);
    expect(
      errorsOf({
        ...minimalPart(),
        schemaVersion: '1.3',
        model: amplifier({ gbw: 1e6, slewRate: 3e5 }),
      }),
    ).toHaveLength(2);
    expect(
      errorsOf({
        ...minimalPart(),
        schemaVersion: '1.4',
        model: amplifier({ gbw: 1e6, slewRate: 3e5 }),
      }),
    ).toEqual([]);
    expect(
      errorsOf({ ...minimalPart(), schemaVersion: '1.0', model: amplifier({ gain: 1e5 }) }),
    ).toEqual([]);
  });
});

describe('loadPart: the drawing', () => {
  it('places a screen on its rectangle, in millimetres', () => {
    // The minimal part is 5 x 2 mm, drawn as 50 x 20; its body is the whole drawing.
    const part = mustLoad({
      ...minimalPart(),
      visual: {
        ...minimalPart().visual,
        display: { widthPx: 32, heightPx: 8, selector: '#body' },
      },
    });
    expect(part.screen).toEqual({ x: 0, y: 0, width: 5, height: 2 });
    expect(mustLoad(minimalPart()).screen).toBeUndefined();
  });

  it('rejects an unsafe drawing with the reason', () => {
    const part = broken(
      (p) =>
        (p.visual.svg =
          "<svg viewBox='0 0 1 1'><script>alert(1)</script><rect id='body' onclick='x()'/></svg>"),
    );

    expect(errorsOf(part)).toEqual([
      'visual.svg: the drawing contains a <script>; scripts are not allowed',
      'visual.svg: <rect> has the event handler "onclick"; scripts are not allowed',
    ]);
  });

  it.each<[string, (part: PartDefinition) => void, string[]]>([
    [
      'a binding to something that is not in the drawing',
      (p) => (p.visual.bindings = [{ selector: '#glow', attr: 'opacity', expr: '1' }]),
      [
        'visual.bindings[0].selector: "#glow" matches nothing in the drawing (ids in the drawing: body, dot)',
      ],
    ],
    [
      'a binding naming a pin that does not exist',
      (p) => (p.visual.bindings = [{ selector: '#body', attr: 'opacity', expr: "I('K')" }]),
      [`visual.bindings[0].expr: the part has no pin "K" (pins: A, B) (column 3) in "I('K')"`],
    ],
    [
      'a binding that would set an event handler',
      (p) => (p.visual.bindings = [{ selector: '#body', attr: 'onclick', expr: '1' }]),
      ['visual.bindings[0].attr: the attribute "onclick" cannot be driven by a binding'],
    ],
    [
      'a display target that is not in the drawing',
      (p) => (p.visual.display = { widthPx: 128, heightPx: 64, selector: '#screen' }),
      [
        'visual.display.selector: "#screen" matches nothing in the drawing (ids in the drawing: body, dot)',
      ],
    ],
    [
      'a display target that is not a rectangle',
      (p) => (p.visual.display = { widthPx: 128, heightPx: 64, selector: '#dot' }),
      [
        'visual.display.selector: must pick exactly one <rect> of the drawing, the area the screen is drawn in; it picks a <circle>',
      ],
    ],
    [
      'a display target that is turned',
      (p) => {
        p.visual.svg = p.visual.svg.replace("id='body'", "id='body' transform='rotate(10)'");
        p.visual.display = { widthPx: 128, heightPx: 64, selector: '#body' };
      },
      ['visual.display.selector: the <rect> of the screen must not have a transform'],
    ],
    [
      'two solids with the same id',
      (p) =>
        (p.visual.model3d = {
          solids: [
            { id: 'body', shape: 'sphere', center: [0, 0, 0], radius: 1, color: '#000000' },
            { id: 'body', shape: 'sphere', center: [0, 0, 0], radius: 1, color: '#000000' },
          ],
        }),
      [
        'visual.model3d.solids[1].id: the solid id "body" is already used by visual.model3d.solids[0]',
      ],
    ],
    [
      'a 3D pin height for a pin that does not exist',
      (p) =>
        (p.visual.model3d = {
          solids: [{ shape: 'sphere', center: [0, 0, 0], radius: 1, color: '#000000' }],
          pinHeights: { Q: 4 },
        }),
      ['visual.model3d.pinHeights.Q: there is no pin with the id "Q"'],
    ],
    [
      'a 3D binding to a solid that does not exist',
      (p) =>
        (p.visual.model3d = {
          solids: [{ id: 'dome', shape: 'sphere', center: [0, 0, 0], radius: 1, color: '#000000' }],
          bindings: [{ solid: 'doem', property: 'emissive', expr: "I('A')" }],
        }),
      [
        'visual.model3d.bindings[0].solid: there is no solid with the id "doem" (did you mean "dome"?)',
      ],
    ],
  ])('%s', (_, change, expected) => {
    expect(errorsOf(broken(change))).toEqual(expected);
  });

  it('lets V() read a named node inside the model, as it reads a pin', () => {
    const part = mustLoad(
      broken((p) => {
        p.model = {
          kind: 'subcircuit',
          elements: [
            { id: 'top', type: 'resistor', nodes: ['A', 'mid'], params: { r: 1000 } },
            { id: 'bottom', type: 'resistor', nodes: ['mid', 'B'], params: { r: 1000 } },
          ],
        };
        p.visual.bindings = [{ selector: '#dot', attr: 'opacity', expr: "V('mid', 'B') / 5" }];
      }),
    );

    expect([...(part.bindings[0]?.expr.analysis.pins ?? [])]).toEqual(['mid', 'B']);
    // A name that is neither a pin nor a node of the model is still an error.
    expect(
      errorsOf(
        broken((p) => {
          p.visual.bindings = [{ selector: '#dot', attr: 'opacity', expr: "V('nowhere')" }];
        }),
      ),
    ).toEqual([
      'visual.bindings[0].expr: the part has no pin "nowhere" (pins: A, B) (column 3) in "V(\'nowhere\')"',
    ]);
  });

  it('accepts 3D bindings that turn and shift a solid', () => {
    const part = mustLoad(
      broken((p) => {
        p.visual.model3d = {
          solids: [
            {
              id: 'knob',
              shape: 'cylinder',
              center: [1, 1, 1],
              radius: 1,
              height: 1,
              color: '#000000',
            },
          ],
          bindings: [
            { solid: 'knob', property: 'angle', axis: 'z', about: [1, 1, 1], expr: '90' },
            { solid: 'knob', property: 'dz', expr: '-0.5' },
          ],
        };
      }),
    );

    expect(part.solidBindings.map(({ binding }) => binding.property)).toEqual(['angle', 'dz']);
    expect(
      errorsOf(
        broken((p) => {
          p.visual.model3d = {
            solids: [
              { id: 'knob', shape: 'sphere', center: [0, 0, 0], radius: 1, color: '#000000' },
            ],
            bindings: [{ solid: 'knob', property: 'spin' as never, expr: '1' }],
          };
        }),
      ),
    ).toHaveLength(1);
  });

  it('compiles the bindings it accepts', () => {
    const part = mustLoad(
      broken((p) => {
        p.visual.bindings = [
          { selector: '#dot', attr: 'transform', expr: 'rotate(state.angle, 10, 10)' },
        ];
        p.visual.model3d = {
          solids: [{ id: 'dome', shape: 'sphere', center: [0, 0, 0], radius: 1, color: '#000000' }],
          bindings: [{ solid: 'dome', property: 'emissive', expr: "clamp(I('A') / 0.02, 0, 1)" }],
        };
      }),
    );

    expect(part.bindings[0]?.expr.evaluate({ state: { angle: 45 } })).toBe('rotate(45 10 10)');
    expect(part.solidBindings[0]?.expr.number({ current: () => 0.01 })).toBe(0.5);
  });
});

describe('loadPart: rules and damage', () => {
  const rule = {
    id: 'TEST-RULE',
    severity: 'error' as const,
    phase: 'runtime' as const,
    when: "I('A') > 1",
    title: 'Too much',
    explanation: 'It carries {value} (limit {limit}).',
    suggestion: 'Less.',
    measure: { expr: "I('A')", limit: 1, unit: 'A' },
  };

  /** The same rule without a measurement, and so without placeholders. */
  const { measure: _measure, ...withoutMeasure } = rule;
  const plainRule = { ...withoutMeasure, explanation: 'It carries too much.' };

  it.each<[string, (part: PartDefinition) => void, string[]]>([
    [
      'two rules with the same id',
      (p) => (p.rules = [rule, rule]),
      ['rules[1].id: the rule id "TEST-RULE" is already used by rules[0].id'],
    ],
    [
      'a condition naming a pin that does not exist',
      (p) => (p.rules = [{ ...rule, when: "I('X') > 1" }]),
      [`rules[0].when: the part has no pin "X" (pins: A, B) (column 3) in "I('X') > 1"`],
    ],
    [
      'a static rule that needs a simulation',
      (p) => (p.rules = [{ ...plainRule, phase: 'static', when: "V('A') > 1" }]),
      [`rules[0].when: V(), I() and P() cannot be used in this place (column 1) in "V('A') > 1"`],
    ],
    [
      'an unknown placeholder',
      (p) => (p.rules = [{ ...rule, explanation: 'It carries {amount}.' }]),
      ['rules[0].explanation: unknown placeholder {amount}; only {value} and {limit} exist'],
    ],
    [
      'a placeholder with nothing to fill it',
      (p) => (p.rules = [{ ...plainRule, explanation: rule.explanation }]),
      [
        'rules[0].explanation: {value} needs a "measure" block to take its number from',
        'rules[0].explanation: {limit} needs a "measure" block to take its number from',
      ],
    ],
    [
      'an effect naming a damage mode that does not exist',
      (p) => {
        p.rules = [{ ...rule, effect: { damage: 'burnt' } }];
        p.damage = { burn: { becomes: 'open' } };
      },
      [
        'rules[0].effect.damage: there is no damage mode "burnt" (did you mean "burn"?) in the "damage" block',
      ],
    ],
    [
      'damage that points at something not in the drawing',
      (p) =>
        (p.damage = { burn: { becomes: 'open', visual: { selector: '#case', class: 'burned' } } }),
      [
        'damage.burn.visual.selector: "#case" matches nothing in the drawing (ids in the drawing: body, dot)',
      ],
    ],
    [
      'damage that turns the part into something invalid',
      (p) =>
        (p.damage = {
          burn: { becomes: { elements: [{ type: 'resistor', nodes: ['A', 'B'], params: {} }] } },
        }),
      ['damage.burn.becomes.elements[0].params.r: is required for a resistor'],
    ],
  ])('%s', (_, change, expected) => {
    expect(errorsOf(broken(change))).toEqual(expected);
  });

  it('compiles a rule with an expression as its limit and a static rule on topology', () => {
    const part = mustLoad(
      broken((p) => {
        p.properties?.push({ id: 'rating', label: 'Rating', type: 'number', default: 0.25 });
        p.rules = [
          {
            ...rule,
            when: 'avg(P(), 0.05) > prop.rating',
            measure: { expr: 'avg(P(), 0.05)', limit: 'prop.rating', unit: 'W' },
          },
          {
            id: 'NOT-POWERED',
            severity: 'warning',
            phase: 'static',
            when: "!netHasType('A', 'power_out')",
            title: 'No supply',
            explanation: 'Pin A is not on a supply net.',
            suggestion: 'Connect it.',
          },
        ];
      }),
    );

    expect(part.rules.map((loaded) => loaded.rule.id)).toEqual(['TEST-RULE', 'NOT-POWERED']);
    expect(part.rules[0]?.limit?.number({ prop: { rating: 0.25 } })).toBe(0.25);
  });
});

describe('loadPart: self-tests', () => {
  const test = (change: (test: NonNullable<PartDefinition['selfTests']>[number]) => void) =>
    broken((p) => {
      const selfTest = {
        name: 'Ohm',
        circuit: {
          parts: [
            { ref: 'V1', primitive: 'vsource', params: { v: 5 } },
            { ref: 'DUT', self: true as const },
          ],
          nets: [
            ['V1.+', 'DUT.A'],
            ['DUT.B', 'V1.-'],
          ],
        },
        runFor: 0,
        expect: [{ expr: "I('DUT.A')", min: 0.004, max: 0.006 }],
      };
      change(selfTest);
      p.selfTests = [selfTest];
    });

  it('accepts a well-formed self-test', () => {
    expect(errorsOf(test(() => undefined))).toEqual([]);
  });

  it.each<[string, Parameters<typeof test>[0], string[]]>([
    [
      'no part under test',
      (t) => t.circuit.parts.pop(),
      [
        'selfTests[0].circuit.parts: exactly one entry must be the part under test ({ "ref": "DUT", "self": true }), found 0',
        'selfTests[0].circuit.nets[0][1]: there is no part "DUT" in this self-test (parts: V1)',
        'selfTests[0].circuit.nets[1][0]: there is no part "DUT" in this self-test (parts: V1)',
        `selfTests[0].expect[0].expr: there is no part "DUT" in this self-test (parts: V1) (column 3) in "I('DUT.A')"`,
      ],
    ],
    [
      'a primitive that does not exist',
      (t) => (t.circuit.parts[0] = { ref: 'V1', primitive: 'battery', params: { v: 5 } }),
      [
        'selfTests[0].circuit.parts[0].primitive: "battery" cannot be used in a self-test circuit (usable: ground, resistor, capacitor, inductor, vsource, isource, supply, diode, bjt, mosfet, switch)',
        'selfTests[0].circuit.nets[0][0]: "V1" has no pin "+" (pins: )',
        'selfTests[0].circuit.nets[1][1]: "V1" has no pin "-" (pins: )',
      ],
    ],
    [
      'a primitive with a bad parameter',
      (t) => (t.circuit.parts[0] = { ref: 'V1', primitive: 'vsource', params: { volts: 5 } }),
      [
        'selfTests[0].circuit.parts[0].params.volts: a vsource has no parameter "volts" (it has: v, waveform)',
      ],
    ],
    [
      'a net naming a pin that does not exist',
      (t) => (t.circuit.nets[0] = ['V1.+', 'DUT.K']),
      ['selfTests[0].circuit.nets[0][1]: "DUT" has no pin "K" (pins: A, B)'],
    ],
    [
      'a net entry that is not ref.pin',
      (t) => (t.circuit.nets[0] = ['V1.+', 'DUTA']),
      ['selfTests[0].circuit.nets[0][1]: "DUTA" must be written as ref.pin, e.g. "DUT.DUTA"'],
    ],
    [
      'a pin listed in two nets',
      (t) => t.circuit.nets.push(['DUT.A', 'V1.-']),
      [
        'selfTests[0].circuit.nets[2][0]: "DUT.A" is already in selfTests[0].circuit.nets[0]; list each pin in one net only',
        'selfTests[0].circuit.nets[2][1]: "V1.-" is already in selfTests[0].circuit.nets[1]; list each pin in one net only',
      ],
    ],
    [
      'an expectation naming a pin that does not exist',
      (t) => (t.expect[0] = { expr: "V('R9.1')", min: 0, max: 1 }),
      [
        `selfTests[0].expect[0].expr: there is no part "R9" in this self-test (parts: V1, DUT) (column 3) in "V('R9.1')"`,
      ],
    ],
    [
      'an expectation about a rule the part does not have',
      (t) => t.expect.push({ issue: 'LED-OVERCURRENT', present: false }),
      ['selfTests[0].expect[1].issue: the part has no rule "LED-OVERCURRENT"'],
    ],
    [
      'a range that is upside down',
      (t) => (t.expect[0] = { expr: "I('DUT.A')", min: 1, max: 0 }),
      ['selfTests[0].expect[0].max: must not be below min (1), got 0'],
    ],
    [
      'a control the part does not have',
      (t) => ((t as { controls?: Record<string, unknown> }).controls = { speed: 1 }),
      ['selfTests[0].controls.speed: the part has no control "speed"'],
    ],
    [
      'a control value of the wrong kind',
      (t) => ((t as { controls?: Record<string, unknown> }).controls = { enabled: 1 }),
      ['selfTests[0].controls.enabled: expected true or false, got 1'],
    ],
    [
      'a property the part does not have',
      (t) => (t.circuit.parts[1] = { ref: 'DUT', self: true, props: { ohms: 1 } } as never),
      ['selfTests[0].circuit.parts[1].props.ohms: the part has no property "ohms"'],
    ],
  ])('%s', (_, change, expected) => {
    expect(errorsOf(test(change))).toEqual(expected);
  });
});

describe('loadPart: real library parts, broken the way an author might', () => {
  it('an LED with its binding pointing at a renamed element', () => {
    const led = readLibraryPart('led-5mm-red');
    led.visual.svg = led.visual.svg.replace("id='glow'", "id='light'");

    expect(errorsOf(led)).toEqual([
      'visual.bindings[0].selector: "#glow" matches nothing in the drawing (ids in the drawing: dome, rim, body, light)',
    ]);
  });

  it('a potentiometer whose model names a control that was renamed', () => {
    const pot = readLibraryPart('potentiometer');
    pot.controls![0]!.id = 'angle';

    const errors = errorsOf(pot);
    expect(errors).toContain(
      'model.elements[0].params.r: the part has no control "position" (it has: angle) (column 23) in "max(prop.resistance * ctl.position, 1)"',
    );
    expect(errors).toContain('selfTests[1].controls.position: the part has no control "position"');
  });

  it('an electrolytic capacitor with a pin id changed in one place only', () => {
    const capacitor = readLibraryPart('capacitor-electrolytic');
    capacitor.pins[1]!.id = 'NEG';

    const errors = errorsOf(capacitor);
    expect(errors).toContain(
      'model.elements[1].nodes[1]: "-" is not a pin and nothing else connects to it; an internal node must join at least two things',
    );
    expect(errors.some((error) => error.startsWith('rules[0].when: the part has no pin "-"'))).toBe(
      true,
    );
  });
});
