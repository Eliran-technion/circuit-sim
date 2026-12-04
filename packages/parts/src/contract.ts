/**
 * Constants taken verbatim from the part package contract (docs/SPEC.md, section 8).
 * Other tools generate `.part.json` files against these values. Do not change them
 * without bumping `PART_SCHEMA_VERSION` and telling the owner.
 */

/** Value of `schemaVersion` in a `.part.json` file (section 8.1). */
export const PART_SCHEMA_VERSION = '1.0';

/** Pins intended for breadboards sit on this grid, in millimetres (section 8). */
export const PIN_GRID_PITCH_MM = 2.54;

/** The fixed `meta.category` enum (section 8.7), in specification order. */
export const PART_CATEGORIES = [
  'power',
  'passive',
  'semiconductor',
  'optoelectronics',
  'switches-input',
  'sensors',
  'actuators',
  'displays',
  'ics-logic',
  'ics-analog',
  'microcontrollers',
  'modules',
  'connectors',
  'instruments',
  'breadboards',
] as const;

export type PartCategory = (typeof PART_CATEGORIES)[number];
