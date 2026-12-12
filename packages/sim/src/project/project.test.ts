import { describe, expect, it } from 'vitest';
import { definitionOf, lookup } from '../../tests/support/library.ts';
import {
  GROUND_WIRE_COLOR,
  PROJECT_FILE_VERSION,
  ProjectEditError,
  SUPPLY_WIRE_COLOR,
  WIRE_COLORS,
  addPart,
  addWire,
  buildHoleIndex,
  buildProjectNetlist,
  createProject,
  defaultWireColor,
  duplicateParts,
  embedPartDefinitions,
  findInsertions,
  localToBench,
  moveParts,
  nextId,
  nextRotation,
  packageName,
  parseProject,
  partBounds,
  pinPosition,
  projectFileName,
  referencePrefix,
  removeParts,
  removeWires,
  renameProject,
  rotateParts,
  rotateVector,
  serializeProject,
  setPartControl,
  setPartProperty,
  snapPartPosition,
  snapToGrid,
  updateWire,
  type Point,
  type Project,
} from '../index.ts';

const P = 2.54;

/** A half-size breadboard with its top-left corner at the origin of the bench. */
function withBreadboard(): Project {
  const board = definitionOf('breadboard-half');
  return addPart(createProject('p1'), board, {
    x: board.visual.widthMm / 2,
    y: board.visual.heightMm / 2,
  }).project;
}

/** Bench position of a breadboard hole in a project made by `withBreadboard`. */
function hole(project: Project, pinId: string): Point {
  const position = pinPosition(definitionOf('breadboard-half'), project.parts[0]!, pinId);
  if (position === undefined) throw new Error(`no hole ${pinId}`);
  return position;
}

/** Places a part so that the given pin lands exactly on `target`. */
function place(
  project: Project,
  partId: string,
  pinId: string,
  target: Point,
  rotation: 0 | 90 | 180 | 270 = 0,
) {
  const definition = definitionOf(partId);
  const at = pinPosition(definition, { position: { x: 0, y: 0 }, rotation }, pinId)!;
  return addPart(project, definition, { x: target.x - at.x, y: target.y - at.y }, { rotation });
}

describe('@circuit-sim/sim', () => {
  it('is importable and headless', () => {
    expect(packageName).toBe('@circuit-sim/sim');
    expect('document' in globalThis).toBe(false);
  });
});

describe('layout', () => {
  it('rotates vectors clockwise as seen on screen', () => {
    expect(rotateVector({ x: 1, y: 0 }, 0)).toEqual({ x: 1, y: 0 });
    expect(rotateVector({ x: 1, y: 0 }, 90)).toEqual({ x: -0, y: 1 });
    expect(rotateVector({ x: 1, y: 0 }, 180)).toEqual({ x: -1, y: -0 });
    expect(rotateVector({ x: 1, y: 0 }, 270)).toEqual({ x: 0, y: -1 });
    expect([0, 90, 180, 270].map((r) => nextRotation(r as 0))).toEqual([90, 180, 270, 0]);
  });

  it('places pins relative to the centre of the drawing, at any rotation', () => {
    const led = definitionOf('led-5mm-red');
    const at = (rotation: 0 | 90 | 180 | 270, pin: string) =>
      pinPosition(led, { position: { x: 100, y: 50 }, rotation }, pin)!;

    // Anode 1.27 mm left of centre, cathode 1.27 mm right of it.
    expect(at(0, 'A').x).toBeCloseTo(98.73, 6);
    expect(at(0, 'K').x).toBeCloseTo(101.27, 6);
    expect(at(0, 'A').y).toBeCloseTo(50, 6);
    // A quarter turn clockwise puts the anode above the cathode.
    expect(at(90, 'A')).toEqual({
      x: expect.closeTo(100, 6) as number,
      y: expect.closeTo(48.73, 6) as number,
    });
    expect(at(180, 'A').x).toBeCloseTo(101.27, 6);
    expect(at(270, 'A').y).toBeCloseTo(51.27, 6);
    expect(pinPosition(led, { position: { x: 0, y: 0 }, rotation: 0 }, 'nope')).toBeUndefined();
  });

  it('gives the box a part occupies, swapping width and height on a quarter turn', () => {
    const resistor = definitionOf('resistor');
    expect(partBounds(resistor, { position: { x: 10, y: 10 }, rotation: 0 })).toEqual({
      minX: 4.3,
      minY: 8.75,
      maxX: 15.7,
      maxY: 11.25,
    });
    expect(partBounds(resistor, { position: { x: 10, y: 10 }, rotation: 90 })).toEqual({
      minX: 8.75,
      minY: 4.3,
      maxX: 11.25,
      maxY: 15.7,
    });
    expect(
      localToBench(resistor, { position: { x: 10, y: 10 }, rotation: 0 }, { x: 0, y: 0 }),
    ).toEqual({
      x: 4.3,
      y: 8.75,
    });
  });

  it('snaps to the 2.54 mm grid', () => {
    expect(snapToGrid(0)).toBe(0);
    expect(snapToGrid(1.2)).toBe(0);
    expect(snapToGrid(1.3)).toBe(P);
    expect(snapToGrid(-3.9)).toBeCloseTo(-2 * P, 9);
  });

  it('puts every breadboard hole on one 2.54 mm grid', () => {
    const project = withBreadboard();
    const origin = hole(project, 'a1');
    for (const pin of definitionOf('breadboard-half').pins) {
      const position = hole(project, pin.id);
      for (const offset of [position.x - origin.x, position.y - origin.y]) {
        expect(Math.abs(offset / P - Math.round(offset / P)), pin.id).toBeLessThan(0.005);
      }
    }
  });

  it('finds the hole nearest to a point, within reach', () => {
    const project = withBreadboard();
    const holes = buildHoleIndex(project, lookup);
    const a1 = hole(project, 'a1');

    expect(holes.nearest({ x: a1.x + 0.4, y: a1.y - 0.3 }, 1)?.ref).toEqual({
      instanceId: 'BB1',
      pinId: 'a1',
    });
    expect(holes.nearest({ x: a1.x + 1.2, y: a1.y }, 1.6)?.ref.pinId).toBe('a1');
    expect(holes.nearest({ x: a1.x + 1.4, y: a1.y }, 1.6)?.ref.pinId).toBe('a2');
    expect(holes.nearest({ x: -50, y: -50 }, 2)).toBeUndefined();
    expect(buildHoleIndex(project, lookup, new Set(['BB1'])).nearest(a1, 1)).toBeUndefined();
  });

  it('snaps a dragged part into the breadboard, or to the grid away from one', () => {
    const project = withBreadboard();
    const holes = buildHoleIndex(project, lookup);
    const led = definitionOf('led-5mm-red');
    const c5 = hole(project, 'c5');
    const anodeAt = (position: Point) => pinPosition(led, { position, rotation: 0 }, 'A')!;

    // Dropped a little off: the anode jumps into c5, and so the cathode into c6.
    const near = snapPartPosition(
      led,
      { position: { x: c5.x + 1.27 + 0.6, y: c5.y - 0.5 }, rotation: 0 },
      holes,
    );
    expect(near.inserted).toBe(true);
    expect(anodeAt(near.position).x).toBeCloseTo(c5.x, 9);
    expect(anodeAt(near.position).y).toBeCloseTo(c5.y, 9);

    // Far from any board: the first pin lands on the grid.
    const far = snapPartPosition(led, { position: { x: 200.4, y: 199.1 }, rotation: 0 }, holes);
    expect(far.inserted).toBe(false);
    expect(
      Math.abs(anodeAt(far.position).x / P - Math.round(anodeAt(far.position).x / P)),
    ).toBeLessThan(1e-9);

    // A breadboard itself, and a battery, never plug into a breadboard.
    const battery = definitionOf('battery-9v');
    expect(
      snapPartPosition(battery, { position: { x: c5.x, y: c5.y }, rotation: 0 }, holes).inserted,
    ).toBe(false);
  });
});

describe('netlist of a project', () => {
  it('joins a pin to the breadboard strip it is plugged into', () => {
    let project = withBreadboard();
    ({ project } = place(project, 'led-5mm-red', 'A', hole(project, 'c5')));

    expect(findInsertions(project, lookup)).toEqual([
      { pin: { instanceId: 'LED1', pinId: 'A' }, hole: { instanceId: 'BB1', pinId: 'c5' } },
      { pin: { instanceId: 'LED1', pinId: 'K' }, hole: { instanceId: 'BB1', pinId: 'c6' } },
    ]);
    const nets = buildProjectNetlist(project, lookup);
    expect(nets.pinsOnNetOf({ instanceId: 'LED1', pinId: 'A' })).toEqual([
      'BB1.a5',
      'BB1.b5',
      'BB1.c5',
      'BB1.d5',
      'BB1.e5',
      'LED1.A',
    ]);
    expect(nets.netOf({ instanceId: 'LED1', pinId: 'A' })).not.toBe(
      nets.netOf({ instanceId: 'LED1', pinId: 'K' }),
    );
  });

  it('follows the circuit of the M3 acceptance test: battery, resistor, LED', () => {
    let project = withBreadboard();
    ({ project } = place(project, 'resistor', '1', hole(project, 'b3')));
    ({ project } = place(project, 'led-5mm-red', 'A', hole(project, 'c7')));
    ({ project } = addPart(project, definitionOf('battery-9v'), { x: -30, y: 30 }));
    ({ project } = addWire(
      project,
      { instanceId: 'BAT1', pinId: '+' },
      { instanceId: 'BB1', pinId: 'a3' },
      '#d32f2f',
    ));
    ({ project } = addWire(
      project,
      { instanceId: 'BAT1', pinId: '-' },
      { instanceId: 'BB1', pinId: 'a8' },
      '#212121',
    ));
    const nets = buildProjectNetlist(project, lookup);
    const sameNet = (a: [string, string], b: [string, string]) =>
      nets.netOf({ instanceId: a[0], pinId: a[1] }) ===
      nets.netOf({ instanceId: b[0], pinId: b[1] });

    // The resistor spans rows 3 to 7; the LED sits in rows 7 and 8.
    expect(sameNet(['BAT1', '+'], ['R1', '1'])).toBe(true);
    expect(sameNet(['R1', '2'], ['LED1', 'A'])).toBe(true);
    expect(sameNet(['LED1', 'K'], ['BAT1', '-'])).toBe(true);
    expect(sameNet(['BAT1', '+'], ['BAT1', '-'])).toBe(false);
    expect(sameNet(['R1', '1'], ['R1', '2'])).toBe(false);
  });

  it('keeps the two halves of a row, and the two rails, apart', () => {
    const nets = buildProjectNetlist(withBreadboard(), lookup);
    const net = (pinId: string) => nets.netOf({ instanceId: 'BB1', pinId });

    expect(net('a1')).toBe(net('e1'));
    expect(net('f1')).toBe(net('j1'));
    expect(net('e1')).not.toBe(net('f1'));
    expect(net('a1')).not.toBe(net('a2'));
    expect(net('tp1')).toBe(net('tp25'));
    expect(net('tp1')).not.toBe(net('tn1'));
    expect(net('tp1')).not.toBe(net('bp1'));
  });

  it('splits the rails of the full-size board in the middle, and gives the mini board none', () => {
    const full = definitionOf('breadboard-full');
    const mini = definitionOf('breadboard-mini');
    const project = addPart(createProject('p'), full, { x: 0, y: 0 }).project;
    const nets = buildProjectNetlist(project, lookup);
    const net = (pinId: string) => nets.netOf({ instanceId: 'BB1', pinId });

    expect(full.pins).toHaveLength(830);
    expect(net('tp1')).toBe(net('tp25'));
    expect(net('tp26')).toBe(net('tp50'));
    expect(net('tp25')).not.toBe(net('tp26'));
    expect(mini.pins).toHaveLength(170);
    expect(mini.pins.some((pin) => pin.id.startsWith('tp'))).toBe(false);
  });

  it('ignores a wire to a part that is not there, and answers undefined for unknown pins', () => {
    const project: Project = {
      ...withBreadboard(),
      wires: [
        {
          id: 'w1',
          from: { instanceId: 'BB1', pinId: 'a1' },
          to: { instanceId: 'GONE', pinId: 'x' },
          color: '#000000',
          path: [],
        },
      ],
    };
    const nets = buildProjectNetlist(project, lookup);

    expect(nets.netOf({ instanceId: 'GONE', pinId: 'x' })).toBeUndefined();
    expect(nets.pinsOnNetOf({ instanceId: 'GONE', pinId: 'x' })).toEqual([]);
    expect(nets.pinsOnNetOf({ instanceId: 'BB1', pinId: 'a1' })).toHaveLength(5);
  });
});

describe('editing', () => {
  it('numbers parts like a schematic does', () => {
    expect(
      [
        'resistor',
        'potentiometer',
        'capacitor-ceramic',
        'inductor',
        'led-5mm-blue',
        'diode-1n4148',
        'zener-bzx55c5v1',
        'push-button-6mm',
        'battery-9v',
        'breadboard-mini',
      ].map((id) => referencePrefix(definitionOf(id))),
    ).toEqual(['R', 'RV', 'C', 'L', 'LED', 'D', 'D', 'SW', 'BAT', 'BB']);
    expect(nextId('R', [])).toBe('R1');
    expect(nextId('R', ['R1', 'R2', 'R4'])).toBe('R3');
  });

  it('adds parts with the next free reference and never changes the project it was given', () => {
    const empty = createProject('p');
    const first = addPart(empty, definitionOf('resistor'), { x: 1, y: 2 });
    const second = addPart(
      first.project,
      definitionOf('resistor'),
      { x: 3, y: 4 },
      { rotation: 90, props: { resistance: 220 } },
    );

    expect(empty.parts).toEqual([]);
    expect(first.instanceId).toBe('R1');
    expect(second.instanceId).toBe('R2');
    expect(second.project.parts[1]).toEqual({
      instanceId: 'R2',
      partId: 'resistor',
      partVersion: '1.0.0',
      position: { x: 3, y: 4 },
      rotation: 90,
      props: { resistance: 220 },
      controlValues: {},
      damageState: 'ok',
    });
  });

  it('moves and rotates the chosen parts only', () => {
    let { project } = addPart(createProject('p'), definitionOf('resistor'), { x: 0, y: 0 });
    ({ project } = addPart(project, definitionOf('led-5mm-red'), { x: 10, y: 10 }));

    const moved = moveParts(project, new Set(['R1']), { x: P, y: -P });
    expect(moved.parts.map((part) => part.position)).toEqual([
      { x: P, y: -P },
      { x: 10, y: 10 },
    ]);
    expect(moveParts(project, new Set(['R1']), { x: 0, y: 0 })).toBe(project);

    const rotated = rotateParts(project, new Set(['LED1']), lookup);
    expect(rotated.parts.map((part) => part.rotation)).toEqual([0, 90]);
  });

  it('removes a part together with the wires that end on it', () => {
    let { project } = addPart(createProject('p'), definitionOf('resistor'), { x: 0, y: 0 });
    ({ project } = addPart(project, definitionOf('led-5mm-red'), { x: 10, y: 10 }));
    ({ project } = addPart(project, definitionOf('battery-9v'), { x: 30, y: 10 }));
    ({ project } = addWire(
      project,
      { instanceId: 'R1', pinId: '2' },
      { instanceId: 'LED1', pinId: 'A' },
      '#1565c0',
    ));
    ({ project } = addWire(
      project,
      { instanceId: 'LED1', pinId: 'K' },
      { instanceId: 'BAT1', pinId: '-' },
      '#212121',
    ));

    const after = removeParts(project, new Set(['R1']));

    expect(after.parts.map((part) => part.instanceId)).toEqual(['LED1', 'BAT1']);
    expect(after.wires.map((wire) => wire.id)).toEqual(['w2']);
    expect(removeParts(project, new Set())).toBe(project);
  });

  it('duplicates parts with the wires between them', () => {
    let { project } = addPart(
      createProject('p'),
      definitionOf('resistor'),
      { x: 0, y: 0 },
      { props: { resistance: 330 } },
    );
    ({ project } = addPart(project, definitionOf('led-5mm-red'), { x: 10, y: 10 }));
    ({ project } = addPart(project, definitionOf('battery-9v'), { x: 30, y: 10 }));
    ({ project } = addWire(
      project,
      { instanceId: 'R1', pinId: '2' },
      { instanceId: 'LED1', pinId: 'A' },
      '#1565c0',
      [{ x: 5, y: 5 }],
    ));
    ({ project } = addWire(
      project,
      { instanceId: 'LED1', pinId: 'K' },
      { instanceId: 'BAT1', pinId: '-' },
      '#212121',
    ));

    const copy = duplicateParts(project, ['R1', 'LED1'], { x: 0, y: 20 }, lookup);

    expect(copy.instanceIds).toEqual(['R2', 'LED2']);
    expect(copy.project.parts).toHaveLength(5);
    expect(copy.project.parts[3]).toMatchObject({
      instanceId: 'R2',
      position: { x: 0, y: 20 },
      props: { resistance: 330 },
    });
    // Only the wire that runs between the two copied parts is copied.
    expect(copy.project.wires).toHaveLength(3);
    expect(copy.project.wires[2]).toEqual({
      id: 'w3',
      from: { instanceId: 'R2', pinId: '2' },
      to: { instanceId: 'LED2', pinId: 'A' },
      color: '#1565c0',
      path: [{ x: 5, y: 25 }],
    });
  });

  it('refuses wires that make no sense', () => {
    let { project } = addPart(createProject('p'), definitionOf('resistor'), { x: 0, y: 0 });
    ({ project } = addPart(project, definitionOf('led-5mm-red'), { x: 10, y: 10 }));
    const a = { instanceId: 'R1', pinId: '2' };
    const b = { instanceId: 'LED1', pinId: 'A' };
    ({ project } = addWire(project, a, b, '#1565c0'));

    expect(() => addWire(project, a, a, '#000000')).toThrow('A wire needs two different pins.');
    expect(() => addWire(project, b, a, '#000000')).toThrow(
      'These two pins are already joined by a wire.',
    );
    expect(() => addWire(project, a, { instanceId: 'X9', pinId: '1' }, '#000000')).toThrow(
      ProjectEditError,
    );
  });

  it('colours a new wire red on a supply pin, black on a ground pin, and cycles otherwise', () => {
    let { project } = addPart(createProject('p'), definitionOf('battery-9v'), { x: 0, y: 0 });
    ({ project } = addPart(project, definitionOf('breadboard-mini'), { x: 60, y: 0 }));
    const board = (pinId: string) => ({ instanceId: 'BB1', pinId });

    expect(defaultWireColor(project, lookup, { instanceId: 'BAT1', pinId: '+' }, board('a1'))).toBe(
      SUPPLY_WIRE_COLOR,
    );
    expect(defaultWireColor(project, lookup, board('a2'), { instanceId: 'BAT1', pinId: '-' })).toBe(
      GROUND_WIRE_COLOR,
    );
    expect(defaultWireColor(project, lookup, board('a3'), board('f3'))).toBe(WIRE_COLORS[0]);
    ({ project } = addWire(project, board('a3'), board('f3'), WIRE_COLORS[0]));
    expect(defaultWireColor(project, lookup, board('a4'), board('f4'))).toBe(WIRE_COLORS[1]);

    // The role of the net decides, not only the two pins: a1's strip is fed by the battery.
    ({ project } = addWire(
      project,
      { instanceId: 'BAT1', pinId: '+' },
      board('a1'),
      SUPPLY_WIRE_COLOR,
    ));
    expect(defaultWireColor(project, lookup, board('e1'), board('f9'))).toBe(SUPPLY_WIRE_COLOR);
    ({ project } = addWire(
      project,
      board('j9'),
      { instanceId: 'BAT1', pinId: '-' },
      GROUND_WIRE_COLOR,
    ));
    expect(defaultWireColor(project, lookup, board('f9'), board('a12'))).toBe(GROUND_WIRE_COLOR);
  });

  it('recolours, reroutes and removes wires', () => {
    let { project } = addPart(createProject('p'), definitionOf('breadboard-mini'), { x: 0, y: 0 });
    ({ project } = addWire(
      project,
      { instanceId: 'BB1', pinId: 'a1' },
      { instanceId: 'BB1', pinId: 'f1' },
      '#1565c0',
    ));

    const updated = updateWire(project, 'w1', { color: '#2e7d32', path: [{ x: 1, y: 1 }] });
    expect(updated.wires[0]).toMatchObject({ color: '#2e7d32', path: [{ x: 1, y: 1 }] });
    expect(() => updateWire(project, 'w9', { color: '#000000' })).toThrow('There is no wire "w9".');
    expect(removeWires(updated, new Set(['w1'])).wires).toEqual([]);
    expect(removeWires(updated, new Set())).toBe(updated);
  });

  it('stores property and control values only when they differ from the defaults', () => {
    let { project } = addPart(createProject('p'), definitionOf('potentiometer'), { x: 0, y: 0 });

    project = setPartProperty(project, 'RV1', 'resistance', 50_000, lookup);
    project = setPartControl(project, 'RV1', 'position', 0.8, lookup);
    expect(project.parts[0]).toMatchObject({
      props: { resistance: 50_000 },
      controlValues: { position: 0.8 },
    });

    project = setPartProperty(project, 'RV1', 'resistance', 10_000, lookup);
    project = setPartControl(project, 'RV1', 'position', 0.5, lookup);
    expect(project.parts[0]).toMatchObject({ props: {}, controlValues: {} });

    expect(() => setPartProperty(project, 'RV1', 'ohms', 1, lookup)).toThrow(
      'RV1 has no property "ohms".',
    );
    expect(() => setPartControl(project, 'RV9', 'position', 1, lookup)).toThrow(
      'There is no part "RV9".',
    );
  });

  it('renames a project, ignoring blank names', () => {
    const project = createProject('p', 'Blink');
    expect(renameProject(project, '  Traffic light ').name).toBe('Traffic light');
    expect(renameProject(project, '   ')).toBe(project);
    expect(renameProject(project, 'Blink')).toBe(project);
  });
});

describe('project file', () => {
  function sample(): Project {
    let { project } = addPart(createProject('abc', 'LED test'), definitionOf('resistor'), {
      x: 0,
      y: 0,
    });
    ({ project } = addPart(
      project,
      definitionOf('led-5mm-red'),
      { x: 10, y: 10 },
      { rotation: 90 },
    ));
    ({ project } = addWire(
      project,
      { instanceId: 'R1', pinId: '2' },
      { instanceId: 'LED1', pinId: 'A' },
      '#1565c0',
      [{ x: 5, y: 5 }],
    ));
    return project;
  }

  it('round-trips a project through its file', () => {
    const project = sample();
    const result = parseProject(serializeProject(project));

    expect(result).toEqual({ ok: true, project, migratedFrom: undefined });
    expect(project.schemaVersion).toBe(PROJECT_FILE_VERSION);
  });

  it('keeps the board firmware: its compiled program, mode and board in the file (version 2)', () => {
    const project: Project = {
      ...sample(),
      firmware: {
        files: [{ name: 'sketch.ino', content: 'void setup() {}\nvoid loop() {}\n' }],
        mode: 'program',
        program: { name: 'sketch.ino.hex', hex: ':00000001FF\n', builtFrom: 'abc' },
        board: 'U1',
      },
    };

    expect(parseProject(serializeProject(project))).toEqual({
      ok: true,
      project,
      migratedFrom: undefined,
    });
  });

  it('reads a version 1 file, which has no program, as it was', () => {
    const project = sample();
    const result = parseProject(JSON.stringify({ ...project, schemaVersion: 1 }));

    expect(result).toEqual({ ok: true, project, migratedFrom: 1 });
  });

  it('names the file after the project', () => {
    expect(projectFileName({ name: 'LED test' })).toBe('led-test.circuit.json');
    expect(projectFileName({ name: '  Traffic: light / v2  ' })).toBe(
      'traffic-light-v2.circuit.json',
    );
    expect(projectFileName({ name: '???' })).toBe('project.circuit.json');
  });

  it.each<[string, string, RegExp]>([
    [
      'text that is not JSON',
      '{"id": "a",}',
      /^The file is not valid JSON \(line 1, column 12\): there is a comma before this "}"/,
    ],
    ['a JSON value that is not a project', '[1, 2]', /^The file does not contain a project\.$/],
    ['a file without a version', '{"id": "a"}', /^schemaVersion: is required/],
    [
      'a file from a newer version',
      JSON.stringify({ ...sample(), schemaVersion: 99 }),
      /saved by a newer version of the app \(file version 99; this build reads up to 2\)/,
    ],
    [
      'a missing section',
      JSON.stringify({ ...sample(), wires: undefined }),
      /^wires: is required$/,
    ],
    [
      'a rotation that is not a quarter turn',
      JSON.stringify({ ...sample(), parts: [{ ...sample().parts[0], rotation: 45 }] }),
      /^parts\[0\]\.rotation: expected one of 0, 90, 180, 270, got 45$/,
    ],
    [
      'a reference with a dot in it',
      JSON.stringify({ ...sample(), parts: [{ ...sample().parts[0], instanceId: 'R.1' }] }),
      /^parts\[0\]\.instanceId: "R\.1" is not valid/,
    ],
    [
      'a wire colour that is not hex',
      JSON.stringify({ ...sample(), wires: [{ ...sample().wires[0], color: 'red' }] }),
      /^wires\[0\]\.color: "red" is not valid/,
    ],
    ['an unknown field', JSON.stringify({ ...sample(), notes: 'x' }), /^notes: unknown property$/],
    [
      'the same reference twice',
      JSON.stringify({ ...sample(), parts: [sample().parts[0], sample().parts[0]] }),
      /^parts: the reference "R1" is used more than once$/,
    ],
  ])('rejects %s', (_, text, message) => {
    const result = parseProject(text);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors[0]).toMatch(message);
  });

  it('embeds the definitions of custom parts in use, and only those', () => {
    const custom = { ...definitionOf('resistor'), id: 'my-resistor' };
    const unused = { ...definitionOf('resistor'), id: 'my-unused' };
    const project: Project = {
      ...sample(),
      parts: [
        ...sample().parts,
        { ...sample().parts[0]!, instanceId: 'R2', partId: 'my-resistor' },
      ],
      embeddedPartDefs: [unused],
    };

    const embedded = embedPartDefinitions(
      project,
      (partId) => (partId === 'my-resistor' ? custom : undefined),
      (partId) => !partId.startsWith('my-'),
    );

    expect(embedded.embeddedPartDefs.map((definition) => definition.id)).toEqual(['my-resistor']);
  });
});
