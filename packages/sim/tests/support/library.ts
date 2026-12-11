import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadPart, type LoadedPart, type PartDefinition } from '@circuit-sim/parts';
import type { PartLookup } from '../../src/index.ts';

const libraryDirectory = fileURLToPath(new URL('../../../parts/library/', import.meta.url));
const cache = new Map<string, LoadedPart>();

for (const file of readdirSync(libraryDirectory)) {
  if (!file.endsWith('.part.json')) continue;
  const result = loadPart(JSON.parse(readFileSync(`${libraryDirectory}${file}`, 'utf8')));
  if (!result.ok) throw new Error(`${file} does not load: ${result.errors[0]?.message ?? ''}`);
  cache.set(result.part.definition.id, result.part);
}

/** Looks up a built-in part by id. */
export const lookup: PartLookup = (partId) => cache.get(partId);

/** The definition of a built-in part; throws when there is none. */
export function definitionOf(partId: string): PartDefinition {
  const part = cache.get(partId);
  if (part === undefined) throw new Error(`The library has no part "${partId}".`);
  return part.definition;
}

export const libraryIds: readonly string[] = [...cache.keys()].sort();
