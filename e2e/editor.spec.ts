import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import {
  drawWire,
  editorOf,
  fitView,
  partOnScreen,
  pinOnScreen,
  pixelsPerMillimetre,
  placePart,
  projectOf,
  waitUntilSaved,
  watchForErrors,
} from './support/bench.ts';

/** The LED's anode is 1.27 mm left of its centre, the resistor's first lead 5.08 mm. */
const LED_ANCHOR_MM = 1.27;
const RESISTOR_ANCHOR_MM = 5.08;

/**
 * SPEC 18, milestone M3: "Build LED + resistor + battery on a breadboard", with the
 * mouse, the way a user does it.
 */
async function buildLedCircuit(page: Page): Promise<void> {
  const canvas = await page.getByRole('main', { name: 'Canvas' }).boundingBox();
  if (canvas === null) throw new Error('the canvas is not on screen');
  const middle = canvas.y + canvas.height / 2;

  await placePart(page, 'Breadboard, half size', { x: canvas.x + canvas.width - 230, y: middle });
  await placePart(page, 'Battery 9 V', { x: canvas.x + 80, y: middle });

  const scale = await pixelsPerMillimetre(page);
  const b10 = await pinOnScreen(page, 'BB1', 'b10');
  await placePart(page, 'LED 5 mm Red', { x: b10.x + LED_ANCHOR_MM * scale, y: b10.y });
  const d11 = await pinOnScreen(page, 'BB1', 'd11');
  await placePart(page, 'Resistor', { x: d11.x + RESISTOR_ANCHOR_MM * scale, y: d11.y });

  await drawWire(page, ['BAT1', '+'], ['BB1', 'tp1']);
  await drawWire(page, ['BB1', 'tp8'], ['BB1', 'a10']);
  await drawWire(page, ['BB1', 'e15'], ['BB1', 'tn12']);
  const corner = await pinOnScreen(page, 'BB1', 'tn1');
  await drawWire(page, ['BB1', 'tn1'], ['BAT1', '-'], [{ x: corner.x - 40, y: corner.y - 70 }]);
}

/** Two pins are in the same place on screen: one is plugged into the other. */
async function expectSameSpot(
  page: Page,
  pin: [string, string],
  hole: [string, string],
): Promise<void> {
  const a = await pinOnScreen(page, ...pin);
  const b = await pinOnScreen(page, ...hole);
  expect(a.x).toBeCloseTo(b.x, 4);
  expect(a.y).toBeCloseTo(b.y, 4);
}

const LED_CIRCUIT_WIRES = [
  ['BAT1.+', 'BB1.tp1', '#d32f2f'],
  ['BB1.tp8', 'BB1.a10', '#d32f2f'],
  ['BB1.e15', 'BB1.tn12', '#1565c0'],
  ['BB1.tn1', 'BAT1.-', '#212121'],
];

async function wiresOf(page: Page): Promise<string[][]> {
  const project = await projectOf(page);
  return (project?.wires ?? []).map((wire) => [
    `${wire.from.instanceId}.${wire.from.pinId}`,
    `${wire.to.instanceId}.${wire.to.pinId}`,
    wire.color,
  ]);
}

test.describe('editor, 2D view', () => {
  test('builds an LED circuit on a breadboard, saves it and gets it back', async ({ page }) => {
    const errors = watchForErrors(page);
    await page.goto('./');
    await expect(page.getByText('The bench is empty')).toBeVisible();

    await buildLedCircuit(page);

    // What was built.
    const built = await projectOf(page);
    expect(built?.parts.map((part) => part.instanceId)).toEqual(['BB1', 'BAT1', 'LED1', 'R1']);
    expect(await wiresOf(page)).toEqual(LED_CIRCUIT_WIRES);
    expect(built?.wires[3]?.path).toHaveLength(1);
    await expect(page.getByRole('contentinfo')).toContainText('4 parts, 4 wires');
    await expect(page.locator('[data-part]')).toHaveCount(4);
    await expect(page.locator('[data-wire]')).toHaveCount(4);

    // The LED really sits in the holes: its pins are where the holes are.
    await expectSameSpot(page, ['LED1', 'A'], ['BB1', 'b10']);
    await expectSameSpot(page, ['R1', '1'], ['BB1', 'd11']);

    // The inspector shows what a pin is connected to through the breadboard.
    const led = await partOnScreen(page, 'LED1');
    await page.mouse.click(led.x, led.y);
    const inspector = page.getByRole('complementary', { name: 'Inspector' });
    await expect(inspector).toContainText('LED1');
    await expect(inspector.getByRole('row', { name: /Anode/ })).toContainText('BAT1.+');
    await expect(inspector.getByRole('row', { name: /Cathode/ })).toContainText('R1.1');

    // A reload brings the project back from the browser's storage.
    await page.getByRole('textbox', { name: 'Project name' }).fill('LED and resistor');
    await page.getByRole('textbox', { name: 'Project name' }).press('Enter');
    await waitUntilSaved(page);
    await page.reload();
    await expect(page.locator('[data-part]')).toHaveCount(4);
    await expect(page.getByRole('textbox', { name: 'Project name' })).toHaveValue(
      'LED and resistor',
    );
    expect(await wiresOf(page)).toEqual(LED_CIRCUIT_WIRES);

    // Save as file...
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save as file' }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe('led-and-resistor.circuit.json');
    const file = await download.path();
    const saved = JSON.parse(await readFile(file, 'utf8')) as {
      schemaVersion: number;
      parts: unknown[];
      wires: unknown[];
      embeddedPartDefs: unknown[];
    };
    expect(saved.schemaVersion).toBe(2);
    expect(saved.parts).toHaveLength(4);
    expect(saved.wires).toHaveLength(4);
    expect(saved.embeddedPartDefs).toEqual([]);

    // ...start afresh...
    await page.getByRole('button', { name: 'New project' }).click();
    await page
      .getByRole('alertdialog', { name: 'Start a new project?' })
      .getByRole('button', { name: 'Start new project' })
      .click();
    await expect(page.getByText('The bench is empty')).toBeVisible();
    await expect(page.locator('[data-part]')).toHaveCount(0);

    // ...and open the file again.
    await page.locator('#open-project-file').setInputFiles(file);
    await expect(page.locator('[data-part]')).toHaveCount(4);
    expect(await wiresOf(page)).toEqual(LED_CIRCUIT_WIRES);
    await expect(page.getByRole('textbox', { name: 'Project name' })).toHaveValue(
      'LED and resistor',
    );

    expect(errors).toEqual([]);
  });

  test('moves, turns, copies and deletes parts, and undoes all of it', async ({ page }) => {
    const errors = watchForErrors(page);
    await page.goto('./');
    await buildLedCircuit(page);
    const scale = await pixelsPerMillimetre(page);
    const positionOf = async (instanceId: string) =>
      (await projectOf(page))?.parts.find((part) => part.instanceId === instanceId)?.position;

    // Drag the LED four columns to the right: it lets go of its holes and takes new ones.
    const led = await partOnScreen(page, 'LED1');
    const before = await positionOf('LED1');
    await page.mouse.move(led.x, led.y);
    await page.mouse.down();
    await page.mouse.move(led.x + 2 * 2.54 * scale, led.y, { steps: 4 });
    await page.mouse.move(led.x + 4 * 2.54 * scale + 3, led.y - 2, { steps: 4 });
    await page.mouse.up();
    expect((await positionOf('LED1'))?.x).toBeCloseTo((before?.x ?? 0) + 4 * 2.54, 6);
    await expectSameSpot(page, ['LED1', 'A'], ['BB1', 'b14']);

    // Escape in the middle of a drag puts the part back.
    const moved = await partOnScreen(page, 'LED1');
    await page.mouse.move(moved.x, moved.y);
    await page.mouse.down();
    await page.mouse.move(moved.x + 60, moved.y + 40, { steps: 4 });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expectSameSpot(page, ['LED1', 'A'], ['BB1', 'b14']);

    // R turns the selected part; the battery stands free, so it just turns.
    const battery = await partOnScreen(page, 'BAT1');
    await page.mouse.click(battery.x, battery.y);
    await page.keyboard.press('r');
    expect(
      (await projectOf(page))?.parts.find((part) => part.instanceId === 'BAT1')?.rotation,
    ).toBe(90);

    // Ctrl+D duplicates, Delete removes the copy.
    await page.keyboard.press('Control+d');
    expect((await projectOf(page))?.parts.map((part) => part.instanceId)).toContain('BAT2');
    expect((await editorOf(page))?.selectedParts).toEqual(['BAT2']);
    await page.keyboard.press('Delete');
    expect((await projectOf(page))?.parts.map((part) => part.instanceId)).not.toContain('BAT2');

    // A box drawn over the breadboard selects the parts on it, not the board.
    const corner = await pinOnScreen(page, 'BB1', 'a8');
    const far = await pinOnScreen(page, 'BB1', 'e17');
    await page.mouse.move(corner.x - 6, corner.y - 6);
    await page.mouse.down();
    await page.mouse.move(far.x, far.y, { steps: 5 });
    await page.mouse.up();
    expect((await editorOf(page))?.selectedParts.sort()).toEqual(['LED1', 'R1']);
    await page.keyboard.press('Escape');

    // Undo walks all the way back to the circuit as it was built, redo forward again.
    for (let i = 0; i < 4; i++) await page.keyboard.press('Control+z');
    await expectSameSpot(page, ['LED1', 'A'], ['BB1', 'b10']);
    expect(
      (await projectOf(page))?.parts.find((part) => part.instanceId === 'BAT1')?.rotation,
    ).toBe(0);
    await expect(page.getByRole('button', { name: 'Redo' })).toBeEnabled();
    await page.keyboard.press('Control+y');
    await expectSameSpot(page, ['LED1', 'A'], ['BB1', 'b14']);

    expect(errors).toEqual([]);
  });

  test('pans with the right button and zooms about the pointer with the wheel', async ({
    page,
  }) => {
    await page.goto('./');
    const canvas = await page.getByRole('main', { name: 'Canvas' }).boundingBox();
    if (canvas === null) throw new Error('the canvas is not on screen');
    const centre = { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height / 2 };
    await placePart(page, 'Breadboard, mini', centre);
    const hole = await pinOnScreen(page, 'BB1', 'a1');

    // Zoom in with the pointer on a hole: the hole stays under the pointer.
    await page.mouse.move(hole.x, hole.y);
    const before = await pixelsPerMillimetre(page);
    await page.mouse.wheel(0, -400);
    await expect.poll(() => pixelsPerMillimetre(page)).toBeGreaterThan(before * 1.5);
    const zoomed = await pinOnScreen(page, 'BB1', 'a1');
    expect(zoomed.x).toBeCloseTo(hole.x, 0);
    expect(zoomed.y).toBeCloseTo(hole.y, 0);

    // Drag with the right button: the bench slides along, nothing is edited.
    await page.mouse.move(centre.x + 150, centre.y + 120);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(centre.x + 110, centre.y + 150, { steps: 3 });
    await page.mouse.up({ button: 'right' });
    await expect
      .poll(async () => (await pinOnScreen(page, 'BB1', 'a1')).x)
      .toBeCloseTo(zoomed.x - 40, 0);
    await expect
      .poll(async () => (await pinOnScreen(page, 'BB1', 'a1')).y)
      .toBeCloseTo(zoomed.y + 30, 0);

    // Fit brings everything back into view.
    await fitView(page);
    const fitted = await pinOnScreen(page, 'BB1', 'a1');
    expect(fitted.x).toBeGreaterThan(canvas.x);
    expect(fitted.x).toBeLessThan(canvas.x + canvas.width);
  });
});

test.describe('editor, 3D view', () => {
  test('shows the same circuit in 3D and edits it with the same gestures', async ({ page }) => {
    const errors = watchForErrors(page);
    await page.goto('./');
    await buildLedCircuit(page);

    await page
      .getByRole('group', { name: 'Bench view' })
      .getByRole('button', { name: '3D' })
      .click();
    const surface = page.locator('canvas.canvas__gl');
    await expect(surface).toBeVisible();
    await expect(page.getByText('The 3D view is not available')).toHaveCount(0);

    // Something is really drawn: the picture is not one flat colour.
    const colours = await page.evaluate(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const source = document.querySelector<HTMLCanvasElement>('canvas.canvas__gl');
      if (source === null) return 0;
      const copy = document.createElement('canvas');
      copy.width = 64;
      copy.height = 64;
      const context = copy.getContext('2d');
      if (context === null) return 0;
      // Drawn in the same task as a frame would be: read it right after the next frame.
      context.drawImage(source, 0, 0, 64, 64);
      const pixels = context.getImageData(0, 0, 64, 64).data;
      const seen = new Set<number>();
      for (let i = 0; i < pixels.length; i += 4) {
        seen.add(((pixels[i] ?? 0) << 16) | ((pixels[i + 1] ?? 0) << 8) | (pixels[i + 2] ?? 0));
      }
      return seen.size;
    });
    // A canvas that cannot be read back gives one colour; a drawn scene gives hundreds.
    expect(colours === 1 || colours > 50).toBe(true);

    // Resting the pointer on a hole names it.
    const hole = await pinOnScreen(page, 'BB1', 'h22');
    await page.mouse.move(hole.x, hole.y);
    await expect(page.getByRole('tooltip')).toContainText('BB1 Row 22, column h');

    // A wire is drawn by clicking two holes, exactly as in 2D.
    await drawWire(page, ['BB1', 'h22'], ['BB1', 'j28']);
    expect((await wiresOf(page))[4]).toEqual(['BB1.h22', 'BB1.j28', '#2e7d32']);

    // A part is put down on the breadboard and lands in its holes.
    const target = await pinOnScreen(page, 'BB1', 'g5');
    await placePart(page, 'LED 5 mm Green', { x: target.x + 3, y: target.y });
    const placed = (await projectOf(page))?.parts.find((part) => part.instanceId === 'LED2');
    expect(placed?.partId).toBe('led-5mm-green');
    await expectSameSpot(page, ['LED2', 'A'], ['BB1', 'g5']);

    // The look changes while working, and everything on the bench can still be pointed at.
    const look = page.getByRole('group', { name: '3D look' });
    for (const name of ['Realistic', 'Fast']) {
      await look.getByRole('button', { name }).click();
      await expect(look.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
      await expect(surface).toBeVisible();
      const again = await pinOnScreen(page, 'BB1', 'h24');
      await page.mouse.move(again.x, again.y);
      await expect(page.getByRole('tooltip')).toContainText('BB1 Row 24, column h');
    }

    // Clicking a part selects it; dragging the empty bench turns the camera, not the parts.
    const battery = await partOnScreen(page, 'BAT1');
    await page.mouse.click(battery.x, battery.y);
    await expect(page.getByRole('complementary', { name: 'Inspector' })).toContainText('BAT1');
    const canvas = await page.getByRole('main', { name: 'Canvas' }).boundingBox();
    if (canvas === null) throw new Error('the canvas is not on screen');
    const partsBefore = (await projectOf(page))?.parts;
    await page.mouse.move(canvas.x + 40, canvas.y + canvas.height - 30);
    await page.mouse.down();
    await page.mouse.move(canvas.x + 140, canvas.y + canvas.height - 50, { steps: 5 });
    await page.mouse.up();
    expect((await projectOf(page))?.parts).toEqual(partsBefore);
    await expect.poll(async () => (await partOnScreen(page, 'BAT1')).x).not.toBe(battery.x);

    // Back in 2D everything made in 3D is there.
    await page
      .getByRole('group', { name: 'Bench view' })
      .getByRole('button', { name: '2D' })
      .click();
    await expect(page.locator('[data-part]')).toHaveCount(5);
    await expect(page.locator('[data-wire]')).toHaveCount(5);

    expect(errors).toEqual([]);
  });
});
