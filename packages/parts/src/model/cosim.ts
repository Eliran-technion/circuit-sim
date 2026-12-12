import type { CircuitElement, Issue, Solver } from '@circuit-sim/core';
import type { Scalar } from '../types.ts';
import type { I2cTarget, SpiTarget } from './scripted.ts';

/**
 * Something that runs beside the circuit and acts on it through pins (SPEC 6.4): a part's
 * behavior script, or a microcontroller running its program. The simulation steps the
 * circuit to the next moment one of them names, lets each do what is due there, and goes
 * on. Both kinds are driven the same way.
 */
export interface CoSimulation {
  readonly instanceId: string;
  /** The elements that stand for its pins, with the part pin each terminal stands for. */
  readonly pinElements: readonly {
    readonly element: CircuitElement;
    readonly pins: readonly (string | undefined)[];
  }[];
  /** Problems it raised. */
  readonly issues: readonly Issue[];
  /** Values that bindings and rules read as `state.<key>`. */
  state: Record<string, unknown>;
  /** The last picture on its screen, RGBA, for a part with `visual.display`. */
  display: Uint8ClampedArray | null;
  displayRevision: number;
  /** Told of every change of `state`. */
  onState: ((state: Record<string, unknown>) => void) | null;
  /** Starts it, once the circuit has its operating point. False when it cannot run. */
  start(solver: Solver): Promise<boolean>;
  /** Stops it for good; its pins let go. */
  stop(): void;
  /** Back to before `start`, for a run from t = 0. */
  restart(): void;
  /** The user operated a control of the part. */
  setControl(id: string, value: Scalar): void;
  /** The earliest moment the circuit must stop at for it, or Infinity. */
  nextBreakpoint(): number;
  /** True when it must act at `time` before the circuit goes on. */
  hasWork(time: number): boolean;
  /** Acts at the solver's present time. */
  process(solver: Solver): Promise<void>;
}

/**
 * The devices on the circuit's buses that a board's own I2C and SPI peripherals talk to
 * byte by byte (D105): the protocol devices of every scripted part that is running.
 */
export interface BusDirectory {
  i2c(): readonly I2cTarget[];
  spi(): readonly SpiTarget[];
}
