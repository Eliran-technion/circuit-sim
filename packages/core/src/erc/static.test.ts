/**
 * One failing and one passing circuit for every static rule id (SPEC 10.6: "a rule
 * without both tests is not done"). The table below is typed by rule id, so a rule
 * added to the list without its two circuits does not compile.
 */
import { describe, expect, it } from 'vitest';
import type { Issue } from '../issues.ts';
import { PIN_TYPES, type PinType } from './pin-types.ts';
import { pinPairVerdict } from './pin-matrix.ts';
import { STATIC_RULE_IDS, checkWiring, type StaticRuleId } from './static.ts';
import type { ErcCircuit, ErcElement, ErcPart, ErcPin, ErcWire } from './types.ts';

// ----- a small vocabulary for writing circuits down -----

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

const battery = (id: string, plus: string, minus: string, voltage = 9): ErcPart =>
  part(
    id,
    'Battery',
    [
      ['+', 'power_out', plus],
      ['-', 'ground', minus],
    ],
    [
      { role: 'source', nodes: [`${id}/cell`, minus], voltage },
      { role: 'resistor', nodes: [`${id}/cell`, plus], resistance: 1.7 },
    ],
    { tags: ['battery'] },
  );

/** A bench supply: a set voltage, and a limit on the current it delivers. */
const benchSupply = (id: string, plus: string, minus: string, voltage: number, limit: number) =>
  part(
    id,
    'Bench power supply',
    [
      ['+', 'power_out', plus],
      ['-', 'ground', minus],
    ],
    [{ role: 'source', nodes: [plus, minus], voltage, currentLimit: limit }],
    { tags: ['supply'] },
  );

const resistor = (id: string, a: string, b: string, resistance = 1000): ErcPart =>
  part(
    id,
    'Resistor',
    [
      ['1', 'passive', a, { required: true }],
      ['2', 'passive', b, { required: true }],
    ],
    [{ role: 'resistor', nodes: [a, b], resistance }],
  );

const diodeLike = (id: string, name: string, tags: string[], anode: string, cathode: string) =>
  part(
    id,
    name,
    [
      ['A', 'passive', anode, { name: 'Anode', polarity: 'positive', required: true }],
      ['K', 'passive', cathode, { name: 'Cathode', polarity: 'negative', required: true }],
    ],
    [{ role: 'diode', nodes: [anode, cathode] }],
    { tags },
  );
const led = (id: string, anode: string, cathode: string): ErcPart =>
  diodeLike(id, 'LED', ['led'], anode, cathode);
const diode = (id: string, anode: string, cathode: string): ErcPart =>
  diodeLike(id, 'Diode', ['diode'], anode, cathode);

const electrolytic = (id: string, plus: string, minus: string): ErcPart =>
  part(
    id,
    'Electrolytic capacitor',
    [
      ['+', 'passive', plus, { polarity: 'positive' }],
      ['-', 'passive', minus, { polarity: 'negative' }],
    ],
    // As in a real one, the plates sit behind a small series resistance.
    [
      { role: 'resistor', nodes: [plus, `${id}/plate`], resistance: 0.2 },
      { role: 'capacitor', nodes: [`${id}/plate`, minus] },
    ],
  );

const motor = (id: string, a: string, b: string): ErcPart =>
  part(
    id,
    'DC motor',
    [
      ['A', 'passive', a],
      ['B', 'passive', b],
    ],
    [
      { role: 'resistor', nodes: [a, `${id}/n1`], resistance: 20 },
      { role: 'inductor', nodes: [`${id}/n1`, `${id}/n2`], resistance: 0, inductance: 0.008 },
      { role: 'other', nodes: [`${id}/n2`, b] },
    ],
    { tags: ['motor'] },
  );

const transistor = (id: string, collector: string, base: string, emitter: string): ErcPart =>
  part(
    id,
    'NPN transistor',
    [
      ['C', 'passive', collector],
      ['B', 'passive', base],
      ['E', 'passive', emitter],
    ],
    [{ role: 'transistor', nodes: [collector, base, emitter] }],
  );

/** An integrated circuit: supply pins plus whatever else the test gives it. */
const chip = (id: string, vcc: string, gnd: string, pins: readonly PinSpec[] = []): ErcPart =>
  part(id, `Chip ${id}`, [
    ['VCC', 'power_in', vcc, { required: true, limits: { vMax: 6 }, operating: { vMin: 4.5 } }],
    ['GND', 'ground', gnd, { required: true }],
    ...pins,
  ]);

const circuit = (parts: ErcPart[], wires: ErcWire[] = []): ErcCircuit => ({ parts, wires });

const idsOf = (issues: readonly Issue[]): string[] => issues.map((issue) => issue.ruleId);

/** A sound circuit that every case builds on: battery, resistor and LED in a loop. */
const goodLoop = (): ErcPart[] => [
  battery('BAT1', 'plus', 'gnd'),
  resistor('R1', 'plus', 'mid', 330),
  led('LED1', 'mid', 'gnd'),
];

interface Case {
  /** Circuits in which the rule must speak, with a phrase its explanation must contain. */
  readonly fails: readonly [circuit: ErcCircuit, says: RegExp][];
  /** Circuits in which it must stay silent. */
  readonly passes: readonly ErcCircuit[];
}

const CASES: Record<StaticRuleId, Case> = {
  'NET-SHORT-SUPPLY': {
    fails: [
      [circuit([battery('BAT1', 'x', 'x')]), /BAT1 \+ is wired straight to BAT1 -/],
      [
        circuit([battery('BAT1', 'rail', 'gnd', 9), battery('BAT2', 'rail', 'gnd', 5)]),
        /BAT1 \+ \(9 V\) and BAT2 \+ \(5 V\) are on the same net/,
      ],
    ],
    passes: [
      circuit(goodLoop()),
      // Two equal supplies side by side are not a short.
      circuit([
        battery('BAT1', 'rail', 'gnd', 9),
        battery('BAT2', 'rail', 'gnd', 9),
        resistor('R1', 'rail', 'gnd'),
      ]),
    ],
  },

  'NET-OUTPUT-CONTENTION': {
    fails: [
      [
        circuit([
          battery('BAT1', 'vcc', 'gnd', 5),
          chip('U1', 'vcc', 'gnd', [['Q', 'output', 'bus']]),
          chip('U2', 'vcc', 'gnd', [['Q', 'output', 'bus']]),
        ]),
        /U1 Q and U2 Q are push-pull outputs wired together/,
      ],
    ],
    passes: [
      circuit([
        battery('BAT1', 'vcc', 'gnd', 5),
        chip('U1', 'vcc', 'gnd', [['Q', 'output', 'bus']]),
        chip('U2', 'vcc', 'gnd', [['D', 'input', 'bus']]),
      ]),
    ],
  },

  'NET-PINTYPE-CONFLICT': {
    fails: [
      [
        circuit([
          battery('BAT1', 'vcc', 'gnd', 5),
          chip('U1', 'vcc', 'gnd', [['Q', 'output', 'vcc']]),
        ]),
        /U1 Q is a push-pull output/,
      ],
      [
        circuit([
          battery('BAT1', 'vcc', 'gnd', 5),
          chip('U1', 'vcc', 'gnd', [['NC', 'no_connect', 'x']]),
          resistor('R1', 'x', 'gnd'),
        ]),
        /U1 NC is marked "do not connect"/,
      ],
      [
        // A plain bidirectional pin, not a microcontroller's, still gets the warning.
        circuit([
          battery('BAT1', 'vcc', 'gnd', 5),
          chip('U1', 'vcc', 'gnd', [['IO', 'bidirectional', 'line']]),
          chip('U2', 'vcc', 'gnd', [['Q', 'output', 'line']]),
        ]),
        /U1 IO is a bidirectional pin and U2 Q is a push-pull output/,
      ],
    ],
    passes: [
      circuit([
        battery('BAT1', 'vcc', 'gnd', 5),
        chip('U1', 'vcc', 'gnd', [
          ['Q', 'output', 'sig'],
          ['NC', 'no_connect', 'nowhere'],
        ]),
        chip('U2', 'vcc', 'gnd', [['D', 'input', 'sig']]),
        resistor('R1', 'sig', 'gnd', 10_000),
      ]),
      // A sensor's output on a microcontroller pin: the program makes the pin an input.
      circuit([
        battery('BAT1', 'vcc', 'gnd', 5),
        chip('U1', 'vcc', 'gnd', [['D6', 'bidirectional', 'echo', { functions: ['GPIO'] }]]),
        chip('U2', 'vcc', 'gnd', [['ECHO', 'output', 'echo']]),
      ]),
    ],
  },

  'PIN-OVERVOLTAGE-STATIC': {
    fails: [
      [
        circuit([battery('BAT1', 'vcc', 'gnd', 9), chip('U1', 'vcc', 'gnd')]),
        /U1 VCC is wired to the 9 V supply of BAT1\. The absolute maximum for this pin is 6 V/,
      ],
    ],
    passes: [circuit([battery('BAT1', 'vcc', 'gnd', 5), chip('U1', 'vcc', 'gnd')])],
  },

  'PIN-UNDERVOLTAGE-SUPPLY': {
    fails: [
      [
        circuit([battery('BAT1', 'vcc', 'gnd', 3), chip('U1', 'vcc', 'gnd')]),
        /U1 VCC is fed 3 V by BAT1, but U1 needs at least 4\.5 V/,
      ],
    ],
    passes: [circuit([battery('BAT1', 'vcc', 'gnd', 5), chip('U1', 'vcc', 'gnd')])],
  },

  'LOGIC-LEVEL-MISMATCH': {
    fails: [
      [
        // A 5 V output into an input that withstands 3.6 V.
        circuit([
          battery('BAT1', 'v5', 'gnd', 5),
          battery('BAT2', 'v3', 'gnd', 3.3),
          chip('U1', 'v5', 'gnd', [['Q', 'output', 'sig', { logic: { voh: 4.5 } }]]),
          part('U2', 'Sensor', [
            ['VCC', 'power_in', 'v3'],
            ['GND', 'ground', 'gnd'],
            ['D', 'input', 'sig', { limits: { vMax: 3.6 }, logic: { vih: 2 } }],
          ]),
        ]),
        /U1 Q drives 5 V when high, into U2 D, which withstands 3\.6 V at most/,
      ],
      [
        // A 3.3 V output that never reaches the 3.5 V a 5 V CMOS input needs.
        circuit([
          battery('BAT1', 'v5', 'gnd', 5),
          battery('BAT2', 'v3', 'gnd', 3.3),
          part('U1', 'Board', [
            ['VCC', 'power_in', 'v3'],
            ['GND', 'ground', 'gnd'],
            ['Q', 'output', 'sig', { logic: { voh: 2.9 } }],
          ]),
          chip('U2', 'v5', 'gnd', [
            ['D', 'input', 'sig', { logic: { vih: 0.7, relativeTo: 'VCC' } }],
          ]),
        ]),
        /U1 Q is only guaranteed to reach 2\.9 V when high, but U2 D needs 3\.5 V/,
      ],
    ],
    passes: [
      // The same 5 V output into a 5 V tolerant input.
      circuit([
        battery('BAT1', 'v5', 'gnd', 5),
        battery('BAT2', 'v3', 'gnd', 3.3),
        chip('U1', 'v5', 'gnd', [['Q', 'output', 'sig', { logic: { voh: 4.5 } }]]),
        part('U2', 'Sensor', [
          ['VCC', 'power_in', 'v3'],
          ['GND', 'ground', 'gnd'],
          ['D', 'input', 'sig', { limits: { vMax: 3.6 }, logic: { vih: 2, tolerant5V: true } }],
        ]),
      ]),
    ],
  },

  'PIN-REQUIRED-UNCONNECTED': {
    fails: [
      [
        circuit([battery('BAT1', 'plus', 'gnd'), resistor('R1', 'plus', 'open')]),
        /R1 2 is connected to nothing\. R1 \(Resistor\) does nothing with this pin open/,
      ],
      [
        circuit([battery('BAT1', 'vcc', 'gnd', 5), chip('U1', 'vcc', 'floating')]),
        /U1 GND is connected to nothing\. Without it U1 \(Chip U1\) has no power/,
      ],
    ],
    passes: [
      circuit(goodLoop()),
      // A part that is not wired at all is one finding of another rule, not one per pin.
      circuit([...goodLoop(), resistor('R9', 'a', 'b')]),
    ],
  },

  'PIN-INPUT-FLOATING': {
    fails: [
      [
        circuit([
          battery('BAT1', 'vcc', 'gnd', 5),
          chip('U1', 'vcc', 'gnd', [['EN', 'input', 'alone']]),
        ]),
        /Nothing drives U1 EN, and no resistor pulls it to a level/,
      ],
    ],
    passes: [
      // Pulled up through a resistor.
      circuit([
        battery('BAT1', 'vcc', 'gnd', 5),
        chip('U1', 'vcc', 'gnd', [['EN', 'input', 'en']]),
        resistor('R1', 'en', 'vcc', 10_000),
      ]),
      // Tied straight to ground.
      circuit([
        battery('BAT1', 'vcc', 'gnd', 5),
        chip('U1', 'vcc', 'gnd', [['EN', 'input', 'gnd']]),
      ]),
      // A microcontroller pin that nothing is wired to is just not used.
      circuit([
        battery('BAT1', 'vcc', 'gnd', 5),
        chip('U1', 'vcc', 'gnd', [['GPIO34', 'input', 'alone', { functions: ['INPUT_ONLY'] }]]),
      ]),
    ],
  },

  'PART-REVERSED': {
    fails: [
      [
        circuit([
          battery('BAT1', 'plus', 'gnd'),
          resistor('R1', 'plus', 'mid', 330),
          led('LED1', 'gnd', 'mid'),
        ]),
        /LED1 Anode leads to 0 V and Cathode to 9 V: it is in backwards/,
      ],
      [
        circuit([battery('BAT1', 'plus', 'gnd'), electrolytic('C1', 'gnd', 'plus')]),
        /A reversed electrolytic capacitor conducts, heats up and can burst/,
      ],
      [
        circuit([battery('BAT1', 'vcc', 'gnd', 5), chip('U1', 'gnd', 'vcc')]),
        /U1 GND is on the 5 V supply and VCC is on ground/,
      ],
    ],
    passes: [
      circuit(goodLoop()),
      circuit([battery('BAT1', 'plus', 'gnd'), electrolytic('C1', 'plus', 'gnd')]),
      // A diode that sits backwards on purpose: a flyback diode across a motor.
      circuit([
        battery('BAT1', 'plus', 'gnd'),
        motor('MOT1', 'plus', 'col'),
        diode('D1', 'col', 'plus'),
        transistor('Q1', 'col', 'base', 'gnd'),
        resistor('R1', 'plus', 'base'),
      ]),
    ],
  },

  'PART-SELF-SHORTED': {
    fails: [
      [
        circuit([
          battery('BAT1', 'plus', 'gnd'),
          resistor('R1', 'plus', 'row'),
          led('LED1', 'row', 'row'),
          resistor('R2', 'row', 'gnd'),
        ]),
        /Every pin of LED1 \(LED\) is on the same net/,
      ],
    ],
    passes: [
      circuit(goodLoop()),
      // A jumper joins its two ends inside itself: that is what it is for.
      circuit([
        ...goodLoop(),
        part(
          'J1',
          'Jumper',
          [
            ['1', 'passive', 'mid'],
            ['2', 'passive', 'mid'],
          ],
          [],
          { allPinsJoinedInside: true },
        ),
      ]),
    ],
  },

  'LED-NO-SERIES-RESISTANCE': {
    fails: [
      [
        circuit([battery('BAT1', 'plus', 'gnd'), led('LED1', 'plus', 'gnd')]),
        /LED1 \(LED\) sits across 9 V with only 1\.7 Ω in series/,
      ],
      [
        // A bench supply that would deliver two amperes.
        circuit([benchSupply('PS1', 'plus', 'gnd', 5, 2), led('LED1', 'plus', 'gnd')]),
        /LED1 \(LED\) sits across 5 V with only 0 Ω in series\. A diode does not limit its own current: the supply's limit of 2 A would flow/,
      ],
    ],
    passes: [
      circuit(goodLoop()),
      // The same LED the other way round blocks: no current to limit.
      circuit([battery('BAT1', 'plus', 'gnd'), led('LED1', 'gnd', 'plus')]),
      // A bench supply limited to 20 mA is itself what limits the current.
      circuit([benchSupply('PS1', 'plus', 'gnd', 5, 0.02), led('LED1', 'plus', 'gnd')]),
    ],
  },

  'GND-NOT-COMMON': {
    fails: [
      [
        circuit([
          battery('BAT1', 'v1', 'g1', 5),
          battery('BAT2', 'v2', 'g2', 5),
          chip('U1', 'v1', 'g1', [['TX', 'output', 'sig']]),
          chip('U2', 'v2', 'g2', [['RX', 'input', 'sig']]),
        ]),
        /the grounds of U1 and U2 are not connected/,
      ],
    ],
    passes: [
      circuit([
        battery('BAT1', 'v1', 'gnd', 5),
        battery('BAT2', 'v2', 'gnd', 5),
        chip('U1', 'v1', 'gnd', [['TX', 'output', 'sig']]),
        chip('U2', 'v2', 'gnd', [['RX', 'input', 'sig']]),
      ]),
    ],
  },

  'BUS-MISSING-PULLUP': {
    fails: [
      [
        circuit([
          battery('BAT1', 'vcc', 'gnd', 5),
          chip('U1', 'vcc', 'gnd', [['SDA', 'open_drain', 'sda']]),
          chip('U2', 'vcc', 'gnd', [['SDA', 'open_drain', 'sda']]),
        ]),
        /U1 SDA and U2 SDA can only pull this line low/,
      ],
    ],
    passes: [
      circuit([
        battery('BAT1', 'vcc', 'gnd', 5),
        chip('U1', 'vcc', 'gnd', [['SDA', 'open_drain', 'sda']]),
        chip('U2', 'vcc', 'gnd', [['SDA', 'open_drain', 'sda']]),
        resistor('R1', 'sda', 'vcc', 4700),
      ]),
    ],
  },

  'LOAD-ON-GPIO': {
    fails: [
      [
        circuit([
          battery('BAT1', 'vcc', 'gnd', 5),
          chip('U1', 'vcc', 'gnd', [
            ['D5', 'output', 'pin', { logic: { voh: 4.5 }, limits: { iMaxSource: 0.04 } }],
          ]),
          motor('MOT1', 'pin', 'gnd'),
        ]),
        /MOT1 \(DC motor\) is wired directly to U1 D5\. A logic pin can give 40 mA/,
      ],
    ],
    passes: [
      // A servo's signal input is meant for a logic pin; its supply is not on the pin.
      circuit([
        battery('BAT1', 'vcc', 'gnd', 5),
        chip('U1', 'vcc', 'gnd', [['D9', 'output', 'pin', { logic: { voh: 4.5 } }]]),
        part(
          'MOT1',
          'Servo',
          [
            ['VCC', 'power_in', 'vcc'],
            ['GND', 'ground', 'gnd'],
            ['SIG', 'input', 'pin', { logic: { vih: 2 } }],
          ],
          [],
          { tags: ['servo', 'motor'] },
        ),
      ]),
      // The pin controls a transistor; the transistor carries the motor.
      circuit([
        battery('BAT1', 'vcc', 'gnd', 5),
        chip('U1', 'vcc', 'gnd', [['D5', 'output', 'pin', { logic: { voh: 4.5 } }]]),
        resistor('R1', 'pin', 'base'),
        transistor('Q1', 'col', 'base', 'gnd'),
        motor('MOT1', 'vcc', 'col'),
        diode('D1', 'col', 'vcc'),
      ]),
    ],
  },

  'INDUCTIVE-NO-FLYBACK': {
    fails: [
      [
        circuit([
          battery('BAT1', 'plus', 'gnd'),
          motor('MOT1', 'plus', 'col'),
          transistor('Q1', 'col', 'base', 'gnd'),
          resistor('R1', 'plus', 'base'),
        ]),
        /MOT1 \(DC motor\) is switched by Q1, and its winding is an inductor/,
      ],
    ],
    passes: [
      circuit([
        battery('BAT1', 'plus', 'gnd'),
        motor('MOT1', 'plus', 'col'),
        diode('D1', 'col', 'plus'),
        transistor('Q1', 'col', 'base', 'gnd'),
        resistor('R1', 'plus', 'base'),
      ]),
      // A motor that nothing switches needs no diode.
      circuit([battery('BAT1', 'plus', 'gnd'), motor('MOT1', 'plus', 'gnd')]),
    ],
  },

  'MCU-PIN-CAPABILITY': {
    fails: [
      [
        circuit([
          battery('BAT1', 'vcc', 'gnd', 5),
          chip('U1', 'vcc', 'gnd', [['IO34', 'input', 'pin', { functions: ['INPUT_ONLY'] }]]),
          resistor('R1', 'pin', 'mid', 330),
          led('LED1', 'mid', 'gnd2'),
        ]),
        /U1 IO34 can only read: it has no output driver/,
      ],
      [
        circuit([
          battery('BAT1', 'vcc', 'gnd', 5),
          chip('U1', 'vcc', 'gnd', [['D2', 'bidirectional', 'pin', { functions: ['GPIO'] }]]),
          part('S1', 'Sensor', [['OUT', 'analog_out', 'pin']]),
        ]),
        /S1 OUT gives an analogue voltage, but U1 D2 has no analogue-to-digital converter/,
      ],
      [
        circuit([
          battery('BAT1', 'vcc', 'gnd', 5),
          chip('U1', 'vcc', 'gnd', [['IO0', 'bidirectional', 'pin', { functions: ['STRAPPING'] }]]),
          resistor('R1', 'pin', 'gnd', 1000),
        ]),
        /U1 IO0 is read when U1 resets/,
      ],
    ],
    passes: [
      circuit([
        battery('BAT1', 'vcc', 'gnd', 5),
        chip('U1', 'vcc', 'gnd', [
          ['A0', 'bidirectional', 'a', { functions: ['GPIO', 'ADC'] }],
          ['IO0', 'bidirectional', 'free', { functions: ['STRAPPING'] }],
          ['IO34', 'input', 'btn', { functions: ['INPUT_ONLY'] }],
        ]),
        part('S1', 'Sensor', [['OUT', 'analog_out', 'a']]),
        resistor('R1', 'btn', 'vcc', 10_000),
      ]),
    ],
  },

  'NET-ISLAND': {
    fails: [
      [
        circuit([...goodLoop(), resistor('R8', 'a', 'b'), resistor('R9', 'b', 'c')]),
        /R8 and R9 are wired to each other but to nothing that is powered/,
      ],
      [
        circuit([...goodLoop(), resistor('R9', 'a', 'b')]),
        /R9 \(Resistor\) is not connected to anything that is powered/,
      ],
    ],
    passes: [circuit(goodLoop())],
  },

  'WIRE-DANGLING': {
    fails: [
      [
        circuit(goodLoop(), [
          {
            id: 'w1',
            ends: [
              { pin: { instanceId: 'BB1', pinId: 'a1' }, company: 1 },
              { pin: { instanceId: 'BB1', pinId: 'f9' }, company: 0 },
            ],
          },
        ]),
        /The wire that ends in BB1 f9 meets nothing there/,
      ],
    ],
    passes: [
      circuit(goodLoop(), [
        {
          id: 'w1',
          ends: [
            { pin: { instanceId: 'BB1', pinId: 'a1' }, company: 1 },
            { pin: { instanceId: 'BB1', pinId: 'f9' }, company: 2 },
          ],
        },
      ]),
    ],
  },
};

/** Every issue must say what, where, why and how to fix it (SPEC 10.1). */
function expectWellFormed(issue: Issue): void {
  expect(issue.phase).toBe('static');
  expect(issue.title.length).toBeGreaterThan(10);
  expect(issue.explanation.length).toBeGreaterThan(60);
  expect(issue.suggestion.length).toBeGreaterThan(25);
  expect(issue.id).toContain(issue.ruleId);
  expect(
    issue.targets.parts.length + issue.targets.pins.length + issue.targets.nets.length,
  ).toBeGreaterThan(0);
  // No unfilled placeholder and no raw number that should have been formatted.
  expect(issue.explanation).not.toMatch(/undefined|NaN|\{|\}/);
  expect(issue.suggestion).not.toMatch(/undefined|NaN|\{|\}/);
}

describe.each(STATIC_RULE_IDS)('%s', (ruleId) => {
  const { fails, passes } = CASES[ruleId];

  it.each(fails.map((entry, index) => [index + 1, ...entry] as const))(
    'speaks in failing circuit %i, saying what is wrong and where',
    (_, failing, says) => {
      const found = checkWiring(failing).filter((issue) => issue.ruleId === ruleId);

      expect(found.length).toBeGreaterThanOrEqual(1);
      expect(found[0]?.explanation).toMatch(says);
      for (const issue of found) expectWellFormed(issue);
    },
  );

  it.each(passes.map((passing, index) => [index + 1, passing] as const))(
    'stays silent in passing circuit %i',
    (_, passing) => {
      expect(idsOf(checkWiring(passing))).not.toContain(ruleId);
    },
  );
});

describe('checkWiring', () => {
  it('finds nothing wrong with a battery, a resistor and an LED in a loop', () => {
    expect(checkWiring(circuit(goodLoop()))).toEqual([]);
  });

  it('finds nothing in an empty circuit', () => {
    expect(checkWiring(circuit([]))).toEqual([]);
  });

  it('has a failing and a passing circuit for every rule of SPEC 10.2', () => {
    expect(Object.keys(CASES).sort()).toEqual([...STATIC_RULE_IDS].sort());
    expect(STATIC_RULE_IDS).toHaveLength(18);
    for (const ruleId of STATIC_RULE_IDS) {
      expect(CASES[ruleId].fails.length, ruleId).toBeGreaterThanOrEqual(1);
      expect(CASES[ruleId].passes.length, ruleId).toBeGreaterThanOrEqual(1);
    }
  });

  it('lists errors before warnings before notes', () => {
    const issues = checkWiring(
      circuit([
        battery('BAT1', 'plus', 'gnd'),
        led('LED1', 'plus', 'gnd'),
        resistor('R1', 'plus', 'open'),
        resistor('R8', 'a', 'b'),
      ]),
    );

    expect(issues.map((issue) => [issue.severity, issue.ruleId])).toEqual([
      ['error', 'LED-NO-SERIES-RESISTANCE'],
      ['warning', 'PIN-REQUIRED-UNCONNECTED'],
      ['info', 'NET-ISLAND'],
    ]);
  });

  it('gives every issue an id of its own, the same on every run', () => {
    const wiring = circuit([
      battery('BAT1', 'plus', 'gnd'),
      led('LED1', 'plus', 'gnd'),
      led('LED2', 'plus', 'gnd'),
    ]);
    const ids = checkWiring(wiring).map((issue) => issue.id);

    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(2);
    expect(checkWiring(wiring).map((issue) => issue.id)).toEqual(ids);
  });

  it('puts the numbers a person needs into the issue', () => {
    const [issue] = checkWiring(
      circuit([battery('BAT1', 'plus', 'gnd'), led('LED1', 'plus', 'gnd')]),
    );

    expect(issue?.measured).toEqual({ quantity: 'resistance', value: 1.7, limit: 10, unit: 'Ω' });
    expect(issue?.targets.parts).toEqual(['LED1']);
    expect(issue?.suggestion).toBe(
      'Put a resistor in series with LED1. For an LED on 9 V, 470 Ω gives about 15 mA.',
    );
  });

  it('leaves a check to a part that has a rule of its own with the same id', () => {
    const bare = [battery('BAT1', 'plus', 'gnd'), led('LED1', 'plus', 'gnd')];
    const own = [
      battery('BAT1', 'plus', 'gnd'),
      { ...led('LED1', 'plus', 'gnd'), ownRules: ['LED-NO-SERIES-RESISTANCE'] },
    ];

    expect(idsOf(checkWiring(circuit(bare)))).toEqual(['LED-NO-SERIES-RESISTANCE']);
    expect(checkWiring(circuit(own))).toEqual([]);
  });

  it('takes a bench supply for the rail it is set to', () => {
    const fine = checkWiring(
      circuit([benchSupply('PS1', 'vcc', 'gnd', 5, 1), chip('U1', 'vcc', 'gnd')]),
    );
    const tooMuch = checkWiring(
      circuit([benchSupply('PS1', 'vcc', 'gnd', 12, 1), chip('U1', 'vcc', 'gnd')]),
    );

    expect(fine).toEqual([]);
    expect(idsOf(tooMuch)).toEqual(['PIN-OVERVOLTAGE-STATIC']);
    expect(tooMuch[0]?.explanation).toContain('U1 VCC is wired to the 12 V supply of PS1.');
  });

  it('suggests the current knob when an LED sits on a bench supply', () => {
    const [issue] = checkWiring(
      circuit([benchSupply('PS1', 'plus', 'gnd', 5, 2), led('LED1', 'plus', 'gnd')]),
    );

    expect(issue?.suggestion).toBe(
      "Turn the supply's current limit down to about 20 mA, or put a resistor in series with LED1. For an LED on 5 V, 200 Ω gives about 15 mA.",
    );
  });

  it('reads supply voltages through the resistance inside the supply', () => {
    // A 5 V supply seen behind 1.7 Ω is still a 5 V supply.
    const issues = checkWiring(
      circuit([battery('BAT1', 'vcc', 'gnd', 5.2), chip('U1', 'vcc', 'gnd')]),
    );

    expect(issues).toEqual([]);
  });

  it('follows a pull resistor to its rail, but not through an open switch', () => {
    const open = part(
      'SW1',
      'Switch',
      [
        ['1', 'passive', 'en'],
        ['2', 'passive', 'vcc'],
      ],
      [{ role: 'switch', nodes: ['en', 'vcc'], resistance: 1e12 }],
    );
    const closed = {
      ...open,
      elements: [{ role: 'switch' as const, nodes: ['en', 'vcc'], resistance: 0.05 }],
    };
    const board = [
      battery('BAT1', 'vcc', 'gnd', 5),
      chip('U1', 'vcc', 'gnd', [['EN', 'input', 'en']]),
    ];

    expect(idsOf(checkWiring(circuit([...board, open])))).toContain('PIN-INPUT-FLOATING');
    expect(idsOf(checkWiring(circuit([...board, closed])))).not.toContain('PIN-INPUT-FLOATING');
  });
});

describe('pin compatibility matrix', () => {
  it('reads the same in both directions', () => {
    for (const a of PIN_TYPES) {
      for (const b of PIN_TYPES) expect(pinPairVerdict(a, b)).toBe(pinPairVerdict(b, a));
    }
  });

  it('lets inputs, passive pins and supply inputs join anything but a do-not-connect pin', () => {
    for (const quiet of ['input', 'passive', 'power_in', 'analog_in'] as const) {
      for (const other of PIN_TYPES) {
        expect(pinPairVerdict(quiet, other)).toBe(other === 'no_connect' ? 'error' : 'ok');
      }
    }
  });

  it('forbids tying together things that each insist on a voltage', () => {
    expect(pinPairVerdict('output', 'output')).toBe('error');
    expect(pinPairVerdict('output', 'power_out')).toBe('error');
    expect(pinPairVerdict('power_out', 'ground')).toBe('error');
    expect(pinPairVerdict('output', 'tri_state')).toBe('warning');
    expect(pinPairVerdict('open_drain', 'open_drain')).toBe('ok');
    expect(pinPairVerdict('no_connect', 'no_connect')).toBe('error');
  });
});
