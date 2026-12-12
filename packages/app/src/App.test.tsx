import { PART_SCHEMA_VERSION } from '@circuit-sim/parts';
import { addPart, addWire, createProject, type Project } from '@circuit-sim/sim';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App.tsx';
import { lookupPart } from './library/catalog.ts';
import { openProjectFromText, projectFileText, startNewProject } from './persistence/project-io.ts';
import { useEditorStore } from './state/editor-store.ts';
import { THEME_STORAGE_KEY } from './theme.ts';

describe('application shell', () => {
  it('lays out the regions of spec section 12', () => {
    render(<App />);

    screen.getByRole('banner');
    screen.getByRole('complementary', { name: 'Part library' });
    screen.getByRole('main', { name: 'Canvas' });
    screen.getByRole('complementary', { name: 'Inspector' });
    screen.getByRole('tablist', { name: 'Tools' });
    screen.getByRole('contentinfo');
  });

  it('shows the part format version and the app version in the status bar', () => {
    render(<App />);

    const statusBar = within(screen.getByRole('contentinfo'));
    statusBar.getByText(`Part format ${PART_SCHEMA_VERSION}`);
    statusBar.getByText(/^Version \d+\.\d+\.\d+$/);
  });

  it('offers Run and Step on a stopped circuit, and nothing to pause or reset', () => {
    render(<App />);

    const transport = within(screen.getByRole('group', { name: 'Simulation' }));
    const enabled = (name: string): boolean =>
      !transport.getByRole<HTMLButtonElement>('button', { name }).disabled;
    expect([enabled('Run'), enabled('Pause'), enabled('Step'), enabled('Reset')]).toEqual([
      true,
      false,
      true,
      false,
    ]);
    within(screen.getByRole('contentinfo')).getByText('Stopped. Press Run to power the circuit.');
  });
});

describe('part library panel', () => {
  it('lists every built-in part under its category', () => {
    render(<App />);

    const library = within(screen.getByRole('complementary', { name: 'Part library' }));
    // One entry per part, beside the Import part button.
    expect(library.getAllByRole('listitem')).toHaveLength(50);
    library.getByRole('button', { name: 'Import part' });
    const instruments = within(library.getByRole('list', { name: 'Instruments' }));
    expect(
      instruments
        .getAllByRole('button')
        .map((button) => button.querySelector('.library-item__name')?.textContent),
    ).toEqual([
      'Bench power supply',
      'Digital multimeter',
      'Oscilloscope, 4 channels',
      'Signal generator',
    ]);
    const passive = within(library.getByRole('list', { name: 'Passive' }));
    expect(
      passive
        .getAllByRole('button')
        .map((button) => button.querySelector('.library-item__name')?.textContent),
    ).toEqual([
      'Ceramic capacitor',
      'Electrolytic capacitor',
      'Inductor',
      'Potentiometer',
      'Resistor',
    ]);
    library.getByRole('list', { name: 'Breadboards' });
    const sensors = within(library.getByRole('list', { name: 'Sensors' }));
    expect(
      sensors
        .getAllByRole('button')
        .map((button) => button.querySelector('.library-item__name')?.textContent),
    ).toEqual([
      'DHT22 temperature and humidity sensor',
      'GL5528 photoresistor (LDR)',
      'HC-SR04 ultrasonic distance sensor',
      'NTC thermistor 10 kΩ (B 3950)',
    ]);
    // Categories with nothing in them yet are not shown.
    expect(library.queryByRole('list', { name: 'Connectors' })).toBeNull();
    const boards = within(library.getByRole('list', { name: 'Microcontrollers' }));
    expect(
      boards
        .getAllByRole('button')
        .map((button) => button.querySelector('.library-item__name')?.textContent),
    ).toEqual(['Arduino Nano', 'Arduino Uno R3', 'ESP32 DevKit V1 (30 pins)']);
  });

  it('filters the parts as the user types, ignoring case', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.type(screen.getByRole('searchbox', { name: 'Search the part library' }), 'ZENER');

    const library = within(screen.getByRole('complementary', { name: 'Part library' }));
    expect(
      library
        .getAllByRole('listitem')
        .map((item) => item.querySelector('.library-item__name')?.textContent),
    ).toEqual(['BZX55C5V1 zener diode, 5.1 V']);
  });

  it('says so when nothing matches', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.type(screen.getByRole('searchbox'), 'flux capacitor');

    screen.getByText('No part matches “flux capacitor”.');
  });
});

/**
 * jsdom has no layout: the canvas has no size, so the 2D view sits at its default zoom
 * of 5 pixels per millimetre with the bench origin 80 pixels in from the corner.
 */
function atBench(x: number, y: number): { clientX: number; clientY: number } {
  return { clientX: x * 5 + 80, clientY: y * 5 + 80 };
}

function benchSurface(): Element {
  const surface = screen.getByRole('main', { name: 'Canvas' }).querySelector('svg');
  if (surface === null) throw new Error('the canvas has no drawing surface');
  return surface;
}

function clickBench(x: number, y: number): void {
  const surface = benchSurface();
  fireEvent.pointerMove(surface, { ...atBench(x, y), pointerId: 1, buttons: 0 });
  fireEvent.pointerDown(surface, { ...atBench(x, y), pointerId: 1, button: 0, buttons: 1 });
  fireEvent.pointerUp(surface, { ...atBench(x, y), pointerId: 1, button: 0, buttons: 0 });
}

async function placeFromLibrary(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
  x: number,
  y: number,
): Promise<void> {
  await user.click(screen.getByRole('button', { name }));
  clickBench(x, y);
}

describe('editing on the bench', () => {
  it('starts with an empty bench and says what to do', () => {
    render(<App />);

    screen.getByText('The bench is empty');
    within(screen.getByRole('contentinfo')).getByText('0 parts, 0 wires');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Undo' }).disabled).toBe(true);
  });

  it('places a part picked from the library and shows it in the inspector', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: 'Resistor' }));
    expect(screen.getByRole('button', { name: 'Resistor' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    within(screen.getByRole('contentinfo')).getByText(/^Click the bench to put down Resistor\./);

    clickBench(10, 10);

    const inspector = within(screen.getByRole('complementary', { name: 'Inspector' }));
    inspector.getByText('R1');
    expect(inspector.getByLabelText<HTMLInputElement>('Resistance').value).toBe('1000');
    inspector.getByText('1 kΩ');
    inspector.getByRole('columnheader', { name: 'Connected to' });
    within(screen.getByRole('contentinfo')).getByText('1 part, 0 wires');
    expect(screen.queryByText('The bench is empty')).toBeNull();
    // The drawing is on the bench, with ids of its own.
    expect(benchSurface().querySelector('[data-part="R1"]')).not.toBeNull();
    expect(window.circuitSim?.project().parts[0]?.partId).toBe('resistor');
  });

  it('changes a property from the inspector, and refuses a value that is not a number', async () => {
    const user = userEvent.setup();
    render(<App />);
    await placeFromLibrary(user, 'Resistor', 10, 10);
    const inspector = within(screen.getByRole('complementary', { name: 'Inspector' }));

    await user.clear(inspector.getByLabelText('Resistance'));
    await user.type(inspector.getByLabelText('Resistance'), '330{Enter}');
    inspector.getByText('330 Ω');
    expect(window.circuitSim?.project().parts[0]?.props).toEqual({ resistance: 330 });

    await user.clear(inspector.getByLabelText('Resistance'));
    await user.type(inspector.getByLabelText('Resistance'), 'lots');
    inspector.getByText('Enter a number.');
    await user.tab();
    expect(window.circuitSim?.project().parts[0]?.props).toEqual({ resistance: 330 });
    expect(inspector.getByLabelText<HTMLInputElement>('Resistance').value).toBe('330');
  });

  it('draws a wire between two pins and lets its colour be changed', async () => {
    const user = userEvent.setup();
    render(<App />);
    await placeFromLibrary(user, 'Resistor', 10, 10);
    await placeFromLibrary(user, 'Resistor', 10, 30);
    const pinOf = (instanceId: string, pinId: string): [number, number] => {
      const position = window.circuitSim?.pinToClient(instanceId, pinId);
      if (position === null || position === undefined) throw new Error('no such pin');
      return [(position.x - 80) / 5, (position.y - 80) / 5];
    };

    clickBench(...pinOf('R1', '2'));
    within(screen.getByRole('contentinfo')).getByText(/^Click a pin to finish the wire/);
    clickBench(...pinOf('R2', '2'));

    const inspector = within(screen.getByRole('complementary', { name: 'Inspector' }));
    inspector.getByText('R1.2 to R2.2');
    expect(inspector.getByRole('radio', { name: 'Blue' }).getAttribute('aria-checked')).toBe(
      'true',
    );
    await user.click(inspector.getByRole('radio', { name: 'Purple' }));
    expect(window.circuitSim?.project().wires[0]?.color).toBe('#6a1b9a');
    expect(
      benchSurface().querySelector('[data-wire="w1"] polyline.wire')?.getAttribute('stroke'),
    ).toBe('#6a1b9a');
  });

  it('answers the keyboard: R turns, Delete removes, Ctrl+Z and Ctrl+Y undo and redo', async () => {
    const user = userEvent.setup();
    render(<App />);
    await placeFromLibrary(user, 'Resistor', 10, 10);
    const parts = () => window.circuitSim?.project().parts ?? [];

    await user.keyboard('r');
    expect(parts()[0]?.rotation).toBe(90);

    await user.keyboard('{Delete}');
    expect(parts()).toEqual([]);

    await user.keyboard('{Control>}z{/Control}');
    expect(parts()).toHaveLength(1);
    await user.keyboard('{Control>}z{/Control}');
    expect(parts()[0]?.rotation).toBe(0);
    await user.keyboard('{Control>}y{/Control}');
    expect(parts()[0]?.rotation).toBe(90);

    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(parts()[0]?.rotation).toBe(0);
    await user.click(screen.getByRole('button', { name: 'Redo' }));
    expect(parts()[0]?.rotation).toBe(90);
  });

  it('leaves the keys alone while the user is typing in a field', async () => {
    const user = userEvent.setup();
    render(<App />);
    await placeFromLibrary(user, 'Resistor', 10, 10);

    await user.type(screen.getByRole('searchbox'), 'r');
    await user.keyboard('{Backspace}');

    expect(window.circuitSim?.project().parts[0]?.rotation).toBe(0);
    expect(window.circuitSim?.project().parts).toHaveLength(1);
  });

  it('cancels the part in hand with Escape', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: 'Resistor' }));
    await user.keyboard('{Escape}');
    clickBench(10, 10);

    expect(window.circuitSim?.project().parts).toEqual([]);
    expect(screen.getByRole('button', { name: 'Resistor' }).getAttribute('aria-pressed')).toBe(
      'false',
    );
  });
});

/** Battery, LED and series resistor wired pin to pin, with no breadboard. */
function ledLoop(resistance: number): Project {
  const definitionOf = (partId: string) => {
    const part = lookupPart(partId);
    if (part === undefined) throw new Error(`no part ${partId}`);
    return part.definition;
  };
  let project = createProject('test');
  ({ project } = addPart(project, definitionOf('battery-9v'), { x: -40, y: 20 }));
  ({ project } = addPart(
    project,
    definitionOf('resistor'),
    { x: 10, y: 0 },
    { props: { resistance } },
  ));
  ({ project } = addPart(project, definitionOf('led-5mm-red'), { x: 40, y: 20 }));
  const join = (from: [string, string], to: [string, string]): void => {
    ({ project } = addWire(
      project,
      { instanceId: from[0], pinId: from[1] },
      { instanceId: to[0], pinId: to[1] },
      '#1565c0',
    ));
  };
  join(['BAT1', '+'], ['R1', '1']);
  join(['R1', '2'], ['LED1', 'A']);
  join(['LED1', 'K'], ['BAT1', '-']);
  return project;
}

function glowOf(instanceId: string): number {
  return Number(benchSurface().querySelector(`[id="${instanceId}-glow"]`)?.getAttribute('opacity'));
}

describe('running the circuit', () => {
  it('lights the LED when Run is pressed, holds on Pause, and goes dark on Reset', async () => {
    const user = userEvent.setup();
    render(<App />);
    act(() => {
      useEditorStore.getState().loadProject(ledLoop(1000));
    });
    const status = within(screen.getByRole('contentinfo'));
    expect(glowOf('LED1')).toBe(0);

    await user.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => {
      expect(glowOf('LED1')).toBeGreaterThan(0.25);
    });
    status.getByText(/^Running\. t = \d+\.\d s\. Simulation speed: \d+ %\.$/);
    // (9 V - LED) / 1 kΩ is about 7 mA: the glow is that current, not a guess.
    expect(glowOf('LED1')).toBeCloseTo(
      ((window.circuitSim?.current('LED1', 'A') ?? 0) / 0.02) * 0.85,
      9,
    );
    expect(window.circuitSim?.current('LED1', 'A')).toBeGreaterThan(0.0069);
    expect(window.circuitSim?.current('LED1', 'A')).toBeLessThan(0.0073);

    await user.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => {
      status.getByText(/^Paused\. t = \d+\.\d+ s\.$/);
    });
    const frozen = window.circuitSim?.simulation().time;
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(window.circuitSim?.simulation().time).toBe(frozen);
    expect(glowOf('LED1')).toBeGreaterThan(0.25);
    expect(screen.getByRole('button', { name: 'Resume' })).toBeDefined();

    await user.click(screen.getByRole('button', { name: 'Step' }));
    await waitFor(() => {
      expect(window.circuitSim?.simulation().time).toBeCloseTo((frozen ?? 0) + 0.001, 9);
    });

    await user.click(screen.getByRole('button', { name: 'Reset' }));
    status.getByText('Stopped. Press Run to power the circuit.');
    expect(glowOf('LED1')).toBe(0);
    expect(window.circuitSim?.current('LED1', 'A')).toBeNull();
  });

  it('shows live voltage, current and power in the inspector while it runs', async () => {
    const user = userEvent.setup();
    render(<App />);
    act(() => {
      useEditorStore.getState().loadProject(ledLoop(1000));
      useEditorStore.setState({ selectedParts: new Set(['R1']) });
    });
    const inspector = within(screen.getByRole('complementary', { name: 'Inspector' }));
    expect(inspector.queryByRole('columnheader', { name: 'V' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Run' }));

    await waitFor(() => {
      inspector.getByText(/^Dissipating 5\d(\.\d+)? mW\.$/);
    });
    inspector.getByRole('columnheader', { name: 'V' });
    const row = within(inspector.getByRole('row', { name: /Lead 1/ }));
    row.getByText(/^8\.9\d V$/);
    row.getByText(/^7\.\d+ mA$/);
  });

  it('lists what goes wrong while it runs under Problems', async () => {
    const user = userEvent.setup();
    render(<App />);
    act(() => {
      useEditorStore.getState().loadProject(ledLoop(47));
    });
    screen.getByText(/^No problems found in the wiring\./);

    await user.click(screen.getByRole('button', { name: 'Run' }));

    const problems = within(await screen.findByRole('list', { name: 'Problems' }));
    await waitFor(() => {
      expect(window.circuitSim?.simulation().issues).toContain('LED-OVERCURRENT');
    });
    const led = problems.getByText(/^Error: .*\(LED1\)$/);
    // The explanation carries the measured value.
    expect(led.closest('li')?.textContent).toMatch(/\d+(\.\d+)? mA/);
    within(screen.getByRole('contentinfo')).getByText(/problems?: see Problems\./);
  });

  it('starts the circuit afresh when its wiring is changed while it runs', async () => {
    const user = userEvent.setup();
    render(<App />);
    act(() => {
      useEditorStore.getState().loadProject(ledLoop(1000));
    });
    await user.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => {
      expect(glowOf('LED1')).toBeGreaterThan(0.25);
    });

    // Cut the loop: delete the wire back to the battery.
    act(() => {
      useEditorStore.setState({ selectedWires: new Set(['w3']), selectedParts: new Set() });
      useEditorStore.getState().deleteSelection();
    });

    await waitFor(() => {
      expect(glowOf('LED1')).toBeLessThan(0.001);
    });
    expect(window.circuitSim?.simulation().status).toBe('running');
  });
});

describe('controls of a part', () => {
  it('turns a potentiometer from the inspector, and the knob in the drawing follows', async () => {
    const user = userEvent.setup();
    render(<App />);
    await placeFromLibrary(user, 'Potentiometer', 20, 20);
    const knob = () => benchSurface().querySelector('[id="RV1-knob"]')?.getAttribute('transform');
    expect(knob()).toBe('rotate(0 49.5 42)');

    const slider = within(
      screen.getByRole('complementary', { name: 'Inspector' }),
    ).getByRole<HTMLInputElement>('slider', { name: 'Position' });
    fireEvent.change(slider, { target: { value: '1' } });

    expect(window.circuitSim?.project().parts[0]?.controlValues).toEqual({ position: 1 });
    expect(knob()).toBe('rotate(135 49.5 42)');
    // Operating a part is not an edit.
    await user.keyboard('{Control>}z{/Control}');
    expect(window.circuitSim?.project().parts).toEqual([]);
  });

  it('turns the knob by dragging it on the bench, without moving the part', async () => {
    const user = userEvent.setup();
    render(<App />);
    await placeFromLibrary(user, 'Potentiometer', 20, 20);
    const position = window.circuitSim?.project().parts[0]?.position;
    const knob = benchSurface().querySelector('[id="RV1-knob"]')?.firstElementChild;
    if (knob === null || knob === undefined) throw new Error('the knob is not drawn');
    expect(
      benchSurface().querySelector('[id="RV1-knob"]')?.classList.contains('part-control'),
    ).toBe(true);

    fireEvent.pointerDown(knob, {
      clientX: 200,
      clientY: 200,
      pointerId: 1,
      button: 0,
      buttons: 1,
    });
    fireEvent.pointerMove(knob, { clientX: 240, clientY: 200, pointerId: 1, buttons: 1 });
    expect(window.circuitSim?.project().parts[0]?.controlValues).toEqual({ position: 0.75 });
    fireEvent.pointerUp(knob, { clientX: 240, clientY: 200, pointerId: 1, button: 0, buttons: 0 });

    expect(window.circuitSim?.project().parts[0]?.position).toEqual(position);
    expect(window.circuitSim?.editor().mode.kind).toBe('idle');
  });

  it('presses a push button for as long as the pointer is held on its cap', async () => {
    const user = userEvent.setup();
    render(<App />);
    await placeFromLibrary(user, 'Push button 6 mm', 20, 20);
    const cap = benchSurface().querySelector('[id="SW1-cap"]');
    if (cap === null) throw new Error('the cap is not drawn');
    const pressed = () => window.circuitSim?.project().parts[0]?.controlValues;

    fireEvent.pointerDown(cap, { clientX: 180, clientY: 180, pointerId: 1, button: 0, buttons: 1 });
    expect(pressed()).toEqual({ pressed: true });
    fireEvent.pointerUp(cap, { clientX: 180, clientY: 180, pointerId: 1, button: 0, buttons: 0 });
    expect(pressed()).toEqual({});

    // The inspector's button does the same with the keyboard.
    const hold = within(screen.getByRole('complementary', { name: 'Inspector' })).getByRole(
      'button',
      { name: 'Pressed: hold to press' },
    );
    fireEvent.keyDown(hold, { key: ' ' });
    expect(pressed()).toEqual({ pressed: true });
    fireEvent.keyUp(hold, { key: ' ' });
    expect(pressed()).toEqual({});
  });
});

describe('overlays and probes', () => {
  it('colours the wires by voltage while the circuit runs', async () => {
    const user = userEvent.setup();
    render(<App />);
    act(() => {
      useEditorStore.getState().loadProject(ledLoop(1000));
    });
    const strokes = () =>
      [...benchSurface().querySelectorAll('[data-wire] polyline.wire')].map((wire) =>
        wire.getAttribute('stroke'),
      );
    const tools = within(screen.getByRole('group', { name: 'Wire overlay' }));

    await user.click(tools.getByRole('button', { name: 'Voltage' }));
    // Not running: nothing to colour by, and the bench says so.
    expect(strokes()).toEqual(['#1565c0', '#1565c0', '#1565c0']);
    screen.getByText('Run the circuit to see it.');

    await user.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => {
      // About 9 V, about 1.8 V, and 0 V on a 10 V scale.
      expect(strokes()).toEqual([
        '#ca3839',
        expect.stringMatching(/^#8[0-9a-f]7[0-9a-f]7[0-9a-f]$/),
        '#7d8790',
      ]);
    });
    screen.getByRole('img', { name: 'Voltage scale from minus 10 to plus 10 volts' });

    await user.click(tools.getByRole('button', { name: 'Colours' }));
    expect(strokes()).toEqual(['#1565c0', '#1565c0', '#1565c0']);
  });

  it('draws flow marks on the wires for the current overlay', async () => {
    const user = userEvent.setup();
    render(<App />);
    act(() => {
      useEditorStore.getState().loadProject(ledLoop(1000));
    });
    await user.click(
      within(screen.getByRole('group', { name: 'Wire overlay' })).getByRole('button', {
        name: 'Current',
      }),
    );
    expect(benchSurface().querySelectorAll('[data-flow]')).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Run' }));

    await waitFor(() => {
      expect(benchSurface().querySelectorAll('[data-flow]')).toHaveLength(3);
    });
    screen.getByText(/^Marks move 10 mm\/s for every 10 mA/);
  });

  it('pins a voltage probe on a pin and a current probe on a wire', async () => {
    const user = userEvent.setup();
    render(<App />);
    act(() => {
      useEditorStore.getState().loadProject(ledLoop(1000));
    });
    const at = (instanceId: string, pinId: string): [number, number] => {
      const position = window.circuitSim?.pinToClient(instanceId, pinId);
      if (position === null || position === undefined) throw new Error('no such pin');
      return [(position.x - 80) / 5, (position.y - 80) / 5];
    };
    const [x1, y1] = at('R1', '2');
    const [x2, y2] = at('LED1', 'A');

    await user.click(screen.getByRole('button', { name: /^Probe/ }));
    clickBench(...at('BAT1', '+'));
    clickBench((x1 + x2) / 2, (y1 + y2) / 2);
    // The probe tool did not start a wire or select anything.
    expect(window.circuitSim?.editor().mode.kind).toBe('idle');
    expect(window.circuitSim?.project().wires).toHaveLength(3);
    screen.getByRole('status', { name: 'Probe on BAT1.+' });
    expect(screen.getByRole('status', { name: 'Probe on wire w2' }).textContent).toBe('—');

    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: /^Probe/ }).getAttribute('aria-pressed')).toBe(
      'false',
    );
    await user.click(screen.getByRole('button', { name: 'Run' }));

    await waitFor(() => {
      expect(screen.getByRole('status', { name: 'Probe on BAT1.+' }).textContent).toMatch(
        /^8\.9\d V$/,
      );
    });
    expect(screen.getByRole('status', { name: 'Probe on wire w2' }).textContent).toMatch(
      /^7\.\d+ mA$/,
    );

    await user.click(screen.getByRole('button', { name: 'Remove the probe on wire w2' }));
    expect(screen.queryByRole('status', { name: 'Probe on wire w2' })).toBeNull();
  });
});

describe('project', () => {
  it('renames the project from the top bar', async () => {
    const user = userEvent.setup();
    render(<App />);
    const name = screen.getByRole<HTMLInputElement>('textbox', { name: 'Project name' });
    expect(name.value).toBe('Untitled project');

    await user.clear(name);
    await user.type(name, 'Blink{Enter}');

    expect(window.circuitSim?.project().name).toBe('Blink');
    expect(name.value).toBe('Blink');
  });

  it('asks before a new project clears a bench with parts on it', async () => {
    const user = userEvent.setup();
    render(<App />);
    await placeFromLibrary(user, 'Resistor', 10, 10);
    const first = window.circuitSim?.project().id;

    await user.click(screen.getByRole('button', { name: 'New project' }));
    const dialog = within(screen.getByRole('alertdialog', { name: 'Start a new project?' }));
    await user.click(dialog.getByRole('button', { name: 'Keep working' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(window.circuitSim?.project().parts).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'New project' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(window.circuitSim?.project().parts).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'New project' }));
    await user.click(screen.getByRole('button', { name: 'Start new project' }));
    expect(window.circuitSim?.project().parts).toEqual([]);
    expect(window.circuitSim?.project().id).not.toBe(first);
    screen.getByText('The bench is empty');
  });

  it('starts a new project at once when there is nothing to lose', async () => {
    const user = userEvent.setup();
    render(<App />);
    const first = window.circuitSim?.project().id;

    await user.click(screen.getByRole('button', { name: 'New project' }));

    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(window.circuitSim?.project().id).not.toBe(first);
  });

  it('opens a project file, and explains one it cannot read', async () => {
    const user = userEvent.setup();
    render(<App />);
    await placeFromLibrary(user, 'LED 5 mm Red', 10, 10);
    const saved = projectFileText(useEditorStore.getState().project);
    startNewProject();

    act(() => {
      expect(openProjectFromText('{ "id": ', 'broken.circuit.json')).toBe(false);
    });
    const notice = within(screen.getByRole('alert'));
    notice.getByText(/^broken\.circuit\.json could not be opened\. The file is not valid JSON/);
    await user.click(notice.getByRole('button', { name: 'Dismiss message' }));
    expect(screen.queryByRole('alert')).toBeNull();

    act(() => {
      expect(openProjectFromText(saved, 'led.circuit.json')).toBe(true);
    });
    expect(window.circuitSim?.project().parts.map((part) => part.instanceId)).toEqual(['LED1']);
    expect(benchSurface().querySelector('[data-part="LED1"]')).not.toBeNull();
  });
});

describe('bench views', () => {
  it('switches between the 2D and the 3D view, and says so when 3D cannot be shown', async () => {
    const user = userEvent.setup();
    // jsdom cannot give out a WebGL context; a browser without one behaves the same.
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    render(<App />);
    const views = within(screen.getByRole('group', { name: 'Bench view' }));
    expect(views.getByRole('button', { name: '2D' }).getAttribute('aria-pressed')).toBe('true');

    await user.click(views.getByRole('button', { name: '3D' }));

    // The 3D view is loaded on demand: on a cold machine that takes a few seconds.
    await screen.findByText('The 3D view is not available', {}, { timeout: 15_000 });
    expect(views.getByRole('button', { name: '3D' }).getAttribute('aria-pressed')).toBe('true');
    screen.getByRole('main', { name: 'Canvas' });

    await user.click(views.getByRole('button', { name: '2D' }));
    expect(benchSurface().tagName.toLowerCase()).toBe('svg');
    getContext.mockRestore();
  }, 20_000);
});

describe('bottom tool tabs', () => {
  function selectedTabName(): string | null {
    return screen.getByRole('tab', { selected: true }).textContent;
  }

  it('offers the four tools and starts on Problems', () => {
    render(<App />);

    const tabs = screen.getAllByRole('tab').map((tab) => tab.textContent);
    expect(tabs).toEqual(['Problems', 'Serial Monitor', 'Code', 'Scope']);
    expect(selectedTabName()).toBe('Problems');
    expect(screen.getByRole('tabpanel', { name: 'Problems' }).textContent).toContain(
      'No problems found in the wiring.',
    );
  });

  it('switches the panel when a tab is clicked', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('tab', { name: 'Scope' }));

    expect(selectedTabName()).toBe('Scope');
    expect(screen.getByRole('tabpanel', { name: 'Scope' }).textContent).toContain(
      'No oscilloscope is connected',
    );
  });

  it('moves between tabs with the arrow, Home and End keys, wrapping at the ends', async () => {
    const user = userEvent.setup();
    render(<App />);

    screen.getByRole('tab', { name: 'Problems' }).focus();

    await user.keyboard('{ArrowRight}');
    expect(selectedTabName()).toBe('Serial Monitor');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Serial Monitor' }));

    await user.keyboard('{End}');
    expect(selectedTabName()).toBe('Scope');

    await user.keyboard('{ArrowRight}');
    expect(selectedTabName()).toBe('Problems');

    await user.keyboard('{ArrowLeft}');
    expect(selectedTabName()).toBe('Scope');

    await user.keyboard('{Home}');
    expect(selectedTabName()).toBe('Problems');
  });

  it('keeps only the selected tab in the Tab order', () => {
    render(<App />);

    const tabStops = screen.getAllByRole('tab').map((tab) => tab.tabIndex);
    expect(tabStops).toEqual([0, -1, -1, -1]);
  });
});

describe('theme switch', () => {
  it('toggles between light and dark and remembers the choice', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: 'Switch to dark theme' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');

    await user.click(screen.getByRole('button', { name: 'Switch to light theme' }));
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
  });
});
