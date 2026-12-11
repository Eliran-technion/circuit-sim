import { childPath, didYouMean, type PartError } from './errors.ts';

/**
 * A JSON Schema validator for the subset of draft 2020-12 that the part schema uses.
 *
 * It exists for the sake of its error messages: every problem is reported at the exact
 * path it occurs, in words a part author can act on. It needs no code generation, so it
 * runs anywhere, including under a strict content security policy. A test checks that it
 * agrees with a reference validator on every schema keyword in use.
 */

export type JsonSchema = boolean | Readonly<Record<string, unknown>>;

/** Keywords that describe the schema and do not constrain values. */
const ANNOTATIONS = new Set(['$schema', '$id', '$defs', 'title', 'description', 'x-hint']);

/** Keywords this validator implements. Anything else in a schema is a programming error. */
const KEYWORDS = new Set([
  '$ref',
  'type',
  'enum',
  'const',
  'properties',
  'required',
  'additionalProperties',
  'propertyNames',
  'minProperties',
  'items',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'minLength',
  'maxLength',
  'pattern',
  'allOf',
  'anyOf',
  'not',
  'if',
  'then',
  'else',
]);

/** Keywords whose value is a schema, a list of schemas or a map of schemas. */
const SUBSCHEMA = new Set([
  'additionalProperties',
  'propertyNames',
  'items',
  'not',
  'if',
  'then',
  'else',
]);
const SUBSCHEMA_LIST = new Set(['allOf', 'anyOf']);
const SUBSCHEMA_MAP = new Set(['properties', '$defs']);

type JsonType = 'null' | 'boolean' | 'number' | 'string' | 'array' | 'object';

function typeOf(value: unknown): JsonType | 'undefined' {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  const type = typeof value;
  if (type === 'boolean' || type === 'number' || type === 'string' || type === 'object')
    return type;
  return 'undefined';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function show(value: unknown): string {
  // JSON.stringify gives undefined, not a string, for a value JSON cannot represent.
  const json = JSON.stringify(value) as string | undefined;
  const text = json ?? String(value);
  return text.length > 40 ? `${text.slice(0, 37)}...` : text;
}

function matchesType(value: unknown, type: string): boolean {
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  return typeOf(value) === type;
}

function article(noun: string): string {
  return /^[aeiou]/.test(noun) ? `an ${noun}` : `a ${noun}`;
}

export class SchemaValidator {
  private readonly root: JsonSchema;
  private readonly patterns = new Map<string, RegExp>();

  constructor(root: JsonSchema) {
    this.root = root;
    this.checkKeywords(root, '#');
  }

  /** Every problem with `value`, in document order. Empty when it is valid. */
  validate(value: unknown): PartError[] {
    const errors: PartError[] = [];
    this.check(this.root, value, '', errors);
    return errors;
  }

  private checkKeywords(schema: unknown, where: string): void {
    if (typeof schema === 'boolean') return;
    if (!isRecord(schema)) throw new Error(`Schema at ${where} is not an object or a boolean.`);
    for (const [keyword, value] of Object.entries(schema)) {
      if (!KEYWORDS.has(keyword) && !ANNOTATIONS.has(keyword)) {
        throw new Error(`Schema at ${where} uses the unsupported keyword "${keyword}".`);
      }
      if (SUBSCHEMA.has(keyword)) {
        this.checkKeywords(value, `${where}/${keyword}`);
      } else if (SUBSCHEMA_LIST.has(keyword) && Array.isArray(value)) {
        value.forEach((item, i) => {
          this.checkKeywords(item, `${where}/${keyword}/${i}`);
        });
      } else if (SUBSCHEMA_MAP.has(keyword) && isRecord(value)) {
        for (const [name, item] of Object.entries(value)) {
          this.checkKeywords(item, `${where}/${keyword}/${name}`);
        }
      }
    }
  }

  private resolve(reference: string): JsonSchema {
    const prefix = '#/$defs/';
    const definitions = isRecord(this.root) ? this.root.$defs : undefined;
    const target =
      reference.startsWith(prefix) && isRecord(definitions)
        ? definitions[reference.slice(prefix.length)]
        : undefined;
    if (typeof target !== 'boolean' && !isRecord(target)) {
      throw new Error(`Schema reference "${reference}" does not resolve.`);
    }
    return target;
  }

  private pattern(source: string): RegExp {
    let compiled = this.patterns.get(source);
    if (compiled === undefined) {
      compiled = new RegExp(source, 'u');
      this.patterns.set(source, compiled);
    }
    return compiled;
  }

  private passes(schema: JsonSchema, value: unknown): boolean {
    const errors: PartError[] = [];
    this.check(schema, value, '', errors);
    return errors.length === 0;
  }

  private check(schema: JsonSchema, value: unknown, path: string, errors: PartError[]): void {
    if (schema === true) return;
    if (schema === false) {
      errors.push({ path, message: 'is not allowed here' });
      return;
    }
    const hint = typeof schema['x-hint'] === 'string' ? schema['x-hint'] : undefined;
    const fail = (message: string): void => {
      errors.push({ path, message });
    };

    const reference = schema.$ref;
    if (typeof reference === 'string') this.check(this.resolve(reference), value, path, errors);

    // ----- type: when it fails nothing else about the value is worth reporting -----
    const type = schema.type;
    if (type !== undefined) {
      const allowed = (Array.isArray(type) ? type : [type]).map(String);
      if (!allowed.some((candidate) => matchesType(value, candidate))) {
        const expected =
          allowed.length === 1
            ? (allowed[0] ?? '')
            : `${allowed.slice(0, -1).join(', ')} or ${allowed[allowed.length - 1] ?? ''}`;
        fail(
          `expected ${expected}, got ${typeOf(value) === 'number' ? show(value) : typeOf(value)}`,
        );
        return;
      }
    }

    const options = schema.enum;
    if (Array.isArray(options) && !options.some((option) => show(option) === show(value))) {
      fail(
        `expected one of ${options.map(show).join(', ')}, got ${show(value)}${
          typeof value === 'string' ? didYouMean(value, options.map(String)) : ''
        }`,
      );
      return;
    }
    if ('const' in schema && show(schema.const) !== show(value)) {
      fail(`expected ${show(schema.const)}, got ${show(value)}`);
      return;
    }

    if (typeof value === 'number') this.checkNumber(schema, value, fail);
    if (typeof value === 'string') this.checkString(schema, value, hint, fail);
    if (Array.isArray(value)) this.checkArray(schema, value, path, errors);
    if (isRecord(value)) this.checkObject(schema, value, path, hint, errors);

    // ----- combinators -----
    const allOf = schema.allOf;
    if (Array.isArray(allOf)) {
      for (const branch of allOf) this.check(branch as JsonSchema, value, path, errors);
    }

    const anyOf = schema.anyOf;
    if (Array.isArray(anyOf)) {
      const attempts = anyOf.map((branch) => {
        const branchErrors: PartError[] = [];
        this.check(branch as JsonSchema, value, path, branchErrors);
        return branchErrors;
      });
      if (!attempts.some((attempt) => attempt.length === 0)) {
        // Report the branch that got furthest into the value: its errors are the useful ones.
        const depth = (attempt: PartError[]): number =>
          Math.max(...attempt.map((error) => error.path.length));
        const deepest = attempts.reduce((best, attempt) =>
          depth(attempt) > depth(best) ? attempt : best,
        );
        if (depth(deepest) > path.length) {
          errors.push(...deepest);
        } else {
          fail(hint === undefined ? 'does not match any allowed form' : `expected ${hint}`);
        }
      }
    }

    const not = schema.not;
    if (not !== undefined && this.passes(not as JsonSchema, value)) {
      fail(hint ?? 'is not allowed here');
    }

    const condition = schema.if;
    if (condition !== undefined) {
      const branch = this.passes(condition as JsonSchema, value) ? schema.then : schema.else;
      if (branch !== undefined) this.check(branch as JsonSchema, value, path, errors);
    }
  }

  private checkNumber(
    schema: Record<string, unknown>,
    value: number,
    fail: (message: string) => void,
  ): void {
    const bounds: [string, string, (limit: number) => boolean][] = [
      ['minimum', '>=', (limit) => value >= limit],
      ['maximum', '<=', (limit) => value <= limit],
      ['exclusiveMinimum', '>', (limit) => value > limit],
      ['exclusiveMaximum', '<', (limit) => value < limit],
    ];
    for (const [keyword, symbol, holds] of bounds) {
      const limit = schema[keyword];
      if (typeof limit === 'number' && !holds(limit)) {
        fail(`expected a number ${symbol} ${limit}, got ${value}`);
      }
    }
  }

  private checkString(
    schema: Record<string, unknown>,
    value: string,
    hint: string | undefined,
    fail: (message: string) => void,
  ): void {
    const minLength = schema.minLength;
    if (typeof minLength === 'number' && value.length < minLength) {
      fail(minLength === 1 ? 'must not be empty' : `must be at least ${minLength} characters long`);
      return;
    }
    const maxLength = schema.maxLength;
    if (typeof maxLength === 'number' && value.length > maxLength) {
      fail(`must be at most ${maxLength} characters long`);
    }
    const pattern = schema.pattern;
    if (typeof pattern === 'string' && !this.pattern(pattern).test(value)) {
      fail(
        hint === undefined
          ? `${show(value)} does not match the pattern ${pattern}`
          : `${show(value)} is not valid: expected ${hint}`,
      );
    }
  }

  private checkArray(
    schema: Record<string, unknown>,
    value: unknown[],
    path: string,
    errors: PartError[],
  ): void {
    const minItems = schema.minItems;
    if (typeof minItems === 'number' && value.length < minItems) {
      errors.push({
        path,
        message: `needs at least ${minItems} ${minItems === 1 ? 'item' : 'items'}, has ${value.length}`,
      });
    }
    const maxItems = schema.maxItems;
    if (typeof maxItems === 'number' && value.length > maxItems) {
      errors.push({
        path,
        message: `allows at most ${maxItems} ${maxItems === 1 ? 'item' : 'items'}, has ${value.length}`,
      });
    }
    if (schema.uniqueItems === true) {
      const seen = new Map<string, number>();
      value.forEach((item, i) => {
        const key = show(item);
        const first = seen.get(key);
        if (first === undefined) {
          seen.set(key, i);
        } else {
          errors.push({ path: childPath(path, i), message: `repeats item ${first} (${key})` });
        }
      });
    }
    const items = schema.items;
    if (items !== undefined) {
      value.forEach((item, i) => {
        this.check(items as JsonSchema, item, childPath(path, i), errors);
      });
    }
  }

  private checkObject(
    schema: Record<string, unknown>,
    value: Record<string, unknown>,
    path: string,
    hint: string | undefined,
    errors: PartError[],
  ): void {
    const properties = isRecord(schema.properties) ? schema.properties : {};
    const required = schema.required;
    if (Array.isArray(required)) {
      for (const name of required) {
        if (typeof name === 'string' && !(name in value)) {
          errors.push({ path: childPath(path, name), message: 'is required' });
        }
      }
    }
    const minProperties = schema.minProperties;
    if (typeof minProperties === 'number' && Object.keys(value).length < minProperties) {
      errors.push({
        path,
        message: hint ?? `needs at least ${minProperties} properties`,
      });
    }
    const additional = schema.additionalProperties;
    const propertyNames = schema.propertyNames;
    for (const [name, item] of Object.entries(value)) {
      const itemPath = childPath(path, name);
      if (propertyNames !== undefined) {
        const nameErrors: PartError[] = [];
        this.check(propertyNames as JsonSchema, name, itemPath, nameErrors);
        errors.push(
          ...nameErrors.map((error) => ({ path: error.path, message: `name ${error.message}` })),
        );
      }
      const known = properties[name];
      if (known !== undefined) {
        this.check(known as JsonSchema, item, itemPath, errors);
      } else if (additional === false) {
        errors.push({
          path: itemPath,
          message: `unknown property${didYouMean(name, Object.keys(properties))}`,
        });
      } else if (additional !== undefined && additional !== true) {
        this.check(additional as JsonSchema, item, itemPath, errors);
      }
    }
  }
}

/** For messages that name the expected kind of thing: "an object", "a number". */
export function describeType(value: unknown): string {
  return article(typeOf(value));
}
