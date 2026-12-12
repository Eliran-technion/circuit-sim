import { PIN_TYPES } from '../contract.ts';
import type { Scalar } from '../types.ts';
import {
  ExpressionSyntaxError,
  parseExpression,
  type BinaryOperator,
  type ExpressionNode,
} from './parser.ts';

/**
 * What an expression may reach for. Each place an expression can appear in a part file
 * allows a different set; using anything else is an error found when the part is loaded.
 */
export type Capability =
  /** `prop.*` */
  | 'props'
  /** `ctl.*` */
  | 'controls'
  /** `state.*` */
  | 'state'
  /** `master.*`: the state of a self-test's scripted test master */
  | 'master'
  /** `V()`, `I()`, `P()` */
  | 'electrical'
  /** `connected()`, `floating()`, `driven()`, `netHasType()` */
  | 'topology'
  /** `t()` */
  | 'time'
  /** `avg()`, `rms()` */
  | 'window'
  /** `rotate()`, `translate()`, `scale()` */
  | 'visual';

/** What an expression is evaluated against. Only the members it uses need to exist. */
export interface ExpressionScope {
  readonly prop: Readonly<Record<string, Scalar>>;
  readonly ctl: Readonly<Record<string, Scalar>>;
  readonly state: unknown;
  /** The `ctx.state` of a self-test's test master. */
  readonly master: unknown;
  /** Voltage of a pin, relative to `reference` when given, else to its island's 0 V. */
  voltage(pin: string, reference?: string): number;
  /** Current flowing into the part at a pin. */
  current(pin: string): number;
  /** Total power dissipated in the part. */
  power(): number;
  /** Simulation time, seconds. */
  time(): number;
  connected(pin: string): boolean;
  floating(pin: string): boolean;
  driven(pin: string): boolean;
  netHasType(pin: string, type: string): boolean;
}

export interface CompileOptions {
  /** What the expression may use. */
  readonly allow: readonly Capability[];
  /** Property ids that exist. Unknown ones are an error. Omit to skip the check. */
  readonly props?: ReadonlySet<string>;
  /** Control ids that exist. Unknown ones are an error. Omit to skip the check. */
  readonly controls?: ReadonlySet<string>;
  /** Returns what is wrong with a pin name, or undefined when it is fine. */
  readonly checkPin?: (name: string) => string | undefined;
}

export interface ExpressionAnalysis {
  /** Pin names passed to V(), I() and the topology functions. */
  readonly pins: ReadonlySet<string>;
  readonly props: ReadonlySet<string>;
  readonly controls: ReadonlySet<string>;
  readonly uses: ReadonlySet<Capability>;
}

/** Thrown while evaluating: wrong kind of value, or something the scope does not provide. */
export class ExpressionEvaluationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExpressionEvaluationError';
  }
}

/**
 * Running history of one `avg()` or `rms()` call. The mean is taken over the last
 * `duration` seconds of simulation time; before the simulation is that old the missing
 * part counts as zero, so a brief spike at start-up cannot look like a sustained value.
 */
export class WindowState {
  readonly duration: number;
  /** The mean after the last sample, as the expression reads it. */
  mean = 0;
  /** Why the last sample could not be taken; reported if the expression reads the mean. */
  failure: Error | undefined = undefined;
  private times: number[] = [];
  private values: number[] = [];
  /** Index of the oldest sample still needed: one at or before the start of the window. */
  private head = 0;
  /** Area under the samples from `head` to the last one, kept as samples come and go. */
  private area = 0;

  constructor(duration: number) {
    this.duration = duration;
  }

  /** Area of the straight piece between samples `i` and `i + 1`. */
  private piece(i: number): number {
    const t0 = this.times[i] ?? 0;
    const t1 = this.times[i + 1] ?? 0;
    return (((this.values[i] ?? 0) + (this.values[i + 1] ?? 0)) / 2) * (t1 - t0);
  }

  private clear(): void {
    this.times = [];
    this.values = [];
    this.head = 0;
    this.area = 0;
  }

  /**
   * Records `value` at `time` and returns the windowed mean. Each call costs the same
   * however many samples the window holds: the area is updated, not summed again.
   */
  update(time: number, value: number): number {
    let last = this.times.length - 1;
    const lastTime = this.times[last];
    if (lastTime !== undefined && time < lastTime) {
      // Time went backwards: the simulation was reset.
      this.clear();
      last = -1;
    }
    if (last >= 0 && this.times[last] === time) {
      if (last > this.head) this.area -= this.piece(last - 1);
      this.values[last] = value;
      if (last > this.head) this.area += this.piece(last - 1);
    } else {
      this.times.push(time);
      this.values.push(value);
      if (this.times.length - 1 > this.head) this.area += this.piece(this.times.length - 2);
    }
    const start = time - this.duration;
    // Drop samples that left the window, keeping one before its start for interpolation.
    while (this.head + 1 < this.times.length && (this.times[this.head + 1] ?? 0) <= start) {
      this.area -= this.piece(this.head);
      this.head += 1;
    }
    if (this.head > 4096 && this.head * 2 > this.times.length) {
      this.times = this.times.slice(this.head);
      this.values = this.values.slice(this.head);
      this.head = 0;
      // Start again from an exact sum, so rounding does not build up over a long run.
      this.area = 0;
      for (let i = 0; i + 1 < this.times.length; i++) this.area += this.piece(i);
    }
    let area = this.area;
    const t0 = this.times[this.head] ?? 0;
    if (this.head + 1 < this.times.length && t0 < start) {
      // The first piece starts before the window: count only its part inside.
      const t1 = this.times[this.head + 1] ?? 0;
      const v0 = this.values[this.head] ?? 0;
      const v1 = this.values[this.head + 1] ?? 0;
      const vStart = v0 + ((v1 - v0) * (start - t0)) / (t1 - t0);
      area += ((vStart + v1) / 2) * (t1 - start) - this.piece(this.head);
    }
    return area / this.duration;
  }
}

type Evaluator = (scope: Partial<ExpressionScope>, windows: readonly WindowState[]) => Scalar;

function describe(value: Scalar): string {
  return typeof value === 'string' ? `the text "${value}"` : String(value);
}

function toNumber(value: Scalar, role: string): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  throw new ExpressionEvaluationError(`${role} must be a number, got ${describe(value)}`);
}

function toBoolean(value: Scalar, role: string): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  throw new ExpressionEvaluationError(`${role} must be true or false, got ${describe(value)}`);
}

function equal(left: Scalar, right: Scalar): boolean {
  if (typeof left === 'string' || typeof right === 'string') {
    if (typeof left !== typeof right) {
      throw new ExpressionEvaluationError(
        `cannot compare ${describe(left)} with ${describe(right)}`,
      );
    }
    return left === right;
  }
  return toNumber(left, 'a compared value') === toNumber(right, 'a compared value');
}

function need<K extends keyof ExpressionScope>(
  scope: Partial<ExpressionScope>,
  member: K,
  what: string,
): ExpressionScope[K] {
  const value = scope[member];
  if (value === undefined) {
    throw new ExpressionEvaluationError(`${what} is not available where this expression runs`);
  }
  return value;
}

/** Compact, stable text for a number inside an SVG transform. */
function attributeNumber(value: number): string {
  return String(Number(value.toFixed(4)));
}

interface FunctionSpec {
  readonly capability: Capability | null;
  readonly minArgs: number;
  readonly maxArgs: number;
}

const FUNCTIONS: Readonly<Record<string, FunctionSpec>> = {
  V: { capability: 'electrical', minArgs: 1, maxArgs: 2 },
  I: { capability: 'electrical', minArgs: 1, maxArgs: 1 },
  P: { capability: 'electrical', minArgs: 0, maxArgs: 0 },
  connected: { capability: 'topology', minArgs: 1, maxArgs: 1 },
  floating: { capability: 'topology', minArgs: 1, maxArgs: 1 },
  driven: { capability: 'topology', minArgs: 1, maxArgs: 1 },
  netHasType: { capability: 'topology', minArgs: 2, maxArgs: 2 },
  t: { capability: 'time', minArgs: 0, maxArgs: 0 },
  avg: { capability: 'window', minArgs: 2, maxArgs: 2 },
  rms: { capability: 'window', minArgs: 2, maxArgs: 2 },
  min: { capability: null, minArgs: 1, maxArgs: Infinity },
  max: { capability: null, minArgs: 1, maxArgs: Infinity },
  abs: { capability: null, minArgs: 1, maxArgs: 1 },
  clamp: { capability: null, minArgs: 3, maxArgs: 3 },
  sqrt: { capability: null, minArgs: 1, maxArgs: 1 },
  exp: { capability: null, minArgs: 1, maxArgs: 1 },
  log: { capability: null, minArgs: 1, maxArgs: 1 },
  pow: { capability: null, minArgs: 2, maxArgs: 2 },
  rotate: { capability: 'visual', minArgs: 1, maxArgs: 3 },
  translate: { capability: 'visual', minArgs: 1, maxArgs: 2 },
  scale: { capability: 'visual', minArgs: 1, maxArgs: 2 },
};

/** Names of every function of the language, for documentation and tests. */
export const EXPRESSION_FUNCTIONS: readonly string[] = Object.keys(FUNCTIONS);

const CAPABILITY_NAMES: Readonly<Record<Capability, string>> = {
  props: 'prop.* values',
  controls: 'ctl.* values',
  state: 'state.* values',
  master: 'master.* values (only in a self-test with a test master)',
  electrical: 'V(), I() and P()',
  topology: 'connected(), floating(), driven() and netHasType()',
  time: 't()',
  window: 'avg() and rms()',
  visual: 'rotate(), translate() and scale()',
};

class Compiler {
  readonly pins = new Set<string>();
  readonly props = new Set<string>();
  readonly controls = new Set<string>();
  readonly uses = new Set<Capability>();
  readonly windowDurations: number[] = [];
  /**
   * One per `avg()` / `rms()` call, by slot: takes its sample. All of them run on every
   * evaluation, before the expression itself, so that a window keeps its history even
   * while a condition (`&&`, `||`, `? :`) skips the branch it is in.
   */
  readonly windowSamplers: ((
    scope: Partial<ExpressionScope>,
    windows: readonly WindowState[],
  ) => void)[] = [];
  private readonly options: CompileOptions;

  constructor(options: CompileOptions) {
    this.options = options;
  }

  private use(capability: Capability, column: number): void {
    if (!this.options.allow.includes(capability)) {
      throw new ExpressionSyntaxError(
        `${CAPABILITY_NAMES[capability]} cannot be used in this place`,
        column,
      );
    }
    this.uses.add(capability);
  }

  private pinName(node: ExpressionNode | undefined, functionName: string, column: number): string {
    if (node?.type !== 'string') {
      throw new ExpressionSyntaxError(
        `${functionName}() takes a pin name in quotes, as in ${functionName}('A')`,
        column,
      );
    }
    const problem = this.options.checkPin?.(node.value);
    if (problem !== undefined) throw new ExpressionSyntaxError(problem, node.column);
    this.pins.add(node.value);
    return node.value;
  }

  compile(node: ExpressionNode): Evaluator {
    switch (node.type) {
      case 'number':
      case 'boolean':
      case 'string': {
        const value = node.value;
        return () => value;
      }
      case 'reference':
        return this.reference(node);
      case 'unary': {
        const argument = this.compile(node.argument);
        if (node.operator === '!')
          return (s, w) => !toBoolean(argument(s, w), 'the value after "!"');
        const sign = node.operator === '-' ? -1 : 1;
        return (s, w) => sign * toNumber(argument(s, w), `the value after "${node.operator}"`);
      }
      case 'binary':
        return this.binary(node.operator, this.compile(node.left), this.compile(node.right));
      case 'conditional': {
        const test = this.compile(node.test);
        const consequent = this.compile(node.consequent);
        const alternate = this.compile(node.alternate);
        return (s, w) =>
          toBoolean(test(s, w), 'the test before "?"') ? consequent(s, w) : alternate(s, w);
      }
      case 'call':
        return this.call(node);
    }
  }

  private reference(node: Extract<ExpressionNode, { type: 'reference' }>): Evaluator {
    const [first = '', ...rest] = node.path;
    if (node.namespace === 'state' || node.namespace === 'master') {
      const namespace = node.namespace;
      this.use(namespace, node.column);
      const path = node.path;
      return (scope) => {
        let value: unknown = namespace === 'state' ? scope.state : scope.master;
        for (const key of path) {
          value =
            typeof value === 'object' && value !== null
              ? (value as Record<string, unknown>)[key]
              : undefined;
        }
        // A script may not have written this piece of state yet: read it as zero.
        return typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string'
          ? value
          : 0;
      };
    }
    if (rest.length > 0) {
      throw new ExpressionSyntaxError(
        `${node.namespace}.${first} is a single value and has no ".${rest[0] ?? ''}"`,
        node.column,
      );
    }
    const isProp = node.namespace === 'prop';
    this.use(isProp ? 'props' : 'controls', node.column);
    const known = isProp ? this.options.props : this.options.controls;
    if (known !== undefined && !known.has(first)) {
      const kind = isProp ? 'property' : 'control';
      const list = known.size === 0 ? 'none' : [...known].join(', ');
      throw new ExpressionSyntaxError(
        `the part has no ${kind} "${first}" (it has: ${list})`,
        node.column,
      );
    }
    (isProp ? this.props : this.controls).add(first);
    const member = isProp ? 'prop' : 'ctl';
    return (scope) => {
      const value = need(scope, member, `${member}.${first}`)[first];
      if (value === undefined) {
        throw new ExpressionEvaluationError(`${member}.${first} has no value`);
      }
      return value;
    };
  }

  private binary(operator: BinaryOperator, left: Evaluator, right: Evaluator): Evaluator {
    const side = `a value beside "${operator}"`;
    switch (operator) {
      case '+':
        return (s, w) => toNumber(left(s, w), side) + toNumber(right(s, w), side);
      case '-':
        return (s, w) => toNumber(left(s, w), side) - toNumber(right(s, w), side);
      case '*':
        return (s, w) => toNumber(left(s, w), side) * toNumber(right(s, w), side);
      case '/':
        return (s, w) => toNumber(left(s, w), side) / toNumber(right(s, w), side);
      case '%':
        return (s, w) => toNumber(left(s, w), side) % toNumber(right(s, w), side);
      case '<':
        return (s, w) => toNumber(left(s, w), side) < toNumber(right(s, w), side);
      case '<=':
        return (s, w) => toNumber(left(s, w), side) <= toNumber(right(s, w), side);
      case '>':
        return (s, w) => toNumber(left(s, w), side) > toNumber(right(s, w), side);
      case '>=':
        return (s, w) => toNumber(left(s, w), side) >= toNumber(right(s, w), side);
      case '==':
        return (s, w) => equal(left(s, w), right(s, w));
      case '!=':
        return (s, w) => !equal(left(s, w), right(s, w));
      case '&&':
        return (s, w) => toBoolean(left(s, w), side) && toBoolean(right(s, w), side);
      case '||':
        return (s, w) => toBoolean(left(s, w), side) || toBoolean(right(s, w), side);
    }
  }

  private call(node: Extract<ExpressionNode, { type: 'call' }>): Evaluator {
    const name = node.name;
    const spec = FUNCTIONS[name];
    if (spec === undefined) {
      throw new ExpressionSyntaxError(
        `unknown function ${name}() (known: ${EXPRESSION_FUNCTIONS.join(', ')})`,
        node.column,
      );
    }
    const count = node.arguments.length;
    if (count < spec.minArgs || count > spec.maxArgs) {
      const expected =
        spec.minArgs === spec.maxArgs
          ? String(spec.minArgs)
          : spec.maxArgs === Infinity
            ? `at least ${spec.minArgs}`
            : `${spec.minArgs} to ${spec.maxArgs}`;
      throw new ExpressionSyntaxError(
        `${name}() takes ${expected} ${expected === '1' ? 'argument' : 'arguments'}, got ${count}`,
        node.column,
      );
    }
    if (spec.capability !== null) this.use(spec.capability, node.column);
    const [first, second] = node.arguments;

    switch (name) {
      case 'V': {
        const pin = this.pinName(first, name, node.column);
        const reference =
          second === undefined ? undefined : this.pinName(second, name, node.column);
        return (scope) => need(scope, 'voltage', 'V()')(pin, reference);
      }
      case 'I': {
        const pin = this.pinName(first, name, node.column);
        return (scope) => need(scope, 'current', 'I()')(pin);
      }
      case 'P':
        return (scope) => need(scope, 'power', 'P()')();
      case 't':
        return (scope) => need(scope, 'time', 't()')();
      case 'connected':
      case 'floating':
      case 'driven': {
        const pin = this.pinName(first, name, node.column);
        return (scope) => need(scope, name, `${name}()`)(pin);
      }
      case 'netHasType': {
        const pin = this.pinName(first, name, node.column);
        if (second?.type !== 'string' || !(PIN_TYPES as readonly string[]).includes(second.value)) {
          throw new ExpressionSyntaxError(
            `the second argument of netHasType() must be a pin type in quotes, one of: ${PIN_TYPES.join(', ')}`,
            node.column,
          );
        }
        const type = second.value;
        return (scope) => need(scope, 'netHasType', 'netHasType()')(pin, type);
      }
      case 'avg':
      case 'rms':
        return this.window(name, node);
    }

    const args = node.arguments.map((argument) => this.compile(argument));
    const numbers =
      (role: string) =>
      (scope: Partial<ExpressionScope>, windows: readonly WindowState[]): number[] =>
        args.map((argument) => toNumber(argument(scope, windows), role));
    const values = numbers(`an argument of ${name}()`);
    const at = (list: number[], index: number): number => list[index] ?? 0;
    switch (name) {
      case 'min':
        return (s, w) => Math.min(...values(s, w));
      case 'max':
        return (s, w) => Math.max(...values(s, w));
      case 'abs':
        return (s, w) => Math.abs(at(values(s, w), 0));
      case 'sqrt':
        return (s, w) => Math.sqrt(at(values(s, w), 0));
      case 'exp':
        return (s, w) => Math.exp(at(values(s, w), 0));
      case 'log':
        return (s, w) => Math.log(at(values(s, w), 0));
      case 'pow':
        return (s, w) => {
          const list = values(s, w);
          return Math.pow(at(list, 0), at(list, 1));
        };
      case 'clamp':
        return (s, w) => {
          const list = values(s, w);
          return Math.min(Math.max(at(list, 0), at(list, 1)), at(list, 2));
        };
      case 'rotate':
      case 'translate':
      case 'scale':
        return (s, w) => `${name}(${values(s, w).map(attributeNumber).join(' ')})`;
      default:
        throw new Error(`Internal error: ${name}() is declared but not implemented.`);
    }
  }

  private window(name: 'avg' | 'rms', node: Extract<ExpressionNode, { type: 'call' }>): Evaluator {
    const [inner, durationNode] = node.arguments;
    if (inner === undefined || durationNode?.type !== 'number' || !(durationNode.value > 0)) {
      throw new ExpressionSyntaxError(
        `the second argument of ${name}() must be a positive number of seconds, as in ${name}(I('A'), 0.05)`,
        node.column,
      );
    }
    // A window takes its slot before the calls inside it, so that sampling in reverse slot
    // order brings an inner window up to date before an outer one reads it.
    const slot = this.windowDurations.length;
    this.windowDurations.push(durationNode.value);
    const value = this.compile(inner);
    const squared = name === 'rms';
    const stateOf = (windows: readonly WindowState[]): WindowState => {
      const state = windows[slot];
      if (state === undefined) {
        throw new ExpressionEvaluationError(`${name}() needs its history, which was not provided`);
      }
      return state;
    };
    this.windowSamplers[slot] = (scope, windows) => {
      const state = stateOf(windows);
      try {
        const sample = toNumber(value(scope, windows), `the first argument of ${name}()`);
        state.mean = state.update(
          need(scope, 'time', `${name}()`)(),
          squared ? sample * sample : sample,
        );
        state.failure = undefined;
      } catch (error) {
        state.failure = error instanceof Error ? error : new Error(String(error));
      }
    };
    return (_scope, windows) => {
      const state = stateOf(windows);
      if (state.failure !== undefined) throw state.failure;
      return squared ? Math.sqrt(state.mean) : state.mean;
    };
  }
}

/** An expression checked and ready to evaluate. */
export class CompiledExpression {
  readonly source: string;
  readonly analysis: ExpressionAnalysis;
  private readonly evaluator: Evaluator;
  private readonly windowDurations: readonly number[];

  constructor(source: string, options: CompileOptions) {
    const compiler = new Compiler(options);
    this.source = source;
    const tree = compiler.compile(parseExpression(source));
    const samplers = compiler.windowSamplers;
    this.evaluator =
      samplers.length === 0
        ? tree
        : (scope, windows) => {
            for (let slot = samplers.length - 1; slot >= 0; slot--)
              samplers[slot]?.(scope, windows);
            return tree(scope, windows);
          };
    this.windowDurations = compiler.windowDurations;
    this.analysis = {
      pins: compiler.pins,
      props: compiler.props,
      controls: compiler.controls,
      uses: compiler.uses,
    };
  }

  /**
   * Fresh histories for the `avg()` / `rms()` calls of this expression. Each place that
   * evaluates the expression over time keeps its own and passes them to `evaluate`.
   */
  createWindows(): WindowState[] {
    return this.windowDurations.map((duration) => new WindowState(duration));
  }

  evaluate(scope: Partial<ExpressionScope>, windows: readonly WindowState[] = []): Scalar {
    return this.evaluator(scope, windows);
  }

  /** Evaluates to a number; true and false count as 1 and 0. */
  number(scope: Partial<ExpressionScope>, windows: readonly WindowState[] = []): number {
    return toNumber(this.evaluator(scope, windows), 'the result');
  }

  /** Evaluates to a truth value; any number other than 0 counts as true. */
  boolean(scope: Partial<ExpressionScope>, windows: readonly WindowState[] = []): boolean {
    return toBoolean(this.evaluator(scope, windows), 'the result');
  }
}

/** Parses and checks an expression. Throws {@link ExpressionSyntaxError} with a column. */
export function compileExpression(source: string, options: CompileOptions): CompiledExpression {
  return new CompiledExpression(source, options);
}
