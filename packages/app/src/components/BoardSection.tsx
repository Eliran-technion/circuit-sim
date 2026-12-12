import { formatQuantity, type PartDefinition, type Scalar } from '@circuit-sim/parts';
import { PANEL_CONTROL, type PanelField, type PartInstanceData } from '@circuit-sim/sim';
import { SCRIPTED_LABEL, expectedBoardMode } from '../firmware/boards.ts';
import { lookupPart } from '../library/catalog.ts';
import { useEditorStore } from '../state/editor-store.ts';
import { useSimStore } from '../state/sim-store.ts';
import { useUiStore } from '../state/ui-store.ts';

const MODES = [
  { id: 'input', label: 'Input' },
  { id: 'input_pullup', label: 'Input, pull-up' },
  { id: 'input_pulldown', label: 'Input, pull-down' },
  { id: 'output', label: 'Output' },
  { id: 'pwm', label: 'PWM' },
] as const;

const INPUT_ONLY = new Set(['input', 'input_pullup', 'input_pulldown']);

/** One pin of the pin panel: its setting, and what the chip reads on it. */
function PanelPin({
  instance,
  pinId,
  inputOnly,
  adc,
}: {
  instance: PartInstanceData;
  pinId: string;
  inputOnly: boolean;
  adc: boolean;
}) {
  const value = (field: PanelField): Scalar | undefined =>
    instance.controlValues[`${PANEL_CONTROL}${pinId}.${field}`];
  const mode = (value('mode') as string | undefined) ?? 'input';
  const level = value('level') === true;
  const duty = typeof value('duty') === 'number' ? (value('duty') as number) : 0.5;
  const set = (field: PanelField, next: Scalar): void => {
    useEditorStore.getState().setPanelPin(instance.instanceId, pinId, field, next);
  };
  // As one text, so that the row is redrawn when the reading changes only; its lines
  // are shown one under the other to fit the narrow Inspector.
  const reading = useSimStore((state) => {
    const pin = state.snapshot?.parts[instance.instanceId]?.board?.panel?.[pinId];
    if (pin === undefined) return '—';
    const logic = pin.read === null ? 'between' : pin.read ? 'HIGH' : 'LOW';
    const lines = [formatQuantity(pin.voltage, 'V'), logic];
    if (pin.adc !== undefined) lines.push(`ADC ${String(pin.adc)}`);
    return lines.join('\n');
  });

  return (
    <tr>
      <th scope="row">{pinId}</th>
      <td>
        <select
          aria-label={`${pinId} mode`}
          value={mode}
          onChange={(event) => {
            set('mode', event.currentTarget.value);
          }}
        >
          {MODES.filter((entry) => !inputOnly || INPUT_ONLY.has(entry.id)).map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.label}
            </option>
          ))}
        </select>
      </td>
      <td>
        {mode === 'output' && (
          <button
            type="button"
            className="button"
            aria-pressed={level}
            aria-label={`${pinId} level`}
            onClick={() => {
              set('level', !level);
            }}
          >
            {level ? 'HIGH' : 'LOW'}
          </button>
        )}
        {mode === 'pwm' && (
          <input
            type="range"
            className="field__range"
            aria-label={`${pinId} duty cycle`}
            title={`${String(Math.round(duty * 100))} % duty`}
            min={0}
            max={1}
            step={0.01}
            value={duty}
            onChange={(event) => {
              set('duty', Number(event.currentTarget.value));
            }}
          />
        )}
      </td>
      <td
        className="pin-table__reading"
        title={adc ? 'Voltage, logic level and ADC reading' : 'Voltage and logic level'}
      >
        {reading.split('\n').map((line) => (
          <span key={line} className="pin-panel__line">
            {line}
          </span>
        ))}
      </td>
    </tr>
  );
}

/**
 * What a board runs, and its reset button (SPEC 7). A board with no code is driven from
 * the pin panel here, pin by pin (SPEC 7.3).
 */
export function BoardSection({
  instance,
  definition,
}: {
  instance: PartInstanceData;
  definition: PartDefinition;
}) {
  const project = useEditorStore((state) => state.project);
  const running = useSimStore((state) => state.status !== 'stopped');
  const liveMode = useSimStore((state) => state.snapshot?.parts[instance.instanceId]?.board?.mode);
  const mode = liveMode ?? expectedBoardMode(project, lookupPart, instance.instanceId);
  const model = definition.model;
  if (model.kind !== 'mcu') return null;

  const description =
    mode === 'program'
      ? `Runs the compiled program ${project.firmware.program?.name ?? ''}.`
      : mode === 'scripted'
        ? `${SCRIPTED_LABEL}: runs the JavaScript sketch of the Code tab.`
        : 'No code runs on this board: set each pin by hand below.';

  return (
    <section className="inspector__section" aria-label="Board">
      <h3 className="inspector__heading">Board</h3>
      <p className="panel__note" role="status">
        {description}
      </p>
      <div className="inspector__buttons">
        <button
          type="button"
          className="button"
          onClick={() => {
            useUiStore.getState().selectBottomTab('code');
          }}
        >
          Code
        </button>
        <button
          type="button"
          className="button"
          onClick={() => {
            useUiStore.getState().selectBottomTab('serial');
          }}
        >
          Serial Monitor
        </button>
        {mode !== 'panel' && (
          <button
            type="button"
            className="button"
            disabled={!running}
            title="Press the board's reset button: the code starts again while the circuit runs on"
            onClick={() => {
              useSimStore.getState().resetBoard(instance.instanceId);
            }}
          >
            Reset board
          </button>
        )}
      </div>
      {mode === 'panel' && (
        <table className="pin-table pin-panel" aria-label="Pin panel">
          <thead>
            <tr>
              <th scope="col">Pin</th>
              <th scope="col">Mode</th>
              <th scope="col">Drive</th>
              <th scope="col">Reads</th>
            </tr>
          </thead>
          <tbody>
            {Object.keys(model.pinMap).map((pinId) => {
              const pin = definition.pins.find((candidate) => candidate.id === pinId);
              const functions = (pin?.functions ?? []).map((name) => name.toUpperCase());
              return (
                <PanelPin
                  key={pinId}
                  instance={instance}
                  pinId={pinId}
                  inputOnly={
                    pin?.type === 'input' ||
                    pin?.type === 'analog_in' ||
                    functions.includes('INPUT_ONLY')
                  }
                  adc={functions.includes('ADC') || pin?.type === 'analog_in'}
                />
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
