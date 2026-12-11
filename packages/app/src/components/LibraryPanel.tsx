import { PART_CATEGORIES } from '@circuit-sim/parts';
import { useId, useMemo, useState } from 'react';
import { partMarkup, partViewBox } from '../editor/part-markup.ts';
import { catalogByCategory, catalogProblems, type CatalogEntry } from '../library/catalog.ts';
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
        {!entry.builtIn && <span className="library-item__badge">Custom</span>}
      </button>
    </li>
  );
}

export function LibraryPanel() {
  const [query, setQuery] = useState('');
  const headingId = useId();
  const groups = useMemo(() => catalogByCategory(), []);

  const needle = query.trim().toLowerCase();
  const visible = PART_CATEGORIES.map((category) => ({
    category,
    entries: (groups.get(category) ?? []).filter(
      (entry) => needle === '' || matches(entry, needle),
    ),
  })).filter((group) => group.entries.length > 0);

  return (
    <aside className="panel library" aria-labelledby={headingId}>
      <h2 className="panel__heading" id={headingId}>
        Part library
      </h2>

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
    </aside>
  );
}
