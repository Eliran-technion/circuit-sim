import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import {
  currentAt,
  editorOf,
  openProjectFile,
  partOnScreen,
  pixelsPerMillimetre,
  runCircuit,
  simulationOf,
  waitUntilSaved,
  watchForErrors,
} from './support/bench.ts';

/**
 * SPEC 18, milestone M7: "A part authored only from the guide imports and works without
 * code changes." The part is a GL5528 photoresistor, written by an agent that was given
 * docs/COMPONENT_FORMAT.md, the checklist, the reference parts and the datasheet figures,
 * and nothing of the code. Here it is imported the way a user would, put into a circuit,
 * and run.
 */
const PART = fileURLToPath(new URL('./fixtures/acceptance-ldr-gl5528.part.json', import.meta.url));
const CIRCUIT = fileURLToPath(new URL('./fixtures/m7-light-sensor.circuit.json', import.meta.url));

const dialog = (page: Page) => page.getByRole('alertdialog');
const library = (page: Page) => page.getByRole('complementary', { name: 'Part library' });

async function importPart(page: Page, files: string | string[]): Promise<void> {
  await page.getByLabel('Part files to import').setInputFiles(files);
}

test.describe('custom parts', () => {
  test('a part written from the guide alone imports, runs, and stays in the library', async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await page.goto('./');

    await importPart(page, PART);

    // What the file holds, before anything is added.
    await expect(dialog(page)).toHaveAccessibleName('Add LDR GL5528 photoresistor to the library?');
    await expect(dialog(page).getByRole('img', { name: /^Drawing of/ })).toBeVisible();
    const tests = dialog(page).getByRole('region', { name: 'Self-tests' });
    await expect(tests.getByText(/^Passed: /)).toHaveCount(5);
    await expect(dialog(page).getByRole('region', { name: 'Rules' })).toContainText(
      'LDR-OVERPOWER',
    );
    await dialog(page).getByRole('button', { name: 'Add to library' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.getByText('LDR GL5528 photoresistor is in the library.')).toBeVisible();

    // It is in the library, under its category, marked as the user's own.
    const sensors = library(page).getByRole('list', { name: 'Sensors' });
    await expect(sensors.getByRole('button', { name: /^LDR GL5528/ })).toContainText('Custom');

    // A circuit that uses it: 9 V, 10 kΩ, the photoresistor.
    await openProjectFile(page, CIRCUIT, 3);
    await runCircuit(page);
    // At its default of 10 lx the photoresistor is about 12 kΩ: 9 V / 22 kΩ.
    await expect.poll(() => currentAt(page, 'U1', '1')).toBeGreaterThan(0.0004);
    expect(await currentAt(page, 'U1', '1')).toBeLessThan(0.00042);

    // More light, less resistance, more current.
    // The disc is 5 mm across with its pins 1.27 mm either side of the centre: a click
    // near the middle would start a wire. Its upper edge is body only.
    const at = await partOnScreen(page, 'U1');
    const mm = await pixelsPerMillimetre(page);
    await page.mouse.click(at.x, at.y - 1.9 * mm);
    await expect.poll(async () => (await editorOf(page))?.selectedParts).toEqual(['U1']);
    await page
      .getByRole('complementary', { name: 'Inspector' })
      .getByRole('spinbutton', { name: 'Light level: exact value' })
      .fill('1000');
    await expect.poll(() => currentAt(page, 'U1', '1')).toBeGreaterThan(0.00085);
    expect(await currentAt(page, 'U1', '1')).toBeLessThan(0.00087);
    expect((await simulationOf(page)).issues).toEqual([]);
    expect((await simulationOf(page)).wiring).toEqual([]);

    // Kept in this browser: after a reload it is still in the library, and the bench is as it was.
    await waitUntilSaved(page);
    await page.reload();
    await expect(
      library(page)
        .getByRole('list', { name: 'Sensors' })
        .getByRole('button', { name: /^LDR GL5528/ }),
    ).toBeVisible();
    await expect
      .poll(
        async () =>
          (await page.evaluate(
            () =>
              (
                window as unknown as { circuitSim?: { project(): { parts: unknown[] } } }
              ).circuitSim?.project().parts.length,
          )) ?? 0,
      )
      .toBe(3);
    await runCircuit(page);
    await expect.poll(() => currentAt(page, 'U1', '1')).toBeGreaterThan(0.00085);
    expect(errors).toEqual([]);
  });

  test('a file with mistakes is refused with the reasons, and nothing is added', async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await page.goto('./');
    // Handed over as content: a file on disk may be tidied away before the page reads it.
    await page.getByLabel('Part files to import').setInputFiles({
      name: 'broken.part.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          schemaVersion: '1.2',
          id: 'Not Kebab',
          version: '1',
          meta: { name: 'x' },
        }),
      ),
    });

    await expect(dialog(page)).toHaveAccessibleName('broken.part.json is not a valid part');
    const problems = dialog(page).getByRole('list', { name: 'Problems in the file' });
    await expect(problems).toContainText('id: ');
    await expect(problems).toContainText('version: ');
    await expect(problems).toContainText('meta.category');
    await dialog(page).getByRole('button', { name: 'Close' }).click();
    await expect(library(page).getByText('Custom')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
