import { formatPartError, formatQuantity, type LoadedPart } from '@circuit-sim/parts';
import { useState } from 'react';
import { partMarkup, partViewBox } from '../editor/part-markup.ts';
import { libraryParts, lookupPart } from '../library/catalog.ts';
import {
  addToLibrary,
  deletePart,
  duplicatePart,
  exportPart,
  useImportStore,
  type AddMode,
  type ImportCandidate,
} from '../library/custom-parts.ts';
import { PART_CATEGORY_LABELS } from '../part-categories.ts';
import { useAnnouncementStore } from '../state/announcement-store.ts';
import { useEditorStore } from '../state/editor-store.ts';
import { Dialog } from './Dialog.tsx';

const STATUS_LABEL = {
  passed: 'Passed',
  failed: 'Failed',
  error: 'Could not run',
  unsupported: 'Not run in this build',
} as const;

/** What a part file holds, as a card to look at before it is added (SPEC 15.3). */
function PartCard({ part, candidate }: { part: LoadedPart; candidate: ImportCandidate }) {
  const { definition } = part;
  const { meta } = definition;
  return (
    <div className="part-card">
      <div className="part-card__head">
        <svg
          className="part-card__drawing"
          viewBox={partViewBox(part)}
          preserveAspectRatio="xMidYMid meet"
          role="img"
          aria-label={`Drawing of ${meta.name}`}
          dangerouslySetInnerHTML={{ __html: partMarkup(part, 'import-preview') }}
        />
        <dl className="part-card__facts">
          <dt>Name</dt>
          <dd>{meta.name}</dd>
          <dt>Id and version</dt>
          <dd>
            {definition.id} {definition.version}
          </dd>
          <dt>Category</dt>
          <dd>{PART_CATEGORY_LABELS[meta.category]}</dd>
          {meta.manufacturer !== undefined && (
            <>
              <dt>Manufacturer</dt>
              <dd>
                {meta.manufacturer}
                {meta.mpn === undefined ? '' : ` ${meta.mpn}`}
              </dd>
            </>
          )}
          <dt>Model</dt>
          <dd>{definition.model.kind}</dd>
        </dl>
      </div>
      {meta.description !== undefined && <p>{meta.description}</p>}

      {part.script !== undefined && (
        <p className="part-card__notice" role="note">
          This part contains script code. Scripts run in a sandbox, with no access to the network,
          the page or your files, and are stopped if they take too long. Only add parts from sources
          you trust all the same.
        </p>
      )}

      <section aria-label="Pins">
        <h3 className="part-card__heading">Pins</h3>
        <table className="pin-table">
          <thead>
            <tr>
              <th scope="col">Pin</th>
              <th scope="col">Name</th>
              <th scope="col">Type</th>
              <th scope="col">Limits</th>
            </tr>
          </thead>
          <tbody>
            {definition.pins.map((pin) => {
              const limits = [
                pin.limits?.vMin === undefined ? '' : `≥ ${formatQuantity(pin.limits.vMin, 'V')}`,
                pin.limits?.vMax === undefined ? '' : `≤ ${formatQuantity(pin.limits.vMax, 'V')}`,
                pin.limits?.iMaxSource === undefined
                  ? ''
                  : `out ${formatQuantity(pin.limits.iMaxSource, 'A')}`,
                pin.limits?.iMaxSink === undefined
                  ? ''
                  : `in ${formatQuantity(pin.limits.iMaxSink, 'A')}`,
              ].filter((text) => text !== '');
              return (
                <tr key={pin.id}>
                  <td>{pin.id}</td>
                  <td>{pin.name}</td>
                  <td>{pin.type.replaceAll('_', ' ')}</td>
                  <td>{limits.length === 0 ? '—' : limits.join(', ')}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      {(definition.properties ?? []).length > 0 && (
        <section aria-label="Ratings and properties">
          <h3 className="part-card__heading">Ratings and properties</h3>
          <ul className="part-card__list">
            {(definition.properties ?? []).map((property) => (
              <li key={property.id}>
                {property.label}:{' '}
                {typeof property.default === 'number' && property.unit !== undefined
                  ? formatQuantity(property.default, property.unit)
                  : String(property.default)}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-label="Rules">
        <h3 className="part-card__heading">Rules</h3>
        {(definition.rules ?? []).length === 0 ? (
          <p className="panel__note">None: nothing about this part is checked beyond its pins.</p>
        ) : (
          <ul className="part-card__list">
            {(definition.rules ?? []).map((rule) => (
              <li key={rule.id}>
                <code>{rule.id}</code> ({rule.severity}): {rule.title}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Self-tests">
        <h3 className="part-card__heading">Self-tests</h3>
        {candidate.selfTests.length === 0 ? (
          <p className="panel__note">The part brings no self-tests.</p>
        ) : (
          <ul className="part-card__list">
            {candidate.selfTests.map((test) => (
              <li key={test.name} data-status={test.status}>
                {STATUS_LABEL[test.status]}: {test.name}
                {test.message === undefined ? '' : `. ${test.message}`}
                {test.status === 'failed' &&
                  test.expectations
                    .filter((expectation) => !expectation.passed)
                    .map((expectation) => ` ${expectation.subject}: ${expectation.detail}.`)
                    .join('')}
              </li>
            ))}
          </ul>
        )}
      </section>

      {candidate.warnings.length > 0 && (
        <section aria-label="Warnings">
          <h3 className="part-card__heading">Warnings</h3>
          <ul className="part-card__list">
            {candidate.warnings.map((warning) => (
              <li key={formatPartError(warning)}>{formatPartError(warning)}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** The question asked for each file the user imports (SPEC 15.2 to 15.5). */
export function ImportDialog() {
  const queue = useImportStore((state) => state.queue);
  const [busy, setBusy] = useState(false);
  const candidate = queue[0];
  if (candidate === undefined) return null;
  const { part, conflict, refusal } = candidate;
  const remaining = queue.length - 1;
  const position = remaining > 0 ? ` (${remaining} more after this one)` : '';

  const done = (): void => {
    useImportStore.getState().next();
  };
  const add = (mode: AddMode): void => {
    setBusy(true);
    void addToLibrary(candidate, mode)
      .then((message) => {
        useAnnouncementStore.getState().announce(message);
      })
      .catch((error: unknown) => {
        useEditorStore.setState({
          notice: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        setBusy(false);
        done();
      });
  };

  const title =
    part === undefined
      ? `${candidate.fileName} is not a valid part`
      : refusal !== undefined
        ? `${part.definition.meta.name} cannot be added`
        : conflict?.kind === 'same'
          ? `${part.definition.meta.name} is already in the library`
          : conflict?.kind === 'other'
            ? `Another version of ${part.definition.meta.name} is in the library`
            : `Add ${part.definition.meta.name} to the library?`;

  const actions =
    part === undefined || refusal !== undefined || conflict?.kind === 'same' ? (
      <button type="button" className="button button--primary" onClick={done}>
        {remaining > 0 ? 'Next file' : 'Close'}
      </button>
    ) : conflict?.kind === 'other' ? (
      <>
        <button
          type="button"
          className="button button--primary"
          disabled={busy}
          onClick={() => {
            add('replace');
          }}
        >
          Replace
        </button>
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() => {
            add('keep-both');
          }}
        >
          Keep both
        </button>
        <button type="button" className="button" onClick={done}>
          Cancel
        </button>
      </>
    ) : (
      <>
        <button
          type="button"
          className="button button--primary"
          disabled={busy}
          onClick={() => {
            add('add');
          }}
        >
          Add to library
        </button>
        <button type="button" className="button" onClick={done}>
          Cancel
        </button>
      </>
    );

  return (
    <Dialog title={`${title}${position}`} onDismiss={done} actions={actions} wide>
      {refusal !== undefined && (
        <p className="part-card__refusal" role="alert">
          {refusal}
        </p>
      )}
      {candidate.errors.length > 0 && (
        <ul className="part-card__errors" aria-label="Problems in the file">
          {candidate.errors.map((error) => (
            <li key={formatPartError(error)}>
              <code>{error.path === '' ? candidate.fileName : error.path}</code>: {error.message}
            </li>
          ))}
        </ul>
      )}
      {conflict?.kind === 'other' && (
        <p>
          The library has version {conflict.existing.definition.version} of this part; the file is
          version {part?.definition.version}
          {conflict.relation === 'newer'
            ? ', which is newer'
            : conflict.relation === 'older'
              ? ', which is older'
              : ', the same number with different contents'}
          . <strong>Replace</strong> puts the file in its place, everywhere it is used.{' '}
          <strong>Keep both</strong> adds the file beside it under an id of its own. Projects saved
          with the old one keep their own copy either way.
        </p>
      )}
      {conflict?.kind === 'same' && <p>The file is identical to the part you already have.</p>}
      {part !== undefined && <PartCard part={part} candidate={candidate} />}
    </Dialog>
  );
}

/** Export, duplicate or delete a part of the user's library (SPEC 15.6). */
export function ManagePartDialog() {
  const partId = useImportStore((state) => state.managing);
  const [confirming, setConfirming] = useState(false);
  const part = partId === null ? undefined : lookupPart(partId);
  if (partId === null || part === undefined) return null;
  const { name } = part.definition.meta;
  const close = (): void => {
    setConfirming(false);
    useImportStore.getState().manage(null);
  };
  const used = useEditorStore.getState().project.parts.some((data) => data.partId === partId);

  if (confirming) {
    return (
      <Dialog
        title={`Delete ${name} from the library?`}
        onDismiss={close}
        actions={
          <>
            <button
              type="button"
              className="button"
              onClick={() => {
                setConfirming(false);
              }}
            >
              Keep it
            </button>
            <button
              type="button"
              className="button button--danger"
              onClick={() => {
                void deletePart(partId).then(() => {
                  useAnnouncementStore.getState().announce(`${name} was deleted from the library.`);
                  close();
                });
              }}
            >
              Delete
            </button>
          </>
        }
      >
        <p>
          It is removed from this browser.{' '}
          {used
            ? 'The open project uses it and keeps its own copy, so nothing on the bench changes.'
            : 'Projects saved with it keep their own copy.'}{' '}
          Export it first if you may want it back.
        </p>
      </Dialog>
    );
  }

  return (
    <Dialog
      title={name}
      onDismiss={close}
      actions={
        <>
          <button
            type="button"
            className="button"
            onClick={() => {
              exportPart(partId);
            }}
          >
            Export file
          </button>
          <button
            type="button"
            className="button"
            onClick={() => {
              void duplicatePart(partId).then((copy) => {
                if (copy !== undefined) {
                  useAnnouncementStore
                    .getState()
                    .announce(`A copy was added to the library as "${copy}".`);
                }
                close();
              });
            }}
          >
            Duplicate
          </button>
          <button
            type="button"
            className="button"
            onClick={() => {
              setConfirming(true);
            }}
          >
            Delete…
          </button>
          <button type="button" className="button button--primary" onClick={close}>
            Close
          </button>
        </>
      }
    >
      <p>
        {part.definition.id}, version {part.definition.version}. One of{' '}
        {libraryParts().length === 1 ? 'the one part' : `the ${libraryParts().length} parts`} you
        added to the library.
      </p>
    </Dialog>
  );
}
