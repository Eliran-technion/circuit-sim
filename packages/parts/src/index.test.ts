import { describe, expect, it } from 'vitest';
import {
  CONTROL_TYPES,
  MODEL_KINDS,
  PART_CATEGORIES,
  PART_SCHEMA_VERSION,
  PIN_GRID_PITCH_MM,
  PIN_TYPES,
  PROPERTY_TYPES,
  SUPPORTED_SCHEMA_VERSIONS,
  packageName,
  partSchema,
} from './index.ts';

describe('@circuit-sim/parts', () => {
  it('is importable from the test harness', () => {
    expect(packageName).toBe('@circuit-sim/parts');
  });

  it('is tested headless, without a DOM', () => {
    expect('document' in globalThis).toBe(false);
  });
});

describe('part contract constants (spec section 8)', () => {
  it('writes schema version 1.4 and still reads 1.0 to 1.3', () => {
    expect(PART_SCHEMA_VERSION).toBe('1.4');
    expect(SUPPORTED_SCHEMA_VERSIONS).toEqual(['1.0', '1.1', '1.2', '1.3', '1.4']);
  });

  it('uses the 2.54 mm breadboard pin grid', () => {
    expect(PIN_GRID_PITCH_MM).toBe(2.54);
  });

  it('lists exactly the categories of section 8.7, in order', () => {
    expect(PART_CATEGORIES).toEqual([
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
    ]);
  });

  it('lists exactly the pin types of section 8.4', () => {
    expect(PIN_TYPES).toEqual([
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
    ]);
  });

  it('has no duplicate categories and only kebab-case ids', () => {
    expect(new Set(PART_CATEGORIES).size).toBe(PART_CATEGORIES.length);
    for (const category of PART_CATEGORIES) {
      expect(category).toMatch(/^[a-z]+(-[a-z]+)*$/);
    }
  });
});

describe('the TypeScript constants and the JSON Schema say the same thing', () => {
  /** Follows a path of object keys into the schema. */
  function schemaAt(...path: string[]): unknown {
    let node: unknown = partSchema;
    for (const key of path) {
      node =
        typeof node === 'object' && node !== null
          ? (node as Record<string, unknown>)[key]
          : undefined;
    }
    return node;
  }

  it.each([
    ['schema versions', SUPPORTED_SCHEMA_VERSIONS, ['properties', 'schemaVersion', 'enum']],
    ['categories', PART_CATEGORIES, ['$defs', 'meta', 'properties', 'category', 'enum']],
    ['pin types', PIN_TYPES, ['$defs', 'pin', 'properties', 'type', 'enum']],
    ['model kinds', MODEL_KINDS, ['$defs', 'model', 'properties', 'kind', 'enum']],
    ['property types', PROPERTY_TYPES, ['$defs', 'property', 'properties', 'type', 'enum']],
    ['control types', CONTROL_TYPES, ['$defs', 'control', 'properties', 'type', 'enum']],
  ])('%s', (_, constant, path) => {
    expect(schemaAt(...path)).toEqual([...constant]);
  });
});
