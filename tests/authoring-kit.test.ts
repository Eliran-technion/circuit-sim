import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CONTROL_TYPES,
  EXPRESSION_FUNCTIONS,
  MODEL_KINDS,
  PART_CATEGORIES,
  PART_SCHEMA_VERSION,
  PIN_TYPES,
  loadPartFromText,
  runSelfTestsAsync,
  stripJsonComments,
} from '@circuit-sim/parts';
import { ELEMENT_TYPE_NAMES } from '../packages/parts/src/model/registry.ts';
import { afterAll, describe, expect, it } from 'vitest';
import { createTestSandbox } from '../packages/parts/tests/support/node-sandbox.ts';

/**
 * SPEC 19.5: the authoring kit is kept in step with the code. The guide is read as its
 * readers will read it: every complete part in it loads and passes its self-tests, every
 * JSON snippet is JSON, every name the code knows is documented, and every reference
 * part in docs/part-examples/ loads as it is, comments and all.
 */

const root = fileURLToPath(new URL('..', import.meta.url));
const guide = readFileSync(join(root, 'docs/COMPONENT_FORMAT.md'), 'utf8');
const checklist = readFileSync(join(root, 'docs/PART_AUTHORING_CHECKLIST.md'), 'utf8');
const examplesDirectory = join(root, 'docs/part-examples');

/** The fenced code blocks of a Markdown text, with the words after the opening fence. */
function codeBlocks(text: string): { info: string; body: string }[] {
  const blocks: { info: string; body: string }[] = [];
  const pattern = /^```([^\n]*)\n([\s\S]*?)^```$/gm;
  for (const match of text.matchAll(pattern)) {
    blocks.push({ info: (match[1] ?? '').trim(), body: match[2] ?? '' });
  }
  return blocks;
}

/** Parses a snippet: as it is, as the members of an object, or as values one per line. */
function parsesAsJson(snippet: string): boolean {
  const text = stripJsonComments(snippet).trim();
  const attempts = [
    text,
    `{${text}}`,
    `[${text
      .split('\n')
      .filter((line) => line.trim() !== '')
      .join(',')}]`,
  ];
  return attempts.some((attempt) => {
    try {
      JSON.parse(attempt);
      return true;
    } catch {
      return false;
    }
  });
}

// Scripts of the guide's parts and of the reference parts run in a real sandbox.
const sandbox = createTestSandbox({ callbackBudgetMs: 5000 });
afterAll(() => {
  sandbox.dispose();
});

const blocks = codeBlocks(guide);
const parts = blocks.filter((block) => block.info === 'json part');
const snippets = blocks.filter(
  (block) => (block.info === 'json' || block.info === 'jsonc') && !block.body.includes('…'),
);

describe('the part format guide', () => {
  it('describes the format version the code writes', () => {
    expect(guide).toContain(`\`schemaVersion\` \`"${PART_SCHEMA_VERSION}"\``);
  });

  it('holds complete parts, each of which loads without a warning and passes its self-tests', async () => {
    expect(parts.length).toBeGreaterThanOrEqual(1);
    for (const block of parts) {
      const result = loadPartFromText(block.body);
      expect(result.ok ? [] : result.errors, block.body.slice(0, 80)).toEqual([]);
      if (!result.ok) continue;
      expect(result.warnings).toEqual([]);
      for (const test of await runSelfTestsAsync(result.part, sandbox)) {
        expect(
          test.status,
          `${result.part.definition.id}: ${test.name} ${test.message ?? ''}`,
        ).toBe('passed');
      }
    }
  });

  it('has only snippets that are JSON, comments aside', () => {
    expect(snippets.length).toBeGreaterThan(10);
    for (const block of snippets) {
      expect(parsesAsJson(block.body), block.body.slice(0, 120)).toBe(true);
    }
  });

  it.each([
    ['element type', ELEMENT_TYPE_NAMES],
    ['expression function', EXPRESSION_FUNCTIONS],
    ['pin type', PIN_TYPES],
    ['category', PART_CATEGORIES],
    ['control type', CONTROL_TYPES],
    ['model kind', MODEL_KINDS],
  ] as const)('documents every %s the code knows', (_, names) => {
    for (const name of names) expect(guide, name).toContain(`\`${name}`);
  });

  it('documents every field of the schema', () => {
    const schema = readFileSync(join(root, 'packages/parts/schema/part.schema.json'), 'utf8');
    const fields = new Set<string>();
    for (const match of schema.matchAll(/"properties":\s*\{([^{}]|\{[^{}]*\})*\}/g)) {
      for (const field of match[0].matchAll(/"([A-Za-z0-9]+)":\s*[{[]/g)) {
        if (field[1] !== undefined) fields.add(field[1]);
      }
    }
    // Words of the schema itself, not of the format.
    for (const word of ['properties', 'items', 'if', 'then', 'else', 'allOf', 'anyOf']) {
      fields.delete(word);
    }
    expect(fields.size).toBeGreaterThan(40);
    for (const field of fields) expect(guide, field).toContain(field);
  });
});

describe('the authoring checklist', () => {
  it('walks from the datasheet to every block of the file', () => {
    for (const word of ['limits', 'operating', 'logic', 'rules', 'selfTests', 'meta.notes']) {
      expect(checklist).toContain(word);
    }
  });
});

describe('the reference parts', () => {
  const files = readdirSync(examplesDirectory).filter((name) => name.endsWith('.part.jsonc'));

  it('cover the model kinds SPEC 19 asks for', () => {
    const kinds = files.map(
      (name) =>
        (
          JSON.parse(stripJsonComments(readFileSync(join(examplesDirectory, name), 'utf8'))) as {
            model: { kind: string };
          }
        ).model.kind,
    );
    expect(files.length).toBeGreaterThanOrEqual(6);
    for (const kind of ['subcircuit', 'behavioral', 'hybrid', 'mcu']) expect(kinds).toContain(kind);
  });

  it.each(files)(
    '%s is commented, loads as it is, and passes what this build can run',
    async (name) => {
      const text = readFileSync(join(examplesDirectory, name), 'utf8');
      expect(text).toMatch(/\/\/ /);
      const result = loadPartFromText(text);
      expect(result.ok ? [] : result.errors).toEqual([]);
      if (!result.ok) return;
      expect(result.warnings).toEqual([]);
      expect(result.part.definition.schemaVersion).toBe(PART_SCHEMA_VERSION);
      expect(result.part.definition.selfTests?.length).toBeGreaterThanOrEqual(1);
      for (const test of await runSelfTestsAsync(result.part, sandbox)) {
        // Boards are simulated from milestone M9 on.
        expect(['passed', 'unsupported'], `${name}: ${test.name}: ${test.message ?? ''}`).toContain(
          test.status,
        );
      }
    },
  );
});
