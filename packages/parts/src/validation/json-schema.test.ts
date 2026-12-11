import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { libraryFiles, minimalPart, readLibraryPart } from '../../tests/support/library.ts';
import { partSchema } from '../loader.ts';
import { formatPartError } from './errors.ts';
import { SchemaValidator, type JsonSchema } from './json-schema.ts';

function errors(schema: JsonSchema, value: unknown): string[] {
  return new SchemaValidator(schema).validate(value).map(formatPartError);
}

describe('SchemaValidator: keywords', () => {
  it('type: names what it expected and what it got', () => {
    expect(errors({ type: 'number' }, 'x')).toEqual(['expected number, got string']);
    expect(errors({ type: 'string' }, 5)).toEqual(['expected string, got 5']);
    expect(errors({ type: ['number', 'string'] }, null)).toEqual([
      'expected number or string, got null',
    ]);
    expect(errors({ type: 'object' }, [])).toEqual(['expected object, got array']);
    expect(errors({ type: 'integer' }, 1.5)).toEqual(['expected integer, got 1.5']);
    expect(errors({ type: 'integer' }, 2)).toEqual([]);
  });

  it('enum and const: list the allowed values and suggest a near miss', () => {
    expect(errors({ enum: ['open', 'short'] }, 'shrt')).toEqual([
      'expected one of "open", "short", got "shrt" (did you mean "short"?)',
    ]);
    expect(errors({ const: 'js' }, 'python')).toEqual(['expected "js", got "python"']);
    expect(errors({ enum: [1, 2] }, 2)).toEqual([]);
  });

  it('numeric bounds', () => {
    expect(errors({ minimum: 0 }, -1)).toEqual(['expected a number >= 0, got -1']);
    expect(errors({ exclusiveMinimum: 0 }, 0)).toEqual(['expected a number > 0, got 0']);
    expect(errors({ maximum: 1 }, 2)).toEqual(['expected a number <= 1, got 2']);
    expect(errors({ exclusiveMaximum: 1 }, 1)).toEqual(['expected a number < 1, got 1']);
    expect(errors({ minimum: 0, maximum: 1 }, 0.5)).toEqual([]);
  });

  it('strings: length and pattern, with a human hint when the schema has one', () => {
    expect(errors({ minLength: 1 }, '')).toEqual(['must not be empty']);
    expect(errors({ minLength: 3 }, 'ab')).toEqual(['must be at least 3 characters long']);
    expect(errors({ maxLength: 2 }, 'abc')).toEqual(['must be at most 2 characters long']);
    expect(errors({ pattern: '^[a-z]+$' }, 'A1')).toEqual([
      '"A1" does not match the pattern ^[a-z]+$',
    ]);
    expect(errors({ pattern: '^[a-z]+$', 'x-hint': 'lower-case letters' }, 'A1')).toEqual([
      '"A1" is not valid: expected lower-case letters',
    ]);
  });

  it('objects: required, unknown properties with a suggestion, nested paths', () => {
    const schema: JsonSchema = {
      type: 'object',
      required: ['limits'],
      additionalProperties: false,
      properties: {
        limits: {
          type: 'object',
          additionalProperties: false,
          properties: { vMax: { type: 'number' } },
        },
      },
    };
    expect(errors(schema, {})).toEqual(['limits: is required']);
    expect(errors(schema, { limits: { vMax: '6' } })).toEqual([
      'limits.vMax: expected number, got string',
    ]);
    expect(errors(schema, { limits: {}, limit: 1 })).toEqual([
      'limit: unknown property (did you mean "limits"?)',
    ]);
    expect(errors(schema, { limits: { 'v max': 1 } })).toEqual([
      'limits["v max"]: unknown property (did you mean "vMax"?)',
    ]);
  });

  it('objects: additionalProperties as a schema, propertyNames, minProperties', () => {
    const map: JsonSchema = {
      type: 'object',
      propertyNames: { pattern: '^[a-z]+$', 'x-hint': 'a lower-case name' },
      additionalProperties: { type: 'number' },
      minProperties: 1,
    };
    expect(errors(map, { a: 1 })).toEqual([]);
    expect(errors(map, {})).toEqual(['needs at least 1 properties']);
    expect(errors(map, { a: 'x' })).toEqual(['a: expected number, got string']);
    expect(errors(map, { Bad: 1 })).toEqual([
      'Bad: name "Bad" is not valid: expected a lower-case name',
    ]);
  });

  it('arrays: item paths, counts and repeats', () => {
    const schema: JsonSchema = {
      type: 'array',
      minItems: 2,
      maxItems: 3,
      uniqueItems: true,
      items: { type: 'string' },
    };
    expect(errors(schema, ['a'])).toEqual(['needs at least 2 items, has 1']);
    expect(errors(schema, ['a', 'b', 'c', 'd'])).toEqual(['allows at most 3 items, has 4']);
    expect(errors(schema, ['a', 5])).toEqual(['[1]: expected string, got 5']);
    expect(errors(schema, ['a', 'b', 'a'])).toEqual(['[2]: repeats item 0 ("a")']);
  });

  it('$ref resolves into $defs and keeps the path of the value', () => {
    const schema: JsonSchema = {
      type: 'object',
      properties: { pins: { type: 'array', items: { $ref: '#/$defs/pin' } } },
      $defs: { pin: { type: 'object', required: ['id'] } },
    };
    expect(errors(schema, { pins: [{ id: 'A' }, {}] })).toEqual(['pins[1].id: is required']);
  });

  it('if / then / else picks the branch by a discriminator', () => {
    const schema: JsonSchema = {
      type: 'object',
      if: { properties: { kind: { const: 'a' } }, required: ['kind'] },
      then: { required: ['alpha'] },
      else: { required: ['other'] },
    };
    expect(errors(schema, { kind: 'a' })).toEqual(['alpha: is required']);
    expect(errors(schema, { kind: 'b' })).toEqual(['other: is required']);
    expect(errors(schema, { kind: 'a', alpha: 1 })).toEqual([]);
  });

  it('anyOf reports the branch that got furthest, or the hint when none got anywhere', () => {
    const schema: JsonSchema = {
      'x-hint': '"open", "short", or an object with "elements"',
      anyOf: [
        { enum: ['open', 'short'] },
        { type: 'object', required: ['elements'], properties: { elements: { type: 'array' } } },
      ],
    };
    expect(errors(schema, 'open')).toEqual([]);
    expect(errors(schema, { elements: [] })).toEqual([]);
    expect(errors(schema, 7)).toEqual(['expected "open", "short", or an object with "elements"']);
    expect(errors(schema, { elements: 5 })).toEqual(['elements: expected array, got 5']);
  });

  it('allOf and not', () => {
    expect(errors({ allOf: [{ minimum: 0 }, { maximum: 1 }] }, 2)).toEqual([
      'expected a number <= 1, got 2',
    ]);
    expect(
      errors({ not: { required: ['x'] }, 'x-hint': 'x is not allowed here' }, { x: 1 }),
    ).toEqual(['x is not allowed here']);
    expect(errors({ not: { required: ['x'] } }, {})).toEqual([]);
  });

  it('boolean schemas', () => {
    expect(errors(true, 'anything')).toEqual([]);
    expect(errors(false, 'anything')).toEqual(['is not allowed here']);
  });

  it('refuses a schema that uses a keyword it does not implement', () => {
    expect(() => new SchemaValidator({ type: 'string', format: 'uri' })).toThrow(
      'Schema at # uses the unsupported keyword "format".',
    );
    expect(() => new SchemaValidator({ properties: { a: { oneOf: [] } } })).toThrow(
      'Schema at #/properties/a uses the unsupported keyword "oneOf".',
    );
  });

  it('refuses a reference that points nowhere', () => {
    expect(() => new SchemaValidator({ $ref: '#/$defs/missing' }).validate(1)).toThrow(
      'Schema reference "#/$defs/missing" does not resolve.',
    );
  });
});

describe('the part schema against a reference validator (Ajv, draft 2020-12)', () => {
  // Strict about unknown keywords and malformed schemas. Its two style checks, which ask
  // for a "type" beside every "required" and "properties", are off: the branches of
  // if / then inherit their type from the schema they sit in.
  const ajv = new Ajv2020({
    allErrors: true,
    strict: true,
    strictTypes: false,
    strictRequired: false,
  });
  ajv.addKeyword('x-hint');
  const reference = ajv.compile(partSchema as object);
  const ours = new SchemaValidator(partSchema);

  /** Returns true when both validators give the same verdict. */
  function agree(value: unknown): { ours: boolean; reference: boolean } {
    return { ours: ours.validate(value).length === 0, reference: reference(value) };
  }

  it('is itself a valid draft 2020-12 schema', () => {
    // Compiling in strict mode above would have thrown otherwise.
    expect(reference.schema).toBe(partSchema);
  });

  it.each(libraryFiles())('both accept the library part %s', (file) => {
    const definition = readLibraryPart(file.replace('.part.json', ''));
    expect(agree(definition)).toEqual({ ours: true, reference: true });
  });

  /** Ways to break a valid part. Each must be rejected by both validators. */
  const mutations: [string, (part: Record<string, unknown>) => void][] = [
    ['schemaVersion unknown', (p) => (p.schemaVersion = '2.0')],
    ['id not kebab-case', (p) => (p.id = 'LED_Red')],
    ['version not semver', (p) => (p.version = '1.0')],
    ['meta missing', (p) => delete p.meta],
    ['unknown top-level property', (p) => (p.colour = 'red')],
    ['category not in the enum', (p) => ((p.meta as Record<string, unknown>).category = 'leds')],
    ['pins empty', (p) => (p.pins = [])],
    ['pin type invalid', (p) => ((p.pins as Record<string, unknown>[])[0]!.type = 'power')],
    [
      'pin position missing y',
      (p) => ((p.pins as Record<string, unknown>[])[0]!.position = { x: 1 }),
    ],
    [
      'pin limit not a number',
      (p) => ((p.pins as Record<string, unknown>[])[1]!.limits = { vMax: '6' }),
    ],
    ['pin id with a dot', (p) => ((p.pins as Record<string, unknown>[])[0]!.id = 'A.1')],
    ['visual width zero', (p) => ((p.visual as Record<string, unknown>).widthMm = 0)],
    ['model kind unknown', (p) => (p.model = { kind: 'magic' })],
    ['subcircuit without elements', (p) => (p.model = { kind: 'subcircuit' })],
    [
      'behavioral with the wrong language',
      (p) => (p.model = { kind: 'behavioral', language: 'lua', source: 'x' }),
    ],
    ['breadboard with extra fields', (p) => (p.model = { kind: 'breadboard', elements: [] })],
    [
      'element with one node',
      (p) => (p.model = { kind: 'subcircuit', elements: [{ type: 'resistor', nodes: ['A'] }] }),
    ],
    [
      'property id not an identifier',
      (p) => (p.properties = [{ id: 'my-prop', label: 'x', type: 'number', default: 1 }]),
    ],
    [
      'control type invalid',
      (p) => (p.controls = [{ id: 'c', label: 'x', type: 'dial', default: 1 }]),
    ],
    [
      'rule id lower-case',
      (p) =>
        (p.rules = [
          {
            id: 'bad',
            severity: 'error',
            phase: 'runtime',
            when: '1',
            title: 't',
            explanation: 'e',
            suggestion: 's',
          },
        ]),
    ],
    [
      'rule severity invalid',
      (p) =>
        (p.rules = [
          {
            id: 'BAD',
            severity: 'fatal',
            phase: 'runtime',
            when: '1',
            title: 't',
            explanation: 'e',
            suggestion: 's',
          },
        ]),
    ],
    ['damage becomes invalid', (p) => (p.damage = { burn: { becomes: 'melted' } })],
    [
      'self-test without expectations',
      (p) =>
        (p.selfTests = [
          {
            name: 't',
            circuit: { parts: [{ ref: 'DUT', self: true }], nets: [] },
            runFor: 0,
            expect: [],
          },
        ]),
    ],
    [
      'self-test expectation without bounds',
      (p) =>
        (p.selfTests = [
          {
            name: 't',
            circuit: { parts: [{ ref: 'DUT', self: true }], nets: [] },
            runFor: 0,
            expect: [{ expr: '1' }],
          },
        ]),
    ],
    [
      'self-test part that is neither self nor primitive',
      (p) =>
        (p.selfTests = [
          {
            name: 't',
            circuit: { parts: [{ ref: 'X' }], nets: [] },
            runFor: 0,
            expect: [{ expr: '1', min: 0 }],
          },
        ]),
    ],
    [
      'self-test running for a minute',
      (p) =>
        (p.selfTests = [
          {
            name: 't',
            circuit: { parts: [{ ref: 'DUT', self: true }], nets: [] },
            runFor: 60,
            expect: [{ expr: '1', min: 0 }],
          },
        ]),
    ],
    [
      '3D solid of an unknown shape',
      (p) =>
        ((p.visual as Record<string, unknown>).model3d = {
          solids: [{ shape: 'torus', color: '#000000' }],
        }),
    ],
    [
      '3D box without a size',
      (p) =>
        ((p.visual as Record<string, unknown>).model3d = {
          solids: [{ shape: 'box', color: '#000000', center: [0, 0, 0] }],
        }),
    ],
    [
      '3D colour not hex',
      (p) =>
        ((p.visual as Record<string, unknown>).model3d = {
          solids: [{ shape: 'sphere', color: 'red', center: [0, 0, 0], radius: 1 }],
        }),
    ],
    [
      '3D cylinder with a box field',
      (p) =>
        ((p.visual as Record<string, unknown>).model3d = {
          solids: [
            {
              shape: 'cylinder',
              color: '#000000',
              center: [0, 0, 0],
              radius: 1,
              height: 1,
              size: [1, 1, 1],
            },
          ],
        }),
    ],
    [
      '3D model in a 1.0 file',
      (p) => {
        p.schemaVersion = '1.0';
        (p.visual as Record<string, unknown>).model3d = {
          solids: [{ shape: 'sphere', color: '#000000', center: [0, 0, 0], radius: 1 }],
        };
      },
    ],
  ];

  it.each(mutations)('both reject: %s', (_, mutate) => {
    const definition = minimalPart() as unknown as Record<string, unknown>;
    mutate(definition);
    expect(agree(definition)).toEqual({ ours: false, reference: false });
  });

  it('both accept the minimal part, and a 1.0 file without a 3D model', () => {
    expect(agree(minimalPart())).toEqual({ ours: true, reference: true });
    expect(agree({ ...minimalPart(), schemaVersion: '1.0' })).toEqual({
      ours: true,
      reference: true,
    });
  });
});
