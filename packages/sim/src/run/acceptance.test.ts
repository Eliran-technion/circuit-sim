import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Simulation, buildProjectNetlist, parseProject, type Project } from '../index.ts';
import { lookup } from '../../tests/support/library.ts';

/**
 * SPEC 18, milestone M4: "LED brightness follows a pot in real time; button toggles a
 * transistor-driven motor." The circuit is the project file the browser tests open, so
 * what is checked here is exactly what is seen there.
 */
const file = fileURLToPath(
  new URL('../../../../e2e/fixtures/m4-dimmer-and-motor.circuit.json', import.meta.url),
);

function load(): Project {
  const parsed = parseProject(readFileSync(file, 'utf8'));
  if (!parsed.ok) throw new Error(parsed.errors.join('\n'));
  return parsed.project;
}

function run(simulation: Simulation, seconds: number) {
  expect(simulation.advance(simulation.time + seconds)).toBe(true);
  return simulation.snapshot();
}

describe('milestone M4 acceptance circuit', () => {
  it('is wired as intended: a dimmer and a transistor switch on one battery', () => {
    const project = load();
    const nets = buildProjectNetlist(project, lookup);
    const same = (a: string, b: string): boolean => {
      const ref = (key: string) => {
        const [instanceId = '', pinId = ''] = key.split('.');
        return { instanceId, pinId };
      };
      return nets.netOf(ref(a)) === nets.netOf(ref(b));
    };

    expect(project.parts.map((part) => part.instanceId)).toEqual([
      'BB1',
      'BAT1',
      'RV1',
      'R1',
      'LED1',
      'SW1',
      'R2',
      'Q1',
      'D1',
      'MOT1',
    ]);
    expect(same('RV1.3', 'BAT1.+')).toBe(true);
    expect(same('RV1.2', 'R1.1')).toBe(true);
    expect(same('R1.2', 'LED1.A')).toBe(true);
    expect(same('LED1.K', 'BAT1.-')).toBe(true);
    // The button stands across the channel: its two sides are different strips.
    expect(same('SW1.1L', 'SW1.2L')).toBe(false);
    expect(same('SW1.1L', 'BAT1.+')).toBe(true);
    expect(same('SW1.2L', 'R2.1')).toBe(true);
    expect(same('R2.2', 'Q1.B')).toBe(true);
    expect(same('Q1.E', 'BAT1.-')).toBe(true);
    expect(same('Q1.C', 'MOT1.B')).toBe(true);
    expect(same('MOT1.A', 'BAT1.+')).toBe(true);
    // The flyback diode: anode on the collector, cathode on the supply.
    expect(same('D1.A', 'Q1.C')).toBe(true);
    expect(same('D1.K', 'BAT1.+')).toBe(true);
  });

  it('LED brightness follows the potentiometer', () => {
    const simulation = new Simulation(load(), lookup);
    const brightness = (position: number): number => {
      simulation.setControl('RV1', 'position', position);
      const reading = run(simulation, 0.05).parts.LED1;
      // What the drawing is told is what the current says, and nothing else.
      expect(reading?.bindings[0]).toBeCloseTo(
        Math.min(1, (reading?.currents.A ?? 0) / 0.02) * 0.85,
        9,
      );
      return reading?.currents.A ?? 0;
    };

    const steps = [0, 0.25, 0.5, 0.75, 0.9, 1].map(brightness);

    // More clockwise, more current, at every step.
    for (let i = 1; i < steps.length; i++) expect(steps[i]).toBeGreaterThan(steps[i - 1] ?? 0);
    expect(steps[0]).toBeLessThan(0.001);
    expect(steps[steps.length - 1]).toBeGreaterThan(0.02);
    expect(steps[steps.length - 1]).toBeLessThan(0.025);
    expect(simulation.snapshot().issues).toEqual([]);
  });

  it('the button switches the motor through the transistor', () => {
    const simulation = new Simulation(load(), lookup);

    // Released: the transistor is off, the motor stands still.
    let snapshot = run(simulation, 0.3);
    expect(Math.abs(snapshot.parts.MOT1?.currents.A ?? 1)).toBeLessThan(1e-6);
    const restAngle = snapshot.parts.MOT1?.solids[0];

    // Pressed: stall current at first, falling as the motor gathers speed.
    simulation.setControl('SW1', 'pressed', true);
    const starting = run(simulation, 0.01).parts.MOT1?.currents.A ?? 0;
    snapshot = run(simulation, 2);
    const running = snapshot.parts.MOT1?.currents.A ?? 0;
    expect(starting).toBeGreaterThan(0.3);
    expect(running).toBeGreaterThan(0.04);
    expect(running).toBeLessThan(0.07);
    // The transistor is saturated: nearly the whole battery voltage is across the motor.
    expect(snapshot.parts.Q1?.currents.B).toBeGreaterThan(0.005);
    expect(snapshot.parts.Q1?.power).toBeLessThan(0.02);
    // The propeller has turned, and its drawing shows the blur of speed.
    expect(snapshot.parts.MOT1?.solids[0]).not.toBe(restAngle);
    expect(snapshot.parts.MOT1?.bindings[2]).toBeCloseTo(0.45, 6);

    // Released again: the current stops at once (the diode takes the coil's kick)...
    simulation.setControl('SW1', 'pressed', false);
    snapshot = run(simulation, 0.01);
    expect(Math.abs(snapshot.parts.MOT1?.currents.A ?? 1)).toBeLessThan(1e-4);
    // ...and the motor coasts down to a stop, over the few seconds its friction takes.
    const coasting = snapshot.parts.MOT1?.bindings[2];
    snapshot = run(simulation, 10);
    expect(Number(snapshot.parts.MOT1?.bindings[2])).toBeLessThan(Number(coasting) / 10);

    expect(snapshot.issues).toEqual([]);
  });

  it('survives the button being let go at any moment of the spin-up', () => {
    // Found in the running app: a quick tap on the button, released while the motor
    // still drew its starting current, left the transistor's base held by picoamperes
    // only, and the solver gave up on it. Every millisecond of the first 25 is tried.
    for (let held = 1; held <= 25; held++) {
      const simulation = new Simulation(load(), lookup);
      simulation.setControl('RV1', 'position', 1);
      run(simulation, 0.05);
      simulation.setControl('SW1', 'pressed', true);
      const starting = run(simulation, held / 1000).parts.MOT1?.currents.A ?? 0;
      expect(starting).toBeGreaterThan(0.1);

      simulation.setControl('SW1', 'pressed', false);
      const snapshot = run(simulation, 0.02);

      expect(snapshot.issues, `released after ${held} ms`).toEqual([]);
      expect(Math.abs(snapshot.parts.MOT1?.currents.A ?? 1)).toBeLessThan(1e-4);
      // The coil's current went through the diode, not through the transistor.
      expect(simulation.ok).toBe(true);
    }
  });

  it('switching the motor off without the diode is reported as overvoltage on the transistor', () => {
    const project = load();
    const withoutDiode: Project = {
      ...project,
      parts: project.parts.filter((part) => part.instanceId !== 'D1'),
    };
    const simulation = new Simulation(withoutDiode, lookup);
    simulation.setControl('SW1', 'pressed', true);
    run(simulation, 1);

    simulation.setControl('SW1', 'pressed', false);
    const snapshot = run(simulation, 0.05);

    expect(snapshot.issues.map((issue) => issue.ruleId)).toContain('BJT-VCE-BREAKDOWN');
  });
});
