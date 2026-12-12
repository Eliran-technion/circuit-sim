import schemaJson from '../schema/part.schema.json' with { type: 'json' };
import { PIN_GRID_PITCH_MM, SUPPORTED_SCHEMA_VERSIONS } from './contract.ts';
import {
  compileExpression,
  type Capability,
  type CompiledExpression,
  type ExpressionScope,
} from './expression/compile.ts';
import { ExpressionSyntaxError } from './expression/parser.ts';
import {
  ELEMENT_TYPE_NAMES,
  elementType,
  waveformProblem,
  type ElementType,
} from './model/registry.ts';
import type {
  DamageMode,
  ModelElement,
  PartControl,
  PartDefinition,
  PartProperty,
  PartRule,
  Scalar,
  SelfTest,
  SolidBinding,
  VisualBinding,
} from './types.ts';
import { childPath, didYouMean, quotedList, type PartError } from './validation/errors.ts';
import { SchemaValidator, type JsonSchema } from './validation/json-schema.ts';
import { stripJsonComments } from './validation/comments.ts';
import { findJsonSyntaxProblem } from './validation/json-syntax.ts';
import {
  parseSelector,
  parseSvg,
  selectElements,
  selectorProblem,
  type SvgDocument,
} from './validation/svg.ts';

/** One primitive of a part's model, checked and with its expressions compiled. */
export interface LoadedElement {
  readonly id: string;
  readonly type: ElementType;
  /** Pin ids and internal node names, as written in the file. */
  readonly nodes: readonly string[];
  /** Parameters given as plain values. */
  readonly constants: Readonly<Record<string, unknown>>;
  /** Numeric and boolean parameters given as expressions of prop.*, ctl.* and state.*. */
  readonly dynamic: Readonly<Record<string, CompiledExpression>>;
  /** `expression` parameters, which also read node voltages. */
  readonly expressions: Readonly<Record<string, CompiledExpression>>;
}

export interface LoadedRule {
  readonly rule: PartRule;
  readonly when: CompiledExpression;
  readonly measure?: CompiledExpression;
  /** The limit, when it was written as an expression. */
  readonly limit?: CompiledExpression;
}

/** A named expression an instrument measures with (SPEC 13). */
export interface Measurement {
  readonly name: string;
  readonly expr: CompiledExpression;
}

export interface LoadedDamage {
  readonly mode: DamageMode;
  /** The elements the part becomes, when the mode replaces its model. */
  readonly elements: readonly LoadedElement[];
}

/** A part file that passed validation, ready to be instantiated. */
export interface LoadedPart {
  readonly definition: PartDefinition;
  readonly svg: SvgDocument;
  readonly pinIds: ReadonlySet<string>;
  /** The primitives of the model; empty for kinds that have none. */
  readonly elements: readonly LoadedElement[];
  readonly rules: readonly LoadedRule[];
  readonly bindings: readonly {
    readonly binding: VisualBinding;
    readonly expr: CompiledExpression;
  }[];
  readonly solidBindings: readonly {
    readonly binding: SolidBinding;
    readonly expr: CompiledExpression;
  }[];
  readonly damage: Readonly<Record<string, LoadedDamage>>;
  /** What an instrument reports with every frame; empty for other parts. */
  readonly readouts: readonly Measurement[];
  /** What an instrument records at every step of the simulation; empty for other parts. */
  readonly traces: readonly Measurement[];
  /** The behavior script, when the part has one. */
  readonly script: string | undefined;
  /** Where `visual.display` is drawn, for a part with a screen. */
  readonly screen?: ScreenArea;
}

/** A part's screen: its rectangle in the drawing, in millimetres from the top-left corner. */
export interface ScreenArea {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Why a part cannot be simulated by this build, or undefined when it can. Every kind of
 * model can be since M9, when boards came; a part with a script still needs a sandbox.
 */
export function unsupportedReason(_part: LoadedPart): string | undefined {
  // Every kind of model is simulated since M9; the hook stays for kinds yet to come.
  return undefined;
}

export type LoadResult =
  | { readonly ok: true; readonly part: LoadedPart; readonly warnings: readonly PartError[] }
  | {
      readonly ok: false;
      readonly errors: readonly PartError[];
      readonly warnings: readonly PartError[];
    };

// ----- where each kind of expression may reach ---------------------------------------------

const PARAM: readonly Capability[] = ['props', 'controls', 'state'];
const SENSING: readonly Capability[] = ['props', 'controls', 'state', 'electrical', 'time'];
const BINDING: readonly Capability[] = [
  'props',
  'controls',
  'state',
  'electrical',
  'time',
  'window',
  'visual',
];
const SOLID_BINDING: readonly Capability[] = [
  'props',
  'controls',
  'state',
  'electrical',
  'time',
  'window',
];
/** What an instrument's readouts and traces may use: what it can see, and time. */
const MEASUREMENT: readonly Capability[] = SOLID_BINDING;
const RUNTIME_RULE: readonly Capability[] = [
  'props',
  'controls',
  'state',
  'electrical',
  'time',
  'window',
  'topology',
];
const STATIC_RULE: readonly Capability[] = ['props', 'controls', 'topology'];
const LIMIT: readonly Capability[] = ['props', 'controls'];
/** What a self-test expectation may use. Exported for the self-test runner. */
export const SELF_TEST_CAPABILITIES: readonly Capability[] = [
  'props',
  'controls',
  'state',
  'master',
  'electrical',
  'time',
  'window',
];

const validator = new SchemaValidator(schemaJson);

/** The part schema, for tools that want to use it with another validator. */
export const partSchema: JsonSchema = schemaJson;

function isScalarOfType(value: Scalar, type: 'number' | 'boolean' | 'string'): boolean {
  return typeof value === type;
}

/** Collects errors and warnings while a part is checked. */
class Checker {
  readonly errors: PartError[] = [];
  readonly warnings: PartError[] = [];
  readonly part: PartDefinition;
  readonly pinIds: Set<string>;
  readonly propIds: Set<string>;
  readonly controlIds: Set<string>;
  /** Named nodes inside the model: `V()` may read them, like a pin. */
  readonly internalNodes: Set<string>;
  svg: SvgDocument | undefined;

  constructor(part: PartDefinition) {
    this.part = part;
    this.pinIds = new Set(part.pins.map((pin) => pin.id));
    this.propIds = new Set((part.properties ?? []).map((property) => property.id));
    this.controlIds = new Set((part.controls ?? []).map((control) => control.id));
    const elements =
      'elements' in part.model && Array.isArray(part.model.elements)
        ? part.model.elements
        : part.model.kind === 'mcu' && Array.isArray(part.model.onBoard?.elements)
          ? part.model.onBoard.elements
          : [];
    // A node inside the model joins at least two things; a name used once is a slip of
    // the pen, and is reported as one.
    const uses = new Map<string, number>();
    for (const node of elements.flatMap((element) => element.nodes)) {
      uses.set(node, (uses.get(node) ?? 0) + 1);
    }
    this.internalNodes = new Set(
      [...uses]
        .filter(([node, count]) => count >= 2 && !this.pinIds.has(node))
        .map(([node]) => node),
    );
  }

  error(path: string, message: string): void {
    this.errors.push({ path, message });
  }

  /** Reports the use of something the file's own `schemaVersion` does not have yet. */
  since(version: string, path: string, what: string): void {
    const order = SUPPORTED_SCHEMA_VERSIONS as readonly string[];
    if (order.indexOf(this.part.schemaVersion) < order.indexOf(version)) {
      this.error(path, `${what} needs schemaVersion "${version}"`);
    }
  }

  /** The values expressions see before anything has been set: every default. */
  defaults(): Partial<ExpressionScope> {
    const values = (items: readonly (PartProperty | PartControl)[] = []): Record<string, Scalar> =>
      Object.fromEntries(items.map((item) => [item.id, item.default]));
    return { prop: values(this.part.properties), ctl: values(this.part.controls), state: {} };
  }

  warn(path: string, message: string): void {
    this.warnings.push({ path, message });
  }

  pinProblem = (name: string): string | undefined =>
    this.pinIds.has(name) || this.internalNodes.has(name)
      ? undefined
      : `the part has no pin "${name}"${didYouMean(name, this.pinIds)} (pins: ${[...this.pinIds].join(', ')})`;

  /** Compiles an expression, reporting a syntax error at `path`. */
  compile(
    source: string,
    path: string,
    allow: readonly Capability[],
    checkPin: (name: string) => string | undefined = this.pinProblem,
    forbid: readonly string[] = [],
  ): CompiledExpression | undefined {
    try {
      const compiled = compileExpression(source, {
        allow,
        props: this.propIds,
        controls: this.controlIds,
        checkPin,
      });
      for (const name of forbid) {
        if (new RegExp(`\\b${name}\\s*\\(`).test(source)) {
          this.error(path, `${name}() cannot be used in this place`);
          return undefined;
        }
      }
      return compiled;
    } catch (error) {
      if (error instanceof ExpressionSyntaxError) {
        this.error(path, `${error.message} in "${source}"`);
        return undefined;
      }
      throw error;
    }
  }

  selector(selector: string, path: string): void {
    if (this.svg === undefined) return;
    const problem = selectorProblem(this.svg, selector);
    if (problem !== undefined) this.error(path, problem);
  }

  unique(values: readonly string[], pathOf: (index: number) => string, what: string): void {
    const seen = new Map<string, number>();
    values.forEach((value, index) => {
      const first = seen.get(value);
      if (first === undefined) {
        seen.set(value, index);
      } else {
        this.error(pathOf(index), `${what} "${value}" is already used by ${pathOf(first)}`);
      }
    });
  }
}

// ----- properties and controls -------------------------------------------------------------

function checkRange(
  checker: Checker,
  item: PartProperty | PartControl,
  path: string,
  rangeRequired: boolean,
): void {
  const { min, max } = item;
  if (rangeRequired && (min === undefined || max === undefined)) {
    checker.error(path, `a ${item.type} needs both "min" and "max"`);
  }
  if (min !== undefined && max !== undefined && !(min < max)) {
    checker.error(childPath(path, 'max'), `must be greater than min (${min}), got ${max}`);
  }
  if (typeof item.default !== 'number') {
    checker.error(
      childPath(path, 'default'),
      `expected a number for a ${item.type}, got ${JSON.stringify(item.default)}`,
    );
    return;
  }
  if ((min !== undefined && item.default < min) || (max !== undefined && item.default > max)) {
    checker.error(
      childPath(path, 'default'),
      `${item.default} is outside the range ${min ?? '-∞'} to ${max ?? '∞'}`,
    );
  }
}

function checkOptions(checker: Checker, item: PartProperty | PartControl, path: string): void {
  if (item.options === undefined) {
    checker.error(
      path,
      `a ${item.type === 'enum' ? 'property of type "enum"' : '"select" control'} needs "options"`,
    );
    return;
  }
  if (!item.options.includes(item.default)) {
    checker.error(
      childPath(path, 'default'),
      `${JSON.stringify(item.default)} is not one of the options (${item.options.map((option) => JSON.stringify(option)).join(', ')})`,
    );
  }
}

function checkProperties(checker: Checker): void {
  const properties = checker.part.properties ?? [];
  checker.unique(
    properties.map((property) => property.id),
    (index) => `properties[${index}].id`,
    'the property id',
  );
  properties.forEach((property, index) => {
    const path = `properties[${index}]`;
    if (property.type !== 'enum' && property.options !== undefined) {
      checker.error(childPath(path, 'options'), 'only a property of type "enum" has options');
    }
    switch (property.type) {
      case 'number':
        checkRange(checker, property, path, false);
        break;
      case 'enum':
        checkOptions(checker, property, path);
        break;
      case 'boolean':
      case 'string':
        if (!isScalarOfType(property.default, property.type)) {
          checker.error(
            childPath(path, 'default'),
            `expected ${property.type === 'boolean' ? 'true or false' : 'text'}, got ${JSON.stringify(property.default)}`,
          );
        }
        break;
    }
  });
}

function checkControls(checker: Checker): void {
  const controls = checker.part.controls ?? [];
  checker.unique(
    controls.map((control) => control.id),
    (index) => `controls[${index}].id`,
    'the control id',
  );
  controls.forEach((control, index) => {
    const path = `controls[${index}]`;
    switch (control.type) {
      case 'slider':
      case 'knob':
        checkRange(checker, control, path, true);
        break;
      case 'toggle':
      case 'momentary':
        if (typeof control.default !== 'boolean') {
          checker.error(
            childPath(path, 'default'),
            `expected true or false for a ${control.type}, got ${JSON.stringify(control.default)}`,
          );
        }
        break;
      case 'select':
        checkOptions(checker, control, path);
        break;
    }
    if (control.attachTo !== undefined) {
      checker.selector(control.attachTo, childPath(path, 'attachTo'));
    }
  });
}

// ----- pins --------------------------------------------------------------------------------

function checkPins(checker: Checker): void {
  const { pins, internalConnections = [], visual } = checker.part;
  checker.unique(
    pins.map((pin) => pin.id),
    (index) => `pins[${index}].id`,
    'the pin id',
  );
  pins.forEach((pin, index) => {
    const path = `pins[${index}]`;
    const { limits, operating, logic } = pin;
    if (limits?.vMin !== undefined && limits.vMax !== undefined && !(limits.vMin < limits.vMax)) {
      checker.error(
        `${path}.limits.vMax`,
        `must be greater than vMin (${limits.vMin}), got ${limits.vMax}`,
      );
    }
    if (
      operating?.vMin !== undefined &&
      operating.vMax !== undefined &&
      !(operating.vMin < operating.vMax)
    ) {
      checker.error(
        `${path}.operating.vMax`,
        `must be greater than vMin (${operating.vMin}), got ${operating.vMax}`,
      );
    }
    if (
      operating?.vMax !== undefined &&
      limits?.vMax !== undefined &&
      operating.vMax > limits.vMax
    ) {
      checker.error(
        `${path}.operating.vMax`,
        `the recommended maximum (${operating.vMax} V) is above the absolute maximum limits.vMax (${limits.vMax} V)`,
      );
    }
    if (
      operating?.vMin !== undefined &&
      limits?.vMin !== undefined &&
      operating.vMin < limits.vMin
    ) {
      checker.error(
        `${path}.operating.vMin`,
        `the recommended minimum (${operating.vMin} V) is below the absolute minimum limits.vMin (${limits.vMin} V)`,
      );
    }
    if (logic?.relativeTo !== undefined && !checker.pinIds.has(logic.relativeTo)) {
      checker.error(`${path}.logic.relativeTo`, checker.pinProblem(logic.relativeTo) ?? '');
    }
    if (logic?.vil !== undefined && logic.vih !== undefined && !(logic.vil < logic.vih)) {
      checker.error(
        `${path}.logic.vih`,
        `must be greater than vil (${logic.vil}), got ${logic.vih}`,
      );
    }
    const { x, y } = pin.position;
    const slack = 0.01;
    if (x < -slack || y < -slack || x > visual.widthMm + slack || y > visual.heightMm + slack) {
      checker.warn(
        `${path}.position`,
        `(${x}, ${y}) is outside the drawing, which is ${visual.widthMm} by ${visual.heightMm} mm`,
      );
    }
  });

  if (visual.placement?.breadboard === true) {
    const origin = pins[0]?.position;
    pins.forEach((pin, index) => {
      if (origin === undefined) return;
      for (const axis of ['x', 'y'] as const) {
        const steps = (pin.position[axis] - origin[axis]) / PIN_GRID_PITCH_MM;
        if (Math.abs(steps - Math.round(steps)) * PIN_GRID_PITCH_MM > 0.011) {
          checker.error(
            `pins[${index}].position.${axis}`,
            `a breadboard part needs its pins on the ${PIN_GRID_PITCH_MM} mm grid: ${pin.position[axis]} is ${(
              pin.position[axis] - origin[axis]
            ).toFixed(
              3,
            )} mm from pin "${pins[0]?.id ?? ''}", which is not a multiple of ${PIN_GRID_PITCH_MM}`,
          );
        }
      }
    });
  }

  internalConnections.forEach((group, index) => {
    group.forEach((pin, position) => {
      if (!checker.pinIds.has(pin)) {
        checker.error(`internalConnections[${index}][${position}]`, checker.pinProblem(pin) ?? '');
      }
    });
  });
}

// ----- model elements ----------------------------------------------------------------------

function loadElements(
  checker: Checker,
  elements: readonly ModelElement[],
  path: string,
): LoadedElement[] {
  const loaded: LoadedElement[] = [];
  const names = elements.map((element, index) => element.id ?? `${element.type}${index + 1}`);
  checker.unique(names, (index) => `${path}[${index}]`, 'the element name');
  /** How often each internal node is touched, to catch misspelled pin names. */
  const internalUses = new Map<string, { count: number; path: string }>();
  const touch = (node: string, at: string): void => {
    if (checker.pinIds.has(node)) return;
    const entry = internalUses.get(node);
    if (entry === undefined) {
      internalUses.set(node, { count: 1, path: at });
    } else {
      entry.count += 1;
    }
  };

  elements.forEach((element, index) => {
    const at = `${path}[${index}]`;
    const type = elementType(element.type);
    if (type === undefined) {
      checker.error(
        `${at}.type`,
        `unknown element type "${element.type}"${didYouMean(element.type, ELEMENT_TYPE_NAMES)} (known: ${ELEMENT_TYPE_NAMES.join(', ')})`,
      );
      return;
    }
    if (type.since !== undefined) {
      checker.since(type.since, `${at}.type`, `the element type "${type.name}"`);
    }
    const count = element.nodes.length;
    if (count < type.minNodes || count > type.maxNodes) {
      const expected =
        type.minNodes === type.maxNodes
          ? String(type.minNodes)
          : `${type.minNodes} to ${type.maxNodes}`;
      checker.error(
        `${at}.nodes`,
        `a ${type.name} takes ${expected} nodes (${type.nodeNames}), got ${count}`,
      );
    }
    element.nodes.forEach((node, position) => {
      touch(node, `${at}.nodes[${position}]`);
    });

    const constants: Record<string, unknown> = {};
    const dynamic: Record<string, CompiledExpression> = {};
    const expressions: Record<string, CompiledExpression> = {};
    const params = element.params ?? {};
    let valid = true;
    for (const [name, spec] of Object.entries(type.params)) {
      if (spec.required === true && !(name in params)) {
        checker.error(`${at}.params.${name}`, `is required for a ${type.name}`);
        valid = false;
      }
    }
    for (const [name, value] of Object.entries(params)) {
      const paramPath = `${at}.params.${name}`;
      const spec = type.params[name];
      if (spec === undefined) {
        checker.error(
          paramPath,
          `a ${type.name} has no parameter "${name}"${didYouMean(name, Object.keys(type.params))} (it has: ${Object.keys(type.params).join(', ')})`,
        );
        valid = false;
        continue;
      }
      if (spec.since !== undefined) {
        checker.since(spec.since, paramPath, `the ${type.name} parameter "${name}"`);
      }
      switch (spec.kind) {
        case 'number':
        case 'boolean': {
          const wanted = spec.kind;
          if (typeof value === wanted) {
            if (wanted === 'number' && !Number.isFinite(value)) {
              checker.error(paramPath, 'must be a finite number');
              valid = false;
            }
            constants[name] = value;
          } else if (typeof value === 'string') {
            const compiled = checker.compile(value, paramPath, PARAM);
            if (compiled === undefined) {
              valid = false;
            } else {
              dynamic[name] = compiled;
            }
          } else {
            checker.error(
              paramPath,
              `expected ${wanted === 'number' ? 'a number' : 'true or false'}, or an expression in quotes, got ${JSON.stringify(value)}`,
            );
            valid = false;
          }
          break;
        }
        case 'enum': {
          const options = spec.options ?? [];
          if (typeof value !== 'string' || !options.includes(value)) {
            checker.error(
              paramPath,
              `expected one of ${quotedList(options)}, got ${JSON.stringify(value)}${typeof value === 'string' ? didYouMean(value, options) : ''}`,
            );
            valid = false;
          } else {
            constants[name] = value;
          }
          break;
        }
        case 'waveform': {
          // A number of the waveform may be an expression: it is checked with every
          // property and control at its default, and evaluated again whenever one changes.
          const written: Record<string, unknown> =
            typeof value === 'object' && !Array.isArray(value) ? { ...value } : {};
          let fieldsValid = true;
          for (const [field, fieldValue] of Object.entries(written)) {
            if (field === 'type' || typeof fieldValue !== 'string') continue;
            const fieldPath = `${paramPath}.${field}`;
            checker.since('1.2', fieldPath, 'an expression inside a waveform');
            const compiled = checker.compile(fieldValue, fieldPath, PARAM);
            if (compiled === undefined) {
              fieldsValid = false;
              continue;
            }
            try {
              written[field] = compiled.number(checker.defaults());
              dynamic[`waveform.${field}`] = compiled;
            } catch (error) {
              checker.error(fieldPath, error instanceof Error ? error.message : String(error));
              fieldsValid = false;
            }
          }
          const problem = fieldsValid
            ? waveformProblem(Object.keys(written).length === 0 ? value : written)
            : undefined;
          if (problem !== undefined) {
            checker.error(paramPath, problem);
            valid = false;
          } else if (!fieldsValid) {
            valid = false;
          } else {
            constants[name] = Object.keys(written).length === 0 ? value : written;
          }
          break;
        }
        case 'bodyDiode': {
          const isObject = typeof value === 'object' && !Array.isArray(value);
          const fields = isObject ? Object.entries(value) : [];
          const fieldsValid = fields.every(
            ([key, field]) =>
              (key === 'is' || key === 'n') && typeof field === 'number' && field > 0,
          );
          if (value !== false && !(isObject && fieldsValid)) {
            checker.error(
              paramPath,
              'expected false, or an object with positive numbers "is" and "n"',
            );
            valid = false;
          } else {
            constants[name] = value;
          }
          break;
        }
        case 'expression': {
          if (typeof value !== 'string') {
            checker.error(
              paramPath,
              `expected an expression in quotes, got ${JSON.stringify(value)}`,
            );
            valid = false;
            break;
          }
          // V() may read any pin or internal node of the part here.
          const compiled = checker.compile(value, paramPath, SENSING, () => undefined, ['I', 'P']);
          if (compiled === undefined) {
            valid = false;
          } else {
            expressions[name] = compiled;
            for (const node of compiled.analysis.pins) touch(node, paramPath);
          }
          break;
        }
      }
    }
    if ('v' in params && 'waveform' in params) {
      checker.error(`${at}.params`, 'give either "v" or "waveform", not both');
      valid = false;
    }
    if ('i' in params && 'waveform' in params) {
      checker.error(`${at}.params`, 'give either "i" or "waveform", not both');
      valid = false;
    }
    if (valid) {
      loaded.push({
        id: names[index] ?? '',
        type,
        nodes: element.nodes,
        constants,
        dynamic,
        expressions,
      });
    }
  });

  for (const [node, use] of internalUses) {
    if (use.count === 1) {
      checker.error(
        use.path,
        `"${node}" is not a pin and nothing else connects to it${didYouMean(node, checker.pinIds)}; an internal node must join at least two things`,
      );
    }
  }
  return loaded;
}

function checkScript(checker: Checker, source: string, path: string): void {
  if (!/\bexport\s+default\b/.test(source)) {
    checker.error(
      path,
      'a behavior script must contain "export default { ... }" with its callbacks',
    );
  }
  if (/\bimport\b/.test(source)) {
    checker.error(
      path,
      'a behavior script must not contain the word "import": it cannot load other code',
    );
  }
}

function loadModel(checker: Checker): {
  elements: LoadedElement[];
  script: string | undefined;
  readouts: Measurement[];
  traces: Measurement[];
} {
  const { model, pins, internalConnections = [] } = checker.part;
  let elements: LoadedElement[] = [];
  let script: string | undefined;
  const readouts: Measurement[] = [];
  const traces: Measurement[] = [];
  switch (model.kind) {
    case 'subcircuit':
      elements = loadElements(checker, model.elements, 'model.elements');
      break;
    case 'hybrid':
      elements = loadElements(checker, model.elements, 'model.elements');
      script = model.source;
      break;
    case 'behavioral':
      script = model.source;
      break;
    case 'instrument':
      if (model.elements !== undefined) {
        elements = loadElements(checker, model.elements, 'model.elements');
      }
      script = model.source;
      for (const [block, entries] of [
        ['readouts', model.readouts],
        ['traces', model.traces],
      ] as const) {
        if (entries === undefined) continue;
        checker.since('1.2', `model.${block}`, `"${block}"`);
        for (const [name, source] of Object.entries(entries)) {
          const expr = checker.compile(source, `model.${block}.${name}`, MEASUREMENT);
          if (expr !== undefined) (block === 'readouts' ? readouts : traces).push({ name, expr });
        }
      }
      break;
    case 'mcu':
      for (const pin of Object.keys(model.pinMap)) {
        if (!checker.pinIds.has(pin)) {
          checker.error(childPath('model.pinMap', pin), checker.pinProblem(pin) ?? '');
        }
      }
      if (model.onBoard !== undefined) {
        elements = loadElements(checker, model.onBoard.elements, 'model.onBoard.elements');
      }
      break;
    case 'breadboard':
      if (internalConnections.length === 0) {
        checker.warn(
          'internalConnections',
          'a breadboard with no internal connections joins nothing',
        );
      }
      break;
  }
  if (script !== undefined) checkScript(checker, script, 'model.source');

  if (model.kind === 'subcircuit' || (model.kind === 'instrument' && script === undefined)) {
    const used = new Set<string>(internalConnections.flat());
    for (const { expr } of [...readouts, ...traces]) {
      for (const node of expr.analysis.pins) used.add(node);
    }
    for (const element of elements) {
      for (const node of element.nodes) used.add(node);
      for (const expression of Object.values(element.expressions)) {
        for (const node of expression.analysis.pins) used.add(node);
      }
    }
    pins.forEach((pin, index) => {
      if (!used.has(pin.id) && pin.type !== 'no_connect') {
        checker.warn(`pins[${index}]`, `pin "${pin.id}" is not connected to anything in the model`);
      }
    });
  }
  return { elements, script, readouts, traces };
}

// ----- drawing -----------------------------------------------------------------------------

/**
 * The rectangle a screen is drawn in: `visual.display.selector` must pick one `<rect>` of
 * the drawing, with a size and without a transform, so that the picture can be placed
 * on it in 2D and in 3D alike.
 */
function screenArea(checker: Checker, selector: string): ScreenArea | undefined {
  const path = 'visual.display.selector';
  const svg = checker.svg;
  if (svg === undefined) return undefined;
  const problem = selectorProblem(svg, selector);
  if (problem !== undefined) {
    checker.error(path, problem);
    return undefined;
  }
  const parsed = parseSelector(selector);
  const picked = parsed === undefined ? [] : selectElements(svg, parsed);
  const [rect] = picked;
  if (picked.length !== 1 || rect?.tag !== 'rect') {
    checker.error(
      path,
      `must pick exactly one <rect> of the drawing, the area the screen is drawn in; it picks ${picked.length === 1 ? `a <${rect?.tag ?? ''}>` : `${String(picked.length)} elements`}`,
    );
    return undefined;
  }
  const number = (name: string, fallback: number): number => {
    const text = rect.attributes[name];
    return text === undefined ? fallback : Number(text);
  };
  const [minX, minY, viewWidth, viewHeight] = svg.viewBox;
  const x = number('x', 0);
  const y = number('y', 0);
  const width = number('width', Number.NaN);
  const height = number('height', Number.NaN);
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
    checker.error(path, 'the <rect> of the screen needs x, y, width and height as plain numbers');
    return undefined;
  }
  if (rect.attributes.transform !== undefined) {
    checker.error(path, 'the <rect> of the screen must not have a transform');
    return undefined;
  }
  const scaleX = checker.part.visual.widthMm / viewWidth;
  const scaleY = checker.part.visual.heightMm / viewHeight;
  return {
    x: (x - minX) * scaleX,
    y: (y - minY) * scaleY,
    width: width * scaleX,
    height: height * scaleY,
  };
}

function checkVisual(checker: Checker): {
  bindings: { binding: VisualBinding; expr: CompiledExpression }[];
  solidBindings: { binding: SolidBinding; expr: CompiledExpression }[];
  screen: ScreenArea | undefined;
} {
  const { visual } = checker.part;
  const result = parseSvg(visual.svg);
  if (result.ok) {
    checker.svg = result.document;
  } else {
    for (const message of result.errors) checker.error('visual.svg', message);
  }

  const bindings: { binding: VisualBinding; expr: CompiledExpression }[] = [];
  (visual.bindings ?? []).forEach((binding, index) => {
    const path = `visual.bindings[${index}]`;
    checker.selector(binding.selector, `${path}.selector`);
    if (
      binding.attr.toLowerCase().startsWith('on') ||
      binding.attr.toLowerCase().includes('href')
    ) {
      checker.error(
        `${path}.attr`,
        `the attribute "${binding.attr}" cannot be driven by a binding`,
      );
    }
    const expr = checker.compile(binding.expr, `${path}.expr`, BINDING);
    if (expr !== undefined) bindings.push({ binding, expr });
  });
  const screen =
    visual.display === undefined ? undefined : screenArea(checker, visual.display.selector);

  const solidBindings: { binding: SolidBinding; expr: CompiledExpression }[] = [];
  const model3d = visual.model3d;
  if (model3d !== undefined) {
    const solidIds = new Map<string, number>();
    model3d.solids.forEach((solid, index) => {
      if (solid.id === undefined) return;
      const first = solidIds.get(solid.id);
      if (first !== undefined) {
        checker.error(
          `visual.model3d.solids[${index}].id`,
          `the solid id "${solid.id}" is already used by visual.model3d.solids[${first}]`,
        );
      }
      solidIds.set(solid.id, index);
    });
    for (const pinId of Object.keys(model3d.pinHeights ?? {})) {
      if (!checker.pinIds.has(pinId)) {
        checker.error(
          `visual.model3d.pinHeights.${pinId}`,
          `there is no pin with the id "${pinId}"${didYouMean(pinId, checker.pinIds)}`,
        );
      }
    }
    (model3d.bindings ?? []).forEach((binding, index) => {
      const path = `visual.model3d.bindings[${index}]`;
      if (!solidIds.has(binding.solid)) {
        checker.error(
          `${path}.solid`,
          `there is no solid with the id "${binding.solid}"${didYouMean(binding.solid, solidIds.keys())}`,
        );
      }
      const expr = checker.compile(binding.expr, `${path}.expr`, SOLID_BINDING);
      if (expr !== undefined) solidBindings.push({ binding, expr });
    });
  }
  return { bindings, solidBindings, screen };
}

// ----- rules and damage --------------------------------------------------------------------

function loadDamage(checker: Checker): Record<string, LoadedDamage> {
  const loaded: Record<string, LoadedDamage> = {};
  for (const [name, mode] of Object.entries(checker.part.damage ?? {})) {
    const path = childPath('damage', name);
    const elements =
      typeof mode.becomes === 'object'
        ? loadElements(checker, mode.becomes.elements, `${path}.becomes.elements`)
        : [];
    if (mode.visual !== undefined)
      checker.selector(mode.visual.selector, `${path}.visual.selector`);
    loaded[name] = { mode, elements };
  }
  return loaded;
}

function loadRules(checker: Checker, damage: Record<string, LoadedDamage>): LoadedRule[] {
  const rules = checker.part.rules ?? [];
  checker.unique(
    rules.map((rule) => rule.id),
    (index) => `rules[${index}].id`,
    'the rule id',
  );
  const loaded: LoadedRule[] = [];
  rules.forEach((rule, index) => {
    const path = `rules[${index}]`;
    const allow = rule.phase === 'static' ? STATIC_RULE : RUNTIME_RULE;
    const when = checker.compile(rule.when, `${path}.when`, allow);
    let measure: CompiledExpression | undefined;
    let limit: CompiledExpression | undefined;
    if (rule.measure !== undefined) {
      measure = checker.compile(rule.measure.expr, `${path}.measure.expr`, allow);
      if (typeof rule.measure.limit === 'string') {
        limit = checker.compile(rule.measure.limit, `${path}.measure.limit`, LIMIT);
      }
    }
    for (const match of rule.explanation.matchAll(/\{([^}]*)\}/g)) {
      const placeholder = match[1] ?? '';
      if (placeholder !== 'value' && placeholder !== 'limit') {
        checker.error(
          `${path}.explanation`,
          `unknown placeholder {${placeholder}}; only {value} and {limit} exist`,
        );
      } else if (rule.measure === undefined) {
        checker.error(
          `${path}.explanation`,
          `{${placeholder}} needs a "measure" block to take its number from`,
        );
      }
    }
    if (rule.effect !== undefined) {
      if (!(rule.effect.damage in damage)) {
        checker.error(
          `${path}.effect.damage`,
          `there is no damage mode "${rule.effect.damage}"${didYouMean(rule.effect.damage, Object.keys(damage))} in the "damage" block`,
        );
      }
      if (rule.phase === 'static') {
        checker.error(`${path}.effect`, 'only a runtime rule can damage the part');
      }
    }
    if (when !== undefined) {
      loaded.push({
        rule,
        when,
        ...(measure === undefined ? {} : { measure }),
        ...(limit === undefined ? {} : { limit }),
      });
    }
  });
  return loaded;
}

// ----- self-tests --------------------------------------------------------------------------

/** Pins of each part in a self-test circuit, by its `ref`. */
export function selfTestPins(part: PartDefinition, test: SelfTest): Map<string, readonly string[]> {
  const pins = new Map<string, readonly string[]>();
  for (const entry of test.circuit.parts) {
    if ('self' in entry) {
      pins.set(
        entry.ref,
        part.pins.map((pin) => pin.id),
      );
    } else if ('master' in entry) {
      pins.set(entry.ref, entry.master.pins);
    } else if (entry.primitive === 'ground') {
      pins.set(entry.ref, ['gnd']);
    } else {
      pins.set(entry.ref, elementType(entry.primitive)?.pins ?? []);
    }
  }
  return pins;
}

/** Splits `REF.pin` at the first dot. A name without a dot is a pin of the part under test. */
export function splitPinReference(name: string, selfRef: string): { ref: string; pin: string } {
  const dot = name.indexOf('.');
  return dot < 0
    ? { ref: selfRef, pin: name }
    : { ref: name.slice(0, dot), pin: name.slice(dot + 1) };
}

function checkSelfTests(checker: Checker, ruleIds: ReadonlySet<string>): void {
  const tests = checker.part.selfTests ?? [];
  checker.unique(
    tests.map((test) => test.name),
    (index) => `selfTests[${index}].name`,
    'the self-test name',
  );
  tests.forEach((test, index) => {
    const path = `selfTests[${index}]`;
    const { parts, nets } = test.circuit;
    checker.unique(
      parts.map((entry) => entry.ref),
      (position) => `${path}.circuit.parts[${position}].ref`,
      'the ref',
    );
    const selves = parts.filter((entry) => 'self' in entry);
    if (selves.length !== 1) {
      checker.error(
        `${path}.circuit.parts`,
        `exactly one entry must be the part under test ({ "ref": "DUT", "self": true }), found ${selves.length}`,
      );
    }
    const selfRef = selves[0]?.ref ?? 'DUT';
    const masters = parts.filter((entry) => 'master' in entry);
    if (masters.length > 1) {
      checker.error(
        `${path}.circuit.parts`,
        `a self-test has one test master at most, found ${masters.length}`,
      );
    }

    parts.forEach((entry, position) => {
      const at = `${path}.circuit.parts[${position}]`;
      if ('master' in entry) {
        checker.since('1.3', `${at}.master`, 'a test master');
        if (!/\bexport\s+default\b/.test(entry.master.source)) {
          checker.error(
            `${at}.master.source`,
            'a test master is a behavior script: it must contain "export default { ... }" with its callbacks',
          );
        }
        if (/\bimport\b/.test(entry.master.source)) {
          checker.error(
            `${at}.master.source`,
            'a script must not contain the word "import": it cannot load other code',
          );
        }
        return;
      }
      if ('self' in entry) {
        for (const [name, value] of Object.entries(entry.props ?? {})) {
          const property = checker.part.properties?.find((candidate) => candidate.id === name);
          if (property === undefined) {
            checker.error(
              childPath(`${at}.props`, name),
              `the part has no property "${name}"${didYouMean(name, checker.propIds)}`,
            );
          } else if (
            (property.type === 'number' && typeof value !== 'number') ||
            (property.type === 'boolean' && typeof value !== 'boolean')
          ) {
            checker.error(
              childPath(`${at}.props`, name),
              `expected a ${property.type}, got ${JSON.stringify(value)}`,
            );
          }
        }
        return;
      }
      if (entry.primitive === 'ground') {
        if (entry.params !== undefined && Object.keys(entry.params).length > 0) {
          checker.error(`${at}.params`, 'a ground takes no parameters');
        }
        return;
      }
      const type = elementType(entry.primitive);
      if (type?.pins === undefined) {
        const usable = [
          'ground',
          ...ELEMENT_TYPE_NAMES.filter((name) => elementType(name)?.pins !== undefined),
        ];
        checker.error(
          `${at}.primitive`,
          `"${entry.primitive}" cannot be used in a self-test circuit${didYouMean(entry.primitive, usable)} (usable: ${usable.join(', ')})`,
        );
        return;
      }
      for (const [name, value] of Object.entries(entry.params ?? {})) {
        const kind = type.params[name]?.kind;
        if (typeof value === 'string' && (kind === 'number' || kind === 'boolean')) {
          checker.error(
            childPath(`${at}.params`, name),
            `expected a plain ${kind === 'number' ? 'number' : 'true or false'}; expressions are not evaluated in a self-test circuit`,
          );
        }
      }
      // Reuse the model checks: a primitive is an element between its own pins.
      const probe = new Checker({ ...checker.part, pins: [], properties: [], controls: [] });
      loadElements(
        probe,
        [
          {
            type: entry.primitive,
            nodes: type.pins.map((pin) => `${entry.ref}.${pin}`),
            ...(entry.params === undefined ? {} : { params: entry.params }),
          },
        ],
        'x',
      );
      for (const problem of probe.errors) {
        if (problem.path.startsWith('x[0].params')) {
          checker.error(`${at}${problem.path.slice('x[0]'.length)}`, problem.message);
        }
      }
    });

    const pinsByRef = selfTestPins(checker.part, test);
    const pinProblem = (name: string): string | undefined => {
      const { ref, pin } = splitPinReference(name, selfRef);
      const pins = pinsByRef.get(ref);
      if (pins === undefined) {
        return `there is no part "${ref}" in this self-test${didYouMean(ref, pinsByRef.keys())} (parts: ${[...pinsByRef.keys()].join(', ')})`;
      }
      if (!pins.includes(pin)) {
        return `"${ref}" has no pin "${pin}"${didYouMean(pin, pins)} (pins: ${pins.join(', ')})`;
      }
      return undefined;
    };

    const seen = new Map<string, string>();
    nets.forEach((net, netIndex) => {
      net.forEach((name, position) => {
        const at = `${path}.circuit.nets[${netIndex}][${position}]`;
        if (!name.includes('.')) {
          checker.error(at, `"${name}" must be written as ref.pin, e.g. "${selfRef}.${name}"`);
          return;
        }
        const problem = pinProblem(name);
        if (problem !== undefined) {
          checker.error(at, problem);
          return;
        }
        const previous = seen.get(name);
        if (previous !== undefined) {
          checker.error(at, `"${name}" is already in ${previous}; list each pin in one net only`);
        }
        seen.set(name, `${path}.circuit.nets[${netIndex}]`);
      });
    });

    for (const [name, value] of Object.entries(test.controls ?? {})) {
      const control = checker.part.controls?.find((candidate) => candidate.id === name);
      const at = childPath(`${path}.controls`, name);
      if (control === undefined) {
        checker.error(
          at,
          `the part has no control "${name}"${didYouMean(name, checker.controlIds)}`,
        );
      } else if (
        ((control.type === 'slider' || control.type === 'knob') && typeof value !== 'number') ||
        ((control.type === 'toggle' || control.type === 'momentary') && typeof value !== 'boolean')
      ) {
        checker.error(
          at,
          `expected ${control.type === 'slider' || control.type === 'knob' ? 'a number' : 'true or false'}, got ${JSON.stringify(value)}`,
        );
      }
    }

    test.expect.forEach((expectation, position) => {
      const at = `${path}.expect[${position}]`;
      if ('issue' in expectation) {
        if (!ruleIds.has(expectation.issue)) {
          checker.error(
            `${at}.issue`,
            `the part has no rule "${expectation.issue}"${didYouMean(expectation.issue, ruleIds)}`,
          );
        }
        return;
      }
      checker.compile(expectation.expr, `${at}.expr`, SELF_TEST_CAPABILITIES, pinProblem);
      if (
        expectation.min !== undefined &&
        expectation.max !== undefined &&
        expectation.min > expectation.max
      ) {
        checker.error(
          `${at}.max`,
          `must not be below min (${expectation.min}), got ${expectation.max}`,
        );
      }
    });
  });
}

// ----- entry points ------------------------------------------------------------------------

/**
 * Validates a parsed part file (SPEC 8.10): the JSON Schema first, then the semantic
 * checks. Self-tests are run separately, by `runSelfTests`.
 */
export function loadPart(input: unknown): LoadResult {
  const schemaErrors = validator.validate(input);
  if (schemaErrors.length > 0) return { ok: false, errors: schemaErrors, warnings: [] };

  const part = input as PartDefinition;
  const checker = new Checker(part);

  if (
    part.meta.datasheetUrl !== undefined &&
    part.meta.datasheetUrl !== '' &&
    !/^https?:\/\/\S+$/.test(part.meta.datasheetUrl)
  ) {
    checker.error(
      'meta.datasheetUrl',
      'must be empty or a web address starting with http:// or https://',
    );
  }
  const { bindings, solidBindings, screen } = checkVisual(checker);
  checkProperties(checker);
  checkControls(checker);
  checkPins(checker);
  const { elements, script, readouts, traces } = loadModel(checker);
  const damage = loadDamage(checker);
  const rules = loadRules(checker, damage);
  checkSelfTests(checker, new Set((part.rules ?? []).map((rule) => rule.id)));

  if (checker.errors.length > 0 || checker.svg === undefined) {
    return { ok: false, errors: checker.errors, warnings: checker.warnings };
  }
  return {
    ok: true,
    warnings: checker.warnings,
    part: {
      definition: part,
      svg: checker.svg,
      pinIds: checker.pinIds,
      elements,
      rules,
      bindings,
      solidBindings,
      damage,
      readouts,
      traces,
      script,
      ...(screen === undefined ? {} : { screen }),
    },
  };
}

/** Like {@link loadPart}, starting from the text of the file. */
export function loadPartFromText(written: string): LoadResult {
  // Comments are tolerated (the guide's examples have them); the rest must be JSON.
  const text = stripJsonComments(written);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const problem = findJsonSyntaxProblem(text);
    const message =
      problem === undefined
        ? `the file is not valid JSON: ${error instanceof Error ? error.message : String(error)}`
        : `the file is not valid JSON (line ${problem.line}, column ${problem.column}): ${problem.message}`;
    return { ok: false, errors: [{ path: '', message }], warnings: [] };
  }
  return loadPart(parsed);
}
