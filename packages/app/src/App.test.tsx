import { PART_SCHEMA_VERSION } from '@circuit-sim/parts';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App.tsx';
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

  it('keeps the simulation controls disabled while there is no engine', () => {
    render(<App />);

    const transport = within(screen.getByRole('group', { name: 'Simulation' }));
    for (const name of ['Run', 'Pause', 'Reset']) {
      expect(transport.getByRole<HTMLButtonElement>('button', { name }).disabled).toBe(true);
    }
  });
});

describe('part library panel', () => {
  it('lists every built-in part under its category', () => {
    render(<App />);

    const library = within(screen.getByRole('complementary', { name: 'Part library' }));
    expect(library.getAllByRole('button')).toHaveLength(19);
    const passive = within(library.getByRole('list', { name: 'Passive' }));
    expect(passive.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Ceramic capacitor',
      'Electrolytic capacitor',
      'Inductor',
      'Potentiometer',
      'Resistor',
    ]);
    library.getByRole('list', { name: 'Breadboards' });
    // Categories with nothing in them yet are not shown.
    expect(library.queryByRole('list', { name: 'Sensors' })).toBeNull();
  });

  it('filters the parts as the user types, ignoring case', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.type(screen.getByRole('searchbox', { name: 'Search the part library' }), 'ZENER');

    const library = within(screen.getByRole('complementary', { name: 'Part library' }));
    expect(library.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'BZX55C5V1 zener diode, 5.1 V',
    ]);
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

    await screen.findByText('The 3D view is not available');
    expect(views.getByRole('button', { name: '3D' }).getAttribute('aria-pressed')).toBe('true');
    screen.getByRole('main', { name: 'Canvas' });

    await user.click(views.getByRole('button', { name: '2D' }));
    expect(benchSurface().tagName.toLowerCase()).toBe('svg');
    getContext.mockRestore();
  });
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
      'No checks have run',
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
