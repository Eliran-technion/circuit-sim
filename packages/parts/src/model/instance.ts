import {
  Resistor,
  type Circuit,
  type CircuitElement,
  type NodeName,
  type Solver,
} from '@circuit-sim/core';
import type { ExpressionScope } from '../expression/compile.ts';
import type { LoadedElement, LoadedPart } from '../loader.ts';
import type { PartControl, PartProperty, Scalar } from '../types.ts';
import type { ResolvedParams } from './registry.ts';

/** A part could not be built or changed: a bad value, or a parameter that makes no sense. */
export class PartRuntimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PartRuntimeError';
  }
}

export interface PartInstanceOptions {
  /** Unique id of this placed part; becomes the prefix of its element and node names. */
  readonly instanceId: string;
  /** Property values that differ from the defaults. */
  readonly props?: Readonly<Record<string, Scalar>>;
  /** Control values that differ from the defaults. */
  readonly controls?: Readonly<Record<string, Scalar>>;
  /**
   * Circuit node each pin is on. Pins joined by the part's `internalConnections` must be
   * given the same node; the netlist takes care of that when it treats each group as a
   * connection.
   */
  readonly nodeOf: (pinId: string) => NodeName;
}

interface BuiltElement {
  readonly spec: LoadedElement;
  element: CircuitElement;
  params: ResolvedParams;
}

/** Resistance of a part that has failed as a short circuit, Ω. */
const SHORTED_OHMS = 1e-3;

function describe(value: Scalar): string {
  return JSON.stringify(value);
}

function checkValue(
  kind: 'property' | 'control',
  item: PartProperty | PartControl,
  value: Scalar,
): void {
  const fail = (expected: string): never => {
    throw new PartRuntimeError(`${kind} "${item.id}" must be ${expected}, got ${describe(value)}`);
  };
  switch (item.type) {
    case 'number':
    case 'slider':
    case 'knob':
      if (typeof value !== 'number' || !Number.isFinite(value)) fail('a number');
      if (
        typeof value === 'number' &&
        ((item.min !== undefined && value < item.min) ||
          (item.max !== undefined && value > item.max))
      ) {
        fail(`between ${item.min ?? '-∞'} and ${item.max ?? '∞'}`);
      }
      break;
    case 'boolean':
    case 'toggle':
    case 'momentary':
      if (typeof value !== 'boolean') fail('true or false');
      break;
    case 'string':
      if (typeof value !== 'string') fail('text');
      break;
    case 'enum':
    case 'select':
      if (!(item.options ?? []).includes(value)) {
        fail(`one of ${(item.options ?? []).map(describe).join(', ')}`);
      }
      break;
  }
}

function sameParams(a: ResolvedParams, b: ResolvedParams): boolean {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => {
      const left = a[key];
      const right = b[key];
      // A waveform is an object, built afresh every time its expressions are evaluated.
      return typeof left === 'object' && typeof right === 'object'
        ? JSON.stringify(left) === JSON.stringify(right)
        : left === right;
    })
  );
}

/** How the loader names an expression inside a waveform: "waveform.frequency". */
const WAVEFORM_FIELD = 'waveform.';

/**
 * One placed part: its property and control values, and the engine elements its model
 * turns into. Moving a control re-evaluates the parameters that depend on it and applies
 * them to the running circuit.
 */
export class PartInstance {
  readonly part: LoadedPart;
  readonly instanceId: string;
  /** Current property values, as expressions see them under `prop.*`. */
  readonly prop: Record<string, Scalar> = {};
  /** Current control values, as expressions see them under `ctl.*`. */
  readonly ctl: Record<string, Scalar> = {};
  /** State written by the part's behavior script; plain data. */
  state: Record<string, unknown> = {};

  private readonly nodeOfPin: (pinId: string) => NodeName;
  private built: BuiltElement[] = [];
  private readonly pinTerminals = new Map<
    string,
    { built: { element: CircuitElement }; terminal: number }[]
  >();
  /** Elements that stand in for the model after a failure as a short circuit. */
  private shorts: CircuitElement[] = [];
  /** Elements made elsewhere and counted as part of the model: a script's logic pins. */
  private adopted: { element: CircuitElement; pins: readonly (string | undefined)[] }[] = [];
  private circuit: Circuit | null = null;
  private failedAs: string | undefined;

  constructor(part: LoadedPart, options: PartInstanceOptions) {
    this.part = part;
    this.instanceId = options.instanceId;
    this.nodeOfPin = options.nodeOf;
    const { properties = [], controls = [] } = part.definition;

    for (const property of properties) this.prop[property.id] = property.default;
    for (const [id, value] of Object.entries(options.props ?? {})) {
      const property = properties.find((candidate) => candidate.id === id);
      if (property === undefined) throw new PartRuntimeError(`the part has no property "${id}"`);
      checkValue('property', property, value);
      this.prop[id] = value;
    }
    for (const control of controls) this.ctl[control.id] = control.default;
    for (const [id, value] of Object.entries(options.controls ?? {})) {
      const control = controls.find((candidate) => candidate.id === id);
      if (control === undefined) throw new PartRuntimeError(`the part has no control "${id}"`);
      checkValue('control', control, value);
      this.ctl[id] = value;
    }

    this.build(part.elements);
  }

  /** Builds the engine elements of a model and notes which of them touch which pin. */
  private build(elements: readonly LoadedElement[]): void {
    this.built = [];
    this.pinTerminals.clear();
    for (const spec of elements) {
      const params = this.resolve(spec);
      const built: BuiltElement = { spec, element: this.create(spec, params), params };
      this.built.push(built);
      spec.nodes.forEach((node, terminal) => {
        if (this.part.pinIds.has(node)) this.touch(node, built, terminal);
      });
    }
  }

  private touch(pinId: string, built: { element: CircuitElement }, terminal: number): void {
    const list = this.pinTerminals.get(pinId);
    if (list === undefined) {
      this.pinTerminals.set(pinId, [{ built, terminal }]);
    } else {
      list.push({ built, terminal });
    }
  }

  /** Name of the failure mode the part is in, or undefined while it is whole. */
  get failure(): string | undefined {
    return this.failedAs;
  }

  /**
   * The part fails (SPEC 11): from now on it behaves as its `damage` block says, as an
   * open circuit, a short circuit, or another model altogether. There is no way back;
   * a part is whole again when the simulation is reset.
   */
  failAs(mode: string): void {
    const damage = this.part.damage[mode];
    if (damage === undefined) {
      throw new PartRuntimeError(`${this.instanceId} has no failure mode "${mode}"`);
    }
    if (this.failedAs !== undefined) return;
    const circuit = this.circuit;
    for (const element of this.elements) circuit?.remove(element.id);
    this.shorts = [];
    this.adopted = [];
    this.build(damage.elements);
    if (damage.mode.becomes === 'short') {
      // Every pin joined to the first through next to nothing.
      const [first, ...others] = this.part.definition.pins;
      if (first !== undefined) {
        others.forEach((pin, index) => {
          const element = new Resistor(
            `${this.instanceId}/short${index}`,
            [this.node(first.id), this.node(pin.id)],
            { r: SHORTED_OHMS },
          );
          this.shorts.push(element);
          this.touch(first.id, { element }, 0);
          this.touch(pin.id, { element }, 1);
        });
      }
    }
    for (const element of this.elements) circuit?.add(element);
    this.failedAs = mode;
  }

  /** The engine elements this part currently consists of. */
  get elements(): readonly CircuitElement[] {
    return [
      ...this.built.map((built) => built.element),
      ...this.shorts,
      ...this.adopted.map((entry) => entry.element),
    ];
  }

  /**
   * Takes an element made elsewhere as part of the model, such as a logic pin of the
   * part's script: it is attached and detached with the part, and the current at each of
   * its terminals counts at the pin named for that terminal. A failure drops it.
   */
  adopt(element: CircuitElement, pins: readonly (string | undefined)[]): void {
    this.adopted.push({ element, pins });
    pins.forEach((pin, terminal) => {
      if (pin !== undefined) this.touch(pin, { element }, terminal);
    });
    this.circuit?.add(element);
  }

  /** How many of the model's elements are connected to a pin (a board's on-board circuit). */
  elementsAt(pinId: string): number {
    return this.pinTerminals.get(pinId)?.length ?? 0;
  }

  /** The part's script wrote its state: expressions that read `state.*` follow. */
  setState(state: Record<string, unknown>): void {
    this.state = state;
    this.refresh();
  }

  /** Circuit node of a pin or of one of the part's internal nodes. */
  node(name: string): NodeName {
    return this.part.pinIds.has(name) ? this.nodeOfPin(name) : `${this.instanceId}/${name}`;
  }

  private values = (): {
    prop: Record<string, Scalar>;
    ctl: Record<string, Scalar>;
    state: unknown;
  } => ({
    prop: this.prop,
    ctl: this.ctl,
    state: this.state,
  });

  private fail(spec: LoadedElement, error: unknown): never {
    const message = error instanceof Error ? error.message : String(error);
    throw new PartRuntimeError(
      `${this.instanceId}: element "${spec.id}" (${spec.type.name}): ${message}`,
    );
  }

  private resolve(spec: LoadedElement): ResolvedParams {
    const params: Record<string, unknown> = { ...spec.constants };
    for (const [name, expression] of Object.entries(spec.dynamic)) {
      try {
        if (spec.type.params[name]?.kind === 'boolean') {
          params[name] = expression.boolean(this.values());
        } else {
          const value = expression.number(this.values());
          if (!Number.isFinite(value)) {
            throw new RangeError(
              `"${expression.source}" gives ${value}, which is not a usable number`,
            );
          }
          params[name] = value;
        }
      } catch (error) {
        this.fail(
          spec,
          `parameter "${name}": ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    // The numbers of a waveform that were written as expressions go back into it.
    const fields = Object.keys(params).filter((name) => name.startsWith(WAVEFORM_FIELD));
    if (fields.length > 0) {
      const waveform: Record<string, unknown> = { ...(params.waveform as object) };
      for (const name of fields) {
        waveform[name.slice(WAVEFORM_FIELD.length)] = params[name];
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- the key is the loader's own
        delete params[name];
      }
      params.waveform = waveform;
    }
    return params;
  }

  private create(spec: LoadedElement, params: ResolvedParams): CircuitElement {
    try {
      return spec.type.create(
        `${this.instanceId}/${spec.id}`,
        spec.nodes.map((node) => this.node(node)),
        params,
        {
          expressions: spec.expressions,
          values: this.values,
          resolveNode: (name) => this.node(name),
        },
      );
    } catch (error) {
      return this.fail(spec, error);
    }
  }

  /** Adds the part's elements to a circuit. */
  attach(circuit: Circuit): void {
    if (this.circuit !== null)
      throw new PartRuntimeError(`${this.instanceId} is already in a circuit`);
    for (const element of this.elements) circuit.add(element);
    this.circuit = circuit;
  }

  /** Removes the part's elements from the circuit it was attached to. */
  detach(): void {
    if (this.circuit === null) return;
    for (const element of this.elements) this.circuit.remove(element.id);
    this.circuit = null;
  }

  /** Re-evaluates every parameter that is an expression and applies what changed. */
  private refresh(): void {
    for (const built of this.built) {
      const { spec } = built;
      const hasDynamic = Object.keys(spec.dynamic).length > 0;
      const hasExpressions = Object.keys(spec.expressions).length > 0;
      if (!hasDynamic && !hasExpressions) continue;
      const params = this.resolve(spec);
      if (!hasExpressions && sameParams(params, built.params)) continue;
      let updated: boolean;
      try {
        updated = spec.type.update?.(built.element, params) ?? false;
      } catch (error) {
        this.fail(spec, error);
      }
      if (!updated) {
        // The primitive cannot change this parameter in place: build it again.
        const replacement = this.create(spec, params);
        if (this.circuit !== null) {
          this.circuit.remove(built.element.id);
          this.circuit.add(replacement);
        }
        built.element = replacement;
      }
      built.params = params;
    }
  }

  /** The user moved a slider, pressed a button, turned a knob. */
  setControl(id: string, value: Scalar): void {
    const control = this.part.definition.controls?.find((candidate) => candidate.id === id);
    if (control === undefined) throw new PartRuntimeError(`the part has no control "${id}"`);
    checkValue('control', control, value);
    if (this.ctl[id] === value) return;
    const previous = this.ctl[id];
    this.ctl[id] = value;
    try {
      this.refresh();
    } catch (error) {
      if (previous !== undefined) this.ctl[id] = previous;
      throw error;
    }
  }

  /** The user edited a property in the inspector. */
  setProperty(id: string, value: Scalar): void {
    const property = this.part.definition.properties?.find((candidate) => candidate.id === id);
    if (property === undefined) throw new PartRuntimeError(`the part has no property "${id}"`);
    checkValue('property', property, value);
    if (this.prop[id] === value) return;
    const previous = this.prop[id];
    this.prop[id] = value;
    try {
      this.refresh();
    } catch (error) {
      if (previous !== undefined) this.prop[id] = previous;
      throw error;
    }
  }

  /** Current flowing into the part at a pin, summed over the elements connected to it. */
  pinCurrent(pinId: string): number {
    let sum = 0;
    for (const { built, terminal } of this.pinTerminals.get(pinId) ?? []) {
      sum += built.element.current(terminal);
    }
    return sum;
  }

  /** Power dissipated in the part. */
  power(): number {
    let sum = 0;
    for (const element of this.elements) sum += element.power();
    return sum;
  }

  /** What the part's own expressions (rules, bindings) are evaluated against. */
  scope(solver: Solver): Partial<ExpressionScope> {
    return {
      prop: this.prop,
      ctl: this.ctl,
      state: this.state,
      voltage: (pin, reference) =>
        solver.voltage(this.node(pin), reference === undefined ? undefined : this.node(reference)),
      current: (pin) => this.pinCurrent(pin),
      power: () => this.power(),
      time: () => solver.time,
    };
  }
}
