import { loadPart, type LoadedPart, type PartCategory } from '@circuit-sim/parts';
import type { PartLookup } from '@circuit-sim/sim';

/**
 * The parts the app knows: the built-in library, loaded through exactly the same loader
 * as a part the user imports (SPEC 14), plus any definitions embedded in open projects.
 */
export interface CatalogEntry {
  readonly part: LoadedPart;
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
    entries.set(result.part.definition.id, { part: result.part, builtIn: true });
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

export const lookupPart: PartLookup = (partId) => entries.get(partId)?.part;

export function isBuiltIn(partId: string): boolean {
  return entries.get(partId)?.builtIn === true;
}

/** Adds a part that is not built in, e.g. one embedded in a project file. */
export function registerPart(part: LoadedPart): void {
  if (!isBuiltIn(part.definition.id)) entries.set(part.definition.id, { part, builtIn: false });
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
