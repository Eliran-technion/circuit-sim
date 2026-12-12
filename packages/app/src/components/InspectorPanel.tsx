import { parsePinKey } from '@circuit-sim/core';
import {
  formatQuantity,
  type PartControl,
  type PartDefinition,
  type PartProperty,
  type Scalar,
} from '@circuit-sim/parts';
import {
  GROUND_WIRE_COLOR,
  SUPPLY_WIRE_COLOR,
  WIRE_COLORS,
  isBreadboard,
  type PartInstanceData,
  type WireData,
} from '@circuit-sim/sim';
import { useId, useMemo, useState } from 'react';
import { sceneOf, type Scene } from '../editor/scene.ts';
import { instrumentDisplay, optionLabel } from '../instruments/displays.ts';
import { lookupPart } from '../library/catalog.ts';
import { useEditorStore } from '../state/editor-store.ts';
import { useSimStore } from '../state/sim-store.ts';
import { usePinCurrent, usePinVoltage } from '../editor/readings.ts';
import { BoardSection } from './BoardSection.tsx';

const WIRE_PALETTE: readonly { color: string; name: string }[] = [
  { color: SUPPLY_WIRE_COLOR, name: 'Red' },
  { color: GROUND_WIRE_COLOR, name: 'Black' },
  { color: WIRE_COLORS[0], name: 'Blue' },
  { color: WIRE_COLORS[1], name: 'Green' },
  { color: WIRE_COLORS[2], name: 'Yellow' },
  { color: WIRE_COLORS[3], name: 'Orange' },
  { color: WIRE_COLORS[4], name: 'Purple' },
  { color: WIRE_COLORS[5], name: 'Teal' },
  { color: WIRE_COLORS[6], name: 'Pink' },
  { color: WIRE_COLORS[7], name: 'Brown' },
];

/** A number field that only commits a value the property accepts. */
function NumberField({
  property,
  value,
  onCommit,
}: {
  property: PartProperty;
  value: number;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const id = useId();
  const text = draft ?? String(value);
  const parsed = Number(text);
  const problem =
    text.trim() === '' || !Number.isFinite(parsed)
      ? 'Enter a number.'
      : property.min !== undefined && parsed < property.min
        ? `At least ${property.min}.`
        : property.max !== undefined && parsed > property.max
          ? `At most ${property.max}.`
          : null;
  const commit = (): void => {
    if (draft !== null && problem === null && parsed !== value) onCommit(parsed);
    setDraft(null);
  };
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {property.label}
      </label>
      <div className="field__row">
        <input
          id={id}
          className="field__input"
          inputMode="decimal"
          value={text}
          aria-invalid={draft !== null && problem !== null}
          aria-describedby={`${id}-hint`}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
            if (event.key === 'Escape') setDraft(null);
          }}
        />
        {property.unit !== undefined && <span className="field__unit">{property.unit}</span>}
      </div>
      <span className="field__hint" id={`${id}-hint`}>
        {draft !== null && problem !== null
          ? problem
          : property.unit === undefined
            ? ''
            : formatQuantity(value, property.unit)}
      </span>
    </div>
  );
}

function PropertyField({
  instance,
  property,
}: {
  instance: PartInstanceData;
  property: PartProperty;
}) {
  const id = useId();
  const value: Scalar = instance.props[property.id] ?? property.default;
  const commit = (next: Scalar): void => {
    useEditorStore.getState().setProperty(instance.instanceId, property.id, next);
  };
  if (property.type === 'number' && typeof value === 'number') {
    return <NumberField property={property} value={value} onCommit={commit} />;
  }
  if (property.type === 'boolean') {
    return (
      <label className="field field--inline">
        <input
          type="checkbox"
          checked={value === true}
          onChange={(event) => {
            commit(event.target.checked);
          }}
        />
        {property.label}
      </label>
    );
  }
  if (property.type === 'enum') {
    const options = property.options ?? [];
    return (
      <div className="field">
        <label className="field__label" htmlFor={id}>
          {property.label}
        </label>
        <select
          id={id}
          className="field__input"
          value={String(value)}
          onChange={(event) => {
            const chosen = options.find((option) => String(option) === event.target.value);
            if (chosen !== undefined) commit(chosen);
          }}
        >
          {options.map((option) => (
            <option key={String(option)} value={String(option)}>
              {String(option)}
            </option>
          ))}
        </select>
      </div>
    );
  }
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {property.label}
      </label>
      <input
        id={id}
        className="field__input"
        defaultValue={String(value)}
        onBlur={(event) => {
          if (event.target.value !== value) commit(event.target.value);
        }}
      />
    </div>
  );
}

/** One control of a part, operated from the inspector (SPEC 12). */
function ControlField({
  instance,
  control,
  definition,
}: {
  instance: PartInstanceData;
  control: PartControl;
  definition: PartDefinition;
}) {
  const id = useId();
  const [held, setHeld] = useState(false);
  const value: Scalar = instance.controlValues[control.id] ?? control.default;
  const set = (next: Scalar): void => {
    if (next !== value) useEditorStore.getState().setControl(instance.instanceId, control.id, next);
  };

  if ((control.type === 'knob' || control.type === 'slider') && typeof value === 'number') {
    return (
      <div className="field">
        <label className="field__label" htmlFor={id}>
          {control.label}
        </label>
        <div className="field__row">
          <input
            id={id}
            type="range"
            className="field__range"
            min={control.min ?? 0}
            max={control.max ?? 1}
            step={control.step ?? 'any'}
            value={value}
            onChange={(event) => {
              set(Number(event.target.value));
            }}
          />
          <input
            type="number"
            className="field__number"
            aria-label={`${control.label}: exact value`}
            min={control.min ?? 0}
            max={control.max ?? 1}
            step={control.step ?? 'any'}
            value={Number(value.toFixed(6))}
            onChange={(event) => {
              const typed = Number(event.target.value);
              if (event.target.value.trim() === '' || !Number.isFinite(typed)) return;
              set(Math.min(control.max ?? 1, Math.max(control.min ?? 0, typed)));
            }}
          />
          {control.unit !== undefined && <span className="field__unit">{control.unit}</span>}
        </div>
      </div>
    );
  }
  if (control.type === 'toggle') {
    return (
      <label className="field field--inline">
        <input
          type="checkbox"
          checked={value === true}
          onChange={(event) => {
            set(event.target.checked);
          }}
        />
        {control.label}
      </label>
    );
  }
  if (control.type === 'momentary') {
    // Held for as long as the pointer, or the Space or Enter key, is down.
    const press = (down: boolean): void => {
      setHeld(down);
      set(down);
    };
    return (
      <div className="field">
        <button
          type="button"
          className={held ? 'button button--held' : 'button'}
          aria-pressed={value === true}
          onPointerDown={() => {
            press(true);
          }}
          onPointerUp={() => {
            press(false);
          }}
          onPointerLeave={() => {
            if (held) press(false);
          }}
          onKeyDown={(event) => {
            if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) press(true);
          }}
          onKeyUp={(event) => {
            if (event.key === ' ' || event.key === 'Enter') press(false);
          }}
          onBlur={() => {
            if (held) press(false);
          }}
        >
          {control.label}: hold to press
        </button>
      </div>
    );
  }
  const options = control.options ?? [];
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {control.label}
      </label>
      <select
        id={id}
        className="field__input"
        value={String(value)}
        onChange={(event) => {
          const chosen = options.find((option) => String(option) === event.target.value);
          if (chosen !== undefined) set(chosen);
        }}
      >
        {options.map((option) => (
          <option key={String(option)} value={String(option)}>
            {optionLabel(definition, control, option)}
          </option>
        ))}
      </select>
    </div>
  );
}

/** One row of the pin table, with what the pin carries while the circuit runs. */
function PinRow({
  instance,
  pin,
  scene,
  live,
}: {
  instance: PartInstanceData;
  pin: { id: string; name: string };
  scene: Scene;
  live: boolean;
}) {
  const ref = { instanceId: instance.instanceId, pinId: pin.id };
  const voltage = usePinVoltage(scene, ref);
  const current = usePinCurrent(ref);
  const others = scene.nets
    .pinsOnNetOf(ref)
    .filter((key) => !key.startsWith(`${instance.instanceId}.`) && !isHole(scene, key));
  return (
    <tr>
      <th scope="row">{pin.id}</th>
      <td>{pin.name}</td>
      <td>{others.length === 0 ? '—' : others.join(', ')}</td>
      {live && <td className="pin-table__reading">{voltage ?? '—'}</td>}
      {live && <td className="pin-table__reading">{current ?? '—'}</td>}
    </tr>
  );
}

/** Power the part is dissipating, while the circuit runs. */
function PowerReading({ instanceId }: { instanceId: string }) {
  const power = useSimStore((state) => state.snapshot?.parts[instanceId]?.power);
  const reason = useSimStore(
    (state) => state.unsupported.find((part) => part.instanceId === instanceId)?.reason,
  );
  if (reason !== undefined) return <p className="panel__note panel__note--problem">{reason}</p>;
  if (power === undefined) return null;
  return (
    <p className="panel__note" role="status">
      Dissipating {formatQuantity(power, 'W')}.
    </p>
  );
}

/**
 * How the part is faring in the running circuit (SPEC 11): overloaded right now, or
 * destroyed, and by what. Says nothing while the part is fine.
 */
function Condition({ instanceId }: { instanceId: string }) {
  // Told as text, so that it is redrawn when it changes and not with every frame.
  const condition = useSimStore((state) => {
    const damage = state.snapshot?.parts[instanceId]?.damage;
    if (damage === undefined) return null;
    const cause = state.issues.find(
      (issue) => issue.targets.parts.includes(instanceId) && issue.ruleId === damage.ruleId,
    );
    return damage.state === 'destroyed'
      ? `destroyed|Destroyed during this run. It no longer works; Reset makes it whole again.`
      : `stressed|Overloaded right now${cause === undefined ? '' : `: ${cause.title.toLowerCase()}`}.`;
  });
  if (condition === null) return null;
  const [state, text] = condition.split('|');
  return (
    <p className="panel__note inspector__condition" role="status" data-state={state}>
      {text}
    </p>
  );
}

/** What an instrument's display shows while the circuit runs (SPEC 13). */
function InstrumentReading({
  instance,
  definition,
}: {
  instance: PartInstanceData;
  definition: PartDefinition;
}) {
  // As one line of text, so that it is redrawn when it changes and not with every frame.
  const summary = useSimStore(
    (state) =>
      instrumentDisplay(definition, instance, state.snapshot?.parts[instance.instanceId])
        ?.summary ?? '',
  );
  if (summary === '') return null;
  return (
    <p className="inspector__reading" role="status" aria-label="Display">
      {summary}
    </p>
  );
}

/** True for the key of a breadboard hole: a place, not something a pin is connected "to". */
function isHole(scene: Scene, key: string): boolean {
  const { instanceId } = parsePinKey(key);
  const owner = scene.project.parts.find((part) => part.instanceId === instanceId);
  const definition = owner === undefined ? undefined : scene.definitionOf(owner);
  return definition !== undefined && isBreadboard(definition);
}

function PartInspector({ instance, scene }: { instance: PartInstanceData; scene: Scene }) {
  const definition = scene.definitionOf(instance);
  if (definition === undefined) {
    return (
      <>
        <p className="inspector__title">{instance.instanceId}</p>
        <p className="panel__note panel__note--problem">
          This project uses the part “{instance.partId}”, which is not in the library. Import it to
          see and simulate it.
        </p>
      </>
    );
  }
  const board = isBreadboard(definition);
  return <PartDetails instance={instance} scene={scene} definition={definition} board={board} />;
}

function PartDetails({
  instance,
  scene,
  definition,
  board,
}: {
  instance: PartInstanceData;
  scene: Scene;
  definition: PartDefinition;
  board: boolean;
}) {
  const live = useSimStore((state) => state.snapshot !== null);
  return (
    <>
      <p className="inspector__title">
        {instance.instanceId}
        <span className="inspector__subtitle">{definition.meta.name}</span>
      </p>
      {definition.meta.description !== undefined && (
        <p className="panel__note">{definition.meta.description}</p>
      )}
      <Condition instanceId={instance.instanceId} />

      {(definition.properties ?? []).length > 0 && (
        <section className="inspector__section" aria-label="Properties">
          <h3 className="inspector__heading">Properties</h3>
          {(definition.properties ?? []).map((property) => (
            // The key includes the value so a field re-reads it after undo or redo.
            <PropertyField
              key={`${instance.instanceId}-${property.id}-${String(instance.props[property.id] ?? property.default)}`}
              instance={instance}
              property={property}
            />
          ))}
        </section>
      )}

      {(definition.controls ?? []).length > 0 && (
        <section className="inspector__section" aria-label="Controls">
          <h3 className="inspector__heading">Controls</h3>
          {(definition.controls ?? []).map((control) => (
            <ControlField
              key={control.id}
              instance={instance}
              control={control}
              definition={definition}
            />
          ))}
        </section>
      )}

      {definition.model.kind === 'mcu' && (
        <BoardSection instance={instance} definition={definition} />
      )}

      <InstrumentReading instance={instance} definition={definition} />
      <PowerReading instanceId={instance.instanceId} />

      {board ? (
        <p className="panel__note">
          {definition.pins.length} holes. Each strip of five is one connection; rest the pointer on
          a hole to see what it joins. While the breadboard is selected, drag it to move it with
          everything plugged into it.
        </p>
      ) : (
        <section className="inspector__section" aria-label="Pins">
          <h3 className="inspector__heading">Pins</h3>
          <table className="pin-table">
            <thead>
              <tr>
                <th scope="col">Pin</th>
                <th scope="col">Name</th>
                <th scope="col">Connected to</th>
                {live && (
                  <th scope="col" title="Voltage of the pin">
                    V
                  </th>
                )}
                {live && (
                  <th scope="col" title="Current flowing into the part at the pin">
                    I in
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {definition.pins.map((pin) => (
                <PinRow key={pin.id} instance={instance} pin={pin} scene={scene} live={live} />
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}

function WireInspector({ wire }: { wire: WireData }) {
  return (
    <>
      <p className="inspector__title">
        Wire
        <span className="inspector__subtitle">
          {wire.from.instanceId}.{wire.from.pinId} to {wire.to.instanceId}.{wire.to.pinId}
        </span>
      </p>
      <section className="inspector__section" aria-label="Colour">
        <h3 className="inspector__heading">Colour</h3>
        <div className="swatches" role="radiogroup" aria-label="Wire colour">
          {WIRE_PALETTE.map(({ color, name }) => (
            <button
              key={color}
              type="button"
              role="radio"
              aria-checked={wire.color === color}
              aria-label={name}
              title={name}
              className="swatch"
              style={{ background: color }}
              onClick={() => {
                useEditorStore.getState().setWireColor(wire.id, color);
              }}
            />
          ))}
        </div>
      </section>
      <p className="panel__note">
        {wire.path.length === 0
          ? 'Drag the wire’s bend points to route it. Add them while drawing a wire by clicking on the bench.'
          : `${wire.path.length} bend ${wire.path.length === 1 ? 'point' : 'points'}. Drag one to move it.`}
      </p>
    </>
  );
}

export function InspectorPanel() {
  const headingId = useId();
  const project = useEditorStore((state) => state.project);
  const selectedParts = useEditorStore((state) => state.selectedParts);
  const selectedWires = useEditorStore((state) => state.selectedWires);
  const scene = useMemo(() => sceneOf(project, lookupPart), [project]);

  const parts = project.parts.filter((part) => selectedParts.has(part.instanceId));
  const wires = project.wires.filter((wire) => selectedWires.has(wire.id));
  const total = parts.length + wires.length;
  const [part] = parts;
  const [wire] = wires;

  return (
    <aside className="panel inspector" aria-labelledby={headingId}>
      <h2 className="panel__heading" id={headingId}>
        Inspector
      </h2>
      {total === 0 && (
        <>
          <p className="panel__note">Nothing selected.</p>
          <p className="panel__note">
            Click a part or a wire to see it here. Click a pin to start a wire from it.
          </p>
        </>
      )}
      {total === 1 && part !== undefined && <PartInspector instance={part} scene={scene} />}
      {total === 1 && wire !== undefined && <WireInspector wire={wire} />}
      {total > 1 && (
        <>
          <p className="inspector__title">{total} items selected</p>
          <p className="panel__note">
            {parts.length} {parts.length === 1 ? 'part' : 'parts'} and {wires.length}{' '}
            {wires.length === 1 ? 'wire' : 'wires'}. Drag to move them, press R to rotate, Delete to
            remove.
          </p>
        </>
      )}
    </aside>
  );
}
