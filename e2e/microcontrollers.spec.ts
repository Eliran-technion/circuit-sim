import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import {
  currentAt,
  handleOnScreen,
  openProjectFile,
  partOnScreen,
  runCircuit,
  simulationOf,
  voltageAt,
  watchForErrors,
} from './support/bench.ts';

/**
 * SPEC 18, milestone M9: microcontrollers. The Uno bench has an LED on D13 and one on D9,
 * a push button from D2 to ground, a potentiometer between 5 V and ground with its wiper
 * on A0, an SSD1306 OLED on A4/A5 and an SG90 servo on D9. The five acceptance sketches
 * are uploaded to it as the Arduino IDE compiled them (e2e/fixtures/firmware, built with
 * arduino-cli 1.6.0 and the AVR core 1.8.8). The ESP32 circuit has the classic mistakes:
 * 5 V from VIN on GPIO13, an LED with no resistor on GPIO4, a pull-up on GPIO12.
 */
const fixture = (name: string): string =>
  fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const UNO_BENCH = fixture('m9-uno-bench.circuit.json');
const ESP32_MISTAKES = fixture('m9-esp32-mistakes.circuit.json');
const program = (name: string): string => fixture(`firmware/${name}/${name}.hex`);

async function openTab(page: Page, name: string): Promise<void> {
  await page.getByRole('tab', { name, exact: true }).click();
}

/** Uploads a compiled program from the Code tab, as the user picks it from disk. */
async function upload(page: Page, sketch: string): Promise<void> {
  await openTab(page, 'Code');
  await page.getByLabel('Compiled program file').setInputFiles(program(sketch));
  await expect(page.locator('.code-panel__status')).toContainText(`runs ${sketch}.hex`);
}

async function serialOf(page: Page): Promise<string> {
  return (await page.getByLabel('Serial output of U1').textContent()) ?? '';
}

/** Several readings of a current, a little apart, to see a signal that changes. */
async function samples(page: Page, instanceId: string, pinId: string, count: number) {
  const values: number[] = [];
  for (let index = 0; index < count; index++) {
    values.push(await currentAt(page, instanceId, pinId));
    await page.waitForTimeout(90);
  }
  return values;
}

test.describe('microcontrollers', () => {
  test('Blink runs on the Uno: the LED on D13 blinks and the sketch writes to Serial', async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await page.goto('./');
    await openProjectFile(page, UNO_BENCH, 9);
    await upload(page, 'blink');
    await runCircuit(page);

    // On for 500 ms, off for 500 ms: about 13 mA through 220 Ω from 5 V, then nothing.
    await expect
      .poll(async () => {
        const seen = await samples(page, 'LED1', 'A', 14);
        return seen.some((value) => value > 0.01) && seen.some((value) => value < 1e-6);
      })
      .toBe(true);
    expect(Math.max(...(await samples(page, 'LED1', 'A', 14)))).toBeLessThan(0.016);

    await openTab(page, 'Serial Monitor');
    await expect(page.getByLabel('Serial output of U1')).toContainText('blink started');
    expect((await simulationOf(page)).issues).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('button debounce: one press of the button toggles the LED once', async ({ page }) => {
    const errors = watchForErrors(page);
    await page.goto('./');
    await openProjectFile(page, UNO_BENCH, 9);
    await upload(page, 'debounce');
    await runCircuit(page);
    await openTab(page, 'Serial Monitor');
    await expect(page.getByLabel('Serial output of U1')).toContainText('debounce ready');
    expect(await currentAt(page, 'LED1', 'A')).toBeLessThan(1e-6);

    // Held for longer than the sketch's 50 ms: one press, counted once.
    const cap = await handleOnScreen(page, 'SW1', 'cap');
    await page.mouse.move(cap.x, cap.y);
    await page.mouse.down();
    await page.waitForTimeout(400);
    await page.mouse.up();

    await expect.poll(() => serialOf(page)).toContain('presses: 1');
    await expect.poll(() => currentAt(page, 'LED1', 'A')).toBeGreaterThan(0.01);
    expect(await serialOf(page)).not.toContain('presses: 2');
    expect(errors).toEqual([]);
  });

  test('analogRead: the reading of A0 follows the potentiometer', async ({ page }) => {
    const errors = watchForErrors(page);
    await page.goto('./');
    await openProjectFile(page, UNO_BENCH, 9);
    await upload(page, 'analog_pot');
    await runCircuit(page);
    await openTab(page, 'Serial Monitor');

    // The wiper at mid-travel: half of 5 V, 10-bit converter.
    await expect(page.getByLabel('Serial output of U1')).toContainText('A0 = ');
    const wiper = await voltageAt(page, 'RV1', '2');
    const supply = await voltageAt(page, 'RV1', '1');
    const printed = [...(await serialOf(page)).matchAll(/A0 = (\d+)/g)].map((match) =>
      Number(match[1]),
    );
    const last = printed.at(-1) ?? -1;
    expect(Math.abs(last - (wiper / supply) * 1023)).toBeLessThanOrEqual(2);
    expect(errors).toEqual([]);
  });

  test('the I²C OLED shows what the sketch draws', async ({ page }) => {
    const errors = watchForErrors(page);
    await page.goto('./');
    await openProjectFile(page, UNO_BENCH, 9);
    await upload(page, 'oled');
    await runCircuit(page);
    await openTab(page, 'Serial Monitor');

    // The sketch finds the display at its I²C address and draws a picture after another.
    await expect(page.getByLabel('Serial output of U1')).toContainText('oled found', {
      timeout: 15_000,
    });
    await expect(page.getByLabel('Serial output of U1')).toContainText('picture 2', {
      timeout: 15_000,
    });
    // Lit pixels draw current from the display's supply beyond its 3 mA of its own.
    await expect.poll(() => currentAt(page, 'U2', 'VCC')).toBeGreaterThan(0.0032);
    expect((await simulationOf(page)).issues).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('servo sweep: the servo moves with the pulses of the Servo library', async ({ page }) => {
    const errors = watchForErrors(page);
    await page.goto('./');
    await openProjectFile(page, UNO_BENCH, 9);
    await upload(page, 'servo_sweep');
    await runCircuit(page);
    await openTab(page, 'Serial Monitor');

    await expect(page.getByLabel('Serial output of U1')).toContainText('angle 30');
    // While the horn turns, the motor draws its running current (150 mA) from 5 V.
    await expect
      .poll(async () => Math.max(...(await samples(page, 'MOT1', 'VCC', 10))))
      .toBeGreaterThan(0.1);
    expect((await simulationOf(page)).issues).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('builds the code with the local build service, and says when it is not running', async ({
    page,
  }) => {
    const blink = readFileSync(program('blink'), 'utf8');
    const sent: unknown[] = [];
    let serviceUp = false;
    await page.route('http://127.0.0.1:3220/build', async (route) => {
      if (!serviceUp) {
        await route.abort('connectionrefused');
        return;
      }
      sent.push(route.request().postDataJSON());
      await route.fulfill({
        status: 200,
        headers: { 'Access-Control-Allow-Origin': '*' },
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, hex: blink, log: 'Sketch uses 1966 bytes', messages: [] }),
      });
    });
    await page.goto('./');
    await openProjectFile(page, UNO_BENCH, 9);
    await openTab(page, 'Code');

    await page.getByRole('button', { name: 'Build', exact: true }).click();
    await expect(
      page.getByRole('alert').filter({ hasText: 'The build service is not running' }),
    ).toBeVisible();

    serviceUp = true;
    await page.getByRole('button', { name: 'Build', exact: true }).click();
    await expect(page.getByText('Built. Press Run to start the circuit')).toBeVisible();
    await expect(page.locator('.code-panel__status')).toContainText('The board runs this code');
    const request = sent[0] as { board: string; files: { name: string; content: string }[] };
    expect(sent).toHaveLength(1);
    expect(request.board).toBe('arduino:avr:uno');
    expect(request.files.map((file) => file.name)).toEqual(['sketch.ino']);
    expect(request.files[0]?.content).toContain('void loop()');

    await runCircuit(page);
    await expect
      .poll(async () => Math.max(...(await samples(page, 'LED1', 'A', 14))))
      .toBeGreaterThan(0.01);
  });

  test('scripted mode runs a JavaScript sketch, marked as not real firmware', async ({ page }) => {
    const errors = watchForErrors(page);
    await page.goto('./');
    await openProjectFile(page, UNO_BENCH, 9);
    await openTab(page, 'Code');
    await page.getByLabel('Runs').selectOption({ label: 'Scripted mode (JavaScript)' });
    await expect(page.getByText('Scripted mode — not real firmware')).toBeVisible();
    await expect(page.getByRole('tab', { name: 'sketch.js' })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    await runCircuit(page);
    await expect
      .poll(async () => {
        const seen = await samples(page, 'LED1', 'A', 14);
        return seen.some((value) => value > 0.01) && seen.some((value) => value < 1e-6);
      })
      .toBe(true);
    await openTab(page, 'Serial Monitor');
    await expect(page.getByLabel('Serial output of U1')).toContainText(
      'Hello from the scripted sketch',
    );
    expect(errors).toEqual([]);
  });

  test('flags the ESP32 wiring mistakes, and drives its pins from the pin panel', async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await page.goto('./');
    await openProjectFile(page, ESP32_MISTAKES, 3);

    // Found in the wiring, before anything runs: 5 V on a 3.3 V pin, a strapping pin
    // held at the level that stops the chip from booting.
    await expect
      .poll(async () => (await simulationOf(page)).wiring)
      .toEqual(['NET-PINTYPE-CONFLICT', 'MCU-PIN-CAPABILITY']);
    const problems = page.getByRole('tabpanel');
    await expect(problems).toContainText('U1 GPIO13 is a bidirectional pin and U1 VIN');
    await expect(problems).toContainText('GPIO12 (strapping');

    const board = await partOnScreen(page, 'U1');
    await page.mouse.click(board.x, board.y);
    const inspector = page.getByRole('complementary', { name: 'Inspector' });
    const panel = inspector.getByRole('table', { name: 'Pin panel' });
    // GPIO34 to 39 have no output driver: the panel offers them as inputs only.
    await expect(panel.getByLabel('D34 mode').locator('option')).toHaveText([
      'Input',
      'Input, pull-up',
      'Input, pull-down',
    ]);
    await panel.getByLabel('D4 mode').selectOption('output');
    await panel.getByRole('button', { name: 'D4 level' }).click();
    await expect(panel.getByRole('button', { name: 'D4 level' })).toHaveText('HIGH');

    await runCircuit(page);
    // Running, the same mistakes show their numbers.
    await expect
      .poll(async () => (await simulationOf(page)).issues)
      .toEqual(expect.arrayContaining(['PIN-OVERVOLTAGE', 'ESP32-STRAP-GPIO12']));
    // GPIO4 high pushes far more than an LED takes through the LED with nothing to limit it.
    await expect
      .poll(async () => (await simulationOf(page)).issues)
      .toEqual(expect.arrayContaining(['PART-DESTROYED']));
    await expect(panel.getByRole('row', { name: /^D4/ })).toContainText('HIGH');
    expect(errors).toEqual([]);
  });
});
