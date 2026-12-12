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

/** What a pin shows the script: its voltage, its level, and the PWM measured on it. */
export interface PinView {
  readonly voltage: number;
  /** null when undefined (between the thresholds) or not a logic pin. */
  readonly level: boolean | null;
  /** The last whole period seen on the pin, when it has toggled at least twice. */
  readonly pwm?: { readonly duty: number; readonly frequency: number };
}

/** What the script sees of the circuit when a callback runs. */
export interface ScriptSnapshot {
  /** Simulation time, seconds. */
  readonly time: number;
  readonly pins: Readonly<Record<string, PinView>>;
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
  /** The part is an I²C device at this address, on these pins (`ctx.i2c.device`). */
  | {
      readonly kind: 'i2cDevice';
      readonly helper: number;
      readonly address: number;
      readonly sda: string;
      readonly scl: string;
    }
  /** The part is an SPI device on these pins (`ctx.spi.device`). */
  | {
      readonly kind: 'spiDevice';
      readonly helper: number;
      readonly cs: string;
      readonly sck: string;
      readonly mosi: string | null;
      readonly miso: string | null;
    }
  /** The part has a UART on these pins (`ctx.uart`). */
  | {
      readonly kind: 'uartPort';
      readonly helper: number;
      readonly rx: string | null;
      readonly tx: string | null;
      readonly baud: number;
    }
  | { readonly kind: 'uartWrite'; readonly helper: number; readonly bytes: readonly number[] }
  /**
   * An I²C transfer as the bus master (`ctx.i2c.master`): the host clocks it out and
   * calls the helper with `done` and `{ ack, bytes }` when it is over.
   */
  | {
      readonly kind: 'i2cTransfer';
      readonly helper: number;
      readonly sda: string;
      readonly scl: string;
      readonly frequency: number;
      readonly address: number;
      readonly write: readonly number[];
      readonly read: number;
    }
  /** An SPI transfer as the bus master, mode 0 (`ctx.spi.master`). Answers like i2cTransfer. */
  | {
      readonly kind: 'spiTransfer';
      readonly helper: number;
      readonly cs: string | null;
      readonly sck: string;
      readonly mosi: string | null;
      readonly miso: string | null;
      readonly frequency: number;
      readonly bytes: readonly number[];
    }
  /** A new picture for the part's screen, RGBA, row by row (`ctx.display.flush`). */
  | { readonly kind: 'display'; readonly pixels: Uint8ClampedArray }
  /** A sound: frequency in Hz (0 for silence) and volume 0 to 1 (`ctx.audio.tone`). */
  | { readonly kind: 'tone'; readonly frequency: number; readonly volume: number }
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
      /** Size of the part's screen, when it has one (`visual.display`). */
      readonly display?: { readonly width: number; readonly height: number };
    }
  | {
      readonly type: 'call';
      readonly id: number;
      readonly key: string;
      /**
       * A script callback; `timer` to run a function scheduled with ctx.after(); `helper`
       * to hand a protocol helper what its bus did: args are [helper id, what, data].
       */
      readonly callback: ScriptCallback | 'timer' | 'helper';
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
      /** What a helper's handler returned (the byte an I²C read or SPI transfer gives). */
      readonly value?: unknown;
    }
  | { readonly type: 'failure'; readonly id: number; readonly message: string };
