/**
 * Every built-in part must go through the same loader as a user's part and prove itself
 * with its own self-tests (SPEC 14: "each with self-tests"; SPEC 17: CI validates and
 * self-tests every library part).
 */
import { describe, expect, it } from 'vitest';
import { PART_SCHEMA_VERSION, loadPart, runSelfTests } from '../src/index.ts';
import { libraryFiles, readLibraryPart } from './support/library.ts';

const files = libraryFiles();
const ids = files.map((file) => file.replace('.part.json', ''));

describe('built-in library', () => {
  it('holds the first fifteen parts', () => {
    expect(ids).toEqual([
      'capacitor-ceramic',
      'capacitor-electrolytic',
      'diode-1n4007',
      'diode-1n4148',
      'inductor',
      'led-5mm-blue',
      'led-5mm-green',
      'led-5mm-red',
      'led-5mm-white',
      'led-5mm-yellow',
      'potentiometer',
      'push-button-6mm',
      'resistor',
      'slide-switch-spdt',
      'zener-bzx55c5v1',
    ]);
  });

  describe.each(ids)('%s', (id) => {
    const definition = readLibraryPart(id);
    const result = loadPart(definition);

    it('loads without errors or warnings', () => {
      expect(result.ok ? [] : result.errors).toEqual([]);
      expect(result.warnings).toEqual([]);
    });

    it('is named after its id and written in the current format', () => {
      expect(definition.id).toBe(id);
      expect(definition.schemaVersion).toBe(PART_SCHEMA_VERSION);
      expect(definition.version).toMatch(/^\d+\.\d+\.\d+$/);
    });

    it('passes every one of its self-tests', () => {
      if (!result.ok) throw new Error('the part did not load');
      const tests = runSelfTests(result.part);
      const failures = tests
        .filter((test) => test.status !== 'passed')
        .map(
          (test) =>
            `${test.name}: ${test.status} ${test.message ?? ''} ${test.expectations
              .filter((e) => !e.passed)
              .map((e) => `${e.subject} ${e.detail}`)
              .join('; ')}`,
        );

      expect(tests.length).toBeGreaterThanOrEqual(2);
      expect(failures).toEqual([]);
    });

    it('describes itself: a description, and the assumptions behind its model', () => {
      expect(definition.meta.description?.length).toBeGreaterThan(30);
      expect(definition.meta.notes?.length).toBeGreaterThan(60);
      expect(definition.meta.tags?.length).toBeGreaterThanOrEqual(2);
    });

    it('fits a breadboard and has a 3D model', () => {
      expect(definition.visual.placement?.breadboard).toBe(true);
      expect(definition.visual.model3d?.solids.length).toBeGreaterThanOrEqual(3);
      // Every lead of the 3D model goes down through the board at a pin position.
      const tubes =
        definition.visual.model3d?.solids.filter((solid) => solid.shape === 'tube') ?? [];
      for (const pin of definition.pins) {
        const reached = tubes.some((tube) =>
          tube.path.some(
            ([x, y, z]) =>
              Math.abs(x - pin.position.x) < 0.01 && Math.abs(y - pin.position.y) < 0.01 && z < 0,
          ),
        );
        expect(reached, `pin ${pin.id} has no lead in the 3D model`).toBe(true);
      }
    });

    it('guards its ratings with at least one rule, tested both ways', () => {
      expect(definition.rules?.length).toBeGreaterThanOrEqual(1);
      const expectations = (definition.selfTests ?? []).flatMap((test) => test.expect);
      for (const rule of definition.rules ?? []) {
        const about = expectations.filter((e) => 'issue' in e && e.issue === rule.id);
        expect(
          about.some((e) => 'issue' in e && !e.present),
          `${rule.id}: no self-test shows it staying quiet`,
        ).toBe(true);
        if (rule.id.includes('REVERSE-BREAKDOWN')) continue;
        expect(
          about.some((e) => 'issue' in e && e.present),
          `${rule.id}: no self-test shows it firing`,
        ).toBe(true);
      }
    });
  });

  it('has no two parts with the same id or the same name', () => {
    const definitions = ids.map(readLibraryPart);
    expect(new Set(definitions.map((definition) => definition.id)).size).toBe(ids.length);
    expect(new Set(definitions.map((definition) => definition.meta.name)).size).toBe(ids.length);
  });
});
