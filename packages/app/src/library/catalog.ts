import { loadPart, type LoadedPart, type PartCategory } from '@circuit-sim/parts';
import type { PartLookup } from '@circuit-sim/sim';
import { create } from 'zustand';

/**
 * Where a part the app knows comes from:
 * - `builtin`: the library that ships with the app (SPEC 14);
 * - `repo`: a `.part.json` in `public/parts/`, loaded at start-up (SPEC 15.7);
 * - `library`: imported by the user and kept in this browser (SPEC 15.4);
 * - `project`: embedded in the open project, and nowhere else.
 * Every one of them goes through the same loader.
 */
export type PartSource = 'builtin' | 'repo' | 'library' | 'project';

export interface CatalogEntry {
  readonly part: LoadedPart;
  readonly source: PartSource;
  /** True for the parts that ship with the app; their definitions are not embedded in projects. */
  readonly builtIn: boolean;
}

const builtInFiles = import.meta.glob('../../../parts/library/*.part.json', {
  eager: true,
  import: 'default',
});

const entries = new Map<string, CatalogEntry>();
const problems: string[] = [];

for (const [path, json] of Object.entries(builtInFiles)) {
  const result = loadPart(json);
  if (result.ok) {
    entries.set(result.part.definition.id, { part: result.part, source: 'builtin', builtIn: true });
  } else {
    // A broken built-in is a build defect; it is reported, never silently dropped.
    const first = result.errors[0];
    problems.push(
      `${path}: ${first === undefined ? 'invalid' : `${first.path}: ${first.message}`}`,
    );
  }
}

/** Built-in part files that failed to load. Empty in a healthy build. */
export const catalogProblems: readonly string[] = problems;

/** Counts the changes to the catalog, so that what lists the parts can follow them. */
export const useCatalogStore = create<{ revision: number }>()(() => ({ revision: 0 }));

function changed(): void {
  useCatalogStore.setState((state) => ({ revision: state.revision + 1 }));
}

export const lookupPart: PartLookup = (partId) => entries.get(partId)?.part;

export function catalogEntry(partId: string): CatalogEntry | undefined {
  return entries.get(partId);
}

export function isBuiltIn(partId: string): boolean {
  return entries.get(partId)?.builtIn === true;
}

/** True when the id is taken by a part the user cannot replace: built in, or in the repo. */
export function isReserved(partId: string): boolean {
  const source = entries.get(partId)?.source;
  return source === 'builtin' || source === 'repo';
}

/**
 * Adds a part from somewhere other than the built-in library. A part already known
 * from a more permanent place is left as it is: the built-in library and the repo
 * outrank the user's library, which outranks a copy embedded in a project.
 */
export function registerPart(
  part: LoadedPart,
  source: Exclude<PartSource, 'builtin'> = 'project',
): void {
  const rank: Record<PartSource, number> = { builtin: 3, repo: 2, library: 1, project: 0 };
  const existing = entries.get(part.definition.id);
  if (existing !== undefined && rank[existing.source] > rank[source]) return;
  // A project's own copy does not replace a part the user keeps in the library.
  if (existing?.source === 'library' && source === 'project') return;
  entries.set(part.definition.id, { part, source, builtIn: false });
  changed();
}

/**
 * Takes a part out of the user's library. When the open project uses it, the project's
 * copy stays, so the bench keeps working (SPEC 15.5).
 */
export function unregisterPart(partId: string, stillUsed: boolean): void {
  const existing = entries.get(partId);
  if (existing?.source !== 'library') return;
  if (stillUsed) {
    entries.set(partId, { ...existing, source: 'project' });
  } else {
    entries.delete(partId);
  }
  changed();
}

/** The parts of the user's library. */
export function libraryParts(): LoadedPart[] {
  return [...entries.values()]
    .filter((entry) => entry.source === 'library')
    .map((entry) => entry.part);
}

/** Every known part, grouped by category in the order of the part format, then by name. */
export function catalogByCategory(): Map<PartCategory, CatalogEntry[]> {
  const groups = new Map<PartCategory, CatalogEntry[]>();
  for (const entry of entries.values()) {
    const { category } = entry.part.definition.meta;
    const group = groups.get(category);
    if (group === undefined) {
      groups.set(category, [entry]);
    } else {
      group.push(entry);
    }
  }
  for (const group of groups.values()) {
    group.sort((a, b) =>
      a.part.definition.meta.name.localeCompare(b.part.definition.meta.name, 'en'),
    );
  }
  return groups;
}

/** For tests: forgets every part that is not built in. */
export function resetCatalog(): void {
  for (const [id, entry] of entries) if (entry.source !== 'builtin') entries.delete(id);
  changed();
}
