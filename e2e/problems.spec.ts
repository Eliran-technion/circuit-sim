import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import {
  conditionOf,
  currentAt,
  editorOf,
  openProjectFile,
  partOnScreen,
  simulationOf,
  watchForErrors,
} from './support/bench.ts';

/**
 * SPEC 18, milestone M5: "LED without resistor burns with a correct explanation." The
 * circuit is an LED put straight across a 9 V battery on a breadboard, opened from a
 * project file; the rest is what a user would do and see.
 */
const CIRCUIT = fileURLToPath(
  new URL('./fixtures/m5-led-no-resistor.circuit.json', import.meta.url),
);

async function open(page: Page): Promise<string[]> {
  const errors = watchForErrors(page);
  await page.goto('./');
  await openProjectFile(page, CIRCUIT, 3);
  return errors;
}

const transport = (page: Page) => page.getByRole('group', { name: 'Simulation' });
const problems = (page: Page) => page.getByRole('list', { name: 'Problems' });
const ledBody = (page: Page) => page.locator('[id="LED1-body"]');

test.describe('rule check and damage, 2D view', () => {
  test('warns about the LED before a run, asks before running, and burns it on "Run anyway"', async ({
    page,
  }) => {
    const errors = await open(page);

    // Found from the wiring alone: nothing has run.
    const wiring = problems(page).locator('[data-rule="LED-NO-SERIES-RESISTANCE"]');
    await expect(wiring).toContainText(
      'Error: Nothing limits the current through the diode (LED1)',
    );
    await expect(wiring).toContainText(
      'LED1 (LED 5 mm Red) sits across 9 V with only 1.7 Ω in series.',
    );
    await expect(wiring).toContainText(
      'Put a resistor in series with LED1. For an LED on 9 V, 470 Ω gives about 15 mA.',
    );
    await expect(page.getByRole('tab', { name: /^Problems/ })).toHaveText('Problems1');
    expect((await simulationOf(page)).status).toBe('stopped');

    // The mark sits on the LED.
    const mark = page.getByRole('button', { name: /^LED1: error\./ });
    const markBox = await mark.boundingBox();
    const led = await partOnScreen(page, 'LED1');
    expect(Math.abs((markBox?.x ?? 0) + (markBox?.width ?? 0) / 2 - led.x)).toBeLessThan(40);
    expect(Math.abs((markBox?.y ?? 0) + (markBox?.height ?? 0) / 2 - led.y)).toBeLessThan(40);
    await mark.hover();
    await expect(mark.getByRole('tooltip')).toBeVisible();

    // Run asks first. "Fix first" leads to the problem.
    await transport(page).getByRole('button', { name: 'Run' }).click();
    const dialog = page.getByRole('alertdialog', { name: 'The wiring has an error' });
    await expect(dialog).toContainText('Nothing limits the current through the diode.');
    await dialog.getByRole('button', { name: 'Fix first' }).click();
    await expect(dialog).toBeHidden();
    expect((await simulationOf(page)).status).toBe('stopped');
    expect((await editorOf(page))?.selectedParts).toEqual(['LED1']);

    // "Run anyway": the LED is overloaded, then gone.
    await transport(page).getByRole('button', { name: 'Run' }).click();
    await dialog.getByRole('button', { name: 'Run anyway' }).click();
    await expect.poll(() => conditionOf(page, 'LED1')).toBe('destroyed');
    await expect(ledBody(page)).toHaveClass(/burned/);
    expect(await currentAt(page, 'LED1', 'A')).toBe(0);
    expect((await simulationOf(page)).status).toBe('running');

    const destroyed = problems(page).locator('[data-rule="PART-DESTROYED"]');
    await expect(destroyed).toContainText('Error: LED1 destroyed (LED1)');
    await expect(destroyed).toContainText(
      /LED1 \(LED 5 mm Red\) was destroyed 50\d ms into the run\. Cause: LED current too high\. The LED is carrying 1\.0\d A \(limit 30 mA\)\. It will overheat and fail\. LED1 is now an open circuit: no current passes through it\./,
    );
    await expect(destroyed).toContainText('Measured 1.04 A; the limit is 30 mA.');
    await expect(destroyed).toContainText(
      'Add a series resistor, or increase the one that is there. Then press Reset: that gives you a whole LED 5 mm Red again.',
    );
    await expect(page.getByRole('complementary', { name: 'Inspector' })).toContainText(
      'Destroyed during this run.',
    );

    // Reset makes it whole again.
    await transport(page).getByRole('button', { name: 'Reset' }).click();
    await expect(ledBody(page)).not.toHaveClass(/burned/);
    await expect(destroyed).toHaveCount(0);
    await expect(wiring).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('with realistic damage off the LED is overloaded but survives', async ({ page }) => {
    const errors = await open(page);
    await page.getByRole('checkbox', { name: 'Realistic damage' }).uncheck();

    await transport(page).getByRole('button', { name: 'Run' }).click();
    await page.getByRole('button', { name: 'Run anyway' }).click();
    await expect.poll(async () => (await simulationOf(page)).time ?? 0).toBeGreaterThan(1.2);

    expect(await conditionOf(page, 'LED1')).toBe('stressed');
    expect(await currentAt(page, 'LED1', 'A')).toBeGreaterThan(1);
    await expect(ledBody(page)).not.toHaveClass(/burned/);
    await expect(problems(page).locator('[data-rule="LED-OVERCURRENT"]')).toContainText(
      'Happening now',
    );
    await expect(problems(page).locator('[data-rule="PART-DESTROYED"]')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

test.describe('rule check and damage, 3D view', () => {
  test('marks the LED, burns it, and turns the camera to it when the problem is clicked', async ({
    page,
  }) => {
    const errors = await open(page);
    await page
      .getByRole('group', { name: 'Bench view' })
      .getByRole('button', { name: '3D' })
      .click();
    await expect(page.locator('canvas.canvas__gl')).toBeVisible();

    // The same mark, on the LED as the 3D view shows it.
    const mark = page.getByRole('button', { name: /^LED1: error\./ });
    await expect(mark).toBeVisible();
    const markBox = await mark.boundingBox();
    const led = await partOnScreen(page, 'LED1');
    expect(Math.abs((markBox?.x ?? 0) + (markBox?.width ?? 0) / 2 - led.x)).toBeLessThan(40);
    expect(Math.abs((markBox?.y ?? 0) + (markBox?.height ?? 0) / 2 - led.y)).toBeLessThan(60);

    await transport(page).getByRole('button', { name: 'Run' }).click();
    await page.getByRole('button', { name: 'Run anyway' }).click();
    await expect.poll(() => conditionOf(page, 'LED1')).toBe('destroyed');
    const destroyed = problems(page).locator('[data-rule="PART-DESTROYED"]');
    await expect(destroyed).toContainText('LED1 is now an open circuit');

    // Clicking the problem selects the LED and brings it to the middle of the view.
    await destroyed.getByRole('button').click();
    expect((await editorOf(page))?.selectedParts).toEqual(['LED1']);
    const view = await page.locator('canvas.canvas__gl').boundingBox();
    await expect
      .poll(async () => {
        const at = await partOnScreen(page, 'LED1');
        return Math.hypot(
          at.x - ((view?.x ?? 0) + (view?.width ?? 0) / 2),
          at.y - ((view?.y ?? 0) + (view?.height ?? 0) / 2),
        );
      })
      .toBeLessThan(60);

    await transport(page).getByRole('button', { name: 'Reset' }).click();
    await expect(destroyed).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
