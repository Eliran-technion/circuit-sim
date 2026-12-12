import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import {
  currentAt,
  editorOf,
  openProjectFile,
  partOnScreen,
  runCircuit,
  simulationOf,
  watchForErrors,
} from './support/bench.ts';

/**
 * SPEC 18, milestone M8: parts with a behavior script, run in their own sandbox thread.
 * The circuit is a 555 astable on a 5 V bench supply (1 kΩ, 10 kΩ, 10 µF) that blinks an
 * LED and triggers an HC-SR04, the oscilloscope on the 555's output (CH1) and on the
 * sensor's echo (CH2), and a 16×2 LCD that is powered but never initialised, which shows
 * a row of blocks. It is opened from a project file.
 */
const CIRCUIT = fileURLToPath(
  new URL('./fixtures/m8-timer-and-sensors.circuit.json', import.meta.url),
);
const EXAMPLE_DHT22 = fileURLToPath(
  new URL('../docs/part-examples/sensor-dht22.part.jsonc', import.meta.url),
);

/** 1.44 / ((R1 + 2·R2)·C): the textbook frequency of the astable, Hz. */
const ASTABLE_HZ = 1.44 / ((1000 + 2 * 10000) * 10e-6);
/** The echo of an object at `cm`: the time sound takes there and back at 343 m/s, s. */
const echoSeconds = (cm: number): number => (2 * cm) / 100 / 343;

const measured = async (page: Page, cell: string): Promise<number> =>
  Number(await page.locator(`[data-measure="${cell}"]`).getAttribute('data-value'));

/** Width of the echo pulse, from the duty and frequency the scope measures on CH2, s. */
const echoWidth = async (page: Page): Promise<number> =>
  (await measured(page, 'CH2-duty')) / (await measured(page, 'CH2-frequency'));

async function select(page: Page, instanceId: string): Promise<void> {
  const at = await partOnScreen(page, instanceId);
  await page.mouse.click(at.x, at.y);
  await expect.poll(async () => (await editorOf(page))?.selectedParts).toEqual([instanceId]);
}

test.describe('parts with a script', () => {
  test('a 555 blinks an LED and times an ultrasonic sensor, and an LCD shows its screen', async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await page.goto('./');
    await openProjectFile(page, CIRCUIT, 11);
    await page.getByRole('tab', { name: 'Scope' }).click();
    await page
      .getByRole('combobox', { name: 'Time per division' })
      .selectOption({ label: '50 ms' });

    await runCircuit(page);

    // The 555 runs at its textbook frequency, within the 5 % a real one is specified to.
    await expect
      .poll(() => measured(page, 'CH1-frequency'), { timeout: 20_000 })
      .toBeGreaterThan(ASTABLE_HZ * 0.95);
    expect(await measured(page, 'CH1-frequency')).toBeLessThan(ASTABLE_HZ * 1.05);
    // Its output is high a little longer than low: (R1 + R2) against R2.
    const duty = await measured(page, 'CH1-duty');
    expect(duty).toBeGreaterThan(0.5);
    expect(duty).toBeLessThan(0.55);
    // The LED blinks with it: about 9 mA while the output is high.
    await expect.poll(() => currentAt(page, 'D1', 'A'), { timeout: 10_000 }).toBeGreaterThan(0.007);

    // Every rise of the 555 triggers a measurement: the echo is as long as sound takes to
    // reach an object 50 cm away and come back.
    await expect.poll(() => echoWidth(page), { timeout: 20_000 }).toBeCloseTo(echoSeconds(50), 4);
    // Moved to 150 cm, the object answers three times later.
    await select(page, 'US1');
    await page
      .getByRole('complementary', { name: 'Inspector' })
      .getByRole('spinbutton', { name: 'Distance to the object: exact value' })
      .fill('150');
    await expect.poll(() => echoWidth(page), { timeout: 20_000 }).toBeCloseTo(echoSeconds(150), 4);

    // The LCD was never initialised: its first line is a row of blocks, drawn by its script.
    const picture = page.locator('[id="LCD1--screen-picture"]');
    await expect(picture).toHaveAttribute('href', /^data:image\/png;base64,/);

    // The same circuit in 3D, still running.
    await page
      .getByRole('group', { name: 'Bench view' })
      .getByRole('button', { name: '3D' })
      .click();
    await expect(page.locator('canvas').first()).toBeVisible();
    await expect(page.getByText('The 3D view is not available')).toHaveCount(0);
    await expect(page.locator('.status-bar__state')).toContainText('Running.');
    await page.waitForTimeout(500);

    // Back in 2D, nothing went wrong meanwhile.
    await page
      .getByRole('group', { name: 'Bench view' })
      .getByRole('button', { name: '2D' })
      .click();
    await expect.poll(async () => (await simulationOf(page)).status).toBe('running');
    expect((await simulationOf(page)).issues).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('a part with a script runs its self-tests in the sandbox when it is imported', async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await page.goto('./');
    await page.getByLabel('Part files to import').setInputFiles(EXAMPLE_DHT22);

    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toHaveAccessibleName(
      'Add DHT22 temperature and humidity sensor (example) to the library?',
    );
    await expect(dialog).toContainText('This part contains script code.');
    await expect(
      dialog.getByRole('region', { name: 'Self-tests' }).getByText(/^Passed: /),
    ).toHaveCount(1);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect(errors).toEqual([]);
  });
});
