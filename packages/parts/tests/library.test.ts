/**
 * Every built-in part must go through the same loader as a user's part and prove itself
 * with its own self-tests (SPEC 14: "each with self-tests"; SPEC 17: CI validates and
 * self-tests every library part).
 */
import { afterAll, describe, expect, it } from 'vitest';
import { PART_SCHEMA_VERSION, loadPart, runSelfTestsAsync } from '../src/index.ts';
import { libraryFiles, readLibraryPart } from './support/library.ts';
import { createTestSandbox } from './support/node-sandbox.ts';

const files = libraryFiles();
const ids = files.map((file) => file.replace('.part.json', ''));
// One sandbox for every script of the library, as the app has one per simulation.
const sandbox = createTestSandbox({ callbackBudgetMs: 5000 });
afterAll(() => {
  sandbox.dispose();
});

describe('built-in library', () => {
  it('holds the parts of milestones M2 to M10', () => {
    expect(ids).toEqual([
      '74hc595',
      'arduino-nano',
      'arduino-uno-r3',
      'battery-9v',
      'bench-supply',
      'breadboard-full',
      'breadboard-half',
      'breadboard-mini',
      'buzzer-active',
      'buzzer-passive',
      'capacitor-ceramic',
      'capacitor-electrolytic',
      'diode-1n4007',
      'diode-1n4148',
      'esp32-devkit-v1',
      'hc-sr04',
      'inductor',
      'lcd1602-i2c',
      'lcd1602',
      'led-5mm-blue',
      'led-5mm-green',
      'led-5mm-red',
      'led-5mm-white',
      'led-5mm-yellow',
      'led-rgb-ca',
      'led-rgb-cc',
      'mosfet-2n7000',
      'mosfet-irlz44n',
      'motor-dc',
      'multimeter',
      'ne555',
      'opamp-lm358',
      'oscilloscope',
      'photoresistor-gl5528',
      'potentiometer',
      'push-button-6mm',
      'regulator-ams1117-3v3',
      'regulator-lm7805',
      'relay-module-5v',
      'resistor',
      'sensor-dht22',
      'servo-sg90',
      'signal-generator',
      'slide-switch-spdt',
      'ssd1306-oled',
      'thermistor-ntc-10k',
      'transistor-2n2222',
      'transistor-bc547',
      'transistor-bc557',
      'zener-bzx55c5v1',
    ]);
  });

  describe.each(ids)('%s', (id) => {
    const definition = readLibraryPart(id);
    const result = loadPart(definition);
    // A breadboard is only holes and the strips that join them: it has no ratings to
    // guard and nothing to self-test beyond its connections, which are checked below.
    const board = definition.model.kind === 'breadboard';
    const plugsIn = definition.visual.placement?.breadboard === true;

    it('loads without errors or warnings', () => {
      expect(result.ok ? [] : result.errors).toEqual([]);
      expect(result.warnings).toEqual([]);
    });

    it('is named after its id and written in the current format', () => {
      expect(definition.id).toBe(id);
      expect(definition.schemaVersion).toBe(PART_SCHEMA_VERSION);
      expect(definition.version).toMatch(/^\d+\.\d+\.\d+$/);
    });

    it('passes every one of its self-tests', { timeout: 60000 }, async () => {
      if (!result.ok) throw new Error('the part did not load');
      const tests = await runSelfTestsAsync(result.part, sandbox);
      const failures = tests
        .filter((test) => test.status !== 'passed')
        .map(
          (test) =>
            `${test.name}: ${test.status} ${test.message ?? ''} ${test.expectations
              .filter((e) => !e.passed)
              .map((e) => `${e.subject} ${e.detail}`)
              .join('; ')}`,
        );

      expect(tests.length).toBeGreaterThanOrEqual(board ? 0 : 2);
      expect(failures).toEqual([]);
    });

    it('describes itself: a description, and the assumptions behind its model', () => {
      expect(definition.meta.description?.length).toBeGreaterThan(30);
      expect(definition.meta.notes?.length).toBeGreaterThan(60);
      expect(definition.meta.tags?.length).toBeGreaterThanOrEqual(2);
    });

    it.runIf(board)('joins every hole to exactly one strip, on the 2.54 mm grid', () => {
      const groups = definition.internalConnections ?? [];
      const joined = groups.flat();
      expect(new Set(joined).size).toBe(joined.length);
      expect([...joined].sort()).toEqual(definition.pins.map((pin) => pin.id).sort());
      // Strips of five in the middle, rails in runs of 25 or 50.
      expect(new Set(groups.map((group) => group.length)).size).toBeLessThanOrEqual(2);
      for (const group of groups) expect([5, 25, 50]).toContain(group.length);

      const origin = definition.pins[0]?.position ?? { x: 0, y: 0 };
      for (const pin of definition.pins) {
        for (const offset of [pin.position.x - origin.x, pin.position.y - origin.y]) {
          expect(Math.abs(offset / 2.54 - Math.round(offset / 2.54))).toBeLessThan(1e-6);
        }
      }
      // Parts are drawn on its top surface in 3D.
      expect(definition.visual.model3d?.drawingZ).toBeGreaterThan(0);
      expect(definition.visual.placement?.breadboard).toBe(false);
    });

    it.runIf(!board && !plugsIn)('stands free and says where its wires attach in 3D', () => {
      expect(definition.visual.placement?.freeStanding).toBe(true);
      expect(definition.visual.model3d?.solids.length).toBeGreaterThanOrEqual(3);
      const heights = definition.visual.model3d?.pinHeights ?? {};
      expect(Object.keys(heights).sort()).toEqual(definition.pins.map((pin) => pin.id).sort());
    });

    it.runIf(plugsIn)('fits a breadboard and has a 3D model', () => {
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

    it.skipIf(board)('guards its ratings with at least one rule, tested both ways', () => {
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
