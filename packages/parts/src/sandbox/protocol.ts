/**
 * Messages between the simulation and the sandbox Worker that runs behavior scripts
 * (docs/SPEC.md, section 9). Everything here is plain data that survives a structured
 * clone, so the two sides can live in different threads.
 */
import type { Scalar } from '../types.ts';

/** Names of the callbacks a behavior script may define. */
export const SCRIPT_CALLBACKS = ['init', 'onPinChange', 'onControl', 'tick', 'onReset'] as const;
export type ScriptCallback = (typeof SCRIPT_CALLBACKS)[number];

export type PinMode = 'input' | 'output' | 'open_drain' | 'analog' | 'hi_z';

/** What the script sees of the circuit when a callback runs. */
export interface ScriptSnapshot {
  /** Simulation time, seconds. */
  readonly time: number;
  /** Per pin: its voltage, and its logic level (null when undefined or not a logic pin). */
  readonly pins: Readonly<
    Record<string, { readonly voltage: number; readonly level: boolean | null }>
  >;
  readonly controls: Readonly<Record<string, Scalar>>;
}

/** Something a script asked for during a callback. The simulation applies these in order. */
export type ScriptEffect =
  | { readonly kind: 'pinMode'; readonly pin: string; readonly mode: PinMode }
  | { readonly kind: 'pinWrite'; readonly pin: string; readonly level: boolean }
  | { readonly kind: 'pinAnalog'; readonly pin: string; readonly volts: number }
  | { readonly kind: 'pinPull'; readonly pin: string; readonly pull: 'up' | 'down' | 'none' }
  | {
      readonly kind: 'watch';
      readonly pin: string;
      readonly options: Readonly<Record<string, unknown>>;
    }
  | { readonly kind: 'timer'; readonly timerId: number; readonly at: number }
  | { readonly kind: 'tickPeriod'; readonly seconds: number }
  | { readonly kind: 'log'; readonly text: string }
  | {
      readonly kind: 'issue';
      readonly ruleId: string;
      readonly severity: 'error' | 'warning' | 'info';
      readonly title: string;
      readonly explanation: string;
      readonly suggestion: string;
    };

export type HostToGuest =
  | {
      readonly type: 'load';
      /** Identifies the part instance in later calls. */
      readonly key: string;
      readonly source: string;
      readonly pins: readonly string[];
      readonly props: Readonly<Record<string, Scalar>>;
      /** Seed of the instance's random generator, so runs are repeatable. */
      readonly seed: number;
    }
  | {
      readonly type: 'call';
      readonly id: number;
      readonly key: string;
      /** A script callback, or `timer` to run a function scheduled with ctx.after(). */
      readonly callback: ScriptCallback | 'timer';
      readonly args: readonly unknown[];
      readonly snapshot: ScriptSnapshot;
    }
  | { readonly type: 'unload'; readonly key: string };

export type GuestToHost =
  | { readonly type: 'ready' }
  | { readonly type: 'loaded'; readonly key: string; readonly callbacks: readonly ScriptCallback[] }
  | { readonly type: 'loadFailed'; readonly key: string; readonly message: string }
  | {
      readonly type: 'result';
      readonly id: number;
      readonly effects: readonly ScriptEffect[];
      /** The script's `ctx.state` after the callback. */
      readonly state: Readonly<Record<string, unknown>>;
    }
  | { readonly type: 'failure'; readonly id: number; readonly message: string };
