import { expect, test } from '@playwright/test';

test.describe('application shell', () => {
  test('loads without errors and shows every region', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    const failedRequests: string[] = [];
    page.on('requestfailed', (request) => failedRequests.push(request.url()));
    page.on('response', (response) => {
      if (response.status() >= 400) failedRequests.push(`${response.status()} ${response.url()}`);
    });

    await page.goto('./');

    await expect(page).toHaveTitle('Circuit Sim');
    await expect(page.getByRole('banner')).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Part library' })).toBeVisible();
    await expect(page.getByRole('main', { name: 'Canvas' })).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Inspector' })).toBeVisible();
    await expect(page.getByRole('tablist', { name: 'Tools' })).toBeVisible();
    await expect(page.getByRole('contentinfo')).toContainText('Part format 1.0');

    expect(errors).toEqual([]);
    expect(failedRequests).toEqual([]);
  });

  test('works offline-style: every request stays on the app origin', async ({ page }) => {
    const origins = new Set<string>();
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.protocol === 'http:' || url.protocol === 'https:') origins.add(url.origin);
    });

    await page.goto('./');
    await expect(page.getByRole('main', { name: 'Canvas' })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);

    expect([...origins]).toEqual([new URL(page.url()).origin]);
  });

  test('uses the bundled typeface', async ({ page }) => {
    await page.goto('./');
    await page.evaluate(() => document.fonts.ready);

    const loaded = await page.evaluate(() => document.fonts.check('13px "IBM Plex Sans Variable"'));
    expect(loaded).toBe(true);
  });

  test('lists the 15 part categories and filters them', async ({ page }) => {
    await page.goto('./');

    const categories = page.getByRole('list', { name: 'Categories' }).getByRole('listitem');
    await expect(categories).toHaveCount(15);

    // A substring match that ignores case: "ics" is also inside "Optoelectronics".
    await page.getByRole('searchbox', { name: 'Search the part library' }).fill('ICS');
    await expect(categories).toHaveText(['Optoelectronics', 'Logic ICs', 'Analog ICs']);
  });

  test('switches bottom tabs with mouse and keyboard', async ({ page }) => {
    await page.goto('./');

    await expect(page.getByRole('tab', { name: 'Problems' })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    await page.getByRole('tab', { name: 'Code' }).click();
    await expect(page.getByRole('tabpanel', { name: 'Code' })).toContainText('firmware editor');

    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('tab', { name: 'Scope' })).toBeFocused();
    await expect(page.getByRole('tabpanel', { name: 'Scope' })).toContainText('oscilloscope');
  });

  test('remembers the chosen theme across a reload', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('./');
    const root = page.locator('html');
    await expect(root).toHaveAttribute('data-theme', 'light');

    await page.getByRole('button', { name: 'Switch to dark theme' }).click();
    await expect(root).toHaveAttribute('data-theme', 'dark');

    await page.reload();
    await expect(root).toHaveAttribute('data-theme', 'dark');
    await expect(page.getByRole('button', { name: 'Switch to light theme' })).toBeVisible();
  });

  test('follows the system theme until the user chooses', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('./');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  });

  test('stays usable on a tablet-width window', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto('./');

    await expect(page.getByRole('main', { name: 'Canvas' })).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Part library' })).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
