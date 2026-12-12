import {
  BehavioralSource,
  Bjt,
  Capacitor,
  Cccs,
  Ccvs,
  CurrentSource,
  DigitalDriver,
  Diode,
  Inductor,
  Mosfet,
  OpAmp,
  RegulatedSource,
  Resistor,
  Switch,
  Vccs,
  Vcvs,
  VoltageSource,
  validateWaveform,
  type CircuitElement,
  type NodeName,
  type Waveform,
} from '@circuit-sim/core';
import type { CompiledExpression } from '../expression/compile.ts';
import type { Scalar } from '../types.ts';

/**
 * How a parameter of a primitive is written in a part file.
 * - `number`: a number, or a string holding an expression of prop.*, ctl.* and state.*.
 * - `boolean`: true / false, or such an expression.
 * - `enum`: one of a fixed list of words.
 * - `waveform`: an object describing a time function, e.g. { "type": "sine", ... }. Its
 *   numbers may be expressions of prop.*, ctl.* and state.* (since 1.2).
 * - `expression`: an expression that may also read node voltages with V('node').
 * - `bodyDiode`: false, or an object with the diode's `is` and `n`.
 */
export interface ParamSpec {
  readonly kind: 'number' | 'boolean' | 'enum' | 'waveform' | 'expression' | 'bodyDiode';
  readonly required?: boolean;
  readonly options?: readonly string[];
  /** The `schemaVersion` that added this parameter, when it came after its element type. */
  readonly since?: string;
}

/** Parameter values after every expression has been evaluated. */
export type ResolvedParams = Readonly<Record<string, unknown>>;

export interface CreateContext {
  /** Compiled `expression` parameters, by name. */
  readonly expressions: Readonly<Record<string, CompiledExpression>>;
  /** Current property, control and state values of the part instance. */
  readonly values: () => {
    prop: Record<string, Scalar>;
    ctl: Record<string, Scalar>;
    state: unknown;
  };
  /** Turns a pin id or internal node name of the part into a circuit node name. */
  readonly resolveNode: (name: string) => NodeName;
}

/** A primitive of the analog engine as part files see it (SPEC 6.2 and 8.6). */
export interface ElementType {
  readonly name: string;
  readonly minNodes: number;
  readonly maxNodes: number;
  /** What each node is, for error messages: "nodes: anode, cathode". */
  readonly nodeNames: string;
  readonly params: Readonly<Record<string, ParamSpec>>;
  /** Pin names when the primitive stands on its own in a self-test circuit. */
  readonly pins?: readonly string[];
  /** The first `schemaVersion` that has this primitive, when it is not 1.0. */
  readonly since?: string;
  create(
    id: string,
    nodes: readonly NodeName[],
    params: ResolvedParams,
    context: CreateContext,
  ): CircuitElement;
  /**
   * Applies new parameter values to an existing element. Returns false when the element
   * has to be built again instead.
   */
  update?(element: CircuitElement, params: ResolvedParams): boolean;
}

const NUMBER: ParamSpec = { kind: 'number' };
const REQUIRED_NUMBER: ParamSpec = { kind: 'number', required: true };

function number(params: ResolvedParams, name: string): number | undefined {
  const value = params[name];
  return typeof value === 'number' ? value : undefined;
}

function required(params: ResolvedParams, name: string): number {
  const value = number(params, name);
  if (value === undefined) throw new RangeError(`parameter "${name}" is missing`);
  return value;
}

/** Copies the named numeric parameters that are present, leaving the others out. */
function numbers<T extends string>(
  params: ResolvedParams,
  names: readonly T[],
): Partial<Record<T, number>> {
  const result: Partial<Record<T, number>> = {};
  for (const name of names) {
    const value = number(params, name);
    if (value !== undefined) result[name] = value;
  }
  return result;
}

function sourceParams(
  params: ResolvedParams,
  dc: 'v' | 'i',
): { waveform: Waveform } | Record<string, number> {
  const waveform = params.waveform;
  if (waveform !== undefined) return { waveform: waveform as Waveform };
  return { [dc]: number(params, dc) ?? 0 };
}

const TWO_TERMINAL_PINS = ['1', '2'] as const;

const TYPES: readonly ElementType[] = [
  {
    name: 'resistor',
    minNodes: 2,
    maxNodes: 2,
    nodeNames: 'the two ends',
    params: { r: REQUIRED_NUMBER },
    pins: TWO_TERMINAL_PINS,
    create: (id, nodes, params) => new Resistor(id, nodes, { r: required(params, 'r') }),
    update: (element, params) => {
      if (!(element instanceof Resistor)) return false;
      element.setResistance(required(params, 'r'));
      return true;
    },
  },
  {
    name: 'capacitor',
    minNodes: 2,
    maxNodes: 2,
    nodeNames: 'positive, negative',
    params: { c: REQUIRED_NUMBER, ic: NUMBER },
    pins: TWO_TERMINAL_PINS,
    create: (id, nodes, params) =>
      new Capacitor(id, nodes, { c: required(params, 'c'), ...numbers(params, ['ic']) }),
    update: (element, params) => {
      if (!(element instanceof Capacitor)) return false;
      element.setCapacitance(required(params, 'c'));
      return true;
    },
  },
  {
    name: 'inductor',
    minNodes: 2,
    maxNodes: 2,
    nodeNames: 'the two ends',
    params: { l: REQUIRED_NUMBER, ic: NUMBER },
    pins: TWO_TERMINAL_PINS,
    create: (id, nodes, params) =>
      new Inductor(id, nodes, { l: required(params, 'l'), ...numbers(params, ['ic']) }),
    update: (element, params) => {
      if (!(element instanceof Inductor)) return false;
      element.setInductance(required(params, 'l'));
      return true;
    },
  },
  {
    name: 'vsource',
    minNodes: 2,
    maxNodes: 2,
    nodeNames: 'positive, negative',
    params: { v: NUMBER, waveform: { kind: 'waveform' } },
    pins: ['+', '-'],
    create: (id, nodes, params) => new VoltageSource(id, nodes, sourceParams(params, 'v')),
    update: (element, params) => {
      if (!(element instanceof VoltageSource)) return false;
      if (params.waveform === undefined) {
        element.setVoltage(number(params, 'v') ?? 0);
      } else {
        element.setWaveform(params.waveform as Waveform);
      }
      return true;
    },
  },
  {
    name: 'isource',
    minNodes: 2,
    maxNodes: 2,
    nodeNames: 'positive, negative (the current flows from positive to negative inside the source)',
    params: { i: NUMBER, waveform: { kind: 'waveform' } },
    pins: ['+', '-'],
    create: (id, nodes, params) => new CurrentSource(id, nodes, sourceParams(params, 'i')),
    update: (element, params) => {
      if (!(element instanceof CurrentSource)) return false;
      if (params.waveform === undefined) {
        element.setCurrent(number(params, 'i') ?? 0);
      } else {
        element.setWaveform(params.waveform as Waveform);
      }
      return true;
    },
  },
  {
    name: 'supply',
    minNodes: 2,
    maxNodes: 2,
    nodeNames: 'positive, negative',
    params: {
      v: REQUIRED_NUMBER,
      ilimit: REQUIRED_NUMBER,
      rout: NUMBER,
      on: { kind: 'boolean' },
    },
    pins: ['+', '-'],
    since: '1.2',
    create: (id, nodes, params) =>
      new RegulatedSource(id, nodes, {
        v: required(params, 'v'),
        iLimit: required(params, 'ilimit'),
        ...(number(params, 'rout') === undefined ? {} : { rOut: number(params, 'rout') ?? 0 }),
        ...(typeof params.on === 'boolean' ? { on: params.on } : {}),
      }),
    update: (element, params) => {
      // The output resistance is how the supply is built, not a knob.
      if (!(element instanceof RegulatedSource)) return false;
      const rout = number(params, 'rout');
      if (rout !== undefined && rout !== element.outputResistance) return false;
      element.set({
        v: required(params, 'v'),
        iLimit: required(params, 'ilimit'),
        ...(typeof params.on === 'boolean' ? { on: params.on } : {}),
      });
      return true;
    },
  },
  {
    name: 'diode',
    minNodes: 2,
    maxNodes: 2,
    nodeNames: 'anode, cathode',
    params: { is: NUMBER, n: NUMBER, rs: NUMBER, bv: NUMBER, ibv: NUMBER, nbv: NUMBER },
    pins: ['A', 'K'],
    create: (id, nodes, params) =>
      new Diode(id, nodes, numbers(params, ['is', 'n', 'rs', 'bv', 'ibv', 'nbv'])),
  },
  {
    name: 'bjt',
    minNodes: 3,
    maxNodes: 3,
    nodeNames: 'collector, base, emitter',
    params: {
      type: { kind: 'enum', required: true, options: ['npn', 'pnp'] },
      is: NUMBER,
      bf: NUMBER,
      br: NUMBER,
      nf: NUMBER,
      nr: NUMBER,
    },
    pins: ['C', 'B', 'E'],
    create: (id, nodes, params) =>
      new Bjt(id, nodes, {
        type: params.type === 'pnp' ? 'pnp' : 'npn',
        ...numbers(params, ['is', 'bf', 'br', 'nf', 'nr']),
      }),
  },
  {
    name: 'mosfet',
    minNodes: 3,
    maxNodes: 3,
    nodeNames: 'drain, gate, source',
    params: {
      type: { kind: 'enum', required: true, options: ['nmos', 'pmos'] },
      vto: NUMBER,
      kp: NUMBER,
      lambda: NUMBER,
      bodyDiode: { kind: 'bodyDiode' },
    },
    pins: ['D', 'G', 'S'],
    create: (id, nodes, params) => {
      const bodyDiode = params.bodyDiode;
      return new Mosfet(id, nodes, {
        type: params.type === 'pmos' ? 'pmos' : 'nmos',
        ...numbers(params, ['vto', 'kp', 'lambda']),
        ...(bodyDiode === undefined
          ? {}
          : {
              bodyDiode: bodyDiode === false ? false : (bodyDiode as { is?: number; n?: number }),
            }),
      });
    },
  },
  {
    name: 'switch',
    minNodes: 2,
    maxNodes: 2,
    nodeNames: 'the two contacts',
    params: { ron: NUMBER, roff: NUMBER, closed: { kind: 'boolean' } },
    pins: TWO_TERMINAL_PINS,
    create: (id, nodes, params) =>
      new Switch(id, nodes, {
        ...numbers(params, ['ron', 'roff']),
        ...(typeof params.closed === 'boolean' ? { closed: params.closed } : {}),
      }),
    update: (element, params) => {
      if (!(element instanceof Switch)) return false;
      element.setClosed(params.closed === true);
      return true;
    },
  },
  {
    name: 'vcvs',
    minNodes: 4,
    maxNodes: 4,
    nodeNames: 'output positive, output negative, control positive, control negative',
    params: { gain: REQUIRED_NUMBER },
    create: (id, nodes, params) => new Vcvs(id, nodes, { gain: required(params, 'gain') }),
    update: (element, params) => {
      if (!(element instanceof Vcvs)) return false;
      element.setGain(required(params, 'gain'));
      return true;
    },
  },
  {
    name: 'vccs',
    minNodes: 4,
    maxNodes: 4,
    nodeNames: 'output positive, output negative, control positive, control negative',
    params: { gm: REQUIRED_NUMBER },
    create: (id, nodes, params) => new Vccs(id, nodes, { gm: required(params, 'gm') }),
    update: (element, params) => {
      if (!(element instanceof Vccs)) return false;
      element.setTransconductance(required(params, 'gm'));
      return true;
    },
  },
  {
    name: 'cccs',
    minNodes: 4,
    maxNodes: 4,
    nodeNames: 'output positive, output negative, sense in, sense out',
    params: { gain: REQUIRED_NUMBER },
    create: (id, nodes, params) => new Cccs(id, nodes, { gain: required(params, 'gain') }),
    update: (element, params) => {
      if (!(element instanceof Cccs)) return false;
      element.setGain(required(params, 'gain'));
      return true;
    },
  },
  {
    name: 'ccvs',
    minNodes: 4,
    maxNodes: 4,
    nodeNames: 'output positive, output negative, sense in, sense out',
    params: { r: REQUIRED_NUMBER },
    create: (id, nodes, params) => new Ccvs(id, nodes, { r: required(params, 'r') }),
    update: (element, params) => {
      if (!(element instanceof Ccvs)) return false;
      element.setTransresistance(required(params, 'r'));
      return true;
    },
  },
  {
    name: 'opamp',
    minNodes: 3,
    maxNodes: 5,
    nodeNames:
      'non-inverting input, inverting input, output; optionally followed by positive and negative supply',
    params: {
      gain: NUMBER,
      rout: NUMBER,
      dropHigh: NUMBER,
      dropLow: NUMBER,
      gbw: { kind: 'number', since: '1.4' },
      slewRate: { kind: 'number', since: '1.4' },
    },
    create: (id, nodes, params) =>
      new OpAmp(
        id,
        nodes,
        numbers(params, ['gain', 'rout', 'dropHigh', 'dropLow', 'gbw', 'slewRate']),
      ),
  },
  {
    name: 'driver',
    minNodes: 3,
    maxNodes: 3,
    nodeNames: 'output, positive supply, ground',
    params: {
      rHigh: NUMBER,
      rLow: NUMBER,
      level: { kind: 'enum', options: ['high', 'low', 'hiz'] },
    },
    create: (id, nodes, params) => {
      const level = params.level;
      return new DigitalDriver(id, nodes, {
        ...numbers(params, ['rHigh', 'rLow']),
        ...(level === 'high' || level === 'low' || level === 'hiz' ? { level } : {}),
      });
    },
  },
  {
    name: 'bsource',
    minNodes: 2,
    maxNodes: 2,
    nodeNames: 'output positive, output negative',
    params: {
      mode: { kind: 'enum', required: true, options: ['voltage', 'current'] },
      expr: { kind: 'expression', required: true },
    },
    create: (id, nodes, params, context) => {
      const expression = context.expressions.expr;
      if (expression === undefined) throw new RangeError('parameter "expr" is missing');
      // Every node the expression reads becomes a sensing terminal of the source.
      const sensed = [...expression.analysis.pins];
      const position = new Map(sensed.map((name, index) => [name, index]));
      const terminals = [...nodes, ...sensed.map((name) => context.resolveNode(name))];
      return new BehavioralSource(id, terminals, {
        mode: params.mode === 'current' ? 'current' : 'voltage',
        fn: (controls, time) => {
          const read = (name: string): number => controls[position.get(name) ?? -1] ?? 0;
          return expression.number({
            ...context.values(),
            voltage: (pin, reference) =>
              read(pin) - (reference === undefined ? 0 : read(reference)),
            time: () => time,
          });
        },
      });
    },
    update: (element) => {
      if (!(element instanceof BehavioralSource)) return false;
      // The function reads the instance's values afresh; the solver only has to be told.
      element.markChanged();
      return true;
    },
  },
];

const BY_NAME = new Map(TYPES.map((type) => [type.name, type]));

/** The primitive with this name, or undefined. */
export function elementType(name: string): ElementType | undefined {
  return BY_NAME.get(name);
}

/** Names of every primitive a part file may use. */
export const ELEMENT_TYPE_NAMES: readonly string[] = TYPES.map((type) => type.name);

/** Checks a waveform object the way the engine will. Returns the problem, or undefined. */
export function waveformProblem(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return 'expected an object such as { "type": "sine", "amplitude": 1, "frequency": 50 }';
  }
  const type = (value as { type?: unknown }).type;
  if (
    type !== 'dc' &&
    type !== 'sine' &&
    type !== 'square' &&
    type !== 'triangle' &&
    type !== 'pwl'
  ) {
    return 'its "type" must be one of "dc", "sine", "square", "triangle", "pwl"';
  }
  try {
    validateWaveform(value as Waveform, 'waveform');
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message.replace(/^waveform: /, '') : String(error);
  }
}
