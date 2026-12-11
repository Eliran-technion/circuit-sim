/**
 * One failing and one passing run for every generic runtime rule id (SPEC 10.6). The
 * table is typed by rule id, so a rule without both does not compile. The tenth id of
 * SPEC 10.4, SOLVER-NOT-CONVERGING, is raised by the solver and tested with it.
 */
import { describe, expect, it } from 'vitest';
import type { Issue, PinRef } from '../issues.ts';
import type { PinType } from './pin-types.ts';
import {
  RUNTIME_RULE_IDS,
  RuntimeRules,
  SUSTAIN_SECONDS,
  UNDEFINED_LEVEL_SECONDS,
  type RuntimeRuleId,
} from './runtime.ts';
import type { ErcCircuit, ErcElement, ErcPart, ErcPin } from './types.ts';

type PinSpec = [id: string, type: PinType, net: string, extra?: Partial<ErcPin>];

function part(
  instanceId: string,
  name: string,
  pins: readonly PinSpec[],
  elements: readonly ErcElement[] = [],
  extra: Partial<ErcPart> = {},
): ErcPart {
  return {
    instanceId,
    name,
    tags: [],
    pins: pins.map(([pinId, type, net, more]) => ({
      ref: { instanceId, pinId },
      name: pinId,
      type,
      net,
      ...more,
    })),
    elements,
    ...extra,
  };
}

/** What the circuit reads at a moment: by "PART.pin" for pins, by part for power. */
interface Moment {
  readonly volts?: Readonly<Record<string, number>>;
  /** Current flowing into the part at the pin. */
  readonly amps?: Readonly<Record<string, number>>;
  readonly watts?: Readonly<Record<string, number>>;
}

interface Run {
  readonly circuit: ErcCircuit;
  /** The readings at time `t`, in seconds. */
  readonly at: (t: number) => Moment;
  readonly seconds?: number;
}

const key = (pin: PinRef): string => `${pin.instanceId}.${pin.pinId}`;

function watch({ circuit, at, seconds = 0.3 }: Run): Issue[] {
  const rules = new RuntimeRules(circuit);
  for (let step = 0; step <= Math.round(seconds * 1000); step++) {
    const time = step / 1000;
    const moment = at(time);
    rules.sample(time, {
      voltage: (pin) => moment.volts?.[key(pin)] ?? 0,
      current: (pin) => moment.amps?.[key(pin)] ?? 0,
      power: (instanceId) => moment.watts?.[instanceId] ?? 0,
    });
  }
  return [...rules.raised];
}

const steady = (moment: Moment) => (): Moment => moment;

/** A 3.3 V sensor with a data pin that withstands -0.3 V to 3.6 V. */
const sensor = (): ErcPart =>
  part('U1', 'Sensor', [
    ['VCC', 'power_in', 'v3'],
    ['GND', 'ground', 'gnd'],
    ['D', 'input', 'sig', { limits: { vMin: -0.3, vMax: 3.6 } }],
  ]);

/** A microcontroller board with one output pin rated 40 mA out, 20 mA in. */
const board = (id = 'U1', net = 'pin'): ErcPart =>
  part(id, 'Board', [
    ['VCC', 'power_in', 'vcc'],
    ['GND', 'ground', 'gnd'],
    ['D5', 'output', net, { limits: { iMaxSource: 0.04, iMaxSink: 0.02 } }],
  ]);

const regulator = (): ErcPart =>
  part('PS1', 'Regulator', [
    ['OUT', 'power_out', 'rail', { limits: { iMaxSource: 0.5 } }],
    ['GND', 'ground', 'gnd'],
  ]);

const capacitor = (polarised: boolean, extra: Partial<ErcPart> = {}): ErcPart =>
  part(
    'C1',
    polarised ? 'Electrolytic capacitor' : 'Ceramic capacitor',
    [
      ['+', 'passive', 'a', polarised ? { polarity: 'positive' } : {}],
      ['-', 'passive', 'b', polarised ? { polarity: 'negative' } : {}],
    ],
    polarised
      ? // As in a real one, the plates sit behind a small series resistance.
        [
          { role: 'resistor', nodes: ['a', 'C1/plate'], resistance: 0.2 },
          { role: 'capacitor', nodes: ['C1/plate', 'b'] },
        ]
      : [{ role: 'capacitor', nodes: ['a', 'b'] }],
    { ratings: { voltage: 16 }, ...extra },
  );

/** A 5 V CMOS input: low below 1.5 V, high above 3.5 V. */
const gate = (): ErcPart =>
  part('U2', 'Logic gate', [
    ['VCC', 'power_in', 'vcc'],
    ['GND', 'ground', 'gnd'],
    ['A', 'input', 'sig', { logic: { vil: 0.3, vih: 0.7, relativeTo: 'VCC' } }],
  ]);

interface Case {
  readonly fails: readonly [run: Run, says: RegExp][];
  readonly passes: readonly Run[];
}

const CASES: Record<RuntimeRuleId, Case> = {
  'PIN-OVERVOLTAGE': {
    fails: [
      [
        { circuit: { parts: [sensor()], wires: [] }, at: steady({ volts: { 'U1.D': 5 } }) },
        /U1 D is at 5 V\. The absolute maximum for this pin of Sensor is 3\.6 V/,
      ],
    ],
    passes: [
      { circuit: { parts: [sensor()], wires: [] }, at: steady({ volts: { 'U1.D': 3.3 } }) },
      // A spike of a millisecond is not a sustained overvoltage.
      {
        circuit: { parts: [sensor()], wires: [] },
        at: (t) => ({ volts: { 'U1.D': t >= 0.1 && t < 0.101 ? 5 : 3.3 } }),
      },
    ],
  },

  'PIN-NEGATIVE-VOLTAGE': {
    fails: [
      [
        { circuit: { parts: [sensor()], wires: [] }, at: steady({ volts: { 'U1.D': -2 } }) },
        /U1 D is at -2 V, below the -300 mV this pin of Sensor withstands/,
      ],
    ],
    passes: [{ circuit: { parts: [sensor()], wires: [] }, at: steady({ volts: { 'U1.D': 0 } }) }],
  },

  'PIN-OVERCURRENT': {
    fails: [
      [
        { circuit: { parts: [board()], wires: [] }, at: steady({ amps: { 'U1.D5': -0.062 } }) },
        /U1 D5 is sourcing 62 mA\. The limit for this pin of Board is 40 mA/,
      ],
      [
        { circuit: { parts: [board()], wires: [] }, at: steady({ amps: { 'U1.D5': 0.05 } }) },
        /U1 D5 is sinking 50 mA\. The limit for this pin of Board is 20 mA/,
      ],
    ],
    passes: [
      { circuit: { parts: [board()], wires: [] }, at: steady({ amps: { 'U1.D5': -0.015 } }) },
    ],
  },

  'PART-OVERPOWER': {
    fails: [
      [
        {
          circuit: {
            parts: [part('R1', 'Resistor', [], [], { ratings: { power: 0.25 } })],
            wires: [],
          },
          at: steady({ watts: { R1: 0.81 } }),
        },
        /R1 \(Resistor\) is turning 810 mW into heat; it is rated for 250 mW/,
      ],
    ],
    passes: [
      {
        circuit: {
          parts: [part('R1', 'Resistor', [], [], { ratings: { power: 0.25 } })],
          wires: [],
        },
        at: steady({ watts: { R1: 0.08 } }),
      },
      // A part that has a rule of its own for this is left to that rule.
      {
        circuit: {
          parts: [
            part('R1', 'Resistor', [], [], {
              ratings: { power: 0.25 },
              ownRules: ['PART-OVERPOWER'],
            }),
          ],
          wires: [],
        },
        at: steady({ watts: { R1: 0.81 } }),
      },
    ],
  },

  'SUPPLY-OVERLOAD': {
    fails: [
      [
        { circuit: { parts: [regulator()], wires: [] }, at: steady({ amps: { 'PS1.OUT': -0.9 } }) },
        /PS1 OUT is delivering 900 mA; Regulator can give 500 mA/,
      ],
    ],
    passes: [
      { circuit: { parts: [regulator()], wires: [] }, at: steady({ amps: { 'PS1.OUT': -0.2 } }) },
    ],
  },

  'CAP-OVERVOLTAGE': {
    fails: [
      [
        {
          circuit: { parts: [capacitor(false)], wires: [] },
          at: steady({ volts: { 'C1.+': 25, 'C1.-': 0 } }),
        },
        /C1 \(Ceramic capacitor\) has 25 V across it and is rated for 16 V/,
      ],
    ],
    passes: [
      {
        circuit: { parts: [capacitor(false)], wires: [] },
        at: steady({ volts: { 'C1.+': 9, 'C1.-': 0 } }),
      },
    ],
  },

  'CAP-REVERSE': {
    fails: [
      [
        {
          circuit: { parts: [capacitor(true)], wires: [] },
          at: steady({ volts: { 'C1.+': 0, 'C1.-': 5 } }),
        },
        /C1 \(Electrolytic capacitor\) has 5 V across it the wrong way round/,
      ],
    ],
    passes: [
      {
        circuit: { parts: [capacitor(true)], wires: [] },
        at: steady({ volts: { 'C1.+': 5, 'C1.-': 0 } }),
      },
      // A capacitor without polarity does not mind which way round it is.
      {
        circuit: { parts: [capacitor(false)], wires: [] },
        at: steady({ volts: { 'C1.+': 0, 'C1.-': 5 } }),
      },
    ],
  },

  'LOGIC-UNDEFINED-LEVEL': {
    fails: [
      [
        {
          circuit: { parts: [gate()], wires: [] },
          at: steady({ volts: { 'U2.VCC': 5, 'U2.A': 2.5 } }),
        },
        /U2 A is at 2\.5 V\. Logic gate reads low below 1\.5 V and high above 3\.5 V/,
      ],
    ],
    passes: [
      {
        circuit: { parts: [gate()], wires: [] },
        at: steady({ volts: { 'U2.VCC': 5, 'U2.A': 4.6 } }),
      },
      // An edge that takes 30 ms to cross the band is slow, but it is an edge.
      {
        circuit: { parts: [gate()], wires: [] },
        at: (t) => ({ volts: { 'U2.VCC': 5, 'U2.A': t < 0.1 ? 0 : t < 0.13 ? 2.5 : 5 } }),
      },
    ],
  },

  'BUS-CONTENTION-RUNTIME': {
    fails: [
      [
        {
          circuit: { parts: [board('U1', 'bus'), board('U2', 'bus')], wires: [] },
          at: steady({ amps: { 'U1.D5': -0.03, 'U2.D5': 0.03 } }),
        },
        /U1 D5 is driving the line high while U2 D5 drives it low: 30 mA flows/,
      ],
    ],
    passes: [
      // Both drive the same way: the load takes the current, not the other output.
      {
        circuit: { parts: [board('U1', 'bus'), board('U2', 'bus')], wires: [] },
        at: steady({ amps: { 'U1.D5': -0.01, 'U2.D5': -0.01 } }),
      },
    ],
  },
};

const idsOf = (issues: readonly Issue[]): string[] => issues.map((issue) => issue.ruleId);

describe.each(RUNTIME_RULE_IDS)('%s', (ruleId) => {
  const { fails, passes } = CASES[ruleId];

  it.each(fails.map((entry, index) => [index + 1, ...entry] as const))(
    'speaks in failing run %i, with the measured value and the limit',
    (_, failing, says) => {
      const found = watch(failing).filter((issue) => issue.ruleId === ruleId);

      expect(found).toHaveLength(1);
      const [issue] = found;
      expect(issue?.explanation).toMatch(says);
      expect(issue?.phase).toBe('runtime');
      expect(issue?.suggestion.length).toBeGreaterThan(25);
      expect(issue?.measured?.limit).toBeTypeOf('number');
      expect(issue?.targets.parts.length).toBeGreaterThanOrEqual(1);
      expect(`${issue?.explanation ?? ''}${issue?.suggestion ?? ''}`).not.toMatch(/undefined|NaN/);
    },
  );

  it.each(passes.map((passing, index) => [index + 1, passing] as const))(
    'stays silent in passing run %i',
    (_, passing) => {
      expect(idsOf(watch(passing))).not.toContain(ruleId);
    },
  );
});

describe('RuntimeRules', () => {
  it('has a failing and a passing run for every generic rule of SPEC 10.4', () => {
    expect(Object.keys(CASES).sort()).toEqual([...RUNTIME_RULE_IDS].sort());
    expect(RUNTIME_RULE_IDS).toHaveLength(9);
  });

  it('judges a sustained reading, not a spike', () => {
    const rules = new RuntimeRules({ parts: [sensor()], wires: [] });
    const at = (time: number, volts: number): void => {
      rules.sample(time, {
        voltage: (pin) => (pin.pinId === 'D' ? volts : 0),
        current: () => 0,
        power: () => 0,
      });
    };

    // 5 V from the start: within a few time constants it counts.
    let time = 0;
    for (; rules.raised.length === 0 && time < 1; time += 0.001) at(time, 5);

    expect(time).toBeGreaterThan(SUSTAIN_SECONDS);
    expect(time).toBeLessThan(3 * SUSTAIN_SECONDS);
  });

  it('measures a pin against the ground pin of its own part', () => {
    // The sensor's ground is itself at 2 V: 5 V on the pin is 3 V to the sensor.
    const issues = watch({
      circuit: { parts: [sensor()], wires: [] },
      at: steady({ volts: { 'U1.D': 5, 'U1.GND': 2 } }),
    });

    expect(issues).toEqual([]);
  });

  it('waits before calling an input undefined', () => {
    const run = (seconds: number): string[] =>
      idsOf(
        watch({
          circuit: { parts: [gate()], wires: [] },
          at: steady({ volts: { 'U2.VCC': 5, 'U2.A': 2.5 } }),
          seconds,
        }),
      );

    expect(run(UNDEFINED_LEVEL_SECONDS - 0.01)).toEqual([]);
    expect(run(UNDEFINED_LEVEL_SECONDS + 0.01)).toEqual(['LOGIC-UNDEFINED-LEVEL']);
  });

  it('keeps one issue per problem, with the latest reading', () => {
    const issues = watch({
      circuit: { parts: [board()], wires: [] },
      at: (t) => ({ amps: { 'U1.D5': t < 0.15 ? -0.05 : -0.08 } }),
    });

    expect(issues).toHaveLength(1);
    expect(issues[0]?.measured?.value).toBeCloseTo(0.08, 3);
  });

  it('leaves a rule to the part that declares it itself', () => {
    const issues = watch({
      circuit: {
        parts: [capacitor(true, { ownRules: ['CAP-REVERSE', 'CAP-OVERVOLTAGE'] })],
        wires: [],
      },
      at: steady({ volts: { 'C1.+': 0, 'C1.-': 30 } }),
    });

    expect(issues).toEqual([]);
  });
});
