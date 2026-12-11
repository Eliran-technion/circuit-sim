import type { PinRef } from '../issues.ts';
import type { PinType } from './pin-types.ts';

/**
 * What the electrical rule check (docs/SPEC.md, section 10) knows about a circuit.
 *
 * The check is generic: it never looks at what kind of part something is, only at the
 * types and ratings of its pins and at the primitive elements its model is made of. A
 * part somebody writes tomorrow is checked like the ones in the library.
 */

/** Absolute maximum ratings of a pin (SPEC 8.4 `limits`). */
export interface ErcPinLimits {
  readonly vMin?: number;
  readonly vMax?: number;
  readonly iMaxSource?: number;
  readonly iMaxSink?: number;
}

/** Logic levels of a pin (SPEC 8.4 `logic`). */
export interface ErcPinLogic {
  readonly vil?: number;
  readonly vih?: number;
  /** Pin id whose voltage `vil` and `vih` are fractions of. Absolute volts when omitted. */
  readonly relativeTo?: string;
  readonly vol?: number;
  readonly voh?: number;
  readonly tolerant5V?: boolean;
}

export interface ErcPin {
  readonly ref: PinRef;
  /** As printed for the user, e.g. "Anode". */
  readonly name: string;
  readonly type: PinType;
  /** Id of the net the pin is on. Pins with the same net are joined. */
  readonly net: string;
  readonly limits?: ErcPinLimits;
  readonly operating?: { readonly vMin?: number; readonly vMax?: number };
  readonly logic?: ErcPinLogic;
  readonly functions?: readonly string[];
  readonly required?: boolean;
  readonly polarity?: 'positive' | 'negative';
}

/** What a primitive element of a part's model is, as far as wiring checks care. */
export type ErcElementRole =
  'resistor' | 'source' | 'diode' | 'inductor' | 'capacitor' | 'switch' | 'transistor' | 'other';

/**
 * One primitive of a part's model. `nodes` are net ids for the part's pins and any
 * other unique string for nodes inside the part.
 */
export interface ErcElement {
  readonly role: ErcElementRole;
  readonly nodes: readonly string[];
  /**
   * Resistance of the direct-current path between nodes 0 and 1, Ω: a resistor's value,
   * a switch's resistance as it now stands, 0 for an inductor. Absent when direct
   * current cannot pass (a capacitor) or the path is not a plain one (a transistor).
   */
  readonly resistance?: number;
  /** For a source of steady voltage: volts of node 0 above node 1. */
  readonly voltage?: number;
  /** For an inductor, H. */
  readonly inductance?: number;
  /** For a source that limits its own current (a bench supply): the most it delivers, A. */
  readonly currentLimit?: number;
}

export interface ErcPart {
  readonly instanceId: string;
  /** As printed for the user, e.g. "LED 5 mm Red". */
  readonly name: string;
  /** The part's `meta.tags`, lower case: "motor", "relay" and the like mark loads. */
  readonly tags: readonly string[];
  readonly pins: readonly ErcPin[];
  readonly elements: readonly ErcElement[];
  /** True when the part joins all its pins inside itself (a jumper): that is its purpose. */
  readonly allPinsJoinedInside?: boolean;
  /** What the part as a whole is rated for, when it says. */
  readonly ratings?: {
    /** Dissipation it survives, W. */
    readonly power?: number;
    /** Voltage across it that it survives, V (a capacitor's rated voltage). */
    readonly voltage?: number;
  };
  /**
   * Ids of the rules the part declares for itself. A generic runtime rule with the same
   * id is left to the part, which knows itself better.
   */
  readonly ownRules?: readonly string[];
}

/** One end of a wire, and how many other things (pins, wire ends) it meets there. */
export interface ErcWireEnd {
  readonly pin: PinRef;
  readonly company: number;
}

export interface ErcWire {
  readonly id: string;
  readonly ends: readonly [ErcWireEnd, ErcWireEnd];
}

export interface ErcCircuit {
  /** Every part that has pins of its own. Breadboards are not parts here: they only join. */
  readonly parts: readonly ErcPart[];
  readonly wires: readonly ErcWire[];
}
