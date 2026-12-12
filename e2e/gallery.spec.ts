import { expect, test, type Page } from '@playwright/test';
import {
  currentAt,
  projectOf,
  runCircuit,
  waitUntilSaved,
  watchForErrors,
} from './support/bench.ts';

/**
 * SPEC 18, milestone M10: the example gallery and the projects kept in the browser. An
 * example opens as a new project, runs with the program it carries, and the project that
 * was open before can be brought back from My projects.
 */

async function openGallery(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Projects and examples' }).click();
  await expect(page.getByRole('alertdialog', { name: 'Projects' })).toBeVisible();
}

async function openExample(page: Page, title: string, parts: number): Promise<void> {
  await openGallery(page);
  await page.getByRole('button', { name: `Open ${title}` }).click();
  await expect(page.getByRole('alertdialog', { name: 'Projects' })).toBeHidden();
  await expect.poll(async () => (await projectOf(page))?.parts.length ?? 0).toBe(parts);
  await expect(page.getByLabel('Project name')).toHaveValue(title);
}

test.describe('example gallery', () => {
  test('an empty bench offers the gallery, and Blink runs from it with its own program', async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await page.goto('./');
    await page.getByRole('button', { name: 'Or open an example' }).click();
    await expect(page.getByRole('tab', { name: 'Examples' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.locator('.example-card')).toHaveCount(13);
    await page.getByRole('button', { name: 'Open Blink an LED' }).click();
    await expect.poll(async () => (await projectOf(page))?.parts.length ?? 0).toBe(4);

    // The program came with the example: no build service is needed.
    await page.getByRole('tab', { name: 'Code', exact: true }).click();
    await expect(page.locator('.code-panel__status')).toContainText('built');

    await runCircuit(page);
    await page.getByRole('tab', { name: 'Serial Monitor', exact: true }).click();
    await expect(page.getByLabel('Serial output of U1')).toContainText(
      'Blinking the LED on pin 13.',
    );
    await expect
      .poll(async () => Math.abs(await currentAt(page, 'LED1', 'A')) * 1000, { timeout: 5000 })
      .toBeGreaterThan(10);
    expect(errors).toEqual([]);
  });

  test('the project that was open stays under My projects and opens again', async ({ page }) => {
    const errors = watchForErrors(page);
    await page.goto('./');
    await openExample(page, 'Servo sweep', 2);
    await waitUntilSaved(page);
    const servoId = (await projectOf(page))?.id;

    await openExample(page, '555 timer blinking an LED', 10);
    const timerId = (await projectOf(page))?.id;
    expect(timerId).not.toBe(servoId);

    await openGallery(page);
    await page.getByRole('tab', { name: 'My projects' }).click();
    const list = page.locator('.project-list__row');
    await expect(list).toHaveCount(2);
    await expect(list.first()).toContainText('555 timer blinking an LED');
    await expect(list.first()).toContainText('open now');
    await expect(
      page.getByRole('button', { name: 'Delete 555 timer blinking an LED' }),
    ).toBeDisabled();

    await page.getByRole('button', { name: 'Open Servo sweep' }).click();
    await expect(page.getByLabel('Project name')).toHaveValue('Servo sweep');
    expect((await projectOf(page))?.id).toBe(servoId);

    // Deleting asks first, and then the project is gone from the list.
    await openGallery(page);
    await page.getByRole('tab', { name: 'My projects' }).click();
    await page.getByRole('button', { name: 'Delete 555 timer blinking an LED' }).click();
    await page.getByRole('button', { name: 'Keep' }).click();
    await expect(list).toHaveCount(2);
    await page.getByRole('button', { name: 'Delete 555 timer blinking an LED' }).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(list).toHaveCount(1);
    await page.getByRole('button', { name: 'Close' }).click();

    // After a reload the list is read back from the browser's storage.
    await page.reload();
    await expect(page.getByLabel('Project name')).toHaveValue('Servo sweep');
    await openGallery(page);
    await page.getByRole('tab', { name: 'My projects' }).click();
    await expect(list).toHaveCount(1);
    expect(errors).toEqual([]);
  });
});
