/**
 * The rule check as the user meets it (SPEC 10 and 11): the Problems panel, the marks on
 * the bench, the question before a run, and a part that burns.
 */
import { addPart, addWire, createProject, type Project } from '@circuit-sim/sim';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from './App.tsx';
import { lookupPart } from './library/catalog.ts';
import { useEditorStore } from './state/editor-store.ts';
import { useSimStore } from './state/sim-store.ts';
import { useUiStore } from './state/ui-store.ts';

/** Battery, resistor and LED wired pin to pin. With 1 Ω the LED is as good as bare. */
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
    // A resistor that can take the heat: it is the LED that is under test.
    { props: { resistance, powerRating: 5 } },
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

function open(project: Project): void {
  act(() => {
    useEditorStore.getState().loadProject(project);
  });
}

const problemList = () => within(screen.getByRole('list', { name: 'Problems' }));
const ledBody = () => document.querySelector('[id="LED1-body"]');

describe('the wiring check', () => {
  it('finds an LED without a resistor as soon as it is wired, without a run', async () => {
    render(<App />);
    open(ledLoop(1));

    const entry = await screen.findByText(
      'Error: Nothing limits the current through the diode (LED1)',
    );
    const row = entry.closest('li');
    expect(row?.dataset).toMatchObject({
      severity: 'error',
      state: 'wiring',
      rule: 'LED-NO-SERIES-RESISTANCE',
    });
    expect(row?.textContent).toContain('In the wiring');
    expect(row?.textContent).toContain(
      'LED1 (LED 5 mm Red) sits across 9 V with only 2.7 Ω in series.',
    );
    expect(row?.textContent).toContain('Measured 2.7 Ω; the limit is 10 Ω.');
    expect(row?.textContent).toContain('Put a resistor in series with LED1.');
    // Counted on the tab and in the panel, and marked on the bench.
    expect(screen.getByRole('tab', { name: /^Problems/ }).textContent).toBe('Problems1');
    screen.getByText('1 error');
    screen.getByRole('button', {
      name: 'LED1: error. Nothing limits the current through the diode',
    });
    expect(window.circuitSim?.simulation()).toMatchObject({
      status: 'stopped',
      wiring: ['LED-NO-SERIES-RESISTANCE'],
    });
  });

  it('withdraws the problem when the edit that fixes it is made', async () => {
    render(<App />);
    open(ledLoop(1));
    await screen.findByRole('list', { name: 'Problems' });

    act(() => {
      useEditorStore.getState().setProperty('R1', 'resistance', 470);
    });

    await screen.findByText(/^No problems found in the wiring\./);
    expect(screen.queryByRole('list', { name: 'Problems' })).toBeNull();
    expect(screen.getByRole('tab', { name: 'Problems' }).textContent).toBe('Problems');
    expect(document.querySelector('.mark')).toBeNull();
  });

  it('shows where a problem is when it is clicked', async () => {
    const user = userEvent.setup();
    render(<App />);
    open(ledLoop(1));

    await user.click(
      await screen.findByRole('button', { name: /^Error: Nothing limits the current/ }),
    );

    expect(window.circuitSim?.editor().selectedParts).toEqual(['LED1']);
    const box = useUiStore.getState().lookAt?.box;
    // The LED is at (40, 20): the view is asked for the piece of bench around it.
    expect(box?.minX).toBeLessThan(40);
    expect(box?.maxX).toBeGreaterThan(40);
    expect(box?.minY).toBeLessThan(20);
    expect(box?.maxY).toBeGreaterThan(20);
    within(screen.getByRole('complementary', { name: 'Inspector' })).getByText('LED 5 mm Red');
  });

  it('opens the problem from its mark on the bench', async () => {
    const user = userEvent.setup();
    render(<App />);
    open(ledLoop(1));
    await user.click(screen.getByRole('tab', { name: 'Scope' }));

    await user.click(await screen.findByRole('button', { name: /^LED1: error\./ }));

    expect(screen.getByRole('tab', { selected: true }).textContent).toBe('Problems1');
    expect(problemList().getByRole('listitem', { current: true }).dataset.rule).toBe(
      'LED-NO-SERIES-RESISTANCE',
    );
    // Pressing a mark is not editing: nothing was selected or moved.
    expect(window.circuitSim?.editor().selectedParts).toEqual([]);
  });

  it('marks a dangling wire at its free end and selects the wire when asked to show it', async () => {
    const user = userEvent.setup();
    render(<App />);
    let project = ledLoop(470);
    const board = lookupPart('breadboard-mini');
    if (board === undefined) throw new Error('no breadboard');
    ({ project } = addPart(project, board.definition, { x: 0, y: 70 }));
    const hole = board.definition.pins[0]?.id ?? '';
    ({ project } = addWire(
      project,
      { instanceId: 'R1', pinId: '2' },
      { instanceId: 'BB1', pinId: hole },
      '#1565c0',
    ));
    open(project);

    const entry = await screen.findByRole('button', { name: /^Warning: .*In the wiring$/ });
    expect(entry.closest('li')?.dataset.rule).toBe('WIRE-DANGLING');
    expect(document.querySelector('.mark--pin')?.getAttribute('data-mark')).toBe(`pin:BB1.${hole}`);

    await user.click(entry);

    expect(window.circuitSim?.editor().selectedWires).toEqual([project.wires[3]?.id]);
  });
});

describe('running a circuit whose wiring has errors (SPEC 10.5)', () => {
  it('asks first, and goes back to the problem on "Fix first"', async () => {
    const user = userEvent.setup();
    render(<App />);
    open(ledLoop(1));

    await user.click(screen.getByRole('button', { name: 'Run' }));

    const dialog = within(screen.getByRole('alertdialog', { name: 'The wiring has an error' }));
    dialog.getByText('Nothing limits the current through the diode.');
    dialog.getByText(/Reset makes them whole again\.$/);
    expect(window.circuitSim?.simulation().status).toBe('stopped');

    await user.click(dialog.getByRole('button', { name: 'Fix first' }));

    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(window.circuitSim?.simulation().status).toBe('stopped');
    expect(window.circuitSim?.editor().selectedParts).toEqual(['LED1']);
    expect(problemList().getByRole('listitem', { current: true }).dataset.rule).toBe(
      'LED-NO-SERIES-RESISTANCE',
    );
  });

  it('does not ask when the wiring has no errors, and not again on Resume', async () => {
    const user = userEvent.setup();
    render(<App />);
    open(ledLoop(470));

    await user.click(screen.getByRole('button', { name: 'Run' }));

    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => {
      expect(window.circuitSim?.simulation().status).toBe('running');
    });
    await user.click(screen.getByRole('button', { name: 'Pause' }));
    // Wired wrongly while paused: Resume goes on with the run that was already allowed.
    act(() => {
      useEditorStore.getState().setProperty('R1', 'resistance', 1);
    });
    await user.click(await screen.findByRole('button', { name: 'Resume' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('burns the LED on "Run anyway", says why, and restores it on Reset', async () => {
    const user = userEvent.setup();
    render(<App />);
    open(ledLoop(1));
    act(() => {
      useEditorStore.setState({ selectedParts: new Set(['LED1']) });
    });
    const inspector = within(screen.getByRole('complementary', { name: 'Inspector' }));

    await user.click(screen.getByRole('button', { name: 'Run' }));
    await user.click(screen.getByRole('button', { name: 'Run anyway' }));

    // First it is overloaded, and says so.
    await waitFor(() => {
      expect(window.circuitSim?.condition('LED1')).toBe('stressed');
    });
    inspector.getByText('Overloaded right now: led current too high.');
    expect(ledBody()?.classList.contains('burned')).toBe(false);

    // Half a second of simulated time later it is gone.
    await waitFor(
      () => {
        expect(window.circuitSim?.condition('LED1')).toBe('destroyed');
      },
      { timeout: 4000 },
    );
    expect(ledBody()?.classList.contains('burned')).toBe(true);
    expect(window.circuitSim?.current('LED1', 'A')).toBe(0);
    expect(document.querySelector('.smoke')).not.toBeNull();
    inspector.getByText(/^Destroyed during this run\./);
    const row = (await problemList().findByText('Error: LED1 destroyed (LED1)')).closest('li');
    expect(row?.dataset.state).toBe('now');
    expect(row?.textContent).toMatch(
      /LED1 \(LED 5 mm Red\) was destroyed 5\d\d ms into the run\. Cause: LED current too high\. The LED is carrying \d+(\.\d+)? m?A \(limit 30 mA\)\./,
    );
    expect(row?.textContent).toContain(
      'LED1 is now an open circuit: no current passes through it.',
    );
    expect(row?.textContent).toContain(
      'Then press Reset: that gives you a whole LED 5 mm Red again.',
    );
    // The wiring error that foretold it is still listed.
    problemList().getByText(/^Error: Nothing limits the current/);

    await user.click(screen.getByRole('button', { name: 'Reset' }));

    expect(ledBody()?.classList.contains('burned')).toBe(false);
    expect(document.querySelector('.smoke')).toBeNull();
    expect(problemList().queryByText('Error: LED1 destroyed (LED1)')).toBeNull();
    expect(inspector.queryByText(/^Destroyed/)).toBeNull();
  });

  it('only reports the overload when realistic damage is switched off', async () => {
    const user = userEvent.setup();
    render(<App />);
    open(ledLoop(1));
    const setting = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Realistic damage' });
    expect(setting.checked).toBe(true);

    await user.click(setting);

    expect(setting.checked).toBe(false);
    expect(window.circuitSim?.project().settings.realisticDamage).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Run' }));
    await user.click(screen.getByRole('button', { name: 'Run anyway' }));
    await waitFor(
      () => {
        expect(window.circuitSim?.simulation().time).toBeGreaterThan(0.9);
      },
      { timeout: 4000 },
    );

    expect(window.circuitSim?.condition('LED1')).toBe('stressed');
    expect(window.circuitSim?.current('LED1', 'A')).toBeGreaterThan(0.5);
    expect(ledBody()?.classList.contains('burned')).toBe(false);
    const row = problemList().getByText('Error: LED current too high (LED1)').closest('li');
    expect(row?.dataset.state).toBe('now');

    // The setting is part of the project: undo brings it back.
    await user.click(screen.getByRole('button', { name: 'Reset' }));
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(setting.checked).toBe(true);
  });

  it('keeps a problem that is over on the list, as something that happened', async () => {
    const user = userEvent.setup();
    render(<App />);
    // 100 Ω lets 70 mA through; with damage off the LED survives to be rescued.
    open({ ...ledLoop(100), settings: { realisticDamage: false } });
    await user.click(screen.getByRole('button', { name: 'Run' }));
    const title = await screen.findByText('Error: LED current too high (LED1)');
    expect(title.closest('li')?.dataset.state).toBe('now');

    act(() => {
      useEditorStore.getState().setProperty('R1', 'resistance', 1000);
    });

    await waitFor(() => {
      expect(
        problemList().getByText('Error: LED current too high (LED1)').closest('li')?.dataset.state,
      ).toBe('earlier');
    });
    expect(useSimStore.getState().active).toEqual([]);
    expect(window.circuitSim?.condition('LED1')).toBe('ok');
  });
});
