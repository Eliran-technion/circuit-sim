/**
 * Constants of the part package contract (docs/SPEC.md, section 8).
 * Other tools generate `.part.json` files against these values. Do not change them
 * without bumping `PART_SCHEMA_VERSION`, recording it in docs/DECISIONS.md and telling
 * the owner.
 */

/**
 * Value of `schemaVersion` written by this version of the format (section 8.1).
 * 1.1 added the optional `visual.model3d` block; everything else is 1.0.
 */
export const PART_SCHEMA_VERSION = '1.1';

/** Every `schemaVersion` the loader accepts. */
export const SUPPORTED_SCHEMA_VERSIONS = ['1.0', '1.1'] as const;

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

/** The pin `type` enum that drives the generic ERC matrix (section 8.4). */
export const PIN_TYPES = [
  'power_in',
  'power_out',
  'ground',
  'input',
  'output',
  'bidirectional',
  'tri_state',
  'open_drain',
  'open_source',
  'analog_in',
  'analog_out',
  'passive',
  'no_connect',
] as const;

export type PinType = (typeof PIN_TYPES)[number];

/** The `model.kind` enum (section 8.6). */
export const MODEL_KINDS = [
  'subcircuit',
  'behavioral',
  'hybrid',
  'mcu',
  'breadboard',
  'instrument',
] as const;

export type ModelKind = (typeof MODEL_KINDS)[number];

export const PROPERTY_TYPES = ['number', 'enum', 'boolean', 'string'] as const;
export type PropertyType = (typeof PROPERTY_TYPES)[number];

export const CONTROL_TYPES = ['slider', 'toggle', 'momentary', 'knob', 'select'] as const;
export type ControlType = (typeof CONTROL_TYPES)[number];
