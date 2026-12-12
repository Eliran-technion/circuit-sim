/**
 * The `.circuit.json` project file (docs/SPEC.md, section 16): the project with every
 * part definition that is not built in embedded, a schema version, and migrations from
 * older versions "from day one".
 */
import {
  SchemaValidator,
  findJsonSyntaxProblem,
  formatPartError,
  type JsonSchema,
  type PartDefinition,
} from '@circuit-sim/parts';
import { PROJECT_FILE_VERSION, type Project } from './types.ts';

const point: JsonSchema = {
  type: 'object',
  required: ['x', 'y'],
  additionalProperties: false,
  properties: { x: { type: 'number' }, y: { type: 'number' } },
};
const pinRef: JsonSchema = {
  type: 'object',
  required: ['instanceId', 'pinId'],
  additionalProperties: false,
  properties: {
    instanceId: { type: 'string', minLength: 1 },
    pinId: { type: 'string', minLength: 1 },
  },
};
const scalarMap: JsonSchema = {
  type: 'object',
  additionalProperties: { type: ['number', 'string', 'boolean'] },
};

/** Shape of a project file of the current version. */
const PROJECT_SCHEMA: JsonSchema = {
  type: 'object',
  required: [
    'id',
    'name',
    'schemaVersion',
    'parts',
    'wires',
    'firmware',
    'embeddedPartDefs',
    'settings',
  ],
  additionalProperties: false,
  properties: {
    id: { type: 'string', minLength: 1 },
    name: { type: 'string', minLength: 1 },
    schemaVersion: { type: 'integer', minimum: 1 },
    parts: {
      type: 'array',
      items: {
        type: 'object',
        required: [
          'instanceId',
          'partId',
          'partVersion',
          'position',
          'rotation',
          'props',
          'controlValues',
          'damageState',
        ],
        additionalProperties: false,
        properties: {
          instanceId: {
            type: 'string',
            pattern: '^[A-Za-z_][A-Za-z0-9_-]*$',
            'x-hint': 'a reference such as "R1": letters, digits, dashes and underscores',
          },
          partId: { type: 'string', minLength: 1 },
          partVersion: { type: 'string' },
          position: point,
          rotation: { enum: [0, 90, 180, 270] },
          props: scalarMap,
          controlValues: scalarMap,
          damageState: { enum: ['ok', 'stressed', 'destroyed'] },
        },
      },
    },
    wires: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'from', 'to', 'color', 'path'],
        additionalProperties: false,
        properties: {
          id: { type: 'string', minLength: 1 },
          from: pinRef,
          to: pinRef,
          color: {
            type: 'string',
            pattern: '^#[0-9a-fA-F]{6}$',
            'x-hint': 'a six-digit hex colour, e.g. "#d32f2f"',
          },
          path: { type: 'array', items: point },
        },
      },
    },
    firmware: {
      type: 'object',
      required: ['files'],
      additionalProperties: false,
      properties: {
        files: {
          type: 'array',
          items: {
            type: 'object',
            required: ['name', 'content'],
            additionalProperties: false,
            properties: { name: { type: 'string', minLength: 1 }, content: { type: 'string' } },
          },
        },
        mode: { enum: ['program', 'scripted'] },
        program: {
          type: 'object',
          required: ['name', 'hex'],
          additionalProperties: false,
          properties: {
            name: { type: 'string' },
            hex: { type: 'string' },
            builtFrom: { type: 'string' },
          },
        },
        board: { type: 'string' },
      },
    },
    embeddedPartDefs: { type: 'array', items: { type: 'object' } },
    settings: {
      type: 'object',
      required: ['realisticDamage'],
      additionalProperties: false,
      properties: { realisticDamage: { type: 'boolean' } },
    },
  },
};

const validator = new SchemaValidator(PROJECT_SCHEMA);

/**
 * Migrations, by the version they upgrade **from**. Each takes the parsed file of that
 * version and returns the file of the next one. Add one here whenever
 * `PROJECT_FILE_VERSION` goes up, and never remove one.
 */
const MIGRATIONS: Readonly<
  Record<number, (file: Record<string, unknown>) => Record<string, unknown>>
> = {
  // 2 (M9): the firmware may also hold a compiled program, a mode and a board. A version 1
  // file has none of them and reads the same.
  1: (file) => file,
};

export type ParseProjectResult =
  | { readonly ok: true; readonly project: Project; readonly migratedFrom: number | undefined }
  | { readonly ok: false; readonly errors: readonly string[] };

/** The text of a `.circuit.json` file for this project. */
export function serializeProject(project: Project): string {
  return `${JSON.stringify(project, null, 2)}\n`;
}

/** A file name for the project, safe on every operating system. */
export function projectFileName(project: Pick<Project, 'name'>): string {
  const base = project.name
    .trim()
    .replace(/[^A-Za-z0-9 _.-]+/g, '')
    .replace(/\s+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .toLowerCase();
  return `${base === '' ? 'project' : base}.circuit.json`;
}

/**
 * Reads a `.circuit.json` file: checks it, upgrades it if it was written by an older
 * version, and returns the project. Part definitions embedded in it are returned as they
 * are; the caller loads them through the part loader, like any other part file.
 */
export function parseProject(text: string): ParseProjectResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const problem = findJsonSyntaxProblem(text);
    return {
      ok: false,
      errors: [
        problem === undefined
          ? `The file is not valid JSON: ${error instanceof Error ? error.message : String(error)}`
          : `The file is not valid JSON (line ${problem.line}, column ${problem.column}): ${problem.message}`,
      ],
    };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, errors: ['The file does not contain a project.'] };
  }

  let file = parsed as Record<string, unknown>;
  const version = file.schemaVersion;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    return {
      ok: false,
      errors: ['schemaVersion: is required and must be a whole number of 1 or more'],
    };
  }
  if (version > PROJECT_FILE_VERSION) {
    return {
      ok: false,
      errors: [
        `This project was saved by a newer version of the app (file version ${version}; this build reads up to ${PROJECT_FILE_VERSION}).`,
      ],
    };
  }
  for (let from = version; from < PROJECT_FILE_VERSION; from++) {
    const migrate = MIGRATIONS[from];
    if (migrate === undefined) {
      return {
        ok: false,
        errors: [`No migration from project file version ${from} is available.`],
      };
    }
    file = { ...migrate(file), schemaVersion: from + 1 };
  }

  const errors = validator.validate(file).map(formatPartError);
  if (errors.length > 0) return { ok: false, errors };

  const project = file as unknown as Project;
  const duplicates = project.parts
    .map((part) => part.instanceId)
    .filter((instanceId, index, all) => all.indexOf(instanceId) !== index);
  if (duplicates.length > 0) {
    return {
      ok: false,
      errors: [`parts: the reference "${duplicates[0] ?? ''}" is used more than once`],
    };
  }
  return {
    ok: true,
    project,
    migratedFrom: version === PROJECT_FILE_VERSION ? undefined : version,
  };
}

/**
 * Returns the project with the definitions of its non-built-in parts embedded, and
 * definitions it no longer uses dropped.
 */
export function embedPartDefinitions(
  project: Project,
  definitionOf: (partId: string) => PartDefinition | undefined,
  isBuiltIn: (partId: string) => boolean,
): Project {
  const used = new Set(project.parts.map((part) => part.partId));
  const embedded: PartDefinition[] = [];
  for (const partId of [...used].sort()) {
    if (isBuiltIn(partId)) continue;
    const definition =
      definitionOf(partId) ?? project.embeddedPartDefs.find((candidate) => candidate.id === partId);
    if (definition !== undefined) embedded.push(definition);
  }
  return { ...project, embeddedPartDefs: embedded };
}
