/**
 * Microcontroller boards as the user meets them (SPEC 7): the Code tab, the Serial
 * Monitor, and the board's section of the Inspector with its pin panel.
 */
import { addPart, addWire, createProject, type Project } from '@circuit-sim/sim';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
// Blink as arduino-cli compiled it for the browser tests.
import BLINK from '../../../e2e/fixtures/firmware/blink/blink.hex?raw';
import { App } from './App.tsx';
import { SERVICE_MISSING } from './firmware/build-client.ts';
import { lookupPart } from './library/catalog.ts';
import { useEditorStore } from './state/editor-store.ts';

/** An Uno with an LED and its resistor from D13 to ground. */
function unoWithLed(): Project {
  let project = createProject('test');
  for (const [index, partId] of ['arduino-uno-r3', 'resistor', 'led-5mm-red'].entries()) {
    const part = lookupPart(partId);
    if (part === undefined) throw new Error(`no part ${partId}`);
    project = addPart(project, part.definition, { x: 90 * index, y: 0 }).project;
  }
  const ref = (key: string) => {
    const [instanceId = '', pinId = ''] = key.split('.');
    return { instanceId, pinId };
  };
  for (const [from, to] of [
    ['U1.D13', 'R1.1'],
    ['R1.2', 'LED1.A'],
    ['LED1.K', 'U1.GND1'],
  ] as const) {
    project = addWire(project, ref(from), ref(to), '#1565c0').project;
  }
  return project;
}

function open(project: Project, selected?: string): void {
  act(() => {
    useEditorStore.getState().loadProject(project);
    if (selected !== undefined) useEditorStore.setState({ selectedParts: new Set([selected]) });
  });
}

const bottom = () => within(screen.getByRole('tabpanel'));
const inspector = () => within(screen.getByRole('complementary', { name: 'Inspector' }));

function uploadProgram(name: string, text: string): void {
  fireEvent.change(screen.getByLabelText('Compiled program file'), {
    target: { files: [new File([text], name)] },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the Code tab', () => {
  it('says so when there is no board to write code for', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole('tab', { name: 'Code' }));

    expect(bottom().getByText(/There is no microcontroller board on the bench/)).toBeTruthy();
  });

  it('runs an uploaded program, and its Serial output shows in the Serial Monitor', async () => {
    const user = userEvent.setup();
    render(<App />);
    open(unoWithLed());
    await user.click(screen.getByRole('tab', { name: 'Code' }));
    expect(bottom().getByText('U1 (Arduino Uno R3)')).toBeTruthy();
    expect(bottom().getByRole('status').textContent).toMatch(/^No program yet/);

    uploadProgram('blink.hex', BLINK);
    await waitFor(() => {
      expect(bottom().getByRole('status').textContent).toBe(
        'The board runs blink.hex (1966 bytes), an uploaded file.',
      );
    });
    expect(useEditorStore.getState().project.firmware).toMatchObject({
      mode: 'program',
      board: 'U1',
      program: { name: 'blink.hex', hex: BLINK },
    });

    await user.click(screen.getByRole('tab', { name: 'Serial Monitor' }));
    expect(bottom().getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true);
    await user.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => {
      expect(bottom().getByLabelText('Serial output of U1').textContent).toBe('blink started\r\n');
    });
    expect(bottom().getByRole('button', { name: 'Send' })).toHaveProperty('disabled', false);
    await user.click(bottom().getByRole('button', { name: 'Clear' }));
    expect(bottom().getByLabelText('Serial output of U1').textContent).not.toContain('blink');
    await user.click(screen.getByRole('button', { name: 'Reset' }));
  });

  it('refuses a file that is not a program, and says why', async () => {
    const user = userEvent.setup();
    render(<App />);
    open(unoWithLed());
    await user.click(screen.getByRole('tab', { name: 'Code' }));

    uploadProgram('notes.hex', ':10000000FFFFFFFF\n');
    await waitFor(() => {
      expect(bottom().getByRole('alert').textContent).toMatch(/^notes\.hex cannot be used: /);
    });
    expect(useEditorStore.getState().project.firmware.program).toBeUndefined();
  });

  it('tells how to start the build service when it is not running', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    );
    const user = userEvent.setup();
    render(<App />);
    open(unoWithLed());
    await user.click(screen.getByRole('tab', { name: 'Code' }));

    await user.click(bottom().getByRole('button', { name: 'Build' }));
    await waitFor(() => {
      expect(bottom().getByRole('alert').textContent).toBe(SERVICE_MISSING);
    });

    // Another project opened: the message was about the last one, and goes with it.
    open({ ...unoWithLed(), id: 'another' });
    expect(bottom().queryByRole('alert')).toBeNull();
  });

  it('keeps the program the service built, and knows when the code has changed since', async () => {
    const fetcher = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ ok: true, hex: BLINK, log: '', messages: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    vi.stubGlobal('fetch', fetcher);
    const user = userEvent.setup();
    render(<App />);
    open(unoWithLed());
    await user.click(screen.getByRole('tab', { name: 'Code' }));

    await user.click(bottom().getByRole('button', { name: 'Build' }));
    await waitFor(() => {
      expect(bottom().getAllByRole('status')[0]?.textContent).toBe(
        'The board runs this code, built: 1966 bytes of flash.',
      );
    });
    expect(fetcher).toHaveBeenCalledWith('http://127.0.0.1:3220/build', expect.anything());

    fireEvent.change(bottom().getByLabelText('Code: sketch.ino'), {
      target: { value: 'void setup() {}\nvoid loop() {}\n' },
    });
    expect(bottom().getAllByRole('status')[0]?.textContent).toMatch(
      /^The code has changed since it was built/,
    );
  });

  it('saves the starting sketch when scripted mode is chosen, so that it runs as shown', async () => {
    const user = userEvent.setup();
    render(<App />);
    open(unoWithLed());
    await user.click(screen.getByRole('tab', { name: 'Code' }));

    await user.selectOptions(bottom().getByLabelText('Runs'), 'scripted');
    expect(bottom().getByText('Scripted mode — not real firmware')).toBeTruthy();
    const { firmware } = useEditorStore.getState().project;
    expect(firmware.mode).toBe('scripted');
    expect(firmware.files.map((file) => file.name)).toEqual(['sketch.js']);
    expect(firmware.files[0]?.content).toContain('await delay(500)');
  });
});

describe('the board in the Inspector', () => {
  it('offers its Code and Serial Monitor, and a pin panel while it has no program', async () => {
    const user = userEvent.setup();
    render(<App />);
    open(unoWithLed(), 'U1');

    const board = within(inspector().getByRole('region', { name: 'Board' }));
    expect(board.getByRole('status').textContent).toBe(
      'No code runs on this board: set each pin by hand below.',
    );
    await user.click(board.getByRole('button', { name: 'Serial Monitor' }));
    expect(screen.getByRole('tab', { name: 'Serial Monitor' }).getAttribute('aria-selected')).toBe(
      'true',
    );

    await user.selectOptions(board.getByLabelText('D13 mode'), 'output');
    await user.click(board.getByRole('button', { name: 'D13 level' }));
    expect(useEditorStore.getState().project.parts[0]?.controlValues).toEqual({
      'panel:D13.mode': 'output',
      'panel:D13.level': true,
    });

    await user.click(screen.getByRole('button', { name: 'Run' }));
    // The LED lights from the pin, set high by hand: (5 V - 1.85 V) through the 1 kΩ the
    // resistor has by default. The panel reads the pin back.
    await waitFor(() => {
      expect(board.getByRole('row', { name: /^D13/ }).textContent).toMatch(/HIGH$/);
    });
    expect(window.circuitSim?.current('LED1', 'A')).toBeCloseTo(0.00315, 4);
    await user.click(screen.getByRole('button', { name: 'Reset' }));

    act(() => {
      useEditorStore.getState().setFirmware({
        files: [],
        mode: 'program',
        board: 'U1',
        program: { name: 'blink.hex', hex: BLINK },
      });
    });
    expect(board.getByRole('status').textContent).toBe('Runs the compiled program blink.hex.');
    expect(board.queryByRole('table', { name: 'Pin panel' })).toBeNull();
    expect(board.getByRole('button', { name: 'Reset board' })).toHaveProperty('disabled', true);
  });
});
