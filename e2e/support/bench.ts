import { expect, type Page } from '@playwright/test';

/** A position on screen, in client pixels. */
export interface ScreenPoint {
  x: number;
  y: number;
}

/**
 * The part of the app's read-only debug window (packages/app/src/debug.ts) that the
 * browser tests use to find things on screen. Everything else is done with the mouse and
 * the keyboard, as a user would.
 */
interface BenchWindow {
  circuitSim?: {
    benchToClient(point: ScreenPoint): ScreenPoint;
    pinToClient(instanceId: string, pinId: string): ScreenPoint | null;
    partToClient(instanceId: string): ScreenPoint | null;
    handleToClient(instanceId: string, handleId: string): ScreenPoint | null;
    fitView(): void;
    project(): {
      id: string;
      name: string;
      parts: { instanceId: string; partId: string; position: ScreenPoint; rotation: number }[];
      wires: {
        id: string;
        from: { instanceId: string; pinId: string };
        to: { instanceId: string; pinId: string };
        color: string;
        path: ScreenPoint[];
      }[];
    };
    editor(): { mode: { kind: string }; selectedParts: string[]; selectedWires: string[] };
    simulation(): {
      status: string;
      time: number | null;
      speed: number;
      issues: string[];
      wiring: string[];
      probes: number;
    };
    voltage(instanceId: string, pinId: string): number | null;
    current(instanceId: string, pinId: string): number | null;
    condition(instanceId: string): string | null;
  };
}

export async function projectOf(page: Page) {
  return page.evaluate(() => (window as unknown as BenchWindow).circuitSim?.project());
}

export async function editorOf(page: Page) {
  return page.evaluate(() => (window as unknown as BenchWindow).circuitSim?.editor());
}

export async function simulationOf(page: Page) {
  const state = await page.evaluate(() =>
    (window as unknown as BenchWindow).circuitSim?.simulation(),
  );
  if (state === undefined) throw new Error('the bench is not ready');
  return state;
}

/** Current flowing into a part at a pin, A; NaN when the simulation has no reading. */
export async function currentAt(page: Page, instanceId: string, pinId: string): Promise<number> {
  return page.evaluate(
    ([instance, pin]) =>
      (window as unknown as BenchWindow).circuitSim?.current(instance ?? '', pin ?? '') ??
      Number.NaN,
    [instanceId, pinId],
  );
}

/** Voltage of the net a pin is on, V; NaN when the simulation has no reading. */
export async function voltageAt(page: Page, instanceId: string, pinId: string): Promise<number> {
  return page.evaluate(
    ([instance, pin]) =>
      (window as unknown as BenchWindow).circuitSim?.voltage(instance ?? '', pin ?? '') ??
      Number.NaN,
    [instanceId, pinId],
  );
}

/** How a part is faring in the running circuit: "ok", "stressed", "destroyed"; null when stopped. */
export async function conditionOf(page: Page, instanceId: string): Promise<string | null> {
  return page.evaluate(
    (instance) => (window as unknown as BenchWindow).circuitSim?.condition(instance) ?? null,
    instanceId,
  );
}

/** Opens a project file through the app's own "Open file". */
export async function openProjectFile(page: Page, file: string, parts: number): Promise<void> {
  await page.locator('#open-project-file').setInputFiles(file);
  await expect.poll(async () => (await projectOf(page))?.parts.length ?? 0).toBe(parts);
}

/** Presses Run and waits until the circuit is really running. */
export async function runCircuit(page: Page): Promise<void> {
  await page
    .getByRole('group', { name: 'Simulation' })
    .getByRole('button', { name: 'Run' })
    .click();
  await expect.poll(async () => (await simulationOf(page)).status).toBe('running');
  await expect.poll(async () => (await simulationOf(page)).time ?? 0).toBeGreaterThan(0.05);
}

/** Where a pin is on screen right now. */
export async function pinOnScreen(page: Page, instanceId: string, pinId: string) {
  const point = await page.evaluate(
    ([instance, pin]) =>
      (window as unknown as BenchWindow).circuitSim?.pinToClient(instance ?? '', pin ?? '') ?? null,
    [instanceId, pinId],
  );
  if (point === null) throw new Error(`${instanceId}.${pinId} is not on the bench`);
  return point;
}

export async function partOnScreen(page: Page, instanceId: string) {
  const point = await page.evaluate(
    (instance) => (window as unknown as BenchWindow).circuitSim?.partToClient(instance) ?? null,
    instanceId,
  );
  if (point === null) throw new Error(`${instanceId} is not on the bench`);
  return point;
}

/** Where the handle of a control (a knob, a button cap) is on screen, in either view. */
export async function handleOnScreen(page: Page, instanceId: string, handleId: string) {
  const point = await page.evaluate(
    ([instance, handle]) =>
      (window as unknown as BenchWindow).circuitSim?.handleToClient(instance ?? '', handle ?? '') ??
      null,
    [instanceId, handleId],
  );
  if (point === null) throw new Error(`${instanceId} has no handle "${handleId}" in this view`);
  return point;
}

/** How many screen pixels one millimetre of the bench takes in the 2D view. */
export async function pixelsPerMillimetre(page: Page): Promise<number> {
  return page.evaluate(() => {
    const api = (window as unknown as BenchWindow).circuitSim;
    if (api === undefined) throw new Error('the bench is not ready');
    return api.benchToClient({ x: 1, y: 0 }).x - api.benchToClient({ x: 0, y: 0 }).x;
  });
}

export async function fitView(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as BenchWindow).circuitSim?.fitView();
  });
}

/** Picks a part from the library and puts it down at a point of the screen. */
export async function placePart(page: Page, name: string, at: ScreenPoint): Promise<void> {
  await page
    .getByRole('complementary', { name: 'Part library' })
    .getByRole('button', { name, exact: true })
    .click();
  await page.mouse.click(at.x, at.y);
}

/** Draws a wire by clicking its two pins, with clicks on the bench in between for bends. */
export async function drawWire(
  page: Page,
  from: [string, string],
  to: [string, string],
  bends: ScreenPoint[] = [],
): Promise<void> {
  const start = await pinOnScreen(page, ...from);
  await page.mouse.click(start.x, start.y);
  for (const bend of bends) await page.mouse.click(bend.x, bend.y);
  const end = await pinOnScreen(page, ...to);
  await page.mouse.click(end.x, end.y);
}

/** Waits until the open project has been written to the browser's storage. */
export async function waitUntilSaved(page: Page): Promise<void> {
  await expect(page.getByRole('contentinfo')).toContainText('Saved in this browser');
}

/** Collects everything that should never happen while a test runs. */
export function watchForErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}
