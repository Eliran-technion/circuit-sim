/**
 * The instruments as the user meets them (SPEC 13): their displays on the bench and in
 * the inspector, their knobs, and the oscilloscope under the Scope tab.
 */
import type { Scalar } from '@circuit-sim/parts';
import { addPart, addWire, createProject, setPartControl, type Project } from '@circuit-sim/sim';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from './App.tsx';
import { lookupPart } from './library/catalog.ts';
import { useEditorStore } from './state/editor-store.ts';
import { useScopeStore } from './state/scope-store.ts';

interface Placed {
  readonly partId: string;
  readonly props?: Record<string, Scalar>;
  readonly controls?: Record<string, Scalar>;
}

/** Parts on the bench, wired pin to pin. */
function bench(parts: readonly Placed[], wires: readonly [string, string][]): Project {
  let project = createProject('test');
  parts.forEach((placed, index) => {
    const part = lookupPart(placed.partId);
    if (part === undefined) throw new Error(`no part ${placed.partId}`);
    const added = addPart(
      project,
      part.definition,
      { x: 90 * index, y: 0 },
      placed.props === undefined ? {} : { props: placed.props },
    );
    project = added.project;
    for (const [controlId, value] of Object.entries(placed.controls ?? {})) {
      project = setPartControl(project, added.instanceId, controlId, value, lookupPart);
    }
  });
  const ref = (key: string) => {
    const [instanceId = '', pinId = ''] = key.split('.');
    return { instanceId, pinId };
  };
  for (const [from, to] of wires) {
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

const textOf = (id: string): string => document.querySelector(`[id="${id}"]`)?.textContent ?? '';
const inspector = () => within(screen.getByRole('complementary', { name: 'Inspector' }));
const run = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: 'Run' }));
};

describe('bench power supply', () => {
  const supplyAndLed = (): Project =>
    bench(
      [
        { partId: 'bench-supply' },
        { partId: 'resistor', props: { resistance: 330 } },
        { partId: 'led-5mm-red' },
      ],
      [
        ['PS1.+', 'R1.1'],
        ['R1.2', 'LED1.A'],
        ['LED1.K', 'PS1.-'],
      ],
    );

  it('has a blank display until the circuit runs, then shows volts, amps and its mode', async () => {
    const user = userEvent.setup();
    render(<App />);
    open(supplyAndLed(), 'PS1');
    expect([textOf('PS1-volts'), textOf('PS1-amps'), textOf('PS1-mode')]).toEqual(['', '', '']);
    expect(inspector().queryByRole('status', { name: 'Display' })).toBeNull();

    await run(user);

    await waitFor(() => {
      expect(textOf('PS1-volts')).toBe('5.00 V');
    });
    // (5 V - about 1.85 V) / 330 Ω is 9.5 mA, which the display rounds to the milliampere.
    expect(textOf('PS1-amps')).toBe('0.010 A');
    expect(textOf('PS1-mode')).toBe('CV');
    expect(inspector().getByRole('status', { name: 'Display' }).textContent).toMatch(
      /^5\.00 V {2}0\.010 A {2}CV$/,
    );

    await user.click(screen.getByRole('button', { name: 'Reset' }));
    expect(textOf('PS1-volts')).toBe('');
  });

  it('follows its knobs: an exact voltage, a current limit that takes over, the output switch', async () => {
    const user = userEvent.setup();
    render(<App />);
    open(supplyAndLed(), 'PS1');
    await run(user);
    await waitFor(() => {
      expect(textOf('PS1-mode')).toBe('CV');
    });

    // Typed exactly, not dragged.
    fireEvent.change(inspector().getByRole('spinbutton', { name: 'Voltage: exact value' }), {
      target: { value: '12.5' },
    });
    await waitFor(() => {
      expect(textOf('PS1-volts')).toBe('12.50 V');
    });
    expect(window.circuitSim?.project().parts[0]?.controlValues).toEqual({ voltage: 12.5 });

    // A limit below what the LED would take: constant current.
    fireEvent.change(inspector().getByRole('slider', { name: 'Current limit' }), {
      target: { value: '0.01' },
    });
    // The display averages over 50 ms: it settles on the limit.
    await waitFor(() => {
      expect(textOf('PS1-amps')).toBe('0.010 A');
    });
    expect(textOf('PS1-mode')).toBe('CC');
    expect(window.circuitSim?.current('LED1', 'A')).toBeCloseTo(0.01, 6);

    await user.click(inspector().getByRole('checkbox', { name: 'Output on' }));
    await waitFor(() => {
      expect(textOf('PS1-amps')).toBe('0.000 A');
    });
    expect(textOf('PS1-mode')).toBe('OFF');
  });
});

describe('multimeter', () => {
  it('shows the reading that goes with its function, which is chosen by name', async () => {
    const user = userEvent.setup();
    render(<App />);
    open(
      bench(
        [{ partId: 'resistor', props: { resistance: 4700 } }, { partId: 'multimeter' }],
        [
          ['DMM1.V', 'R1.1'],
          ['R1.2', 'DMM1.COM'],
        ],
      ),
      'DMM1',
    );
    await run(user);
    await waitFor(() => {
      expect(textOf('DMM1-reading')).toBe('0.000 V');
    });
    expect(textOf('DMM1-function')).toBe('DC voltage');

    await user.selectOptions(inspector().getByRole('combobox', { name: 'Function' }), 'Resistance');

    await waitFor(() => {
      expect(textOf('DMM1-reading')).toBe('4.700 kΩ');
    });
    expect(textOf('DMM1-function')).toBe('Resistance');
    expect(inspector().getByRole('status', { name: 'Display' }).textContent).toBe(
      '4.700 kΩ  (Resistance)',
    );
    // The dial on the drawing has turned with it.
    expect(document.querySelector('[id="DMM1-dial"]')?.getAttribute('transform')).toBe(
      'rotate(25 230 400)',
    );

    await user.selectOptions(inspector().getByRole('combobox', { name: 'Function' }), 'Continuity');
    await waitFor(() => {
      expect(textOf('DMM1-reading')).toBe('OPEN');
    });
  });

  it('reads OL with nothing between its probes', async () => {
    const user = userEvent.setup();
    render(<App />);
    open(bench([{ partId: 'multimeter', controls: { mode: 'ohm' } }], []), 'DMM1');

    await run(user);

    await waitFor(() => {
      expect(textOf('DMM1-reading')).toBe('OL');
    });
  });
});

describe('oscilloscope', () => {
  const lowPass = (): Project =>
    bench(
      [
        { partId: 'signal-generator', controls: { frequency: 159, amplitude: 2 } },
        { partId: 'resistor', props: { resistance: 1000 } },
        { partId: 'capacitor-ceramic', props: { capacitance: 1e-6 } },
        { partId: 'oscilloscope' },
      ],
      [
        ['FG1.OUT', 'R1.1'],
        ['R1.2', 'C1.1'],
        ['C1.2', 'FG1.GND'],
        ['OSC1.CH1', 'R1.1'],
        ['OSC1.CH2', 'C1.1'],
        ['OSC1.GND', 'FG1.GND'],
      ],
    );
  const measured = (cell: string): number =>
    Number(document.querySelector(`[data-measure="${cell}"]`)?.getAttribute('data-value'));

  it('says what to do when there is none on the bench', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('tab', { name: 'Scope' }));

    screen.getByText(/^No oscilloscope is connected\. Put one on the bench/);
  });

  it('shows the generator, measures both channels, and holds the screen when asked', async () => {
    const user = userEvent.setup();
    render(<App />);
    open(lowPass());
    await user.click(screen.getByRole('tab', { name: 'Scope' }));
    screen.getByText('The circuit is not running: press Run to see the traces.');
    screen.getByRole('img', {
      name: 'Oscilloscope screen of OSC1: showing CH1, CH2, 1 ms per division',
    });
    expect(textOf('FG1-line1')).toBe('');

    await run(user);

    await waitFor(
      () => {
        expect(measured('CH2-frequency')).toBeCloseTo(159, 0);
      },
      { timeout: 4000 },
    );
    screen.getByText('Triggered.');
    // At the cutoff of 1 kΩ and 1 µF the output is 1/√2 of the input.
    expect(measured('CH2-peakToPeak') / measured('CH1-peakToPeak')).toBeCloseTo(Math.SQRT1_2, 2);
    expect(measured('CH1-duty')).toBeCloseTo(0.5, 2);
    expect(textOf('FG1-line1')).toBe('159 Hz');
    expect(textOf('FG1-line2')).toBe('Sine 2 Vp');
    const table = within(screen.getByRole('table', { name: 'Measurements' }));
    expect(table.getAllByRole('row')).toHaveLength(3);

    // A channel switched off leaves the table; a time base changed is on the screen's label.
    await user.click(screen.getByRole('checkbox', { name: 'CH2' }));
    expect(table.getAllByRole('row')).toHaveLength(2);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Time per division' }), '5 ms');
    screen.getByRole('img', {
      name: 'Oscilloscope screen of OSC1: showing CH1, 5 ms per division',
    });

    // Held, the screen keeps what it shows while the circuit runs on.
    await user.click(screen.getByRole('button', { name: 'Hold screen' }));
    const held = useScopeStore.getState().screens.OSC1;
    const time = window.circuitSim?.simulation().time ?? 0;
    await waitFor(() => {
      expect(window.circuitSim?.simulation().time).toBeGreaterThan(time + 0.05);
    });
    expect(useScopeStore.getState().screens.OSC1).toBe(held);
    screen.getByText(/^Held\./);
    await user.click(screen.getByRole('button', { name: 'Run screen' }));
    await waitFor(() => {
      expect(useScopeStore.getState().screens.OSC1).not.toBe(held);
    });

    // Reset empties the screen.
    await user.click(screen.getByRole('button', { name: 'Reset' }));
    expect(useScopeStore.getState().screens.OSC1).toBeUndefined();
    expect(
      screen.queryByRole('table', { name: 'Measurements' })?.querySelectorAll('td'),
    ).toHaveLength(7);
    expect(Number.isNaN(measured('CH1-frequency')) || measured('CH1-frequency') === 0).toBe(true);
  });

  it('reads time and voltage off its cursors', async () => {
    const user = userEvent.setup();
    render(<App />);
    open(lowPass());
    await user.click(screen.getByRole('tab', { name: 'Scope' }));
    await run(user);
    await waitFor(
      () => {
        expect(measured('CH1-frequency')).toBeCloseTo(159, 0);
      },
      { timeout: 4000 },
    );

    await user.selectOptions(screen.getByRole('combobox', { name: 'Cursors' }), 'Time');

    const cursors = (): string => document.querySelector('.scope__cursors')?.textContent ?? '';
    // The cursors start at 30 % and 70 % of a screen of 10 ms.
    await waitFor(() => {
      expect(cursors()).toMatch(/Cursors: A 3 ms, B 7 ms, between them 4 ms \(250 Hz\)\. CH1: /);
    });

    await user.selectOptions(screen.getByRole('combobox', { name: 'Cursors' }), 'Voltage');
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'CH1: volts per division' }),
      '2 V/div',
    );

    // 30 % and 70 % of eight divisions of 2 V around the middle: -3.2 V and +3.2 V.
    await waitFor(() => {
      expect(cursors()).toBe(' Cursors: A -3.2 V, B 3.2 V, B − A 6.4 V (on the scale of CH1).');
    });
  });
});
