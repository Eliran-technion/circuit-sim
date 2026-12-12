import {
  loadPart,
  loadPartFromText,
  runSelfTests,
  runSelfTestsAsync,
  type BehaviorSandbox,
  type LoadedPart,
  type PartDefinition,
  type PartError,
  type SelfTestResult,
} from '@circuit-sim/parts';
import { create } from 'zustand';
import { downloadFile } from '../persistence/project-io.ts';
import { deleteStoredPart, storePart, storedParts } from '../persistence/storage.ts';
import { zipFiles } from '../persistence/zip.ts';
import { createScriptSandbox } from '../sim/script-sandbox.ts';
import { useEditorStore } from '../state/editor-store.ts';
import {
  catalogEntry,
  isReserved,
  libraryParts,
  lookupPart,
  registerPart,
  unregisterPart,
} from './catalog.ts';

/**
 * The user's own parts (SPEC 15): a file is checked by the same loader as every
 * built-in part, its self-tests are run, and it is shown before anything is added. What
 * is added is kept in this browser and appears in the library at once.
 */

/** How an imported part stands to one the app already knows by the same id. */
export type Conflict =
  /** The id belongs to a built-in part or to one in the repository: it cannot be replaced. */
  | { readonly kind: 'reserved'; readonly existing: LoadedPart }
  /** The very same definition is already in the library. */
  | { readonly kind: 'same'; readonly existing: LoadedPart }
  /** Another definition of the part is in the library (or in the open project). */
  | {
      readonly kind: 'other';
      readonly existing: LoadedPart;
      readonly relation: 'newer' | 'older' | 'equal';
    };

export interface ImportCandidate {
  readonly fileName: string;
  /** Present when the file loaded. */
  readonly part?: LoadedPart;
  /** Why the file is not a valid part; empty when it is one. */
  readonly errors: readonly PartError[];
  readonly warnings: readonly PartError[];
  readonly selfTests: readonly SelfTestResult[];
  readonly conflict?: Conflict;
  /** Why it cannot be added at all, if it cannot. */
  readonly refusal?: string;
}

function compareVersions(a: string, b: string): number {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let k = 0; k < 3; k++) {
    const difference = (left[k] ?? 0) - (right[k] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

const sameDefinition = (a: PartDefinition, b: PartDefinition): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * Checks a part file and works out what adding it would mean. Changes nothing. With a
 * sandbox the self-tests of a part with a script run too; without one they are reported
 * as not run.
 */
export async function prepareImport(
  fileName: string,
  text: string,
  sandbox?: BehaviorSandbox,
): Promise<ImportCandidate> {
  const result = loadPartFromText(text);
  if (!result.ok) {
    return {
      fileName,
      errors: result.errors,
      warnings: result.warnings,
      selfTests: [],
      refusal: 'The file is not a valid part. Nothing was imported.',
    };
  }
  const { part } = result;
  const selfTests =
    sandbox === undefined ? runSelfTests(part) : await runSelfTestsAsync(part, sandbox);
  const failing = selfTests.filter((test) => test.status === 'failed' || test.status === 'error');
  const existing = catalogEntry(part.definition.id);
  let conflict: Conflict | undefined;
  if (existing !== undefined) {
    if (isReserved(part.definition.id)) {
      conflict = { kind: 'reserved', existing: existing.part };
    } else if (sameDefinition(existing.part.definition, part.definition)) {
      conflict = { kind: 'same', existing: existing.part };
    } else {
      const order = compareVersions(part.definition.version, existing.part.definition.version);
      conflict = {
        kind: 'other',
        existing: existing.part,
        relation: order > 0 ? 'newer' : order < 0 ? 'older' : 'equal',
      };
    }
  }
  const refusal =
    failing.length > 0
      ? `${failing.length} of its self-tests ${failing.length === 1 ? 'fails' : 'fail'}: ${failing
          .map((test) => `"${test.name}"`)
          .join(', ')}. A part must pass its own tests (SPEC 8.10). Nothing was imported.`
      : conflict?.kind === 'reserved'
        ? `The id "${part.definition.id}" belongs to a part that comes with the app. Give your part an id of its own and import it again.`
        : undefined;
  return {
    fileName,
    part,
    errors: [],
    warnings: result.warnings,
    selfTests,
    ...(conflict === undefined ? {} : { conflict }),
    ...(refusal === undefined ? {} : { refusal }),
  };
}

/** An id that no known part has, made from `base`. */
function freeId(base: string): string {
  if (lookupPart(base) === undefined) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (lookupPart(candidate) === undefined) return candidate;
  }
}

/** The definition with another id and name, loaded again: the result is checked like any import. */
function renamed(definition: PartDefinition, id: string, name: string): LoadedPart {
  const result = loadPart({ ...definition, id, meta: { ...definition.meta, name } });
  if (!result.ok) {
    throw new Error(`The copy could not be made: ${result.errors[0]?.message ?? 'invalid'}`);
  }
  return result.part;
}

const fileTextOf = (definition: PartDefinition): string =>
  `${JSON.stringify(definition, null, 2)}\n`;

/** Whether the open project uses a part. */
function usedByProject(partId: string): boolean {
  return useEditorStore.getState().project.parts.some((part) => part.partId === partId);
}

async function keep(part: LoadedPart): Promise<boolean> {
  registerPart(part, 'library');
  return storePart(part.definition.id, fileTextOf(part.definition));
}

export type AddMode = 'add' | 'replace' | 'keep-both';

/**
 * Adds a checked part to the library. `replace` puts it in the place of the definition
 * with the same id; `keep-both` adds it beside that one under an id of its own. Returns
 * what happened, in a sentence for the user.
 */
export async function addToLibrary(candidate: ImportCandidate, mode: AddMode): Promise<string> {
  const { part } = candidate;
  if (part === undefined || candidate.refusal !== undefined) {
    throw new Error('This part cannot be added.');
  }
  const { definition } = part;
  let added = part;
  if (mode === 'keep-both' && candidate.conflict !== undefined) {
    const suffix = `v${definition.version.replaceAll('.', '-')}`;
    added = renamed(
      definition,
      freeId(`${definition.id}-${suffix}`),
      `${definition.meta.name} (${definition.version})`,
    );
  }
  const stored = await keep(added);
  const where = `${added.definition.meta.name} is in the library`;
  const kept = stored ? '' : ' for this visit only: this browser does not allow storage';
  return mode === 'replace' && candidate.conflict !== undefined
    ? `${where}${kept}, in place of version ${candidate.conflict.existing.definition.version}.`
    : `${where}${kept}.`;
}

/** Adds a copy of a part under a new id, for the user to change and export. */
export async function duplicatePart(partId: string): Promise<string | undefined> {
  const part = lookupPart(partId);
  if (part === undefined) return undefined;
  const copy = renamed(
    part.definition,
    freeId(`${part.definition.id}-copy`),
    `${part.definition.meta.name} (copy)`,
  );
  await keep(copy);
  return copy.definition.id;
}

/** Takes a part out of the library. A project that uses it keeps its own copy (SPEC 15.5). */
export async function deletePart(partId: string): Promise<void> {
  unregisterPart(partId, usedByProject(partId));
  await deleteStoredPart(partId);
}

/** Saves a part's file. */
export function exportPart(partId: string): void {
  const part = lookupPart(partId);
  if (part === undefined) return;
  downloadFile(
    new Blob([fileTextOf(part.definition)], { type: 'application/json' }),
    `${part.definition.id}.part.json`,
  );
}

/** Saves every part of the user's library in one zip file (SPEC 15.6). */
export function exportAllParts(): void {
  const files = libraryParts().map((part) => ({
    name: `${part.definition.id}.part.json`,
    text: fileTextOf(part.definition),
  }));
  if (files.length === 0) return;
  const bytes = zipFiles(files);
  downloadFile(new Blob([bytes.slice().buffer], { type: 'application/zip' }), 'custom-parts.zip');
}

/** Puts the parts kept in this browser into the library. Returns how many failed to load. */
export async function loadStoredParts(): Promise<number> {
  let refused = 0;
  for (const text of await storedParts()) {
    const result = loadPartFromText(text);
    if (result.ok) {
      registerPart(result.part, 'library');
    } else {
      refused += 1;
    }
  }
  return refused;
}

/**
 * Loads the part files committed to `public/parts/` (SPEC 15.7). The build lists them
 * in `parts/index.json`; without that list there are none.
 */
export async function loadRepositoryParts(): Promise<string[]> {
  const problems: string[] = [];
  let names: unknown;
  try {
    const response = await fetch('parts/index.json');
    if (!response.ok) return problems;
    names = await response.json();
  } catch {
    return problems;
  }
  if (!Array.isArray(names)) return problems;
  for (const name of names) {
    if (typeof name !== 'string') continue;
    try {
      const response = await fetch(`parts/${encodeURIComponent(name)}`);
      const result = loadPartFromText(await response.text());
      if (result.ok) {
        registerPart(result.part, 'repo');
      } else {
        problems.push(
          `${name}: ${result.errors[0]?.path ?? ''}: ${result.errors[0]?.message ?? ''}`,
        );
      }
    } catch (error) {
      problems.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return problems;
}

// ----- what the dialogs show -----

interface ImportState {
  /** Files checked and waiting to be looked at, the first one on screen. */
  readonly queue: readonly ImportCandidate[];
  /** The part whose management dialog is open. */
  readonly managing: string | null;
  enqueue(candidates: readonly ImportCandidate[]): void;
  /** Done with the file on screen: on to the next one. */
  next(): void;
  manage(partId: string | null): void;
}

export const useImportStore = create<ImportState>()((set, get) => ({
  queue: [],
  managing: null,
  enqueue: (candidates) => {
    set({ queue: [...get().queue, ...candidates] });
  },
  next: () => {
    set({ queue: get().queue.slice(1) });
  },
  manage: (partId) => {
    set({ managing: partId });
  },
}));

/** Reads files the user chose or dropped, and puts what they hold in front of the user. */
export async function importFiles(files: Iterable<File>): Promise<void> {
  const candidates: ImportCandidate[] = [];
  // One script thread for the self-tests of the whole batch, gone when they are done.
  const sandbox = createScriptSandbox();
  try {
    await prepareAll(files, candidates, sandbox);
  } finally {
    sandbox?.dispose();
  }
  if (candidates.length > 0) useImportStore.getState().enqueue(candidates);
}

async function prepareAll(
  files: Iterable<File>,
  candidates: ImportCandidate[],
  sandbox: BehaviorSandbox | undefined,
): Promise<void> {
  for (const file of files) {
    let text: string;
    try {
      text = await file.text();
    } catch (error) {
      // Moved or deleted since it was chosen, or not readable: say so, and go on with the rest.
      candidates.push({
        fileName: file.name,
        errors: [
          {
            path: '',
            message: `the file could not be read (${error instanceof Error ? error.message : String(error)})`,
          },
        ],
        warnings: [],
        selfTests: [],
        refusal: 'The file could not be read. Nothing was imported.',
      });
      continue;
    }
    candidates.push(await prepareImport(file.name, text, sandbox));
  }
}
