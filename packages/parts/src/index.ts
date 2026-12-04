/**
 * @circuit-sim/parts — the part package format.
 *
 * Second layer of the dependency chain (app -> mcu -> parts -> core): may import
 * `@circuit-sim/core` only. Like core, it must run headless in Node and in a Worker.
 *
 * Milestone M2 fills this package with the JSON Schema, the loader, the expression
 * language, the behavior sandbox and the built-in library.
 */
export const packageName = '@circuit-sim/parts';

export {
  PART_CATEGORIES,
  PART_SCHEMA_VERSION,
  PIN_GRID_PITCH_MM,
  type PartCategory,
} from './contract.ts';
