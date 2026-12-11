import { PART_CATEGORIES } from '@circuit-sim/parts';
import { useId, useMemo, useRef, useState } from 'react';
import { partMarkup, partViewBox } from '../editor/part-markup.ts';
import {
  catalogByCategory,
  catalogProblems,
  useCatalogStore,
  type CatalogEntry,
} from '../library/catalog.ts';
import { exportAllParts, importFiles, useImportStore } from '../library/custom-parts.ts';
import { PART_CATEGORY_LABELS } from '../part-categories.ts';
import { useEditorStore } from '../state/editor-store.ts';
import { SearchIcon } from './icons.tsx';

function matches(entry: CatalogEntry, needle: string): boolean {
  const { meta, id } = entry.part.definition;
  return [meta.name, id, meta.mpn ?? '', ...(meta.tags ?? [])].some((text) =>
    text.toLowerCase().includes(needle),
  );
}

function LibraryItem({ entry }: { entry: CatalogEntry }) {
  const { part } = entry;
  const { id, meta, visual } = part.definition;
  const active = useEditorStore(
    (state) => state.mode.kind === 'placing' && state.mode.partId === id,
  );
  return (
    <li>
      <button
        type="button"
        className="library-item"
        aria-pressed={active}
        title={meta.description}
        onClick={() => {
          useEditorStore.getState().startPlacing(id);
        }}
      >
        <svg
          className="library-item__thumbnail"
          viewBox={partViewBox(part)}
          // Wide parts such as breadboards are shown as wide as the slot allows.
          preserveAspectRatio="xMidYMid meet"
          aria-hidden="true"
          data-wide={visual.widthMm > 3 * visual.heightMm || undefined}
          dangerouslySetInnerHTML={{ __html: partMarkup(part, `library-${id}`) }}
        />
        <span className="library-item__name">{meta.name}</span>
        {entry.source === 'library' && <span className="library-item__badge">Custom</span>}
        {entry.source === 'project' && (
          <span
            className="library-item__badge"
            title="This part came with the open project and is not in your library"
          >
            Project
          </span>
        )}
      </button>
      {entry.source === 'library' && (
        <button
          type="button"
          className="library-item__manage"
          aria-label={`Manage ${meta.name}`}
          title="Export, duplicate or delete"
          onClick={() => {
            useImportStore.getState().manage(id);
          }}
        >
          ⋯
        </button>
      )}
    </li>
  );
}

export function LibraryPanel() {
  const [query, setQuery] = useState('');
  const headingId = useId();
  const revision = useCatalogStore((state) => state.revision);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the revision says the catalog changed
  const groups = useMemo(() => catalogByCategory(), [revision]);
  const fileInput = useRef<HTMLInputElement>(null);
  const customCount = [...groups.values()]
    .flat()
    .filter((entry) => entry.source === 'library').length;

  const needle = query.trim().toLowerCase();
  const visible = PART_CATEGORIES.map((category) => ({
    category,
    entries: (groups.get(category) ?? []).filter(
      (entry) => needle === '' || matches(entry, needle),
    ),
  })).filter((group) => group.entries.length > 0);

  return (
    <aside className="panel library" aria-labelledby={headingId}>
      <div className="library__head">
        <h2 className="panel__heading" id={headingId}>
          Part library
        </h2>
        <button
          type="button"
          className="button library__import"
          title="Add parts from .part.json files. You can also drop the files onto the window."
          onClick={() => fileInput.current?.click()}
        >
          Import part
        </button>
        <input
          ref={fileInput}
          type="file"
          multiple
          accept=".json,application/json"
          className="visually-hidden"
          aria-label="Part files to import"
          tabIndex={-1}
          onChange={(event) => {
            const input = event.currentTarget;
            const files = [...(input.files ?? [])];
            void importFiles(files).then(() => {
              // Let the same files be chosen again later.
              input.value = '';
            });
          }}
        />
      </div>

      <label className="search">
        <SearchIcon />
        <span className="visually-hidden">Search the part library</span>
        <input
          type="search"
          className="search__input"
          placeholder="Search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
      </label>

      {catalogProblems.length > 0 && (
        <p className="panel__note panel__note--problem" role="alert">
          {catalogProblems.length} built-in part {catalogProblems.length === 1 ? 'file' : 'files'}{' '}
          could not be loaded: {catalogProblems[0]}
        </p>
      )}

      {visible.length === 0 ? (
        <p className="panel__note" role="status">
          No part matches “{query.trim()}”.
        </p>
      ) : (
        visible.map(({ category, entries }) => (
          <section key={category} className="library__category">
            <h3 className="library__category-name">{PART_CATEGORY_LABELS[category]}</h3>
            <ul className="library__items" aria-label={PART_CATEGORY_LABELS[category]}>
              {entries.map((entry) => (
                <LibraryItem key={entry.part.definition.id} entry={entry} />
              ))}
            </ul>
          </section>
        ))
      )}

      {customCount > 0 && (
        <button
          type="button"
          className="button library__export"
          title="Save every part you added to the library in one zip file"
          onClick={exportAllParts}
        >
          Export all custom parts ({customCount})
        </button>
      )}
    </aside>
  );
}
