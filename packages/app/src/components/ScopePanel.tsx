import { formatQuantity } from '@circuit-sim/parts';
import {
  SCOPE_DIVISIONS,
  SCOPE_ROWS,
  measureTrace,
  scaleSteps,
  sweepCsv,
  valueAt,
  type TraceMeasurements,
} from '@circuit-sim/sim';
import { useEffect, useId, useMemo, useRef, useState, type PointerEvent } from 'react';
import { lookupPart } from '../library/catalog.ts';
import { downloadFile } from '../persistence/project-io.ts';
import { useEditorStore } from '../state/editor-store.ts';
import {
  CHANNEL_COLORS,
  defaultScopeSettings,
  useScopeStore,
  type CursorMode,
  type ScopeSettings,
  type Screen,
  type TriggerMode,
} from '../state/scope-store.ts';
import { useSimStore } from '../state/sim-store.ts';

/**
 * The oscilloscope's screen and its knobs (SPEC 13): time base, vertical scale and
 * position of each channel, trigger, cursors, measurements, and export of what is on
 * the screen. Every trace is the simulation's own samples, one per step it took; the
 * measurements are computed over the samples on the screen.
 */

const TIME_STEPS = scaleSteps(20e-6, 0.5);
const VOLT_STEPS = scaleSteps(0.01, 20);
const SCREEN_COLOR = '#06120e';
const GRID_COLOR = '#24443a';
const AXIS_COLOR = '#3d7362';

const colorOf = (channel: string): string => CHANNEL_COLORS[channel] ?? '#e8eaed';

/** Height on the screen, in pixels from its top, of a voltage on a channel. */
function heightOf(
  volts: number,
  channel: { voltsPerDivision: number; position: number },
  height: number,
): number {
  return height / 2 - (volts / channel.voltsPerDivision + channel.position) * (height / SCOPE_ROWS);
}

/** Draws the screen: grid, traces, trigger marks and cursors. */
function drawScreen(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  settings: ScopeSettings,
  screen: Screen | undefined,
): void {
  context.fillStyle = SCREEN_COLOR;
  context.fillRect(0, 0, width, height);

  context.lineWidth = 1;
  for (let k = 1; k < SCOPE_DIVISIONS; k++) {
    const x = Math.round((width * k) / SCOPE_DIVISIONS) + 0.5;
    context.strokeStyle = k === SCOPE_DIVISIONS / 2 ? AXIS_COLOR : GRID_COLOR;
    context.beginPath();
    context.moveTo(x, 0);
    context.lineTo(x, height);
    context.stroke();
  }
  for (let k = 1; k < SCOPE_ROWS; k++) {
    const y = Math.round((height * k) / SCOPE_ROWS) + 0.5;
    context.strokeStyle = k === SCOPE_ROWS / 2 ? AXIS_COLOR : GRID_COLOR;
    context.beginPath();
    context.moveTo(0, y);
    context.lineTo(width, y);
    context.stroke();
  }

  const enabled = Object.entries(settings.channels).filter(([, channel]) => channel.enabled);

  // Where 0 V of each channel is: a mark at the left edge.
  for (const [name, channel] of enabled) {
    const y = heightOf(0, channel, height);
    context.fillStyle = colorOf(name);
    context.beginPath();
    context.moveTo(0, y - 5);
    context.lineTo(8, y);
    context.lineTo(0, y + 5);
    context.fill();
  }

  if (screen !== undefined) {
    const { sweep, memory } = screen;
    const span = sweep.to - sweep.from;
    const { times } = memory;
    context.save();
    context.beginPath();
    context.rect(0, 0, width, height);
    context.clip();
    context.lineWidth = 1.6;
    context.lineJoin = 'round';
    for (const [name, channel] of enabled) {
      const values = memory.values(name);
      context.strokeStyle = colorOf(name);
      context.beginPath();
      // With more samples than pixels, each column of pixels is drawn from its lowest
      // to its highest sample, so that no peak is lost.
      const dense = times.length > 3 * width;
      let column = -1;
      let low = 0;
      let high = 0;
      let started = false;
      for (let k = 0; k < times.length; k++) {
        const x = (((times[k] ?? 0) - sweep.from) / span) * width;
        const y = heightOf(values[k] ?? 0, channel, height);
        if (!dense) {
          if (started) context.lineTo(x, y);
          else context.moveTo(x, y);
          started = true;
          continue;
        }
        const here = Math.floor(x);
        if (here !== column) {
          if (started) {
            context.lineTo(column + 0.5, low);
            context.lineTo(column + 0.5, high);
          }
          column = here;
          low = y;
          high = y;
          if (!started) context.moveTo(x, y);
          started = true;
        } else {
          low = Math.max(low, y);
          high = Math.min(high, y);
        }
      }
      if (dense && started) {
        context.lineTo(column + 0.5, low);
        context.lineTo(column + 0.5, high);
      }
      context.stroke();
    }
    context.restore();

    // The trigger: its moment across the screen, its level on its channel's scale.
    const source = settings.channels[settings.triggerSource];
    if (sweep.triggeredAt !== undefined) {
      const x = ((sweep.triggeredAt - sweep.from) / span) * width;
      context.fillStyle = '#ff9800';
      context.beginPath();
      context.moveTo(x - 5, 0);
      context.lineTo(x + 5, 0);
      context.lineTo(x, 8);
      context.fill();
    }
    if (source?.enabled === true) {
      const y = heightOf(settings.triggerLevel, source, height);
      context.strokeStyle = '#ff9800';
      context.setLineDash([2, 6]);
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(0, y);
      context.lineTo(width, y);
      context.stroke();
      context.setLineDash([]);
    }
  }

  if (settings.cursors !== 'off') {
    context.lineWidth = 1;
    context.setLineDash([6, 4]);
    context.font = '11px sans-serif';
    for (const [label, at] of [
      ['A', settings.cursorA],
      ['B', settings.cursorB],
    ] as const) {
      context.strokeStyle = '#ffffff';
      context.fillStyle = '#ffffff';
      context.beginPath();
      if (settings.cursors === 'time') {
        const x = at * width;
        context.moveTo(x, 0);
        context.lineTo(x, height);
        context.stroke();
        context.fillText(label, x + 4, 12);
      } else {
        const y = (1 - at) * height;
        context.moveTo(0, y);
        context.lineTo(width, y);
        context.stroke();
        context.fillText(label, 12, y - 4);
      }
    }
    context.setLineDash([]);
  }
}

const dash = '—';
const volts = (value: number | undefined): string =>
  value === undefined ? dash : formatQuantity(value, 'V');

function MeasurementTable({
  names,
  measured,
}: {
  names: readonly string[];
  measured: Readonly<Record<string, TraceMeasurements | undefined>>;
}) {
  const cell = (name: string, key: keyof TraceMeasurements, text: string) => (
    <td data-measure={`${name}-${key}`} data-value={measured[name]?.[key] ?? ''}>
      {text}
    </td>
  );
  return (
    <table className="scope__measurements" aria-label="Measurements">
      <thead>
        <tr>
          <th scope="col">Channel</th>
          <th scope="col">Frequency</th>
          <th scope="col" title="Peak to peak">
            Vpp
          </th>
          <th scope="col" title="Root mean square, over whole periods">
            RMS
          </th>
          <th scope="col" title="Average, over whole periods">
            Mean
          </th>
          <th scope="col" title="Share of a period spent above the middle level">
            Duty
          </th>
          <th scope="col">Max</th>
          <th scope="col">Min</th>
        </tr>
      </thead>
      <tbody>
        {names.map((name) => {
          const m = measured[name];
          return (
            <tr key={name}>
              <th scope="row" style={{ color: colorOf(name) }}>
                {name}
              </th>
              {cell(
                name,
                'frequency',
                m?.frequency === undefined ? dash : formatQuantity(m.frequency, 'Hz'),
              )}
              {cell(name, 'peakToPeak', volts(m?.peakToPeak))}
              {cell(name, 'rms', volts(m?.rms))}
              {cell(name, 'mean', volts(m?.mean))}
              {cell(name, 'duty', m?.duty === undefined ? dash : `${(m.duty * 100).toFixed(1)} %`)}
              {cell(name, 'max', volts(m?.max))}
              {cell(name, 'min', volts(m?.min))}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** What the two cursors read, in words. */
function cursorReadout(settings: ScopeSettings, screen: Screen | undefined): string | null {
  if (settings.cursors === 'off') return null;
  const channel = settings.channels[settings.cursorChannel];
  if (settings.cursors === 'voltage') {
    if (channel === undefined) return null;
    const at = (fraction: number): number =>
      ((fraction - 0.5) * SCOPE_ROWS - channel.position) * channel.voltsPerDivision;
    const a = at(settings.cursorA);
    const b = at(settings.cursorB);
    return `A ${volts(a)}, B ${volts(b)}, B − A ${volts(b - a)} (on the scale of ${settings.cursorChannel})`;
  }
  const span = SCOPE_DIVISIONS * settings.secondsPerDivision;
  const a = settings.cursorA * span;
  const b = settings.cursorB * span;
  const between = Math.abs(b - a);
  const time = (seconds: number): string => formatQuantity(seconds, 's');
  let text = `A ${time(a)}, B ${time(b)}, between them ${time(between)}`;
  if (between > 0) text += ` (${formatQuantity(1 / between, 'Hz')})`;
  if (screen !== undefined && channel !== undefined) {
    const read = (offset: number): number =>
      valueAt(
        screen.memory.times,
        screen.memory.values(settings.cursorChannel),
        screen.sweep.from + offset,
      );
    text += `. ${settings.cursorChannel}: ${volts(read(a))} at A, ${volts(read(b))} at B`;
  }
  return text;
}

function ScopeView({ instanceId, names }: { instanceId: string; names: readonly string[] }) {
  const stored = useScopeStore((state) => state.settings[instanceId]);
  const settings = useMemo(() => stored ?? defaultScopeSettings(names), [stored, names]);
  const screen = useScopeStore((state) => state.screens[instanceId]);
  const status = useSimStore((state) => state.status);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 600, height: 300 });
  const dragging = useRef<'cursorA' | 'cursorB' | null>(null);
  const baseId = useId();

  const update = (patch: Partial<ScopeSettings>): void => {
    useScopeStore.getState().update(instanceId, names, patch);
  };

  useEffect(() => {
    const element = canvas.current;
    if (element === null) return;
    const measure = (): void => {
      const rect = element.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setSize({ width: Math.round(rect.width), height: Math.round(rect.height) });
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext('2d') ?? null;
    if (element === null || context === null) return;
    const ratio = window.devicePixelRatio || 1;
    element.width = Math.round(size.width * ratio);
    element.height = Math.round(size.height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    drawScreen(context, size.width, size.height, settings, screen);
  }, [settings, screen, size]);

  const enabled = names.filter((name) => settings.channels[name]?.enabled === true);
  const measured = useMemo(() => {
    const result: Record<string, TraceMeasurements | undefined> = {};
    if (screen === undefined) return result;
    for (const name of names) {
      result[name] = measureTrace(
        screen.memory.times,
        screen.memory.values(name),
        screen.sweep.from,
        screen.sweep.to,
      );
    }
    return result;
  }, [screen, names]);

  const fractionAt = (event: PointerEvent<HTMLCanvasElement>): number => {
    const rect = event.currentTarget.getBoundingClientRect();
    const fraction =
      settings.cursors === 'time'
        ? (event.clientX - rect.left) / rect.width
        : 1 - (event.clientY - rect.top) / rect.height;
    return Math.min(1, Math.max(0, fraction));
  };

  const state =
    status === 'stopped'
      ? 'The circuit is not running: press Run to see the traces.'
      : !settings.running
        ? 'Held. Press Run screen to follow the circuit again.'
        : screen === undefined
          ? 'Waiting for a trigger.'
          : screen.sweep.triggeredAt === undefined
            ? settings.secondsPerDivision * SCOPE_DIVISIONS >= 2
              ? 'Rolling: the time base is too slow to wait for a trigger.'
              : 'No trigger found: showing the latest stretch.'
            : 'Triggered.';
  const readout = cursorReadout(settings, screen);

  return (
    <div className="scope">
      <div className="scope__display">
        <canvas
          ref={canvas}
          className="scope__screen"
          role="img"
          aria-label={`Oscilloscope screen of ${instanceId}: ${
            enabled.length === 0 ? 'no channel is shown' : `showing ${enabled.join(', ')}`
          }, ${formatQuantity(settings.secondsPerDivision, 's')} per division`}
          data-samples={screen?.memory.times.length ?? 0}
          style={{ cursor: settings.cursors === 'off' ? 'default' : 'crosshair' }}
          onPointerDown={(event) => {
            if (settings.cursors === 'off') return;
            const at = fractionAt(event);
            const nearer =
              Math.abs(at - settings.cursorA) <= Math.abs(at - settings.cursorB)
                ? 'cursorA'
                : 'cursorB';
            dragging.current = nearer;
            event.currentTarget.setPointerCapture(event.pointerId);
            update({ [nearer]: at });
          }}
          onPointerMove={(event) => {
            if (dragging.current !== null) update({ [dragging.current]: fractionAt(event) });
          }}
          onPointerUp={() => {
            dragging.current = null;
          }}
        />
        <p className="scope__state" role="status">
          {state}
          {readout !== null && <span className="scope__cursors"> Cursors: {readout}.</span>}
        </p>
        <MeasurementTable names={enabled} measured={measured} />
      </div>

      <div className="scope__controls">
        <fieldset className="scope__group">
          <legend>Time base</legend>
          <label className="scope__field">
            <span>Time per division</span>
            <select
              value={settings.secondsPerDivision}
              onChange={(event) => {
                update({ secondsPerDivision: Number(event.target.value) });
              }}
            >
              {TIME_STEPS.map((step) => (
                <option key={step} value={step}>
                  {formatQuantity(step, 's')}
                </option>
              ))}
            </select>
          </label>
          <div className="scope__buttons">
            <button
              type="button"
              className="button"
              aria-pressed={!settings.running}
              title="Hold the screen still, or let it follow the circuit again"
              onClick={() => {
                update({
                  running: !settings.running,
                  // A single sweep that was taken does not hold the screen for ever.
                  ...(settings.triggerMode === 'single' && !settings.running
                    ? { triggerMode: 'auto' as const }
                    : {}),
                });
              }}
            >
              {settings.running ? 'Hold screen' : 'Run screen'}
            </button>
            <button
              type="button"
              className="button"
              title="Wait for the next trigger, show that one sweep, and hold it"
              onClick={() => {
                update({ triggerMode: 'single', running: true });
              }}
            >
              Single
            </button>
          </div>
        </fieldset>

        <fieldset className="scope__group">
          <legend>Channels</legend>
          {names.map((name) => {
            const channel = settings.channels[name];
            if (channel === undefined) return null;
            const set = (patch: Partial<typeof channel>): void => {
              useScopeStore.getState().updateChannel(instanceId, names, name, patch);
            };
            return (
              <div key={name} className="scope__channel">
                <label className="scope__toggle" style={{ color: colorOf(name) }}>
                  <input
                    type="checkbox"
                    checked={channel.enabled}
                    onChange={(event) => {
                      set({ enabled: event.target.checked });
                    }}
                  />
                  {name}
                </label>
                <select
                  aria-label={`${name}: volts per division`}
                  value={channel.voltsPerDivision}
                  disabled={!channel.enabled}
                  onChange={(event) => {
                    set({ voltsPerDivision: Number(event.target.value) });
                  }}
                >
                  {VOLT_STEPS.map((step) => (
                    <option key={step} value={step}>
                      {formatQuantity(step, 'V')}/div
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  aria-label={`${name}: position, divisions above the middle`}
                  title="Position: divisions above the middle of the screen"
                  min={-4}
                  max={4}
                  step={0.5}
                  value={channel.position}
                  disabled={!channel.enabled}
                  onChange={(event) => {
                    const position = Number(event.target.value);
                    if (Number.isFinite(position))
                      set({ position: Math.min(4, Math.max(-4, position)) });
                  }}
                />
              </div>
            );
          })}
        </fieldset>

        <fieldset className="scope__group">
          <legend>Trigger</legend>
          <label className="scope__field">
            <span>Source</span>
            <select
              value={settings.triggerSource}
              onChange={(event) => {
                update({ triggerSource: event.target.value });
              }}
            >
              {names.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
          <label className="scope__field">
            <span>Edge</span>
            <select
              value={settings.triggerEdge}
              onChange={(event) => {
                update({ triggerEdge: event.target.value === 'falling' ? 'falling' : 'rising' });
              }}
            >
              <option value="rising">Rising</option>
              <option value="falling">Falling</option>
            </select>
          </label>
          <label className="scope__field" htmlFor={`${baseId}-level`}>
            <span>Level, V</span>
            <input
              id={`${baseId}-level`}
              type="number"
              step={0.1}
              value={settings.triggerLevel}
              onChange={(event) => {
                const level = Number(event.target.value);
                if (Number.isFinite(level)) update({ triggerLevel: level });
              }}
            />
          </label>
          <label className="scope__field">
            <span>Mode</span>
            <select
              value={settings.triggerMode}
              onChange={(event) => {
                update({ triggerMode: event.target.value as TriggerMode, running: true });
              }}
            >
              <option value="auto">Auto</option>
              <option value="normal">Normal</option>
              <option value="single">Single</option>
            </select>
          </label>
        </fieldset>

        <fieldset className="scope__group">
          <legend>Cursors and export</legend>
          <label className="scope__field">
            <span>Cursors</span>
            <select
              value={settings.cursors}
              onChange={(event) => {
                update({ cursors: event.target.value as CursorMode });
              }}
            >
              <option value="off">Off</option>
              <option value="time">Time</option>
              <option value="voltage">Voltage</option>
            </select>
          </label>
          <label className="scope__field">
            <span>Read on</span>
            <select
              value={settings.cursorChannel}
              disabled={settings.cursors === 'off'}
              onChange={(event) => {
                update({ cursorChannel: event.target.value });
              }}
            >
              {names.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
          <div className="scope__buttons">
            <button
              type="button"
              className="button"
              disabled={screen === undefined}
              title="Save the samples on the screen as a table"
              onClick={() => {
                if (screen === undefined) return;
                downloadFile(
                  new Blob([sweepCsv(screen.memory, enabled, screen.sweep)], { type: 'text/csv' }),
                  `${instanceId}.csv`,
                );
              }}
            >
              Save CSV
            </button>
            <button
              type="button"
              className="button"
              title="Save the screen as a picture"
              onClick={() => {
                canvas.current?.toBlob((blob) => {
                  if (blob !== null) downloadFile(blob, `${instanceId}.png`);
                });
              }}
            >
              Save PNG
            </button>
          </div>
        </fieldset>
      </div>
    </div>
  );
}

/** The Scope tab: the screen of the oscilloscope on the bench, or of the chosen one of several. */
export function ScopePanel() {
  const project = useEditorStore((state) => state.project);
  const selected = useScopeStore((state) => state.selected);
  const scopes = useMemo(
    () =>
      project.parts.flatMap((instance) => {
        const part = lookupPart(instance.partId);
        return part !== undefined && part.traces.length > 0
          ? [{ instanceId: instance.instanceId, names: part.traces.map((trace) => trace.name) }]
          : [];
      }),
    [project],
  );
  const current = scopes.find((scope) => scope.instanceId === selected) ?? scopes[0];
  if (current === undefined) {
    return (
      <p className="panel__note">
        No oscilloscope is connected. Put one on the bench from the library, under Instruments, and
        wire a channel to the point you want to look at and GND to the reference.
      </p>
    );
  }
  return (
    <div className="scope-panel">
      {scopes.length > 1 && (
        <label className="scope__field scope__chooser">
          <span>Oscilloscope</span>
          <select
            value={current.instanceId}
            onChange={(event) => {
              useScopeStore.getState().select(event.target.value);
            }}
          >
            {scopes.map((scope) => (
              <option key={scope.instanceId}>{scope.instanceId}</option>
            ))}
          </select>
        </label>
      )}
      <ScopeView key={current.instanceId} instanceId={current.instanceId} names={current.names} />
    </div>
  );
}
