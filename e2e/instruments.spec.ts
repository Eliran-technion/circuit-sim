import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import {
  editorOf,
  openProjectFile,
  partOnScreen,
  runCircuit,
  simulationOf,
  watchForErrors,
} from './support/bench.ts';

/**
 * SPEC 18, milestone M6: "RC low-pass cutoff measured on the scope within 3 %." The
 * circuit is a signal generator into 1 kΩ and 1 µF, with the oscilloscope on the input
 * (CH1) and across the capacitor (CH2) and a multimeter across the capacitor; it is
 * opened from a project file. The cutoff of 1 kΩ and 1 µF is 159.15 Hz.
 */
const CIRCUIT = fileURLToPath(new URL('./fixtures/m6-rc-low-pass.circuit.json', import.meta.url));
const CUTOFF_HZ = 1 / (2 * Math.PI * 1000 * 1e-6);

async function open(page: Page): Promise<string[]> {
  const errors = watchForErrors(page);
  await page.goto('./');
  await openProjectFile(page, CIRCUIT, 5);
  return errors;
}

/** A number the oscilloscope measured, as it stands in its table. */
const measured = async (page: Page, cell: string): Promise<number> =>
  Number(await page.locator(`[data-measure="${cell}"]`).getAttribute('data-value'));

const gain = async (page: Page): Promise<number> =>
  (await measured(page, 'CH2-peakToPeak')) / (await measured(page, 'CH1-peakToPeak'));

const displayText = (page: Page, id: string) => page.locator(`[id="${id}"]`);
const inspector = (page: Page) => page.getByRole('complementary', { name: 'Inspector' });

/** Selects a part by clicking it on the bench. */
async function select(page: Page, instanceId: string): Promise<void> {
  const at = await partOnScreen(page, instanceId);
  await page.mouse.click(at.x, at.y);
  await expect.poll(async () => (await editorOf(page))?.selectedParts).toEqual([instanceId]);
}

test.describe('instruments, 2D view', () => {
  test('the oscilloscope measures the cutoff of an RC low-pass within 3 %', async ({ page }) => {
    const errors = await open(page);
    await page.getByRole('tab', { name: 'Scope' }).click();
    await expect(page.locator('.scope__state')).toContainText('press Run to see the traces');

    await runCircuit(page);

    // The generator is set to 159 Hz: both channels show it.
    await expect.poll(() => measured(page, 'CH1-frequency')).toBeCloseTo(159, 0);
    await expect.poll(() => measured(page, 'CH2-frequency')).toBeCloseTo(159, 0);
    await expect(page.locator('.scope__state')).toContainText('Triggered.');
    // At the cutoff the output is 1/√2 of the input: within 3 %, as the milestone asks.
    const atCutoff = await gain(page);
    expect(Math.abs(atCutoff - Math.SQRT1_2) / Math.SQRT1_2).toBeLessThan(0.03);
    // From the gain measured at a known frequency, the cutoff itself: f / √(1/g² - 1).
    const cutoff = 159 / Math.sqrt(1 / atCutoff ** 2 - 1);
    expect(Math.abs(cutoff - CUTOFF_HZ) / CUTOFF_HZ).toBeLessThan(0.03);

    // The multimeter across the capacitor agrees with the oscilloscope: its AC reading
    // is the RMS of channel 2.
    const rms = await measured(page, 'CH2-rms');
    await expect(displayText(page, 'DMM1-function')).toHaveText('AC voltage');
    await expect
      .poll(async () =>
        Number.parseFloat((await displayText(page, 'DMM1-reading').textContent()) ?? ''),
      )
      .toBeCloseTo(rms * 1000, -1);
    await expect(displayText(page, 'FG1-line1')).toHaveText('159 Hz');
    await expect(displayText(page, 'FG1-line2')).toHaveText('Sine 2 Vp');

    // A decade above the cutoff the output is down to a tenth; a decade below, it is all there.
    await select(page, 'FG1');
    const frequency = inspector(page).getByRole('spinbutton', { name: 'Frequency: exact value' });
    await frequency.fill('1590');
    await expect.poll(() => measured(page, 'CH1-frequency')).toBeCloseTo(1590, -1);
    await expect.poll(() => gain(page)).toBeCloseTo(1 / Math.sqrt(101), 2);
    await frequency.fill('16');
    await page
      .getByRole('combobox', { name: 'Time per division' })
      .selectOption({ label: '20 ms' });
    await expect.poll(() => measured(page, 'CH1-frequency')).toBeCloseTo(16, 0);
    await expect.poll(() => gain(page)).toBeGreaterThan(0.985);

    expect((await simulationOf(page)).issues).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('a square wave, the cursors, a held screen and a saved table', async ({ page }) => {
    const errors = await open(page);
    await page.getByRole('tab', { name: 'Scope' }).click();
    await runCircuit(page);
    await select(page, 'FG1');
    await inspector(page)
      .getByRole('combobox', { name: 'Waveform' })
      .selectOption({ label: 'Square' });
    await inspector(page).getByRole('spinbutton', { name: 'Frequency: exact value' }).fill('100');
    await page.getByRole('combobox', { name: 'Time per division' }).selectOption({ label: '5 ms' });

    // The input is a square wave of 100 Hz; the capacitor rounds its edges.
    await expect.poll(() => measured(page, 'CH1-frequency')).toBeCloseTo(100, 0);
    await expect.poll(() => measured(page, 'CH1-duty')).toBeCloseTo(0.5, 2);
    await expect(displayText(page, 'FG1-line2')).toHaveText('Square 2 Vp');
    expect(await measured(page, 'CH2-peakToPeak')).toBeLessThan(
      await measured(page, 'CH1-peakToPeak'),
    );

    // Time cursors: dragged on the screen, read out below it.
    await page.getByRole('combobox', { name: 'Cursors' }).selectOption({ label: 'Time' });
    await expect(page.locator('.scope__cursors')).toContainText(
      'A 15 ms, B 35 ms, between them 20 ms (50 Hz)',
    );
    const screen = await page.locator('canvas.scope__screen').boundingBox();
    if (screen === null) throw new Error('the screen is not shown');
    // Drag cursor B from 70 % of the width to 50 %: 25 ms on a screen of 50 ms.
    await page.mouse.move(screen.x + 0.7 * screen.width, screen.y + screen.height / 2);
    await page.mouse.down();
    await page.mouse.move(screen.x + 0.5 * screen.width, screen.y + screen.height / 2, {
      steps: 4,
    });
    await page.mouse.up();
    await expect(page.locator('.scope__cursors')).toContainText(
      'A 15 ms, B 25 ms, between them 10 ms (100 Hz)',
    );

    // Held, the screen stands still while the circuit runs on.
    await page.getByRole('button', { name: 'Hold screen' }).click();
    await expect(page.locator('.scope__state')).toContainText('Held.');
    const samples = await page.locator('canvas.scope__screen').getAttribute('data-samples');
    const time = (await simulationOf(page)).time ?? 0;
    await expect.poll(async () => (await simulationOf(page)).time ?? 0).toBeGreaterThan(time + 0.2);
    expect(await page.locator('canvas.scope__screen').getAttribute('data-samples')).toBe(samples);

    // What is on the screen can be saved as a table and as a picture.
    const csv = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save CSV' }).click();
    const table = await (await csv).createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of table) chunks.push(chunk as Buffer);
    const lines = Buffer.concat(chunks).toString('utf8').trim().split('\n');
    expect(lines[0]).toBe('time_s,CH1,CH2');
    expect(lines.length).toBeGreaterThan(50);
    expect(lines[5]?.split(',')).toHaveLength(3);
    const png = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save PNG' }).click();
    expect((await png).suggestedFilename()).toBe('OSC1.png');

    expect(errors).toEqual([]);
  });
});

test.describe('instruments, 3D view', () => {
  test('show their readings over them, and the oscilloscope measures the same', async ({
    page,
  }) => {
    const errors = await open(page);
    await page
      .getByRole('group', { name: 'Bench view' })
      .getByRole('button', { name: '3D' })
      .click();
    await expect(page.locator('canvas.canvas__gl')).toBeVisible();
    await page.getByRole('tab', { name: 'Scope' }).click();

    await runCircuit(page);

    await expect(page.getByRole('status', { name: 'Display of FG1' })).toHaveText(
      '159 Hz  Sine 2 Vp',
    );
    await expect(page.getByRole('status', { name: 'Display of DMM1' })).toHaveText(
      /^97\d\.\d mV {2}\(AC voltage\)$/,
    );
    // The tag sits over the multimeter as the 3D view shows it.
    const tag = await page.getByRole('status', { name: 'Display of DMM1' }).boundingBox();
    const meter = await partOnScreen(page, 'DMM1');
    expect(Math.abs((tag?.x ?? 0) + (tag?.width ?? 0) / 2 - meter.x)).toBeLessThan(60);
    await expect.poll(() => measured(page, 'CH1-frequency')).toBeCloseTo(159, 0);
    const atCutoff = await gain(page);
    expect(Math.abs(atCutoff - Math.SQRT1_2) / Math.SQRT1_2).toBeLessThan(0.03);

    // Stopped, the instruments are blank again.
    await page
      .getByRole('group', { name: 'Simulation' })
      .getByRole('button', { name: 'Reset' })
      .click();
    await expect(page.getByRole('status', { name: 'Display of DMM1' })).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
