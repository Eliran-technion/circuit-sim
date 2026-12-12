/**
 * TypeScript shape of a `.part.json` file (docs/SPEC.md, section 8).
 *
 * The machine-readable definition is `packages/parts/schema/part.schema.json`; the two
 * are kept in step by tests. A value has this type only after the loader has validated it.
 */
import type { IssuePhase, IssueSeverity } from '@circuit-sim/core';
import type { ControlType, ModelKind, PartCategory, PinType, PropertyType } from './contract.ts';

/** A value a property, a control or an expression can have. */
export type Scalar = number | boolean | string;

export interface PartMeta {
  name: string;
  category: PartCategory;
  manufacturer?: string;
  /** Exact manufacturer part number when known. */
  mpn?: string;
  tags?: string[];
  description?: string;
  datasheetUrl?: string;
  author?: string;
  /** Assumptions made where the datasheet is silent. */
  notes?: string;
}

/** A user-editable per-instance parameter, referenced in expressions as `prop.<id>` (8.2). */
export interface PartProperty {
  id: string;
  label: string;
  type: PropertyType;
  default: Scalar;
  min?: number;
  max?: number;
  unit?: string;
  /** Allowed values of an `enum` property. */
  options?: Scalar[];
}

/** A run-time interactive input, referenced in expressions as `ctl.<id>` (8.3). */
export interface PartControl {
  id: string;
  label: string;
  type: ControlType;
  default: Scalar;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  /** Allowed values of a `select` control. */
  options?: Scalar[];
  /** Selector of the SVG element the control is operated through. */
  attachTo?: string;
}

export interface PinLimits {
  vMin?: number;
  vMax?: number;
  iMaxSource?: number;
  iMaxSink?: number;
}

export interface PinOperating {
  vMin?: number;
  vMax?: number;
}

export interface PinLogic {
  family?: string;
  vil?: number;
  vih?: number;
  /** Pin id that `vil` / `vih` are fractions of, e.g. "VCC". Absolute volts when omitted. */
  relativeTo?: string;
  vol?: number;
  voh?: number;
  rOut?: number;
  tolerant5V?: boolean;
}

export interface PartPin {
  id: string;
  name: string;
  /** Package pin number or label. */
  number?: string;
  type: PinType;
  /** Millimetres, relative to the visual origin (top-left corner). */
  position: { x: number; y: number };
  /** Absolute maximum ratings. */
  limits?: PinLimits;
  /** Recommended operating range. */
  operating?: PinOperating;
  logic?: PinLogic;
  functions?: string[];
  /** Must be connected for the part to work. */
  required?: boolean;
  polarity?: 'positive' | 'negative';
}

export interface VisualBinding {
  selector: string;
  attr: string;
  expr: string;
}

export interface VisualDisplay {
  widthPx: number;
  heightPx: number;
  selector: string;
}

/** A point or size in millimetres: x and y as in the 2D drawing, z up from the board. */
export type Vector3 = [x: number, y: number, z: number];

interface SolidBase {
  /** Needed only when a 3D binding targets the solid. */
  id?: string;
  /** CSS hex colour, e.g. "#d32f2f". */
  color: string;
  material?: 'plastic' | 'metal' | 'glass' | 'ceramic' | 'rubber';
  /** 0 (invisible) to 1 (opaque). Default 1. */
  opacity?: number;
  /** Rotation about the solid's own centre, degrees about x, y and z, applied in that order. */
  rotate?: Vector3;
}

/** One solid of a part's 3D model (schema 1.1). */
export type Solid =
  | (SolidBase & { shape: 'box'; center: Vector3; size: Vector3 })
  | (SolidBase & {
      shape: 'cylinder';
      center: Vector3;
      radius: number;
      /** Length along the axis. */
      height: number;
      /** Default "z" (standing on the board). */
      axis?: 'x' | 'y' | 'z';
      /** Radius at the far end of the axis, for a cone or a taper. Default: `radius`. */
      radiusTop?: number;
    })
  | (SolidBase & { shape: 'sphere'; center: Vector3; radius: number })
  | (SolidBase & {
      shape: 'extrusion';
      /** Outline in the x-y plane, at least three points. */
      outline: [x: number, y: number][];
      /** z of the bottom face. */
      base: number;
      height: number;
    })
  | (SolidBase & {
      shape: 'tube';
      /** Centre line, at least two points: a lead or a wire. */
      path: Vector3[];
      radius: number;
    });

export interface SolidBinding {
  /** `id` of the solid to drive. */
  solid: string;
  /**
   * `emissive` and `opacity` take 0..1; `visible` takes a truth value; `angle` turns the
   * solid, in degrees; `dx`, `dy` and `dz` shift it, in millimetres.
   */
  property: 'emissive' | 'opacity' | 'visible' | 'angle' | 'dx' | 'dy' | 'dz';
  /** For `angle`: the axis to turn about. Default: a cylinder's own axis, otherwise z. */
  axis?: 'x' | 'y' | 'z';
  /** For `angle`: a point the axis passes through. Default: the centre of the solid. */
  about?: Vector3;
  expr: string;
}

/** The part as solids for the 3D bench view (schema 1.1). */
export interface PartModel3d {
  solids: Solid[];
  /** Height (z, mm) at which the 2D drawing is shown lying flat, e.g. on top of a breadboard. */
  drawingZ?: number;
  /** Height (z, mm) at which a wire attaches to a pin in 3D, by pin id. Default 0. */
  pinHeights?: Record<string, number>;
  bindings?: SolidBinding[];
}

export interface PartVisual {
  widthMm: number;
  heightMm: number;
  /** A complete `<svg>` document. No scripts, no external references. */
  svg: string;
  placement?: { breadboard?: boolean; freeStanding?: boolean; rotatable?: boolean };
  bindings?: VisualBinding[];
  display?: VisualDisplay;
  model3d?: PartModel3d;
}

/** A value in an element's `params`: a literal, or a string holding an expression. */
export type ParamValue = Scalar | Record<string, unknown> | unknown[];

/** One primitive of a sub-circuit (8.6). */
export interface ModelElement {
  /** Name of a primitive of the analog engine, e.g. "resistor". */
  type: string;
  /** Pin ids or names of nodes internal to the part. */
  nodes: string[];
  params?: Record<string, ParamValue>;
  /** Optional name, unique within the part, used in messages. */
  id?: string;
}

export type PartModel =
  | { kind: 'subcircuit'; elements: ModelElement[] }
  | { kind: 'behavioral'; language: 'js'; source: string }
  | { kind: 'hybrid'; elements: ModelElement[]; language: 'js'; source: string }
  | {
      kind: 'mcu';
      core: string;
      clockHz: number;
      pinMap: Record<string, string>;
      onBoard?: { elements: ModelElement[] };
    }
  | { kind: 'breadboard' }
  | {
      kind: 'instrument';
      /** Which instrument it is; the app shows the panel that goes with the name. */
      instrument: string;
      elements?: ModelElement[];
      /** What it measures, by name: expressions reported with every frame (since 1.2). */
      readouts?: Record<string, string>;
      /** What it records against time, by name: expressions sampled at every step (since 1.2). */
      traces?: Record<string, string>;
      language?: 'js';
      source?: string;
    };

export interface RuleMeasure {
  expr: string;
  /** A number, or an expression such as "prop.powerRating". */
  limit: number | string;
  unit: string;
}

export interface RuleEffect {
  /** Key into the part's `damage` block. */
  damage: string;
  /** How long the condition must hold before the damage happens. Default 0. */
  afterSeconds?: number;
}

/** A part-specific check (10.3). */
export interface PartRule {
  id: string;
  severity: IssueSeverity;
  phase: IssuePhase;
  when: string;
  title: string;
  /** May contain the placeholders {value} and {limit}. */
  explanation: string;
  suggestion: string;
  measure?: RuleMeasure;
  effect?: RuleEffect;
}

/** A failure mode and its electrical result (section 11). */
export interface DamageMode {
  becomes: 'open' | 'short' | { elements: ModelElement[] };
  visual?: { selector: string; class: string };
}

export type SelfTestPart =
  | { ref: string; primitive: string; params?: Record<string, ParamValue> }
  | { ref: string; self: true; props?: Record<string, Scalar> }
  | { ref: string; master: SelfTestMaster };

/**
 * A scripted test master (since 1.3): drives and reads the part under test through its
 * pins, as a microcontroller would. Its pins are logic pins on a supply of `volts`
 * (default 5 V), thresholds 0.3 and 0.7 of it, 25 Ω output resistance. Its `ctx.state`
 * is read in expectations as `master.*`.
 */
export interface SelfTestMaster {
  pins: string[];
  volts?: number;
  source: string;
}

export type SelfTestExpectation =
  { expr: string; min?: number; max?: number } | { issue: string; present: boolean };

/** A small circuit shipped inside the part, proving it works (8.8). */
export interface SelfTest {
  name: string;
  circuit: {
    parts: SelfTestPart[];
    /** Each net is a list of `ref.pin` names that are wired together. */
    nets: string[][];
  };
  /** Control values of the part under test. */
  controls?: Record<string, Scalar>;
  /** Seconds to simulate. 0 solves the DC operating point instead. */
  runFor: number;
  expect: SelfTestExpectation[];
}

export interface PartDefinition {
  schemaVersion: string;
  id: string;
  version: string;
  meta: PartMeta;
  properties?: PartProperty[];
  controls?: PartControl[];
  pins: PartPin[];
  /** Groups of pin ids that are the same node inside the part. */
  internalConnections?: string[][];
  visual: PartVisual;
  model: PartModel;
  rules?: PartRule[];
  damage?: Record<string, DamageMode>;
  selfTests?: SelfTest[];
}

/** Re-exported so users of the part types need not import the contract module as well. */
export type { ControlType, ModelKind, PartCategory, PinType, PropertyType };
