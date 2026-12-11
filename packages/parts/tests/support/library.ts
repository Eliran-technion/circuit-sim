import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadPart, type LoadedPart, type PartDefinition } from '../../src/index.ts';

const libraryDirectory = fileURLToPath(new URL('../../library/', import.meta.url));

/** File names of every built-in part. */
export function libraryFiles(): string[] {
  return readdirSync(libraryDirectory)
    .filter((name) => name.endsWith('.part.json'))
    .sort();
}

/** The parsed JSON of a built-in part: a fresh copy that a test may mutate. */
export function readLibraryPart(id: string): PartDefinition {
  return JSON.parse(readFileSync(`${libraryDirectory}${id}.part.json`, 'utf8')) as PartDefinition;
}

/** Loads a part definition that is expected to be valid. */
export function mustLoad(definition: unknown): LoadedPart {
  const result = loadPart(definition);
  if (!result.ok) {
    throw new Error(
      `Expected a valid part, got: ${result.errors.map((e) => `${e.path}: ${e.message}`).join(' | ')}`,
    );
  }
  return result.part;
}

/** The error messages a definition produces, as `path: message` strings. */
export function errorsOf(definition: unknown): string[] {
  const result = loadPart(definition);
  return result.ok ? [] : result.errors.map((error) => `${error.path}: ${error.message}`);
}

/** A minimal valid part: one resistor between two pins. Tests build on it. */
export function minimalPart(): PartDefinition {
  return {
    schemaVersion: '1.1',
    id: 'test-part',
    version: '1.0.0',
    meta: { name: 'Test part', category: 'passive' },
    properties: [
      { id: 'resistance', label: 'Resistance', type: 'number', default: 1000, min: 1, max: 1e6 },
    ],
    controls: [
      { id: 'level', label: 'Level', type: 'slider', min: 0, max: 1, default: 0.5 },
      { id: 'enabled', label: 'Enabled', type: 'toggle', default: true },
    ],
    pins: [
      { id: 'A', name: 'A', type: 'passive', position: { x: 1, y: 1 } },
      { id: 'B', name: 'B', type: 'passive', position: { x: 3.54, y: 1 } },
    ],
    visual: {
      widthMm: 5,
      heightMm: 2,
      svg: "<svg viewBox='0 0 50 20' xmlns='http://www.w3.org/2000/svg'><rect id='body' class='shell main' x='0' y='0' width='50' height='20'/><circle id='dot' cx='10' cy='10' r='3'/></svg>",
    },
    model: {
      kind: 'subcircuit',
      elements: [{ type: 'resistor', nodes: ['A', 'B'], params: { r: 'prop.resistance' } }],
    },
  };
}
