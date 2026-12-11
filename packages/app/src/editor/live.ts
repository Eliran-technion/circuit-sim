import {
  parseSelector,
  type CompiledExpression,
  type ExpressionScope,
  type LoadedPart,
  type PartControl,
  type Scalar,
} from '@circuit-sim/parts';
import type { PartInstanceData, Point } from '@circuit-sim/sim';
import { useEditorStore } from '../state/editor-store.ts';

/**
 * What the drawings of the parts show, and how the user operates a part's controls. Both
 * views use this, so a knob looks and behaves the same in 2D and in 3D.
 */

/** Current property and control values of a placed part: its own, over the defaults. */
export function valuesOf(
  part: LoadedPart,
  instance: PartInstanceData,
): { prop: Record<string, Scalar>; ctl: Record<string, Scalar> } {
  const prop: Record<string, Scalar> = {};
  for (const property of part.definition.properties ?? []) {
    prop[property.id] = instance.props[property.id] ?? property.default;
  }
  const ctl: Record<string, Scalar> = {};
  for (const control of part.definition.controls ?? []) {
    ctl[control.id] = instance.controlValues[control.id] ?? control.default;
  }
  return { prop, ctl };
}

/**
 * A circuit that is not running is not powered: every voltage, current and power is
 * zero. That is not a guess at what the circuit would do; it is what "off" means.
 */
function unpowered(part: LoadedPart, instance: PartInstanceData): Partial<ExpressionScope> {
  return {
    ...valuesOf(part, instance),
    state: {},
    voltage: () => 0,
    current: () => 0,
    power: () => 0,
    time: () => 0,
  };
}

function evaluateAll(
  expressions: readonly CompiledExpression[],
  scope: Partial<ExpressionScope>,
): Scalar[] {
  return expressions.map((expression) => {
    try {
      return expression.evaluate(scope, expression.createWindows());
    } catch {
      return 0;
    }
  });
}

const resting2d = new WeakMap<PartInstanceData, readonly Scalar[]>();
const resting3d = new WeakMap<PartInstanceData, readonly Scalar[]>();

/**
 * Values of a part's `visual.bindings` while nothing runs: the unpowered look of the
 * part, with its controls where the user left them (a knob keeps its angle).
 */
export function restingBindings(part: LoadedPart, instance: PartInstanceData): readonly Scalar[] {
  let values = resting2d.get(instance);
  if (values === undefined) {
    values = evaluateAll(
      part.bindings.map((entry) => entry.expr),
      unpowered(part, instance),
    );
    resting2d.set(instance, values);
  }
  return values;
}

/** The same for `visual.model3d.bindings`. */
export function restingSolids(part: LoadedPart, instance: PartInstanceData): readonly Scalar[] {
  let values = resting3d.get(instance);
  if (values === undefined) {
    values = evaluateAll(
      part.solidBindings.map((entry) => entry.expr),
      unpowered(part, instance),
    );
    resting3d.set(instance, values);
  }
  return values;
}

/**
 * The CSS selector that finds, on the page, what a part file's selector names in the
 * part's own drawing. Ids in the page carry the instance reference in front (SPEC 8.5).
 */
export function scopedSelector(selector: string, instanceId: string): string | undefined {
  const parsed = parseSelector(selector);
  if (parsed === undefined) return undefined;
  return (
    (parsed.tag ?? '') +
    (parsed.id === undefined ? '' : `[id="${instanceId}-${parsed.id}"]`) +
    parsed.classes.map((name) => `.${name}`).join('')
  );
}

/** The id of the drawing element, or of the 3D solid, a control is operated through. */
export function handleIdOf(control: PartControl): string | undefined {
  return control.attachTo === undefined ? undefined : parseSelector(control.attachTo)?.id;
}

/** How far the pointer travels to take a knob or a slider from one end to the other, px. */
const FULL_TRAVEL_PX = 160;

/**
 * One go at a control with the pointer: from the button going down on it to the button
 * coming up. A momentary button is held for that long, a toggle flips when it is let go,
 * a knob or slider follows the pointer (right or up is more), a selector steps on.
 */
export class ControlGesture {
  private readonly instanceId: string;
  private readonly control: PartControl;
  private readonly start: Point;
  private readonly startValue: Scalar;

  constructor(instance: PartInstanceData, part: LoadedPart, control: PartControl, start: Point) {
    this.instanceId = instance.instanceId;
    this.control = control;
    this.start = start;
    this.startValue = valuesOf(part, instance).ctl[control.id] ?? control.default;
    if (control.type === 'momentary') this.set(true);
  }

  private set(value: Scalar): void {
    const editor = useEditorStore.getState();
    const instance = editor.project.parts.find((part) => part.instanceId === this.instanceId);
    const current = instance?.controlValues[this.control.id] ?? this.control.default;
    if (instance !== undefined && current !== value) {
      editor.setControl(this.instanceId, this.control.id, value);
    }
  }

  /** The pointer moved to `point`, in screen pixels. */
  move(point: Point): void {
    const { control } = this;
    if (control.type !== 'knob' && control.type !== 'slider') return;
    if (typeof this.startValue !== 'number') return;
    const min = control.min ?? 0;
    const max = control.max ?? 1;
    const travelled = (point.x - this.start.x - (point.y - this.start.y)) / FULL_TRAVEL_PX;
    let value = this.startValue + travelled * (max - min);
    if (control.step !== undefined && control.step > 0) {
      value = min + Math.round((value - min) / control.step) * control.step;
      // Steps such as 0.01 do not add up exactly; keep the digits the step has.
      value = Number(value.toFixed(10));
    }
    this.set(Math.min(max, Math.max(min, value)));
  }

  /** The button came up. */
  end(): void {
    const { control } = this;
    if (control.type === 'momentary') {
      this.set(false);
    } else if (control.type === 'toggle') {
      this.set(this.startValue !== true);
    } else if (control.type === 'select') {
      const options = control.options ?? [];
      const next = options[(options.indexOf(this.startValue) + 1) % Math.max(1, options.length)];
      if (next !== undefined) this.set(next);
    }
  }

  /** The gesture was interrupted: a held button is let go, nothing else changes. */
  cancel(): void {
    if (this.control.type === 'momentary') this.set(false);
  }
}
