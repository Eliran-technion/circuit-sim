import { pinKey } from '@circuit-sim/core';
import { GROUND_WIRE_COLOR, SUPPLY_WIRE_COLOR, parseProject, type Point } from '@circuit-sim/sim';
import { describe, expect, it } from 'vitest';
import { hitTest, sceneOf } from '../editor/scene.ts';
import { lookupPart } from '../library/catalog.ts';
import { projectFileText } from '../persistence/project-io.ts';
import { useEditorStore } from './editor-store.ts';

/**
 * The editor is driven here exactly as a view drives it: bench positions in, project
 * out. Nothing in these tests knows whether the pointer was over the 2D or the 3D view.
 */
const editor = () => useEditorStore.getState();
const project = () => editor().project;
const scene = () => sceneOf(project(), lookupPart);

function pin(instanceId: string, pinId: string): Point {
  const position = scene().pinPosition({ instanceId, pinId });
  if (position === undefined) throw new Error(`no pin ${instanceId}.${pinId}`);
  return position;
}

function part(instanceId: string) {
  const found = project().parts.find((candidate) => candidate.instanceId === instanceId);
  if (found === undefined) throw new Error(`no part ${instanceId}`);
  return found;
}

function offset(point: Point, dx: number, dy = 0): Point {
  return { x: point.x + dx, y: point.y + dy };
}

/**
 * A click. `over` is what a view would report about the body under the pointer; left
 * out, the editor falls back on the rectangles around the parts.
 */
function click(point: Point, shift = false, over?: string | null): void {
  editor().pointerMove(point, over);
  editor().pointerDown(point, over === undefined ? { shift } : { shift, over });
  editor().pointerUp(point);
}

/** Two bench positions that are the same up to rounding in the last digits. */
function expectSamePlace(actual: Point, expected: Point): void {
  expect(actual.x).toBeCloseTo(expected.x, 9);
  expect(actual.y).toBeCloseTo(expected.y, 9);
}

function drag(from: Point, to: Point, release = true): void {
  editor().pointerMove(from);
  editor().pointerDown(from, { shift: false });
  for (const t of [0.25, 0.5, 0.75, 1]) {
    editor().pointerMove({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t });
  }
  if (release) editor().pointerUp(to);
}

/** Picks a part from the library and puts it down with its centre at `at`. */
function place(partId: string, at: Point): string {
  const before = project().parts.length;
  editor().startPlacing(partId);
  click(at);
  const placed = project().parts[before];
  if (placed === undefined) throw new Error(`${partId} was not placed`);
  return placed.instanceId;
}

/** Draws a wire the way a user does: on pins and holes that are in plain sight. */
function wire(from: Point, to: Point, bends: readonly Point[] = []): void {
  click(from, false, null);
  for (const bend of bends) click(bend, false, null);
  click(to, false, null);
}

function sameNet(a: [string, string], b: [string, string]): boolean {
  const { nets } = scene();
  const netA = nets.netOf({ instanceId: a[0], pinId: a[1] });
  return netA !== undefined && netA === nets.netOf({ instanceId: b[0], pinId: b[1] });
}

/** The LED's anode is 1.27 mm left of its centre, the resistor's first lead 5.08 mm. */
const LED_ANCHOR = 1.27;
const RESISTOR_ANCHOR = 5.08;

/** SPEC 18, M3: "Build LED + resistor + battery on a breadboard". */
function buildLedCircuit(): void {
  place('breadboard-half', { x: 40, y: 30 });
  place('led-5mm-red', offset(pin('BB1', 'b10'), LED_ANCHOR));
  place('resistor', offset(pin('BB1', 'd11'), RESISTOR_ANCHOR));
  place('battery-9v', { x: -30, y: 30 });
  wire(pin('BAT1', '+'), pin('BB1', 'tp1'));
  wire(pin('BB1', 'tp8'), pin('BB1', 'a10'));
  wire(pin('BB1', 'e15'), pin('BB1', 'tn12'));
  wire(pin('BB1', 'tn1'), pin('BAT1', '-'), [{ x: -10, y: -8 }]);
}

describe('placing parts', () => {
  it('puts a part down where it is clicked, on the 2.54 mm grid', () => {
    const id = place('breadboard-half', { x: 40, y: 30 });

    expect(id).toBe('BB1');
    expect(editor().mode.kind).toBe('idle');
    // A breadboard is not selected by being placed: its holes are for wires at once.
    expect(editor().selectedParts.size).toBe(0);
    expect(place('resistor', { x: -30, y: 0 })).toBe('R1');
    expect(editor().selectedParts).toEqual(new Set(['R1']));
    const first = pin('BB1', 'tp1');
    expect(first.x / 2.54).toBeCloseTo(Math.round(first.x / 2.54), 9);
    expect(first.y / 2.54).toBeCloseTo(Math.round(first.y / 2.54), 9);
    // The click was within half a pitch of where the board landed.
    expect(Math.abs(part('BB1').position.x - 40)).toBeLessThanOrEqual(1.27 + 1e-9);
    expect(Math.abs(part('BB1').position.y - 30)).toBeLessThanOrEqual(1.27 + 1e-9);
  });

  it('shows the part in hand at the place it would land', () => {
    place('breadboard-half', { x: 40, y: 30 });
    const hole = pin('BB1', 'c5');

    editor().startPlacing('led-5mm-red');
    expect(editor().mode).toMatchObject({ kind: 'placing', position: null });
    // Half a millimetre off the hole: the ghost is already in it.
    editor().pointerMove(offset(hole, LED_ANCHOR + 0.5, 0.4));

    const { mode } = editor();
    if (mode.kind !== 'placing' || mode.position === null) throw new Error('nothing in hand');
    expectSamePlace(mode.position, offset(hole, LED_ANCHOR));
    expect(project().parts).toHaveLength(1);
  });

  it('snaps a part into the breadboard holes under its pins, which connects it', () => {
    place('breadboard-half', { x: 40, y: 30 });
    place('led-5mm-red', offset(pin('BB1', 'b10'), LED_ANCHOR + 0.6, -0.5));

    expectSamePlace(pin('LED1', 'A'), pin('BB1', 'b10'));
    expectSamePlace(pin('LED1', 'K'), pin('BB1', 'b11'));
    expect(sameNet(['LED1', 'A'], ['BB1', 'e10'])).toBe(true);
    expect(sameNet(['LED1', 'K'], ['BB1', 'a11'])).toBe(true);
    expect(sameNet(['LED1', 'A'], ['LED1', 'K'])).toBe(false);
    expect(scene().boardOf.get('LED1')).toBe('BB1');
  });

  it('keeps the part in hand while Shift is held, and R turns it before it lands', () => {
    editor().startPlacing('resistor');
    editor().rotateSelection();
    editor().pointerDown({ x: 0, y: 0 }, { shift: true });
    editor().pointerUp({ x: 0, y: 0 });
    editor().pointerDown({ x: 20, y: 0 }, { shift: true });

    expect(editor().mode.kind).toBe('placing');
    expect(project().parts.map((p) => [p.instanceId, p.rotation])).toEqual([
      ['R1', 90],
      ['R2', 90],
    ]);

    editor().cancel();
    expect(editor().mode.kind).toBe('idle');
  });

  it('a part can also stand free of any breadboard', () => {
    place('resistor', { x: 3, y: 3 });

    expect(scene().boardOf.size).toBe(0);
    expect(sameNet(['R1', '1'], ['R1', '2'])).toBe(false);
  });
});

describe('wiring', () => {
  it('draws a wire from the first pin clicked to the second, coloured by the role of its net', () => {
    buildLedCircuit();

    expect(
      project().wires.map((w) => [pinKey(w.from), pinKey(w.to), w.color, w.path.length]),
    ).toEqual([
      ['BAT1.+', 'BB1.tp1', SUPPLY_WIRE_COLOR, 0],
      // From the rail the battery feeds: a supply wire too.
      ['BB1.tp8', 'BB1.a10', SUPPLY_WIRE_COLOR, 0],
      ['BB1.e15', 'BB1.tn12', '#1565c0', 0],
      ['BB1.tn1', 'BAT1.-', GROUND_WIRE_COLOR, 1],
    ]);
    expect(editor().selectedWires).toEqual(new Set(['w4']));
  });

  it('makes one loop of the LED circuit: battery, LED, resistor, battery', () => {
    buildLedCircuit();

    expect(sameNet(['BAT1', '+'], ['LED1', 'A'])).toBe(true);
    expect(sameNet(['LED1', 'K'], ['R1', '1'])).toBe(true);
    expect(sameNet(['R1', '2'], ['BAT1', '-'])).toBe(true);
    expect(sameNet(['BAT1', '+'], ['BAT1', '-'])).toBe(false);
    expect(sameNet(['LED1', 'A'], ['LED1', 'K'])).toBe(false);
  });

  it('adds a bend for every click on the bench; Backspace takes the last one back', () => {
    place('breadboard-mini', { x: 0, y: 0 });

    click(pin('BB1', 'a1'));
    click({ x: -20.1, y: 0.2 });
    click({ x: -20, y: 20 });
    expect(editor().mode).toMatchObject({
      kind: 'wiring',
      // Bends sit on the grid.
      bends: [
        { x: -20.32, y: 0 },
        { x: -20.32, y: 20.32 },
      ],
    });

    editor().removeLastBend();
    click(pin('BB1', 'j1'));

    expect(project().wires[0]?.path).toEqual([{ x: -20.32, y: 0 }]);
    expect(scene().wirePoints.get('w1')).toEqual([
      pin('BB1', 'a1'),
      { x: -20.32, y: 0 },
      pin('BB1', 'j1'),
    ]);
  });

  it('Escape, or a second click on the same pin, drops the wire in hand', () => {
    place('breadboard-mini', { x: 0, y: 0 });

    click(pin('BB1', 'a1'));
    expect(editor().mode.kind).toBe('wiring');
    editor().cancel();
    expect(editor().mode.kind).toBe('idle');

    click(pin('BB1', 'a1'));
    click(pin('BB1', 'a1'));
    expect(editor().mode.kind).toBe('idle');
    expect(project().wires).toEqual([]);
  });

  it('refuses a second wire between the same two pins, and says so', () => {
    place('resistor', { x: 0, y: 0 });
    place('resistor', { x: 0, y: 10.16 });
    wire(pin('R1', '1'), pin('R2', '1'));
    click({ x: -30, y: -30 });

    wire(pin('R2', '1'), pin('R1', '1'));

    expect(project().wires).toHaveLength(1);
    expect(editor().notice).toBe('These two pins are already joined by a wire.');
    expect(editor().mode.kind).toBe('idle');

    editor().dismissNotice();
    expect(editor().notice).toBeNull();
  });

  it('a hole holds one wire: clicking the end of a wire selects the wire', () => {
    place('breadboard-mini', { x: 0, y: 0 });
    wire(pin('BB1', 'a1'), pin('BB1', 'f1'));
    click({ x: -30, y: -30 });

    click(pin('BB1', 'f1'), false, null);

    expect(editor().mode.kind).toBe('idle');
    expect(editor().selectedWires).toEqual(new Set(['w1']));
  });

  it('pulls a wire out of a hole by dragging, and plugs it in where it is let go', () => {
    place('breadboard-mini', { x: 0, y: 0 });

    drag(pin('BB1', 'a3'), offset(pin('BB1', 'h9'), 0.4, -0.3), false);
    expect(editor().mode).toMatchObject({
      kind: 'wiring',
      from: { instanceId: 'BB1', pinId: 'a3' },
      pulling: true,
    });
    expect(editor().hover).toMatchObject({ kind: 'pin', ref: { pinId: 'h9' } });
    editor().pointerUp(offset(pin('BB1', 'h9'), 0.4, -0.3));

    expect(project().wires.map((w) => [pinKey(w.from), pinKey(w.to)])).toEqual([
      ['BB1.a3', 'BB1.h9'],
    ]);
    expect(editor().mode.kind).toBe('idle');
  });

  it('keeps a pulled wire in hand when it is let go over nothing', () => {
    place('breadboard-mini', { x: 0, y: 0 });

    drag(pin('BB1', 'a3'), { x: -40, y: -40 });
    expect(editor().mode).toMatchObject({ kind: 'wiring', pulling: false });

    click(pin('BB1', 'j3'), false, null);
    expect(project().wires).toHaveLength(1);
  });

  it('drags a bend of a wire to re-route it', () => {
    place('breadboard-mini', { x: 0, y: 0 });
    wire(pin('BB1', 'a1'), pin('BB1', 'j1'), [{ x: -20.32, y: 0 }]);

    drag({ x: -20.32, y: 0 }, { x: -25.3, y: 5.2 });

    expect(project().wires[0]?.path).toEqual([{ x: -25.4, y: 5.08 }]);
    editor().undo();
    expect(project().wires[0]?.path).toEqual([{ x: -20.32, y: 0 }]);
  });

  it('recolours a wire', () => {
    place('breadboard-mini', { x: 0, y: 0 });
    wire(pin('BB1', 'a1'), pin('BB1', 'f1'));

    editor().setWireColor('w1', '#6a1b9a');

    expect(project().wires[0]?.color).toBe('#6a1b9a');
  });
});

describe('what is under the pointer', () => {
  const at = (point: Point, over?: string | null) =>
    hitTest(scene(), point, {
      pinRadius: 1.1,
      wireTolerance: 0.8,
      ...(over === undefined ? {} : { over }),
    });

  it('finds, from the top down: a pin, a wire, the body of a part, a hole, the breadboard', () => {
    buildLedCircuit();

    expect(at(pin('LED1', 'A'))).toMatchObject({
      kind: 'pin',
      ref: { instanceId: 'LED1', pinId: 'A' },
    });
    expect(at(part('LED1').position)).toEqual({ kind: 'part', instanceId: 'LED1' });
    expect(at(pin('BB1', 'h20'))).toMatchObject({
      kind: 'pin',
      ref: { instanceId: 'BB1', pinId: 'h20' },
    });
    // Between two holes there is only board.
    expect(at(offset(pin('BB1', 'h20'), 1.27, 1.27))).toEqual({ kind: 'part', instanceId: 'BB1' });
    expect(at({ x: 500, y: 500 })).toEqual({ kind: 'none' });

    const along = scene().wirePoints.get('w3') ?? [];
    const middle = {
      x: ((along[0]?.x ?? 0) + (along[1]?.x ?? 0)) / 2,
      y: ((along[0]?.y ?? 0) + (along[1]?.y ?? 0)) / 2,
    };
    expect(at(offset(middle, 0.3))).toEqual({ kind: 'wire', wireId: 'w3' });
    expect(at({ x: -10.16, y: -7.62 })).toEqual({ kind: 'bend', wireId: 'w4', index: 0 });
  });

  it('lets the view say whose body is really under the pointer', () => {
    buildLedCircuit();
    // Hole a11 lies inside the square around the round LED, but not under the LED itself.
    const hole = pin('BB1', 'a11');

    expect(at(hole)).toEqual({ kind: 'part', instanceId: 'LED1' });
    expect(at(hole, null)).toMatchObject({
      kind: 'pin',
      ref: { instanceId: 'BB1', pinId: 'a11' },
    });
    expect(at(hole, 'LED1')).toEqual({ kind: 'part', instanceId: 'LED1' });
    // A view that reports the breadboard has found no part lying on it.
    expect(at(hole, 'BB1')).toMatchObject({ kind: 'pin' });
    // A hole under the middle of the resistor is hidden: the resistor is what is there.
    expect(at(pin('BB1', 'd13'), 'R1')).toEqual({ kind: 'part', instanceId: 'R1' });
  });

  it('reports what the pointer rests on as hover, and forgets it when the pointer leaves', () => {
    buildLedCircuit();
    click({ x: 500, y: 500 });

    editor().pointerMove(pin('BB1', 'c20'));
    expect(editor().hover).toMatchObject({
      kind: 'pin',
      ref: { instanceId: 'BB1', pinId: 'c20' },
    });
    // The whole strip is one net: that is what the view highlights.
    expect(scene().nets.pinsOnNetOf({ instanceId: 'BB1', pinId: 'c20' })).toEqual(
      ['a20', 'b20', 'c20', 'd20', 'e20'].map((id) => `BB1.${id}`),
    );

    editor().pointerLeave();
    expect(editor().hover).toEqual({ kind: 'none' });
  });
});

describe('selecting', () => {
  it('selects what is clicked, adds with Shift, and clears on the empty bench', () => {
    buildLedCircuit();

    click(part('LED1').position);
    expect(editor().selectedParts).toEqual(new Set(['LED1']));
    expect(editor().selectedWires.size).toBe(0);

    click(part('R1').position, true);
    expect(editor().selectedParts).toEqual(new Set(['LED1', 'R1']));

    click(part('LED1').position, true);
    expect(editor().selectedParts).toEqual(new Set(['R1']));

    click({ x: 500, y: 500 });
    expect(editor().selectedParts.size).toBe(0);
  });

  it('selects with a box: every part it touches, a breadboard only when it is inside whole', () => {
    buildLedCircuit();
    const led = part('LED1').position;

    drag(offset(led, -4, -4), offset(part('R1').position, 8, 3));
    expect(editor().selectedParts).toEqual(new Set(['LED1', 'R1']));

    drag({ x: -60, y: -40 }, { x: 120, y: 90 });
    expect(editor().selectedParts).toEqual(new Set(['BB1', 'LED1', 'R1', 'BAT1']));
  });

  it('selects everything with select-all', () => {
    buildLedCircuit();
    editor().selectAll();

    expect(editor().selectedParts.size).toBe(4);
    expect(editor().selectedWires.size).toBe(4);
  });
});

describe('moving and turning', () => {
  it('drags a part to other holes; it lets go of the old ones and takes the new', () => {
    buildLedCircuit();
    const before = part('LED1').position;

    // Two columns to the right and across the channel, dropped a little off the holes.
    drag(before, offset(before, 2 * 2.54 + 0.5, 6 * 2.54 - 0.4));

    expectSamePlace(pin('LED1', 'A'), pin('BB1', 'f12'));
    expect(sameNet(['LED1', 'A'], ['BAT1', '+'])).toBe(false);
    expect(editor().selectedParts).toEqual(new Set(['LED1']));
  });

  it('shows the part moving during the drag and puts everything back on Escape', () => {
    buildLedCircuit();
    const original = project();
    const before = part('LED1').position;

    drag(before, offset(before, 10.16), false);
    expect(editor().mode.kind).toBe('dragging');
    expectSamePlace(part('LED1').position, offset(before, 10.16));

    editor().cancel();
    expect(project()).toBe(original);
    expect(editor().mode.kind).toBe('idle');
  });

  it('does not record a press that never became a drag', () => {
    buildLedCircuit();
    const history = editor().past.length;

    click(part('R1').position);

    expect(editor().past).toHaveLength(history);
  });

  it('carries everything plugged into a breadboard along with it, bends included', () => {
    buildLedCircuit();
    wire(pin('BB1', 'f3'), pin('BB1', 'j8'), [{ x: 200, y: 100 }]);
    const bend = project().wires.find((w) => w.id === 'w5')?.path[0];
    const led = part('LED1').position;
    const battery = part('BAT1').position;

    // A breadboard moves once it is selected, and then from anywhere on it, holes included.
    click(offset(pin('BB1', 'i28'), 1.27, 1.27), false, null);
    expect(editor().selectedParts).toEqual(new Set(['BB1']));
    drag(pin('BB1', 'i28'), offset(pin('BB1', 'i28'), 25.4, 12.7));

    expect(part('LED1').position.x).toBeCloseTo(led.x + 25.4, 9);
    expect(part('LED1').position.y).toBeCloseTo(led.y + 12.7, 9);
    expect(sameNet(['LED1', 'A'], ['BB1', 'e10'])).toBe(true);
    expect(part('BAT1').position).toEqual(battery);
    const moved = project().wires.find((w) => w.id === 'w5')?.path[0];
    expect(moved?.x).toBeCloseTo((bend?.x ?? 0) + 25.4, 9);
    expect(moved?.y).toBeCloseTo((bend?.y ?? 0) + 12.7, 9);
  });

  it('leaves a breadboard where it is until it has been selected', () => {
    buildLedCircuit();
    click({ x: 500, y: 500 });
    const board = part('BB1').position;
    const surface = offset(pin('BB1', 'i28'), 1.27, 1.27);

    // From its surface: a selection box.
    drag(surface, offset(surface, 12, 6), false);
    expect(editor().mode.kind).toBe('marquee');
    editor().pointerUp(offset(surface, 12, 6));
    // From a hole: a wire.
    drag(pin('BB1', 'i28'), offset(surface, 12, 6), false);
    expect(editor().mode.kind).toBe('wiring');
    editor().cancel();

    expect(part('BB1').position).toEqual(board);
    expect(editor().pressActionAt(surface, null)).toBe('marquee');
    expect(editor().pressActionAt(pin('BB1', 'i28'), null)).toBe('wire');
    expect(editor().pressActionAt(pin('LED1', 'A'))).toBe('drag');
    expect(editor().pressActionAt({ x: 500, y: 500 })).toBe('marquee');
  });

  it('turns a selected part a quarter turn about its centre', () => {
    place('resistor', { x: 0, y: 0 });

    editor().rotateSelection();
    expect(part('R1').rotation).toBe(90);
    // Lead 1 was to the left of the centre; a quarter turn clockwise puts it above.
    expect(pin('R1', '1').x).toBeCloseTo(part('R1').position.x, 9);
    expect(pin('R1', '1').y).toBeLessThan(part('R1').position.y);

    for (let i = 0; i < 3; i++) editor().rotateSelection();
    expect(part('R1').rotation).toBe(0);
  });

  it('turns a breadboard with everything on it, and every connection survives', () => {
    buildLedCircuit();
    click(offset(pin('BB1', 'h20'), 1.27, 1.27), false, null);
    expect(editor().selectedParts).toEqual(new Set(['BB1']));

    editor().rotateSelection();

    expect(part('BB1').rotation).toBe(90);
    expect(part('LED1').rotation).toBe(90);
    expect(pin('LED1', 'A').x).toBeCloseTo(pin('BB1', 'b10').x, 9);
    expect(pin('LED1', 'A').y).toBeCloseTo(pin('BB1', 'b10').y, 9);
    expect(sameNet(['BAT1', '+'], ['LED1', 'A'])).toBe(true);
    expect(sameNet(['LED1', 'K'], ['R1', '1'])).toBe(true);
    expect(part('BAT1').rotation).toBe(0);
  });
});

describe('copying and deleting', () => {
  it('duplicates the selection, a step away, with the wires between the copies', () => {
    place('resistor', { x: 0, y: 0 });
    place('resistor', { x: 0, y: 10.16 });
    wire(pin('R1', '2'), pin('R2', '2'));
    editor().selectAll();

    editor().duplicateSelection();

    expect(project().parts.map((p) => p.instanceId)).toEqual(['R1', 'R2', 'R3', 'R4']);
    expectSamePlace(part('R3').position, offset(part('R1').position, 5.08, 5.08));
    expect(project().wires.map((w) => [pinKey(w.from), pinKey(w.to)])).toEqual([
      ['R1.2', 'R2.2'],
      ['R3.2', 'R4.2'],
    ]);
    expect(editor().selectedParts).toEqual(new Set(['R3', 'R4']));
  });

  it('copies and pastes, each paste a step further on', () => {
    place('resistor', { x: 0, y: 0 });
    editor().setProperty('R1', 'resistance', 330);
    editor().copySelection();

    editor().paste();
    editor().paste();

    expect(project().parts.map((p) => p.instanceId)).toEqual(['R1', 'R2', 'R3']);
    expect(part('R3').position.x - part('R2').position.x).toBeCloseTo(5.08, 9);
    expect(part('R3').props).toEqual({ resistance: 330 });
  });

  it('deletes the selection together with the wires that ended on it', () => {
    buildLedCircuit();
    click(part('BAT1').position);

    editor().deleteSelection();

    expect(project().parts.map((p) => p.instanceId)).toEqual(['BB1', 'LED1', 'R1']);
    expect(project().wires.map((w) => w.id)).toEqual(['w2', 'w3']);
    expect(editor().selectedParts.size).toBe(0);
  });
});

describe('undo and redo', () => {
  it('walks back through every edit to the empty bench and forward again', () => {
    buildLedCircuit();
    const finished = project();
    const steps = editor().past.length;
    expect(steps).toBe(8);

    for (let i = 0; i < steps; i++) editor().undo();
    expect(project().parts).toEqual([]);
    expect(project().wires).toEqual([]);
    editor().undo();
    expect(project().parts).toEqual([]);

    for (let i = 0; i < steps; i++) editor().redo();
    expect(project()).toBe(finished);
    editor().redo();
    expect(project()).toBe(finished);
  });

  it('counts a whole drag as one step, and a new edit after an undo drops the redo', () => {
    buildLedCircuit();
    const before = project();
    const led = part('LED1').position;

    drag(led, offset(led, 5.08));
    editor().undo();
    expect(project()).toBe(before);

    editor().rename('Blink');
    expect(editor().future).toEqual([]);
    expect(project().name).toBe('Blink');
  });

  it('changes a property through the inspector and undoes it', () => {
    place('resistor', { x: 0, y: 0 });

    editor().setProperty('R1', 'resistance', 330);
    expect(part('R1').props).toEqual({ resistance: 330 });

    editor().setProperty('R1', 'colour', 1);
    expect(editor().notice).toBe('R1 has no property "colour".');

    editor().undo();
    expect(part('R1').props).toEqual({});
  });
});

describe('save and load (SPEC 18, M3)', () => {
  it('writes the circuit to a project file and reads the same project back', () => {
    buildLedCircuit();
    editor().rename('LED and resistor');
    const saved = project();

    const text = projectFileText(saved);
    const parsed = parseProject(text);
    if (!parsed.ok) throw new Error(parsed.errors.join('\n'));
    editor().loadProject(parsed.project);

    expect(project()).toEqual(saved);
    expect(project().embeddedPartDefs).toEqual([]);
    expect(editor().past).toEqual([]);
    expect(sameNet(['BAT1', '+'], ['LED1', 'A'])).toBe(true);
    expect(sameNet(['R1', '2'], ['BAT1', '-'])).toBe(true);
  });
});
