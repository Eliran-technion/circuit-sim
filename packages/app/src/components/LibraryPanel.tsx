import { PART_CATEGORIES } from '@circuit-sim/parts';
import { useId, useState } from 'react';
import { PART_CATEGORY_LABELS } from '../part-categories.ts';
import { SearchIcon } from './icons.tsx';

export function LibraryPanel() {
  const [query, setQuery] = useState('');
  const headingId = useId();

  const needle = query.trim().toLowerCase();
  const categories = PART_CATEGORIES.filter((category) =>
    PART_CATEGORY_LABELS[category].toLowerCase().includes(needle),
  );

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

      {categories.length > 0 ? (
        <ul className="category-list" aria-label="Categories">
          {categories.map((category) => (
            <li key={category} className="category-list__item">
              {PART_CATEGORY_LABELS[category]}
            </li>
          ))}
        </ul>
      ) : (
        <p className="panel__note" role="status">
          No category matches “{query.trim()}”.
        </p>
      )}

      <p className="panel__note">No parts are installed in this build yet.</p>
    </aside>
  );
}
