import { loadPart, type PartDefinition, type Scalar } from '@circuit-sim/parts';
import { describe, expect, it } from 'vitest';
import {
  FRAME_INTERVAL_MS,
  QUANTUM_S,
  Simulation,
  SimulationServer,
  addPart,
  addWire,
  buildProjectNetlist,
  createProject,
  moveParts,
  pinPosition,
  setPartControl,
  setPartProperty,
  type Frame,
  type PartLookup,
  type Project,
  type SimulationHost,
} from '../index.ts';
import { definitionOf, lookup } from '../../tests/support/library.ts';

// ----- building circuits the way the editor does: by position -----

const BOARD = 'BB1';

function withBoard(): Project {
  return addPart(createProject('p'), definitionOf('breadboard-half'), { x: 0, y: 0 }).project;
}

function hole(project: Project, id: string) {
  const board = project.parts[0];
  const position =
    board === undefined ? undefined : pinPosition(definitionOf('breadboard-half'), board, id);
  if (position === undefined) throw new Error(`no hole ${id}`);
  return position;
}

/** Puts a part on the board with its first pin in the given hole. */
function plug(
  project: Project,
  partId: string,
  holeId: string,
  props: Record<string, Scalar> = {},
): Project {
  const definition = definitionOf(partId);
  const anchor = definition.pins[0]?.position ?? { x: 0, y: 0 };
  const target = hole(project, holeId);
  return addPart(
    project,
    definition,
    {
      x: target.x - (anchor.x - definition.visual.widthMm / 2),
      y: target.y - (anchor.y - definition.visual.heightMm / 2),
    },
    { props },
  ).project;
}

function wire(project: Project, from: string, to: string): Project {
  const ref = (key: string) => {
    const [instanceId = '', pinId = ''] = key.split('.');
    return { instanceId, pinId };
  };
  return addWire(project, ref(from), ref(to), '#1565c0').project;
}

/** Battery, LED and series resistor on a half breadboard: the circuit of milestone M3. */
function ledCircuit(resistance = 1000): Project {
  let project = withBoard();
  project = plug(project, 'led-5mm-red', 'b10');
  project = plug(project, 'resistor', 'd11', { resistance });
  project = addPart(project, definitionOf('battery-9v'), { x: -80, y: 0 }).project;
  project = wire(project, 'BAT1.+', `${BOARD}.tp1`);
  project = wire(project, `${BOARD}.tp8`, `${BOARD}.a10`);
  project = wire(project, `${BOARD}.e15`, `${BOARD}.tn12`);
  project = wire(project, `${BOARD}.tn1`, 'BAT1.-');
  return project;
}

function settled(project: Project, seconds = 0.2, partLookup: PartLookup = lookup): Simulation {
  const simulation = new Simulation(project, partLookup);
  expect(simulation.advance(seconds)).toBe(true);
  return simulation;
}

describe('a project as a running circuit', () => {
  it('lights the LED of the M3 circuit with the current Ohm and Shockley say it has', () => {
    const project = ledCircuit();
    const snapshot = settled(project).snapshot();
    const current = snapshot.parts.LED1?.currents.A ?? 0;

    // (9 V - about 1.83 V across the LED) / (1 kΩ + 1.7 Ω inside the battery).
    expect(current).toBeGreaterThan(0.0069);
    expect(current).toBeLessThan(0.0073);
    // The same current everywhere in the loop, in at one pin and out at the other.
    expect(snapshot.parts.LED1?.currents.K).toBeCloseTo(-current, 9);
    expect(snapshot.parts.R1?.currents['1']).toBeCloseTo(current, 9);
    expect(snapshot.parts.BAT1?.currents['-']).toBeCloseTo(current, 9);
    expect(snapshot.parts.BAT1?.currents['+']).toBeCloseTo(-current, 9);

    // Voltages, looked up the way the editor does: by the net each pin is on.
    const nets = buildProjectNetlist(project, lookup);
    const net = (pin: string): number => {
      const [instanceId = '', pinId = ''] = pin.split('.');
      return snapshot.nets[nets.netOf({ instanceId, pinId }) ?? ''] ?? Number.NaN;
    };
    // The battery's negative terminal is the reference.
    expect(net('BAT1.-')).toBe(0);
    expect(net('BAT1.+')).toBeCloseTo(9 - current * 1.7, 6);
    expect(net('R1.1') - net('R1.2')).toBeCloseTo(current * 1000, 5);
    expect(net('LED1.A') - net('LED1.K')).toBeGreaterThan(1.75);
    expect(net('LED1.A') - net('LED1.K')).toBeLessThan(1.9);

    // Power, and what the drawings are told.
    expect(snapshot.parts.R1?.power).toBeCloseTo(current * current * 1000, 7);
    expect(snapshot.parts.LED1?.bindings).toEqual([(current / 0.02) * 0.85]);
    expect(snapshot.parts.LED1?.solids).toEqual([current / 0.02, current / 0.02]);
    expect(snapshot.issues).toEqual([]);
    expect(snapshot.time).toBeCloseTo(0.2, 12);
  });

  it('leaves the breadboard itself out: it only joins things', () => {
    const snapshot = settled(ledCircuit()).snapshot();

    expect(Object.keys(snapshot.parts).sort()).toEqual(['BAT1', 'LED1', 'R1']);
    // Three nets make the loop; the unused strips are not part of the circuit.
    expect(Object.keys(snapshot.nets)).toHaveLength(3);
  });

  it('follows a control without rebuilding: a potentiometer dims the LED', () => {
    // Battery -> potentiometer as a variable resistor -> LED -> battery.
    let project = withBoard();
    project = plug(project, 'potentiometer', 'c5', { resistance: 10_000 });
    project = plug(project, 'led-5mm-red', 'b10');
    project = plug(project, 'resistor', 'd11', { resistance: 330 });
    project = addPart(project, definitionOf('battery-9v'), { x: -80, y: 0 }).project;
    project = wire(project, 'BAT1.+', `${BOARD}.a5`);
    project = wire(project, `${BOARD}.a6`, `${BOARD}.a10`);
    project = wire(project, `${BOARD}.e15`, 'BAT1.-');
    const simulation = new Simulation(project, lookup);
    const currentAt = (position: number): number => {
      simulation.setControl('RV1', 'position', position);
      simulation.advance(simulation.time + 0.05);
      return simulation.snapshot().parts.LED1?.currents.A ?? 0;
    };

    const dim = currentAt(1);
    const half = currentAt(0.5);
    const bright = currentAt(0);

    // 10 kΩ + 330 Ω, 5 kΩ + 330 Ω, then the track at its 1 Ω end stop.
    expect(dim).toBeGreaterThan(0.0006);
    expect(dim).toBeLessThan(0.0008);
    expect(half).toBeGreaterThan(0.0012);
    expect(half).toBeLessThan(0.0015);
    expect(bright).toBeGreaterThan(0.02);
    expect(simulation.time).toBeCloseTo(0.15, 12);
    // The knob's drawing is told its angle.
    expect(simulation.snapshot().parts.RV1?.bindings).toEqual(['rotate(-135 49.5 42)']);
  });

  it('follows a property edited while it runs', () => {
    const simulation = settled(ledCircuit());
    const before = simulation.snapshot().parts.LED1?.currents.A ?? 0;

    simulation.setProperty('R1', 'resistance', 2000);
    simulation.advance(simulation.time + 0.05);

    const after = simulation.snapshot().parts.LED1?.currents.A ?? 0;
    expect(after / before).toBeGreaterThan(0.49);
    expect(after / before).toBeLessThan(0.52);
  });

  it('raises a part rule with the measured value when a part is overloaded', () => {
    const simulation = settled(ledCircuit(100), 0.2);
    const issues = simulation.snapshot().issues;

    expect(issues.map((issue) => issue.ruleId)).toEqual(['LED-OVERCURRENT', 'RESISTOR-OVERPOWER']);
    const led = issues[0];
    expect(led?.severity).toBe('error');
    expect(led?.targets.parts).toEqual(['LED1']);
    expect(led?.measured?.limit).toBe(0.03);
    expect(led?.measured?.value).toBeGreaterThan(0.06);
    expect(led?.explanation).toMatch(/\d+(\.\d+)? mA/);
  });

  it('forgets everything on reset', () => {
    const simulation = settled(ledCircuit(100));
    expect(simulation.snapshot().issues).not.toEqual([]);

    simulation.reset();

    expect(simulation.time).toBe(0);
    expect(simulation.snapshot().issues).toEqual([]);
    expect(simulation.snapshot().parts.LED1?.currents.A).toBe(0);
  });

  it('simulates a part that stands free of any breadboard, wired pin to pin', () => {
    let project = addPart(createProject('p'), definitionOf('battery-9v'), { x: 0, y: 0 }).project;
    project = addPart(project, definitionOf('resistor'), { x: 60, y: 0 }).project;
    project = wire(project, 'BAT1.+', 'R1.1');
    project = wire(project, 'R1.2', 'BAT1.-');

    const snapshot = settled(project, 0.01).snapshot();

    expect(snapshot.parts.R1?.currents['1']).toBeCloseTo(9 / 1001.7, 9);
    expect(snapshot.wires).toEqual({
      w1: expect.closeTo(9 / 1001.7, 9) as number,
      w2: expect.closeTo(9 / 1001.7, 9) as number,
    });
  });

  it('copes with parts that are not connected to anything', () => {
    let project = withBoard();
    project = plug(project, 'resistor', 'd11');
    project = addPart(project, definitionOf('led-5mm-red'), { x: 200, y: 200 }).project;

    const snapshot = settled(project, 0.01).snapshot();

    expect(snapshot.issues).toEqual([]);
    expect(snapshot.parts.R1?.currents['1']).toBeCloseTo(0, 12);
    expect(snapshot.parts.LED1?.bindings).toEqual([0]);
  });

  it('names the parts it cannot simulate instead of pretending', () => {
    const resistor = definitionOf('resistor');
    const scripted: PartDefinition = {
      ...resistor,
      id: 'scripted',
      model: { kind: 'behavioral', language: 'js', source: 'export default { init(ctx) {} }' },
      rules: [],
      selfTests: [],
    };
    const loaded = loadPart(scripted);
    if (!loaded.ok) throw new Error(loaded.errors.map((error) => error.message).join('; '));
    const custom: PartLookup = (id) => (id === 'scripted' ? loaded.part : lookup(id));
    let project = addPart(createProject('p'), scripted, { x: 0, y: 0 }).project;
    project = {
      ...project,
      parts: [
        ...project.parts,
        { ...(project.parts[0] ?? ({} as never)), instanceId: 'X9', partId: 'gone' },
      ],
    };

    const simulation = new Simulation(project, custom);

    expect(simulation.unsupported).toEqual([
      {
        instanceId: 'U1',
        reason: 'Parts driven by a script need the app to run them.',
      },
      { instanceId: 'X9', reason: 'The part "gone" is not in the library.' },
    ]);
    expect(simulation.snapshot().parts).toEqual({});
  });

  it('reports a part whose values make no model, and simulates the rest', () => {
    let project = ledCircuit();
    project = {
      ...project,
      parts: project.parts.map((part) =>
        part.instanceId === 'R1' ? { ...part, props: { resistance: -5 } } : part,
      ),
    };

    const simulation = settled(project, 0.01);
    const [issue] = simulation.snapshot().issues;

    expect(issue?.ruleId).toBe('PART-MODEL-ERROR');
    expect(issue?.explanation).toBe(
      'R1 (Resistor): property "resistance" must be between 0.1 and 100000000, got -5.',
    );
    expect(simulation.snapshot().parts.LED1?.currents.A).toBeCloseTo(0, 9);
  });
});

describe('current in the wires', () => {
  it('is the loop current in every wire of a single loop, in the direction it was drawn', () => {
    const snapshot = settled(ledCircuit()).snapshot();
    const current = snapshot.parts.LED1?.currents.A ?? 0;

    // All four were drawn in the direction the current flows.
    for (const id of ['w1', 'w2', 'w3', 'w4']) expect(snapshot.wires[id]).toBeCloseTo(current, 9);
  });

  it('is negative in a wire drawn against the flow', () => {
    let project = addPart(createProject('p'), definitionOf('battery-9v'), { x: 0, y: 0 }).project;
    project = addPart(project, definitionOf('resistor'), { x: 60, y: 0 }).project;
    project = wire(project, 'R1.1', 'BAT1.+');
    project = wire(project, 'R1.2', 'BAT1.-');

    const { wires } = settled(project, 0.01).snapshot();

    expect(wires.w1).toBeCloseTo(-9 / 1001.7, 9);
    expect(wires.w2).toBeCloseTo(9 / 1001.7, 9);
  });

  it('divides where the circuit branches and adds up again where it joins', () => {
    // Two resistors in parallel across the battery, fed through a common pair of wires.
    let project = withBoard();
    project = plug(project, 'resistor', 'a5', { resistance: 1000 });
    project = plug(project, 'resistor', 'c5', { resistance: 500 });
    project = addPart(project, definitionOf('battery-9v'), { x: -80, y: 0 }).project;
    project = wire(project, 'BAT1.+', `${BOARD}.e5`);
    project = wire(project, `${BOARD}.e9`, 'BAT1.-');

    const snapshot = settled(project, 0.01).snapshot();
    const total = snapshot.wires.w1 ?? 0;

    expect(snapshot.parts.R2?.currents['1']).toBeCloseTo(
      2 * (snapshot.parts.R1?.currents['1'] ?? 0),
      9,
    );
    expect(total).toBeCloseTo(
      (snapshot.parts.R1?.currents['1'] ?? 0) + (snapshot.parts.R2?.currents['1'] ?? 0),
      9,
    );
    expect(snapshot.wires.w2).toBeCloseTo(total, 9);
  });

  it('shares the current equally between two jumpers in parallel', () => {
    let project = ledCircuit();
    // A second jumper beside w2, from the same rail to the same strip.
    project = wire(project, `${BOARD}.tp9`, `${BOARD}.c10`);

    const snapshot = settled(project).snapshot();
    const current = snapshot.parts.LED1?.currents.A ?? 0;

    expect(snapshot.wires.w2).toBeCloseTo(current / 2, 9);
    expect(snapshot.wires.w5).toBeCloseTo(current / 2, 9);
    expect(snapshot.wires.w1).toBeCloseTo(current, 9);
  });

  it('is zero in a wire that joins two holes of the same strip, or that leads nowhere', () => {
    let project = ledCircuit();
    project = wire(project, `${BOARD}.f20`, `${BOARD}.j20`);
    project = wire(project, `${BOARD}.tp20`, `${BOARD}.f25`);

    const { wires } = settled(project).snapshot();

    expect(wires.w5).toBe(0);
    expect(wires.w6).toBeCloseTo(0, 12);
  });
});

describe('telling one circuit from another', () => {
  const key = (project: Project): string => Simulation.structureKey(project, lookup);

  it('sees the same circuit when only values or positions of free parts change', () => {
    const project = ledCircuit();

    expect(key(setPartProperty(project, 'R1', 'resistance', 470, lookup))).toBe(key(project));
    expect(key(moveParts(project, new Set(['BAT1']), { x: -20, y: 7 }))).toBe(key(project));
    expect(key({ ...project, name: 'Other name' })).toBe(key(project));
  });

  it('sees another circuit when a wire is added or a part moves to other holes', () => {
    const project = ledCircuit();

    expect(key(wire(project, `${BOARD}.f20`, `${BOARD}.j21`))).not.toBe(key(project));
    expect(key(moveParts(project, new Set(['LED1']), { x: 2.54, y: 0 }))).not.toBe(key(project));
    expect(key(moveParts(project, new Set(['R1']), { x: 0.6, y: 0 }))).not.toBe(key(project));
  });
});

// ----- the run loop, on a clock the test controls -----

class TestHost implements SimulationHost {
  time = 0;
  /** Wall time every look at the clock costs, ms: a slow machine. */
  costPerLook = 0;
  readonly frames: Frame[] = [];
  /** The wall time of each frame, ms. */
  readonly frameTimes: number[] = [];
  private queue: (() => void)[] = [];

  now(): number {
    this.time += this.costPerLook;
    return this.time;
  }

  post(message: Frame): void {
    this.frames.push(message);
    this.frameTimes.push(this.time);
  }

  defer(callback: () => void): void {
    this.queue.push(callback);
  }

  /** Lets `ms` of wall time pass, running whatever was deferred every `every` ms. */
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
  const used = new Set(project.parts.map((part) => part.partId));
  server.receive({ type: 'definitions', definitions: [...used].map(definitionOf) });
  server.receive({ type: 'project', project });
  return { host, server };
}

describe('the run loop', () => {
  it('does not run until it is told to: it only reports on the wiring', () => {
    const { host } = serverWith(ledCircuit());

    host.pass(100);

    expect(host.frames).toHaveLength(1);
    expect(host.last).toMatchObject({ status: 'stopped', snapshot: null, wiring: [] });
  });

  it('keeps simulation time in step with the wall clock and reports about 30 frames a second', () => {
    const { host, server } = serverWith(ledCircuit());

    server.receive({ type: 'run' });
    host.pass(1000);

    expect(host.last.status).toBe('running');
    // The last frame is at most one frame interval old.
    expect(host.last.snapshot?.time).toBeGreaterThan(1 - (FRAME_INTERVAL_MS + 5) / 1000);
    expect(host.last.snapshot?.time).toBeLessThanOrEqual(1 + 1e-9);
    expect(host.last.speed).toBeGreaterThan(0.99);
    expect(host.frames.length).toBeGreaterThanOrEqual(25);
    expect(host.frames.length).toBeLessThanOrEqual(1000 / FRAME_INTERVAL_MS + 2);
    expect(host.last.snapshot?.parts.LED1?.currents.A).toBeGreaterThan(0.0069);
  });

  it('stands still while paused, with every reading kept, and goes on from there', () => {
    const { host, server } = serverWith(ledCircuit());
    server.receive({ type: 'run' });
    host.pass(200);

    server.receive({ type: 'pause' });
    const paused = host.last;
    host.pass(500);

    expect(paused.status).toBe('paused');
    expect(host.last).toBe(paused);
    expect(paused.snapshot?.parts.LED1?.currents.A).toBeGreaterThan(0.0069);

    server.receive({ type: 'run' });
    host.pass(100);
    const resumed = (host.last.snapshot?.time ?? 0) - (paused.snapshot?.time ?? 0);
    expect(resumed).toBeGreaterThan(0.1 - (FRAME_INTERVAL_MS + 5) / 1000);
    expect(resumed).toBeLessThanOrEqual(0.1 + 1e-9);
  });

  it('steps one millisecond at a time', () => {
    const { host, server } = serverWith(ledCircuit());

    server.receive({ type: 'step' });
    expect(host.last.status).toBe('paused');
    expect(host.last.snapshot?.time).toBe(QUANTUM_S);

    server.receive({ type: 'step' });
    server.receive({ type: 'step' });
    expect(host.last.snapshot?.time).toBe(3 * QUANTUM_S);
  });

  it('stops and forgets on reset; the next run starts from nothing', () => {
    const { host, server } = serverWith(ledCircuit());
    server.receive({ type: 'run' });
    host.pass(200);

    server.receive({ type: 'reset' });
    expect(host.last).toMatchObject({ status: 'stopped', snapshot: null });
    const frames = host.frames.length;
    host.pass(200);
    expect(host.frames).toHaveLength(frames);

    server.receive({ type: 'run' });
    host.pass(50);
    expect(host.last.snapshot?.time).toBeLessThanOrEqual(0.05 + 1e-9);
  });

  it('applies a changed value as it runs, without starting again', () => {
    const project = ledCircuit();
    const { host, server } = serverWith(project);
    server.receive({ type: 'run' });
    host.pass(200);
    const before = host.last.snapshot?.parts.LED1?.currents.A ?? 0;

    server.receive({
      type: 'project',
      project: setPartProperty(project, 'R1', 'resistance', 2000, lookup),
    });
    host.pass(200);

    expect(host.last.snapshot?.time).toBeGreaterThan(0.39);
    expect((host.last.snapshot?.parts.LED1?.currents.A ?? 0) / before).toBeLessThan(0.52);
  });

  it('shows a control operated while paused at once', () => {
    let project = withBoard();
    project = plug(project, 'potentiometer', 'c5');
    const { host, server } = serverWith(project);
    server.receive({ type: 'step' });

    server.receive({
      type: 'project',
      project: setPartControl(project, 'RV1', 'position', 1, lookup),
    });

    expect(host.last.status).toBe('paused');
    expect(host.last.snapshot?.time).toBe(QUANTUM_S);
    expect(host.last.snapshot?.parts.RV1?.bindings).toEqual(['rotate(135 49.5 42)']);
  });

  it('powers the circuit up afresh when its wiring changes', () => {
    const project = ledCircuit();
    const { host, server } = serverWith(project);
    server.receive({ type: 'run' });
    host.pass(300);

    server.receive({ type: 'project', project: wire(project, `${BOARD}.f20`, `${BOARD}.j21`) });
    host.pass(100);

    expect(host.last.status).toBe('running');
    expect(host.last.snapshot?.time).toBeLessThanOrEqual(0.1 + 1e-9);
    expect(host.last.snapshot?.wires.w5).toBeCloseTo(0, 12);
  });

  it('gives the same numbers however the wall clock cuts the run up', () => {
    const timeline = (every: number): number[] => {
      const { host, server } = serverWith(ledCircuit(220));
      server.receive({ type: 'run' });
      host.pass(120, every);
      server.receive({ type: 'pause' });
      // Bring both runs to the same simulation time, then compare everything.
      while ((host.last.snapshot?.time ?? 0) < 0.15 - 1e-12) server.receive({ type: 'step' });
      const snapshot = host.last.snapshot;
      return [
        snapshot?.time ?? 0,
        snapshot?.parts.LED1?.currents.A ?? 0,
        ...Object.values(snapshot?.nets ?? {}),
      ];
    };

    expect(timeline(3)).toEqual(timeline(17));
  });

  it.each([
    ['keeps up', 0.5, 0.95],
    ['falls behind', 1.05, 0.4],
  ])(
    'reports the speed it really runs at when it %s, however unevenly it gets its turns',
    (_, cost, floor) => {
      const { host, server } = serverWith(ledCircuit());
      // Each look at the clock costs this much wall time, ms: about one per millisecond of
      // circuit computed.
      host.costPerLook = cost;

      server.receive({ type: 'run' });
      // A busy browser gives the loop its turns at uneven intervals.
      for (let k = 0; k < 600; k++) {
        const turn = [3, 11, 5, 17, 2, 9, 6][k % 7] ?? 4;
        host.pass(turn, turn);
      }

      // Over the last two seconds: simulated time against wall time, and the readout.
      const last = host.frames.length - 1;
      const first = host.frameTimes.findIndex(
        (time) => time >= (host.frameTimes[last] ?? 0) - 2000,
      );
      const simulated =
        (host.frames[last]?.snapshot?.time ?? 0) - (host.frames[first]?.snapshot?.time ?? 0);
      const wall = ((host.frameTimes[last] ?? 0) - (host.frameTimes[first] ?? 0)) / 1000;
      const truth = Math.min(1, simulated / wall);
      const shown = host.frames.slice(first + 1).map((frame) => frame.speed);
      const mean = shown.reduce((sum, speed) => sum + speed, 0) / shown.length;
      expect(truth).toBeGreaterThan(floor);
      expect(Math.abs(mean - truth)).toBeLessThan(0.01);
      expect(Math.max(...shown)).toBeLessThanOrEqual(1);
    },
  );

  it('runs slower than real time, and says so, on a machine that cannot keep up', () => {
    const { host, server } = serverWith(ledCircuit());
    // Every look at the clock costs 2 ms: one millisecond of circuit takes two to compute.
    host.costPerLook = 2;

    server.receive({ type: 'run' });
    host.pass(2000);

    expect(host.last.speed).toBeLessThan(0.7);
    expect(host.last.speed).toBeGreaterThan(0.1);
    // It fell behind, but not ever further: the debt was written off.
    expect(host.last.snapshot?.time).toBeLessThan(host.time / 1000);
    expect(host.last.status).toBe('running');
  });

  it('stops with the reason when the circuit cannot be solved', () => {
    // Two ideal sources of different voltage wired in parallel: no answer exists.
    const battery = definitionOf('battery-9v');
    const ideal: PartDefinition = {
      ...battery,
      id: 'ideal-source',
      model: {
        kind: 'subcircuit',
        elements: [
          { id: 'cell', type: 'vsource', nodes: ['+', '-'], params: { v: 'prop.voltage' } },
        ],
      },
      rules: [],
      selfTests: [],
    };
    let project = addPart(createProject('p'), ideal, { x: 0, y: 0 }).project;
    project = addPart(project, ideal, { x: 60, y: 0 }, { props: { voltage: 5 } }).project;
    project = wire(project, 'BAT1.+', 'BAT2.+');
    project = wire(project, 'BAT1.-', 'BAT2.-');
    const host = new TestHost();
    const server = new SimulationServer(host);
    server.receive({ type: 'definitions', definitions: [ideal] });
    server.receive({ type: 'project', project });

    server.receive({ type: 'run' });
    host.pass(100);

    expect(host.last.status).toBe('failed');
    expect(host.last.snapshot?.issues.map((issue) => issue.ruleId)).toEqual([
      'SOLVER-VOLTAGE-LOOP',
    ]);
    const frames = host.frames.length;
    host.pass(100);
    expect(host.frames).toHaveLength(frames);
  });
});
