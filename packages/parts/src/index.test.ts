import { describe, expect, it } from 'vitest';
import { PART_CATEGORIES, PART_SCHEMA_VERSION, PIN_GRID_PITCH_MM, packageName } from './index.ts';

describe('@circuit-sim/parts', () => {
  it('is importable from the test harness', () => {
    expect(packageName).toBe('@circuit-sim/parts');
  });

  it('is tested headless, without a DOM', () => {
    expect('document' in globalThis).toBe(false);
  });
});

describe('part contract constants (spec section 8)', () => {
  it('declares schema version 1.0', () => {
    expect(PART_SCHEMA_VERSION).toBe('1.0');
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

  it('has no duplicate categories and only kebab-case ids', () => {
    expect(new Set(PART_CATEGORIES).size).toBe(PART_CATEGORIES.length);
    for (const category of PART_CATEGORIES) {
      expect(category).toMatch(/^[a-z]+(-[a-z]+)*$/);
    }
  });
});
