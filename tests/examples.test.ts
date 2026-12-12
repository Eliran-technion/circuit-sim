import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { BehaviorSandbox } from '@circuit-sim/parts';
import { Simulation, checkProject, parseProject, type Project } from '@circuit-sim/sim';
import { createTestSandbox } from '../packages/parts/tests/support/node-sandbox.ts';
import { lookup } from '../packages/sim/tests/support/library.ts';

/**
 * SPEC 18, milestone M10: "10 examples load and run". Every project of the gallery is
 * opened as the app opens it, checked, and run long enough to do what its card promises.
 */

const root = fileURLToPath(new URL('..', import.meta.url));
const directory = join(root, 'examples');
const files = readdirSync(directory).filter((name) => name.endsWith('.circuit.json'));
const gallery = readFileSync(join(root, 'packages/app/src/examples/gallery.ts'), 'utf8');
const listed = [...gallery.matchAll(/slug: '([a-z0-9-]+)'/g)].map((match) => match[1]);

function open(slug: string): Project {
  const parsed = parseProject(readFileSync(join(directory, `${slug}.circuit.json`), 'utf8'));
  if (!parsed.ok) throw new Error(`${slug}: ${parsed.errors.join('; ')}`);
  return parsed.project;
}

let sandbox: BehaviorSandbox | undefined;
afterEach(() => {
  sandbox?.dispose();
  sandbox = undefined;
});

/** Runs a project; `at` advances to a time and returns its LED currents, in mA. */
function run(project: Project) {
  sandbox = createTestSandbox();
  const simulation = new Simulation(project, lookup, {}, sandbox);
  let serial = '';
  return {
    simulation,
    async at(time: number) {
      await simulation.advanceAsync(time);
      for (const text of Object.values(simulation.takeSerial())) serial += text;
      return simulation.snapshot();
    },
    serial: () => serial,
  };
}

function ledMilliamps(snapshot: ReturnType<Simulation['snapshot']>, ref: string): number {
  return Math.abs(snapshot.parts[ref]?.currents.A ?? 0) * 1000;
}

describe('the example gallery', () => {
  it('has at least ten examples, each listed once and each with its file', () => {
    expect(listed.length).toBeGreaterThanOrEqual(10);
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual(
      files.map((name) => name.replace('.circuit.json', '')).sort(),
    );
  });

  it.each(listed)('%s opens, uses only built-in parts and ships its program', (slug = '') => {
    const project = open(slug);
    for (const part of project.parts) expect(lookup(part.partId), part.partId).toBeDefined();
    const board = project.parts.some(
      (part) => lookup(part.partId)?.definition.model.kind === 'mcu',
    );
    if (board) {
      expect(project.firmware.program?.hex).toMatch(/^:/);
      expect(project.firmware.files.map((file) => file.name)).toContain('sketch.ino');
    }
  });

  it.each(listed.filter((slug) => slug !== 'whats-wrong'))(
    '%s passes the wiring check',
    (slug = '') => {
      expect(checkProject(open(slug), lookup).map((issue) => issue.ruleId)).toEqual([]);
    },
  );

  it('finds the mistakes of "What\'s wrong with this circuit?"', async () => {
    const project = open('whats-wrong');
    const found = checkProject(project, lookup).map((issue) => issue.ruleId);
    expect(found).toEqual(expect.arrayContaining(['LED-NO-SERIES-RESISTANCE', 'PART-REVERSED']));
    const bench = run(project);
    const snapshot = await bench.at(0.5);
    expect(snapshot.issues.map((issue) => issue.ruleId)).toContain('BJT-OVERPOWER');
  });

  it('blinks the LED', async () => {
    const bench = run(open('blink'));
    expect(ledMilliamps(await bench.at(0.25), 'LED1')).toBeGreaterThan(10);
    expect(ledMilliamps(await bench.at(0.75), 'LED1')).toBeLessThan(0.01);
    expect(bench.serial()).toContain('Blinking the LED on pin 13.');
  });

  it('toggles the LED with the button', async () => {
    const bench = run(open('button-led'));
    expect(ledMilliamps(await bench.at(0.3), 'LED1')).toBeLessThan(0.01);
    bench.simulation.setControl('SW1', 'pressed', true);
    await bench.at(0.5);
    bench.simulation.setControl('SW1', 'pressed', false);
    expect(ledMilliamps(await bench.at(0.7), 'LED1')).toBeGreaterThan(10);
    expect(bench.serial()).toContain('Presses: 1');
  });

  it('reads the potentiometer', async () => {
    const bench = run(open('potentiometer-adc'));
    await bench.at(0.5);
    expect(bench.serial()).toMatch(/A0 = 51[01] {2}\(2\.50 V\)/);
  });

  it('filters the generator signal', async () => {
    const bench = run(open('rc-low-pass'));
    const snapshot = await bench.at(0.05);
    expect(snapshot.issues).toEqual([]);
    expect(snapshot.time).toBeCloseTo(0.05, 6);
  });

  it('switches the motor with the button', async () => {
    const bench = run(open('transistor-motor'));
    await bench.at(0.1);
    bench.simulation.setControl('SW1', 'pressed', true);
    const snapshot = await bench.at(0.3);
    expect(Math.abs(snapshot.parts.MOT1?.currents.A ?? 0)).toBeGreaterThan(0.05);
  });

  it('blinks the LED with the 555 about 1.5 times a second', async () => {
    const bench = run(open('ne555-astable'));
    let changes = 0;
    let last: boolean | undefined;
    for (let time = 0.05; time <= 2.0001; time += 0.02) {
      const on = ledMilliamps(await bench.at(time), 'LED1') > 2;
      if (last !== undefined && on !== last) changes += 1;
      last = on;
    }
    // About 0.36 s on and 0.33 s off after the first, longer charge.
    expect(changes).toBeGreaterThanOrEqual(4);
    expect(changes).toBeLessThanOrEqual(6);
  });

  it('lights the night light in the dark, with hysteresis', async () => {
    const bench = run(open('night-light'));
    const ldr = bench.simulation.project.parts.find(
      (part) => part.partId === 'photoresistor-gl5528',
    )?.instanceId;
    expect(ldr).toBeDefined();
    const steps: [number, boolean][] = [
      [300, false],
      [20, false],
      [5, true],
      // Brighter than where it switched on, still on: the comparator remembers.
      [20, true],
      [50, false],
    ];
    let time = 0;
    for (const [lux, lit] of steps) {
      bench.simulation.setControl(ldr ?? '', 'lux', lux);
      time += 0.3;
      expect(ledMilliamps(await bench.at(time), 'LED1') > 2, `${lux} lx`).toBe(lit);
    }
  });

  it('runs the light along the shift register', async () => {
    const bench = run(open('shift-register'));
    const lit: string[] = [];
    for (let time = 0.1; time < 1.0; time += 0.06) {
      const snapshot = await bench.at(time);
      const on = ['LED1', 'LED2', 'LED3', 'LED4', 'LED5', 'LED6', 'LED7', 'LED8'].filter(
        (ref) => ledMilliamps(snapshot, ref) > 4,
      );
      expect(on.length).toBeLessThanOrEqual(1);
      if (on[0] !== undefined && lit[lit.length - 1] !== on[0]) lit.push(on[0]);
    }
    expect(lit.slice(0, 5)).toEqual(['LED1', 'LED2', 'LED3', 'LED4', 'LED5']);
  });

  it('shows the DHT22 reading', async () => {
    const bench = run(open('weather-lcd'));
    await bench.at(2.2);
    expect(bench.serial()).toContain('Temperature 23.5 C, humidity 48.0 %');
  });

  it('sweeps the servo', async () => {
    const bench = run(open('servo-sweep'));
    const angle = async (time: number) =>
      Number((await bench.at(time)).parts.MOT1?.solids[0] ?? Number.NaN) + 90;
    const early = await angle(0.4);
    const later = await angle(0.8);
    expect(later - early).toBeGreaterThan(40);
  });

  it('measures the distance', async () => {
    const bench = run(open('ultrasonic-distance'));
    await bench.at(0.6);
    expect(bench.serial()).toMatch(/Distance: 4[12]\.\d cm/);
  });

  it('draws the potentiometer reading on the OLED', async () => {
    const bench = run(open('oled-bar-graph'));
    await bench.at(0.5);
    expect(bench.serial()).toMatch(/A0 = 71[5-7]/);
  });
});
