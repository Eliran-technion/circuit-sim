import { parsePinKey } from '@circuit-sim/core';
import { formatQuantity, type PartProperty, type Scalar } from '@circuit-sim/parts';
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
import { lookupPart } from '../library/catalog.ts';
import { useEditorStore } from '../state/editor-store.ts';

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
  return (
    <>
      <p className="inspector__title">
        {instance.instanceId}
        <span className="inspector__subtitle">{definition.meta.name}</span>
      </p>
      {definition.meta.description !== undefined && (
        <p className="panel__note">{definition.meta.description}</p>
      )}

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
              </tr>
            </thead>
            <tbody>
              {definition.pins.map((pin) => {
                const others = scene.nets
                  .pinsOnNetOf({ instanceId: instance.instanceId, pinId: pin.id })
                  .filter(
                    (key) => !key.startsWith(`${instance.instanceId}.`) && !isHole(scene, key),
                  );
                return (
                  <tr key={pin.id}>
                    <th scope="row">{pin.id}</th>
                    <td>{pin.name}</td>
                    <td>{others.length === 0 ? '—' : others.join(', ')}</td>
                  </tr>
                );
              })}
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
