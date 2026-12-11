import { PIN_TYPES, type PinType } from './pin-types.ts';

/** What joining two pins of given types amounts to. */
export type PinPairVerdict = 'ok' | 'warning' | 'error';

/**
 * The pairs of pin types that should not simply be joined (SPEC 10.2,
 * `NET-PINTYPE-CONFLICT`), in the manner of the pin conflict map of a schematic editor.
 * Every pair not listed is fine. The table is read in both directions.
 *
 * Reasoning, briefly: two things that each insist on a voltage must not be tied
 * together (errors); something that can let go of the line next to something that
 * insists is suspicious (warnings); inputs and passive pins go with anything.
 */
const CONFLICTS: readonly (readonly [PinType, PinType, PinPairVerdict])[] = [
  // A pin marked "do not connect" is connected.
  ...PIN_TYPES.map((type): [PinType, PinType, PinPairVerdict] => ['no_connect', type, 'error']),

  // Push-pull outputs against anything else that drives.
  ['output', 'output', 'error'],
  ['output', 'power_out', 'error'],
  ['output', 'ground', 'error'],
  ['output', 'analog_out', 'error'],
  ['output', 'open_drain', 'error'],
  ['output', 'open_source', 'error'],
  ['output', 'tri_state', 'warning'],
  ['output', 'bidirectional', 'warning'],

  // Supplies.
  ['power_out', 'power_out', 'error'],
  ['power_out', 'ground', 'error'],
  ['power_out', 'analog_out', 'error'],
  ['power_out', 'open_drain', 'error'],
  ['power_out', 'open_source', 'warning'],
  ['power_out', 'tri_state', 'warning'],
  ['power_out', 'bidirectional', 'warning'],

  // Ground.
  ['ground', 'analog_out', 'error'],
  ['ground', 'open_source', 'error'],
  ['ground', 'tri_state', 'warning'],

  // Analogue outputs.
  ['analog_out', 'analog_out', 'error'],
  ['analog_out', 'tri_state', 'warning'],
  ['analog_out', 'bidirectional', 'warning'],
  ['analog_out', 'open_drain', 'warning'],
  ['analog_out', 'open_source', 'warning'],

  // An open drain pulls down, an open source pulls up: together they can fight.
  ['open_drain', 'open_source', 'warning'],
];

const table = new Map<string, PinPairVerdict>();
for (const [a, b, verdict] of CONFLICTS) {
  table.set(`${a}|${b}`, verdict);
  table.set(`${b}|${a}`, verdict);
}

/** Whether pins of these two types may be joined. */
export function pinPairVerdict(a: PinType, b: PinType): PinPairVerdict {
  return table.get(`${a}|${b}`) ?? 'ok';
}

/** How a pin type is said to a user. */
export function pinTypeName(type: PinType): string {
  const names: Record<PinType, string> = {
    power_in: 'supply input',
    power_out: 'supply output',
    ground: 'ground',
    input: 'input',
    output: 'push-pull output',
    bidirectional: 'bidirectional pin',
    tri_state: 'three-state output',
    open_drain: 'open-drain output',
    open_source: 'open-source output',
    analog_in: 'analogue input',
    analog_out: 'analogue output',
    passive: 'passive pin',
    no_connect: 'do-not-connect pin',
  };
  return names[type];
}
