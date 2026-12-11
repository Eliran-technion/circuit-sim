import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import {
  currentAt,
  editorOf,
  handleOnScreen,
  openProjectFile,
  partOnScreen,
  pinOnScreen,
  projectOf,
  runCircuit,
  simulationOf,
  voltageAt,
  watchForErrors,
} from './support/bench.ts';

/**
 * SPEC 18, milestone M4: "LED brightness follows a pot in real time; button toggles a
 * transistor-driven motor." The circuit is opened from a project file; everything after
 * that is done with the mouse on the running circuit.
 */
const CIRCUIT = fileURLToPath(
  new URL('./fixtures/m4-dimmer-and-motor.circuit.json', import.meta.url),
);

async function open(page: Page): Promise<string[]> {
  const errors = watchForErrors(page);
  await page.goto('./');
  await openProjectFile(page, CIRCUIT, 10);
  return errors;
}

const attribute = (page: Page, id: string, name: string) =>
  page.locator(`[id="${id}"]`).getAttribute(name);

const controlOf = async (page: Page, instanceId: string, controlId: string) =>
  (
    (await projectOf(page))?.parts.find((part) => part.instanceId === instanceId) as
      { controlValues?: Record<string, unknown> } | undefined
  )?.controlValues?.[controlId];

test.describe('running circuit, 2D view', () => {
  test('LED brightness follows the potentiometer in real time', async ({ page }) => {
    const errors = await open(page);
    expect(await attribute(page, 'LED1-glow', 'opacity')).toBe('0');

    await runCircuit(page);

    // Mid travel: 5 kΩ of track in series, a dim LED.
    await expect.poll(() => currentAt(page, 'LED1', 'A')).toBeGreaterThan(0.0012);
    expect(await currentAt(page, 'LED1', 'A')).toBeLessThan(0.0016);
    const dim = Number(await attribute(page, 'LED1-glow', 'opacity'));
    expect(dim).toBeGreaterThan(0.04);
    expect(dim).toBeLessThan(0.08);

    // Turn the knob up by dragging it; the LED follows while the button is still down.
    const knob = await handleOnScreen(page, 'RV1', 'knob');
    await page.mouse.move(knob.x, knob.y);
    await page.mouse.down();
    await page.mouse.move(knob.x + 56, knob.y, { steps: 4 });
    await expect.poll(() => controlOf(page, 'RV1', 'position')).toBe(0.85);
    // 1.5 kΩ of track left: about 3.9 mA, three times what it was.
    await expect.poll(() => currentAt(page, 'LED1', 'A')).toBeGreaterThan(0.0035);
    await page.mouse.move(knob.x + 120, knob.y, { steps: 4 });
    await page.mouse.up();

    await expect.poll(() => controlOf(page, 'RV1', 'position')).toBe(1);
    await expect.poll(() => currentAt(page, 'LED1', 'A')).toBeGreaterThan(0.02);
    await expect
      .poll(async () => Number(await attribute(page, 'LED1-glow', 'opacity')))
      .toBeCloseTo(0.85, 6);
    expect(await attribute(page, 'RV1-knob', 'transform')).toBe('rotate(135 49.5 42)');
    // The part was operated, not moved or selected for dragging.
    expect((await editorOf(page))?.mode.kind).toBe('idle');

    // And all the way down again, from the inspector this time.
    await page
      .getByRole('complementary', { name: 'Inspector' })
      .getByRole('slider', { name: 'Position' })
      .fill('0');
    await expect.poll(() => currentAt(page, 'LED1', 'A')).toBeLessThan(0.001);
    expect(await attribute(page, 'RV1-knob', 'transform')).toBe('rotate(-135 49.5 42)');

    expect((await simulationOf(page)).issues).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('the button switches the motor through the transistor', async ({ page }) => {
    const errors = await open(page);
    await runCircuit(page);
    expect(Math.abs(await currentAt(page, 'MOT1', 'A'))).toBeLessThan(1e-6);

    // Hold the button down: the motor starts and gathers speed.
    const cap = await handleOnScreen(page, 'SW1', 'cap');
    await page.mouse.move(cap.x, cap.y);
    await page.mouse.down();
    await expect.poll(() => controlOf(page, 'SW1', 'pressed')).toBe(true);
    await expect.poll(() => currentAt(page, 'MOT1', 'A')).toBeGreaterThan(0.04);
    // Saturated: the collector is near 0 V and almost the whole battery is across the motor.
    await expect.poll(() => voltageAt(page, 'Q1', 'C')).toBeLessThan(0.3);
    await expect
      .poll(async () => Number(await attribute(page, 'MOT1-blur', 'opacity')))
      .toBeGreaterThan(0.3);
    const turned = await attribute(page, 'MOT1-rotor', 'transform');
    await expect.poll(() => attribute(page, 'MOT1-rotor', 'transform')).not.toBe(turned);
    // Running free, the back-EMF has cut the current well below the stall current.
    await expect.poll(() => currentAt(page, 'MOT1', 'A'), { timeout: 10_000 }).toBeLessThan(0.07);

    // Let go: the current stops, and the motor coasts to a halt.
    await page.mouse.up();
    await expect.poll(() => controlOf(page, 'SW1', 'pressed')).toBeUndefined();
    await expect.poll(async () => Math.abs(await currentAt(page, 'MOT1', 'A'))).toBeLessThan(1e-4);
    await expect
      .poll(async () => Number(await attribute(page, 'MOT1-blur', 'opacity')), { timeout: 15_000 })
      .toBeLessThan(0.05);

    expect((await simulationOf(page)).issues).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('pause holds every reading, step advances a millisecond, reset switches off', async ({
    page,
  }) => {
    await open(page);
    await runCircuit(page);
    const simulation = page.getByRole('group', { name: 'Simulation' });
    await expect.poll(async () => (await simulationOf(page)).speed).toBeGreaterThan(0.5);

    await simulation.getByRole('button', { name: 'Pause' }).click();
    await expect.poll(async () => (await simulationOf(page)).status).toBe('paused');
    const frozen = (await simulationOf(page)).time ?? 0;
    const reading = await currentAt(page, 'LED1', 'A');
    await page.waitForTimeout(300);
    expect((await simulationOf(page)).time).toBe(frozen);
    expect(await currentAt(page, 'LED1', 'A')).toBe(reading);
    await expect(page.getByRole('contentinfo')).toContainText(/Paused\. t = \d+\.\d{3} s\./);

    await simulation.getByRole('button', { name: 'Step' }).click();
    await expect
      .poll(async () => (await simulationOf(page)).time ?? 0)
      .toBeCloseTo(frozen + 0.001, 9);

    await simulation.getByRole('button', { name: 'Resume' }).click();
    await expect
      .poll(async () => (await simulationOf(page)).time ?? 0)
      .toBeGreaterThan(frozen + 0.1);

    await simulation.getByRole('button', { name: 'Reset' }).click();
    await expect.poll(async () => (await simulationOf(page)).status).toBe('stopped');
    expect(await attribute(page, 'LED1-glow', 'opacity')).toBe('0');
    expect(await currentAt(page, 'LED1', 'A')).toBeNaN();
    await expect(page.getByRole('contentinfo')).toContainText('Stopped.');
  });

  test('overlays colour the wires by voltage and move marks with the current; probes read live', async ({
    page,
  }) => {
    const errors = await open(page);
    await runCircuit(page);
    const overlays = page.getByRole('group', { name: 'Wire overlay' });
    const strokes = () =>
      page
        .locator('[data-wire] polyline.wire')
        .evaluateAll((wires) => wires.map((wire) => wire.getAttribute('stroke')));
    const own = await strokes();

    // Voltage: supply wires red, ground wires grey, on a 10 V scale.
    await overlays.getByRole('button', { name: 'Voltage' }).click();
    await expect.poll(strokes).not.toEqual(own);
    const coloured = await strokes();
    expect(coloured[0]).toBe('#ca3839'); // battery + to the rail, about 9 V
    expect(coloured[1]).toBe('#7d8790'); // rail to battery -, 0 V
    await expect(page.getByRole('img', { name: /^Voltage scale from minus 10/ })).toBeVisible();

    // Current: marks on every wire, moving only where current flows.
    await overlays.getByRole('button', { name: 'Current' }).click();
    await expect(page.locator('[data-flow]')).toHaveCount(11);
    const offsetOf = (wireId: string) =>
      page
        .locator(`[data-flow="${wireId}"]`)
        .evaluate((mark) => (mark as SVGElement).style.strokeDashoffset);
    // w3 feeds the dimmer: it carries the LED current. w8 leads to the transistor's base
    // through an open button: it carries none.
    const shown = (wireId: string) =>
      page
        .locator(`[data-flow="${wireId}"]`)
        .evaluate((mark) => (mark as SVGElement).style.visibility);
    await expect.poll(() => shown('w3')).toBe('visible');
    const before = await offsetOf('w3');
    await expect.poll(() => offsetOf('w3')).not.toBe(before);
    await expect.poll(() => shown('w8')).toBe('hidden');
    await overlays.getByRole('button', { name: 'Colours' }).click();
    expect(await strokes()).toEqual(own);

    // A probe on the battery's positive terminal reads its voltage, live.
    await page.getByRole('button', { name: /^Probe/ }).click();
    const plus = await pinOnScreen(page, 'BAT1', '+');
    await page.mouse.click(plus.x, plus.y);
    const probe = page.getByRole('status', { name: 'Probe on BAT1.+' });
    // 9 V less the drop in the battery: 9.00 V with only the dimmer drawing current.
    await expect(probe).toHaveText(/^(9|8\.9\d) V$/);
    expect((await projectOf(page))?.wires).toHaveLength(11);
    await page.keyboard.press('Escape');

    // The tooltip of a pin shows what it carries.
    const anode = await pinOnScreen(page, 'LED1', 'A');
    await page.mouse.move(anode.x, anode.y);
    await expect(page.getByRole('tooltip')).toContainText(/LED1 Anode.*\d V.*mA into the part/s);

    // Stopping empties the probe rather than leaving a stale number.
    await page
      .getByRole('group', { name: 'Simulation' })
      .getByRole('button', { name: 'Reset' })
      .click();
    await expect(probe).toHaveText('—');
    expect(errors).toEqual([]);
  });
});

test.describe('running circuit, 3D view', () => {
  test('runs the same circuit in 3D: the knob dims the LED and the button drives the motor', async ({
    page,
  }) => {
    const errors = await open(page);
    await page
      .getByRole('group', { name: 'Bench view' })
      .getByRole('button', { name: '3D' })
      .click();
    await expect(page.locator('canvas.canvas__gl')).toBeVisible();
    await runCircuit(page);
    await expect.poll(() => currentAt(page, 'LED1', 'A')).toBeGreaterThan(0.0012);

    // The knob of the potentiometer is its handle in 3D too.
    const pot = await partOnScreen(page, 'RV1');
    const knob = await handleOnScreen(page, 'RV1', 'knob');
    await page.mouse.move(knob.x, knob.y);
    await page.mouse.down();
    await page.mouse.move(knob.x + 120, knob.y, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => controlOf(page, 'RV1', 'position')).toBe(1);
    await expect.poll(() => currentAt(page, 'LED1', 'A')).toBeGreaterThan(0.02);
    // Turning the knob did not move the potentiometer or turn the camera.
    const after = await partOnScreen(page, 'RV1');
    expect(after.x).toBeCloseTo(pot.x, 3);
    expect(after.y).toBeCloseTo(pot.y, 3);

    // Hold the button's cap: the motor runs. Let go: it stops.
    const button = await handleOnScreen(page, 'SW1', 'cap');
    await page.mouse.move(button.x, button.y);
    await page.mouse.down();
    await expect.poll(() => controlOf(page, 'SW1', 'pressed')).toBe(true);
    await expect.poll(() => currentAt(page, 'MOT1', 'A')).toBeGreaterThan(0.04);
    await page.mouse.up();
    await expect.poll(async () => Math.abs(await currentAt(page, 'MOT1', 'A'))).toBeLessThan(1e-4);

    // Overlays and a probe work here as well.
    await page
      .getByRole('group', { name: 'Wire overlay' })
      .getByRole('button', { name: 'Current' })
      .click();
    await page
      .getByRole('group', { name: 'Wire overlay' })
      .getByRole('button', { name: 'Voltage' })
      .click();
    await expect(page.getByRole('img', { name: /^Voltage scale/ })).toBeVisible();
    await page.getByRole('button', { name: /^Probe/ }).click();
    const terminal = await pinOnScreen(page, 'MOT1', 'A');
    await page.mouse.click(terminal.x, terminal.y);
    await expect(page.getByRole('status', { name: 'Probe on MOT1.A' })).toHaveText(
      /^(9|8\.9\d) V$/,
    );
    await page.keyboard.press('Escape');

    expect((await simulationOf(page)).status).toBe('running');
    expect(errors).toEqual([]);
  });
});
