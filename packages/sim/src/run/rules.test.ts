/**
 * The rule check and the damage model on circuits built from the real part library, the
 * way the editor builds them (SPEC 10 and 11). The rules themselves are tested one by
 * one in `core`; here it is the path from a project to the rules that is under test.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Scalar } from '@circuit-sim/parts';
import { describe, expect, it } from 'vitest';
import {
  PART_DESTROYED,
  Simulation,
  SimulationServer,
  addPart,
  addWire,
  buildProjectNetlist,
  checkProject,
  createProject,
  describeCircuit,
  parseProject,
  pinPosition,
  setPartProperty,
  setRealisticDamage,
  type Frame,
  type Project,
  type SimulationHost,
} from '../index.ts';
import { definitionOf, libraryIds, lookup } from '../../tests/support/library.ts';

const BOARD = 'BB1';

function withBoard(): Project {
  return addPart(createProject('p'), definitionOf('breadboard-half'), { x: 0, y: 0 }).project;
}

/** Puts a part on the board with its first pin in the given hole. */
function plug(
  project: Project,
  partId: string,
  holeId: string,
  props: Record<string, Scalar> = {},
  rotation: 0 | 90 = 0,
): Project {
  const definition = definitionOf(partId);
  const board = project.parts[0];
  const target =
    board === undefined ? undefined : pinPosition(definitionOf('breadboard-half'), board, holeId);
  // Put it anywhere, see where its first pin lands, and shift it onto the hole.
  const probe = addPart(createProject('probe'), definition, { x: 0, y: 0 }, { rotation }).project
    .parts[0];
  const first = definition.pins[0];
  const at =
    probe === undefined || first === undefined
      ? undefined
      : pinPosition(definition, probe, first.id);
  if (target === undefined || at === undefined) throw new Error(`no hole ${holeId}`);
  return addPart(
    project,
    definition,
    { x: target.x - at.x, y: target.y - at.y },
    { props, rotation },
  ).project;
}

function wire(project: Project, from: string, to: string): Project {
  const ref = (key: string) => {
    const [instanceId = '', pinId = ''] = key.split('.');
    return { instanceId, pinId };
  };
  return addWire(project, ref(from), ref(to), '#1565c0').project;
}

function battery(project: Project): Project {
  return addPart(project, definitionOf('battery-9v'), { x: -80, y: 0 }).project;
}

/** Battery, LED and series resistor: nothing wrong with it. */
function ledCircuit(resistance = 1000, powerRating = 0.25): Project {
  let project = withBoard();
  project = plug(project, 'led-5mm-red', 'b10');
  project = plug(project, 'resistor', 'd11', { resistance, powerRating });
  project = battery(project);
  project = wire(project, 'BAT1.+', `${BOARD}.tp1`);
  project = wire(project, `${BOARD}.tp8`, `${BOARD}.a10`);
  project = wire(project, `${BOARD}.e15`, `${BOARD}.tn12`);
  project = wire(project, `${BOARD}.tn1`, 'BAT1.-');
  return project;
}

/** The beginner's first mistake: an LED straight across the battery. */
function bareLed(): Project {
  let project = withBoard();
  project = plug(project, 'led-5mm-red', 'b10');
  project = battery(project);
  project = wire(project, 'BAT1.+', `${BOARD}.a10`);
  project = wire(project, `${BOARD}.a11`, 'BAT1.-');
  return project;
}

/** One part straight across the battery, first pin to plus. */
function across(partId: string, props: Record<string, Scalar> = {}, reversed = false): Project {
  let project = withBoard();
  project = plug(project, partId, 'b10', props);
  project = battery(project);
  const [first, second] = definitionOf(partId).pins;
  const column = (pinId: string | undefined): string => {
    const reference = project.parts[1]?.instanceId ?? '';
    const board = project.parts[0];
    const part = project.parts[1];
    if (pinId === undefined || board === undefined || part === undefined) throw new Error('pins');
    const at = pinPosition(definitionOf(partId), part, pinId);
    const holes = definitionOf('breadboard-half').pins.filter((hole) => hole.id.startsWith('a'));
    const hole = holes.find((candidate) => {
      const position = pinPosition(definitionOf('breadboard-half'), board, candidate.id);
      return position !== undefined && at !== undefined && Math.abs(position.x - at.x) < 0.3;
    });
    if (hole === undefined) throw new Error(`${reference}.${pinId} is over no column`);
    return `${BOARD}.${hole.id}`;
  };
  project = wire(project, reversed ? 'BAT1.-' : 'BAT1.+', column(first?.id));
  project = wire(project, column(second?.id), reversed ? 'BAT1.+' : 'BAT1.-');
  return project;
}

const rulesOf = (project: Project): string[] =>
  checkProject(project, lookup).map((issue) => issue.ruleId);

function run(simulation: Simulation, until: number) {
  expect(simulation.advance(until)).toBe(true);
  return simulation.snapshot();
}

describe('the wiring check on a project', () => {
  it('finds nothing wrong with a battery, a resistor and an LED', () => {
    expect(checkProject(ledCircuit(), lookup)).toEqual([]);
  });

  it('finds nothing wrong with the dimmer and motor circuit of milestone M4', () => {
    const file = fileURLToPath(
      new URL('../../../../e2e/fixtures/m4-dimmer-and-motor.circuit.json', import.meta.url),
    );
    const parsed = parseProject(readFileSync(file, 'utf8'));
    if (!parsed.ok) throw new Error(parsed.errors.join('\n'));

    expect(checkProject(parsed.project, lookup)).toEqual([]);
  });

  it('finds nothing on an empty bench, or on a bench with only a breadboard', () => {
    expect(checkProject(createProject('p'), lookup)).toEqual([]);
    expect(checkProject(withBoard(), lookup)).toEqual([]);
  });

  it('sees an LED wired straight across the battery, and says what to do', () => {
    const [issue, ...others] = checkProject(bareLed(), lookup);

    expect(others).toEqual([]);
    expect(issue).toMatchObject({
      ruleId: 'LED-NO-SERIES-RESISTANCE',
      severity: 'error',
      phase: 'static',
      targets: { parts: ['LED1'] },
      measured: { quantity: 'resistance', unit: 'Ω', limit: 10 },
    });
    expect(issue?.explanation).toBe(
      'LED1 (LED 5 mm Red) sits across 9 V with only 1.7 Ω in series. A diode does not limit its own current: several amperes would flow, far more than it survives.',
    );
    expect(issue?.suggestion).toBe(
      'Put a resistor in series with LED1. For an LED on 9 V, 470 Ω gives about 15 mA.',
    );
  });

  it('sees an LED that is in backwards', () => {
    let project = withBoard();
    project = plug(project, 'led-5mm-red', 'b10');
    project = plug(project, 'resistor', 'd11');
    project = battery(project);
    // The battery the other way round: the anode now leads to minus.
    project = wire(project, 'BAT1.-', `${BOARD}.a10`);
    project = wire(project, `${BOARD}.e15`, 'BAT1.+');

    const issues = checkProject(project, lookup);

    expect(issues.map((issue) => issue.ruleId)).toEqual(['PART-REVERSED']);
    expect(issues[0]?.targets.parts).toEqual(['LED1']);
  });

  it('sees both legs of an LED joined by a wire', () => {
    const project = wire(ledCircuit(), `${BOARD}.c10`, `${BOARD}.c11`);

    expect(rulesOf(project)).toContain('PART-SELF-SHORTED');
  });

  it('sees a wire that leads nowhere, and a part that nothing powers', () => {
    let project = ledCircuit();
    project = wire(project, `${BOARD}.a10`, `${BOARD}.a25`);
    project = plug(project, 'resistor', 'h20');

    const issues = checkProject(project, lookup);

    expect(issues.map((issue) => [issue.ruleId, issue.severity])).toEqual([
      ['WIRE-DANGLING', 'warning'],
      ['NET-ISLAND', 'info'],
    ]);
    expect(issues[0]?.targets.pins).toEqual([{ instanceId: BOARD, pinId: 'a25' }]);
    expect(issues[1]?.targets.parts).toEqual(['R2']);
  });

  it('takes a switch as it stands: a pressed button completes the circuit', () => {
    // LED, then a button, with no resistor: nothing flows until the button is pressed.
    let project = withBoard();
    project = plug(project, 'led-5mm-red', 'b10');
    // Turned a quarter, the button straddles the channel down the middle of the board.
    project = plug(project, 'push-button-6mm', 'e15', {}, 90);
    const nets = buildProjectNetlist(project, lookup);
    const holeOf = (pinId: string): string => {
      const found = nets.insertions.find(
        ({ pin }) => pin.instanceId === 'SW1' && pin.pinId === pinId,
      );
      if (found === undefined) throw new Error(`SW1.${pinId} is in no hole`);
      return `${BOARD}.${found.hole.pinId}`;
    };
    project = battery(project);
    project = wire(project, 'BAT1.+', `${BOARD}.a10`);
    project = wire(project, `${BOARD}.a11`, holeOf('1L'));
    project = wire(project, holeOf('2L'), 'BAT1.-');
    const button = project.parts.find((part) => part.partId === 'push-button-6mm');
    const pressed = {
      ...project,
      parts: project.parts.map((part) =>
        part === button ? { ...part, controlValues: { pressed: true } } : part,
      ),
    };

    expect(rulesOf(project)).not.toContain('LED-NO-SERIES-RESISTANCE');
    expect(rulesOf(pressed)).toContain('LED-NO-SERIES-RESISTANCE');
  });

  it.each(libraryIds)('copes with a lone %s on the bench', (partId) => {
    const project = addPart(createProject('p'), definitionOf(partId), { x: 0, y: 0 }).project;

    const issues = checkProject(project, lookup);

    for (const issue of issues) {
      expect(issue.phase).toBe('static');
      expect(issue.explanation).not.toMatch(/undefined|NaN/);
    }
    // Nothing is wired, so nothing can be wired wrongly.
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([]);
  });

  it('describes parts by what they are made of, with wire ends counted', () => {
    const circuit = describeCircuit(ledCircuit(), lookup);

    expect(circuit.parts.map((part) => part.instanceId)).toEqual(['LED1', 'R1', 'BAT1']);
    expect(circuit.parts[0]?.tags).toContain('led');
    expect(circuit.parts[0]?.elements.map((element) => element.role)).toEqual(['diode']);
    expect(circuit.parts[1]?.elements).toEqual([
      { role: 'resistor', nodes: expect.any(Array) as string[], resistance: 1000 },
    ]);
    // The resistor has a rule of its own for its dissipation, so it gets no generic one.
    expect(circuit.parts[1]?.ratings?.power).toBeUndefined();
    expect(circuit.wires).toHaveLength(4);
    for (const end of circuit.wires.flatMap((entry) => entry.ends)) {
      expect(end.company).toBeGreaterThanOrEqual(1);
    }
  });
});

describe('damage (SPEC 11)', () => {
  it('burns an LED without a resistor after half a second, and says why', () => {
    const simulation = new Simulation(bareLed(), lookup);

    const early = run(simulation, 0.3);
    expect(early.parts.LED1?.currents.A).toBeGreaterThan(0.5);
    expect(early.parts.LED1?.damage).toEqual({ state: 'stressed', ruleId: 'LED-OVERCURRENT' });
    expect(early.issues.map((issue) => issue.ruleId)).toContain('LED-OVERCURRENT');

    const late = run(simulation, 0.7);
    expect(late.parts.LED1?.damage).toMatchObject({
      state: 'destroyed',
      mode: 'burn',
      ruleId: 'LED-OVERCURRENT',
    });
    expect(late.parts.LED1?.damage?.at).toBeGreaterThanOrEqual(0.5);
    expect(late.parts.LED1?.damage?.at).toBeLessThan(0.52);
    // An open circuit: no current, no light, and the battery is no longer loaded.
    expect(late.parts.LED1?.currents).toEqual({ A: 0, K: 0 });
    expect(late.parts.LED1?.power).toBe(0);
    expect(late.parts.LED1?.bindings).toEqual([0]);
    expect(late.nets['BAT1.+']).toBeCloseTo(9, 3);

    const entry = late.issues.find((issue) => issue.ruleId === PART_DESTROYED);
    expect(entry).toMatchObject({
      severity: 'error',
      phase: 'runtime',
      title: 'LED1 destroyed',
      targets: { parts: ['LED1'] },
      measured: { quantity: 'current', limit: 0.03, unit: 'A' },
    });
    expect(entry?.explanation).toMatch(
      /^LED1 \(LED 5 mm Red\) was destroyed 50\d ms into the run\. Cause: LED current too high\. The LED is carrying 1\.0\d A \(limit 30 mA\)\. It will overheat and fail\. LED1 is now an open circuit: no current passes through it\.$/,
    );
    expect(entry?.suggestion).toBe(
      'Add a series resistor, or increase the one that is there. Then press Reset: that gives you a whole LED 5 mm Red again.',
    );
    // The cause is told once, by that entry.
    expect(late.issues.map((issue) => issue.ruleId)).not.toContain('LED-OVERCURRENT');
    expect(late.active).toContain(entry?.id);
  });

  it('leaves a sound circuit alone', () => {
    const snapshot = run(new Simulation(ledCircuit(), lookup), 3);

    expect(snapshot.issues).toEqual([]);
    expect(snapshot.active).toEqual([]);
    expect(snapshot.parts.LED1?.damage).toBeUndefined();
    expect(snapshot.parts.R1?.damage).toBeUndefined();
  });

  it('only warns when realistic damage is off', () => {
    const simulation = new Simulation(setRealisticDamage(bareLed(), false), lookup);

    const snapshot = run(simulation, 2);

    expect(snapshot.parts.LED1?.currents.A).toBeGreaterThan(0.5);
    expect(snapshot.parts.LED1?.damage).toEqual({ state: 'stressed', ruleId: 'LED-OVERCURRENT' });
    expect(snapshot.issues.map((issue) => issue.ruleId)).toContain('LED-OVERCURRENT');
    expect(snapshot.issues.map((issue) => issue.ruleId)).not.toContain(PART_DESTROYED);
  });

  it('makes every part whole again on reset', () => {
    const simulation = new Simulation(bareLed(), lookup);
    run(simulation, 1);
    expect(simulation.snapshot().parts.LED1?.damage?.state).toBe('destroyed');

    simulation.reset();

    expect(simulation.snapshot().issues).toEqual([]);
    const again = run(simulation, 0.2);
    expect(again.parts.LED1?.currents.A).toBeGreaterThan(0.5);
    expect(again.parts.LED1?.damage?.state).toBe('stressed');
    // And it burns again, at the same moment.
    expect(run(simulation, 1).parts.LED1?.damage?.state).toBe('destroyed');
  });

  it('burns a resistor that dissipates far more than its rating', () => {
    // 9 V across 47 Ω is about 1.6 W in a quarter-watt resistor.
    const simulation = new Simulation(across('resistor', { resistance: 47 }), lookup);

    expect(run(simulation, 1.5).parts.R1?.damage?.state).toBe('stressed');
    const snapshot = run(simulation, 2.5);

    expect(snapshot.parts.R1?.damage).toMatchObject({ state: 'destroyed', mode: 'burn' });
    expect(snapshot.parts.R1?.currents['1']).toBe(0);
    expect(snapshot.issues.find((issue) => issue.ruleId === PART_DESTROYED)?.explanation).toMatch(
      /R1 \(Resistor\) was destroyed 2\.\d+ s into the run\. Cause: /,
    );
  });

  it('turns a capacitor on too high a voltage into a short circuit', () => {
    const simulation = new Simulation(across('capacitor-ceramic', { voltageRating: 6.3 }), lookup);

    const snapshot = run(simulation, 0.5);

    expect(snapshot.parts.C1?.damage).toMatchObject({ state: 'destroyed', mode: 'breakdown' });
    // The battery now feeds a short: its terminal voltage collapses.
    expect(snapshot.nets['BAT1.+']).toBeLessThan(0.1);
    expect(Math.abs(snapshot.parts.C1?.currents['1'] ?? 0)).toBeGreaterThan(4);
    expect(snapshot.issues.find((issue) => issue.ruleId === PART_DESTROYED)?.explanation).toMatch(
      /C1 is now a short circuit: its pins are joined as if by a piece of wire\.$/,
    );
  });

  it('vents an electrolytic capacitor that is in backwards', () => {
    const project = across('capacitor-electrolytic', {}, true);
    expect(rulesOf(project)).toContain('PART-REVERSED');

    const simulation = new Simulation(project, lookup);
    expect(run(simulation, 0.5).parts.C1?.damage?.state).toBe('stressed');

    expect(run(simulation, 1.5).parts.C1?.damage).toMatchObject({
      state: 'destroyed',
      mode: 'vent',
      ruleId: 'CAP-REVERSE',
    });
  });

  it('tells a problem that is present from one that was', () => {
    // 100 Ω, in a resistor that can take the heat, lets 70 mA through the LED; 1 kΩ is fine.
    const simulation = new Simulation(setRealisticDamage(ledCircuit(100, 2), false), lookup);

    const before = run(simulation, 0.3);
    const issue = before.issues.find((entry) => entry.ruleId === 'LED-OVERCURRENT');
    expect(issue).toBeDefined();
    expect(before.active).toEqual([issue?.id]);

    simulation.setProperty('R1', 'resistance', 1000);
    const after = run(simulation, 0.6);

    expect(after.issues.map((entry) => entry.id)).toEqual([issue?.id]);
    expect(after.active).toEqual([]);
    expect(after.parts.LED1?.damage).toBeUndefined();
  });
});

// ----- the run loop -----

class TestHost implements SimulationHost {
  time = 0;
  readonly frames: Frame[] = [];
  private queue: (() => void)[] = [];

  now(): number {
    return this.time;
  }

  post(message: Frame): void {
    this.frames.push(message);
  }

  defer(callback: () => void): void {
    this.queue.push(callback);
  }

  pass(ms: number, every = 4): void {
    const end = this.time + ms;
    while (this.time < end) {
      this.time = Math.min(end, this.time + every);
      const due = this.queue;
      this.queue = [];
      for (const callback of due) callback();
    }
  }

  get last(): Frame {
    const frame = this.frames[this.frames.length - 1];
    if (frame === undefined) throw new Error('no frame was posted');
    return frame;
  }
}

function serverWith(project: Project): { host: TestHost; server: SimulationServer } {
  const host = new TestHost();
  const server = new SimulationServer(host);
  server.receive({ type: 'definitions', definitions: libraryIds.map(definitionOf) });
  server.receive({ type: 'project', project });
  return { host, server };
}

describe('the run loop and the rules', () => {
  it('reports the wiring problems of a project that is not running', () => {
    const { host, server } = serverWith(bareLed());

    expect(host.frames).toHaveLength(1);
    expect(host.last.status).toBe('stopped');
    expect(host.last.snapshot).toBeNull();
    expect(host.last.wiring.map((issue) => issue.ruleId)).toEqual(['LED-NO-SERIES-RESISTANCE']);

    // The resistor goes in: the problem is gone with the edit, without a run.
    server.receive({ type: 'project', project: ledCircuit() });

    expect(host.frames).toHaveLength(2);
    expect(host.last.wiring).toEqual([]);
  });

  it('keeps reporting the wiring while it runs, and follows edits', () => {
    const { host, server } = serverWith(ledCircuit());
    server.receive({ type: 'run' });
    host.pass(100);
    expect(host.last.wiring).toEqual([]);

    server.receive({
      type: 'project',
      project: wire(ledCircuit(), `${BOARD}.a10`, `${BOARD}.a25`),
    });
    host.pass(100);

    expect(host.last.status).toBe('running');
    expect(host.last.wiring.map((issue) => issue.ruleId)).toEqual(['WIRE-DANGLING']);
  });

  it('burns the LED in real time, and restores it on reset', () => {
    const { host, server } = serverWith(bareLed());

    server.receive({ type: 'run' });
    host.pass(1000);

    expect(host.last.status).toBe('running');
    expect(host.last.snapshot?.parts.LED1?.damage?.state).toBe('destroyed');
    expect(host.last.snapshot?.issues.map((issue) => issue.ruleId)).toContain(PART_DESTROYED);

    server.receive({ type: 'reset' });
    host.pass(100);

    expect(host.last.snapshot?.parts.LED1?.damage?.state).not.toBe('destroyed');
  });

  it('takes the realistic damage setting as it is changed during a run', () => {
    const safe = setRealisticDamage(bareLed(), false);
    const { host, server } = serverWith(safe);
    server.receive({ type: 'run' });
    host.pass(1500);
    expect(host.last.snapshot?.parts.LED1?.damage?.state).toBe('stressed');

    server.receive({ type: 'project', project: setRealisticDamage(safe, true) });
    host.pass(300);

    // The same run goes on, and the LED, overloaded all along, now fails.
    expect(host.last.snapshot?.time).toBeGreaterThan(1.7);
    expect(host.last.snapshot?.parts.LED1?.damage?.state).toBe('destroyed');
  });

  it('follows a property change into the rules', () => {
    const hot = setRealisticDamage(ledCircuit(100, 2), false);
    const { host, server } = serverWith(hot);
    server.receive({ type: 'run' });
    host.pass(300);
    expect(host.last.snapshot?.active).toHaveLength(1);

    server.receive({
      type: 'project',
      project: setPartProperty(hot, 'R1', 'resistance', 1000, lookup),
    });
    host.pass(300);

    expect(host.last.snapshot?.active).toEqual([]);
    expect(host.last.snapshot?.issues).toHaveLength(1);
  });
});
