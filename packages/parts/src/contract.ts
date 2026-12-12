/**
 * Constants of the part package contract (docs/SPEC.md, section 8).
 * Other tools generate `.part.json` files against these values. Do not change them
 * without bumping `PART_SCHEMA_VERSION`, recording it in docs/DECISIONS.md and telling
 * the owner.
 */

/**
 * Value of `schemaVersion` written by this version of the format (section 8.1).
 * 1.1 added the optional `visual.model3d` block. 1.2 added what instruments need: the
 * `supply` primitive, expressions inside a source's `waveform`, and the `readouts` and
 * `traces` of an instrument model. 1.3 added the scripted test master of a self-test,
 * and `master.*` and `state.*` in its expectations. 1.4 added the `gbw` and `slewRate`
 * parameters of the `opamp` primitive. Everything else is 1.0.
 */
export const PART_SCHEMA_VERSION = '1.4';

/** Every `schemaVersion` the loader accepts. */
export const SUPPORTED_SCHEMA_VERSIONS = ['1.0', '1.1', '1.2', '1.3', '1.4'] as const;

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

/** The pin `type` enum that drives the generic ERC matrix (section 8.4). Defined in core. */
export { PIN_TYPES, type PinType } from '@circuit-sim/core';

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
