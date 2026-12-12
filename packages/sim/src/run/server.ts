import {
  loadPart,
  type BehaviorSandbox,
  type LoadedPart,
  type PartDefinition,
} from '@circuit-sim/parts';
import type { Issue } from '@circuit-sim/core';
import type { PartLookup, Project } from '../project/types.ts';
import { checkProject } from './erc-input.ts';
import { PANEL_CONTROL } from '../project/types.ts';
import { Simulation, type Snapshot, type TraceChunk, type UnsupportedPart } from './simulation.ts';

/**
 * - `stopped`: nothing is simulated; the bench shows the circuit unpowered.
 * - `running`: simulation time follows the clock on the wall.
 * - `paused`: time stands still; every reading stays on screen.
 * - `failed`: the circuit could not be solved; the snapshot says why.
 */
export type SimulationStatus = 'stopped' | 'running' | 'paused' | 'failed';

/** What the page sends to the simulation (SPEC 5: "it sends commands"). */
export type ClientMessage =
  /** Part definitions the simulation has not seen yet. Sent before a project that uses them. */
  | { readonly type: 'definitions'; readonly definitions: readonly PartDefinition[] }
  /** The project as it is now. Sent whenever it changes. */
  | { readonly type: 'project'; readonly project: Project }
  | { readonly type: 'run' }
  | { readonly type: 'pause' }
  /** Advances a paused or stopped simulation by one step of {@link QUANTUM_S}. */
  | { readonly type: 'step' }
  /** Stops, and forgets everything that happened. */
  | { readonly type: 'reset' }
  /** Text typed in the Serial Monitor, for a board's serial port (SPEC 7.2). */
  | { readonly type: 'serialInput'; readonly instanceId: string; readonly text: string }
  /** The reset button of a board: its program starts again while the circuit runs on. */
  | { readonly type: 'boardReset'; readonly instanceId: string };

/** What the simulation sends back: where it stands, 30 times a second while running. */
export interface Frame {
  readonly type: 'frame';
  readonly status: SimulationStatus;
  /** Simulated seconds per second on the wall, 0 to 1. Meaningful while running. */
  readonly speed: number;
  /** Null while stopped: there is nothing to read. */
  readonly snapshot: Snapshot | null;
  /**
   * What the wiring of the project alone gives away (SPEC 10.2), most serious first.
   * Reported for every project sent, running or not.
   */
  readonly wiring: readonly Issue[];
  /**
   * What the instruments recorded since the last frame, by part reference (SPEC 13):
   * every step of the simulation, not only the moments frames are made at.
   */
  readonly traces: Readonly<Record<string, TraceChunk>>;
  /** What the boards wrote on their serial port since the last frame, by part reference. */
  readonly serial: Readonly<Record<string, string>>;
  readonly unsupported: readonly UnsupportedPart[];
}

export type ServerMessage = Frame;

/** What the simulation needs from wherever it runs: a Worker, or a test. */
export interface SimulationHost {
  /** Milliseconds on a clock that only goes forward. */
  now(): number;
  post(message: ServerMessage): void;
  /** Runs `callback` soon, after any message that is already waiting has been handled. */
  defer(callback: () => void): void;
  /** Told of an error the simulation did not expect, for the developer's console. */
  fail?(error: unknown): void;
}

/**
 * Simulation time advances in steps of this size, and commands take effect between
 * them. Results therefore depend only on how many steps were taken, never on how the
 * wall clock happened to cut them up: the same project and the same inputs give the same
 * numbers (SPEC 6.4). One millisecond is the solver's largest time step. A board's
 * processor meets the circuit at least every 100 µs within it (the specification's
 * quantum, `QUANTUM` of the mcu package), and at every change of its pins.
 */
export const QUANTUM_S = 1e-3;
/** A frame is posted at most this often, ms (SPEC 6.5: 30 to 60 Hz). */
export const FRAME_INTERVAL_MS = 33;
/** Longest stretch of computing before the simulation looks at its messages again, ms. */
const SLICE_MS = 12;
/**
 * When the machine cannot keep up, simulation time it owes beyond this much is written
 * off, s: the simulation then runs slower than real time rather than ever further behind.
 */
const MAX_DEBT_S = 0.05;
/** The speed shown is simulated time over wall time across about this much wall time, ms. */
const SPEED_WINDOW_MS = 1000;

/**
 * The run loop (SPEC 6.4), independent of where it runs. It keeps simulation time in
 * step with the wall clock, applies the commands it is sent, and reports frames.
 */
export class SimulationServer {
  private readonly host: SimulationHost;
  private readonly parts = new Map<string, LoadedPart>();
  private readonly lookup: PartLookup = (partId) => this.parts.get(partId);

  private project: Project | null = null;
  private wiring: readonly Issue[] = [];
  private simulation: Simulation | null = null;
  /** The project whose values the running circuit has. */
  private applied: Project | null = null;
  private structure = '';
  private status: SimulationStatus = 'stopped';

  private looping = false;
  private lastTick = 0;
  /** Simulation time not yet computed, s. */
  private debt = 0;
  private lastFrame = 0;
  /**
   * Wall and simulation time at recent frames, the first at or just before the start of
   * the speed window. Time is computed in whole quanta and in slices, so one frame may be
   * a little behind and the next catch up: only a span of many frames says how fast the
   * circuit really runs.
   */
  private readings: { readonly wall: number; readonly time: number }[] = [];
  private speed = 1;
  /** Where behavior scripts run (SPEC 9); without one, parts with scripts are left out. */
  private readonly sandbox: BehaviorSandbox | undefined;
  /**
   * True while a circuit with scripts is computing: it waits for the scripts' answers, and
   * messages that arrive meanwhile are applied when it is done, in the order they came.
   */
  private busy = false;
  private readonly waiting: ClientMessage[] = [];

  constructor(host: SimulationHost, options: { readonly sandbox?: BehaviorSandbox } = {}) {
    this.host = host;
    this.sandbox = options.sandbox;
  }

  receive(message: ClientMessage): void {
    if (this.busy) {
      this.waiting.push(message);
      return;
    }
    this.apply(message);
  }

  /** Applies the messages that came while the circuit was computing. */
  private drain(): void {
    while (!this.busy) {
      const message = this.waiting.shift();
      if (message === undefined) return;
      this.apply(message);
    }
  }

  /** Runs work that waits for scripts; other messages wait until it is over. */
  private exclusive(work: () => Promise<void>): void {
    this.busy = true;
    void work()
      .catch((error: unknown) => {
        // Not expected: the scripts' own failures are issues of their parts. Stop rather
        // than leave the loop running on a circuit in an unknown state.
        this.host.fail?.(error);
        this.status = 'failed';
        this.postFrame();
      })
      .finally(() => {
        this.busy = false;
        this.drain();
      });
  }

  private apply(message: ClientMessage): void {
    switch (message.type) {
      case 'definitions':
        for (const definition of message.definitions) {
          const result = loadPart(definition);
          if (result.ok) this.parts.set(result.part.definition.id, result.part);
        }
        return;
      case 'project':
        this.project = message.project;
        this.wiring = checkProject(message.project, this.lookup);
        if (this.status !== 'stopped') this.follow(message.project);
        // While time stands still nothing else would show the change.
        if (this.status !== 'running') this.postFrame();
        return;
      case 'run':
        if (this.status === 'running') return;
        if (!this.ensureSimulation()) return;
        this.status = 'running';
        this.lastTick = this.host.now();
        this.lastFrame = this.lastTick;
        this.readings = [{ wall: this.lastTick, time: this.simulation?.time ?? 0 }];
        this.debt = 0;
        this.speed = 1;
        this.postFrame();
        this.loop();
        return;
      case 'pause':
        if (this.status !== 'running') return;
        this.status = 'paused';
        this.postFrame();
        return;
      case 'step':
        if (this.status === 'running' || !this.ensureSimulation()) return;
        this.status = 'paused';
        if (this.simulation?.scripted === true) {
          this.exclusive(async () => {
            await this.advanceAsync(1);
            this.postFrame();
          });
          return;
        }
        this.advance(1);
        this.postFrame();
        return;
      case 'serialInput':
        this.simulation?.sendSerial(message.instanceId, message.text);
        return;
      case 'boardReset': {
        const simulation = this.simulation;
        if (simulation === null) return;
        this.exclusive(async () => {
          await simulation.resetBoard(message.instanceId);
          if (this.status !== 'running') this.postFrame();
        });
        return;
      }
      case 'reset':
        this.simulation?.dispose();
        this.simulation = null;
        this.applied = null;
        this.structure = '';
        this.status = 'stopped';
        this.postFrame();
        return;
    }
  }

  /** Builds the circuit from the project if there is none. False when there is no project. */
  private ensureSimulation(): boolean {
    if (this.project === null) return false;
    if (this.simulation === null) this.build(this.project);
    if (this.status === 'failed') this.simulation?.reset();
    return true;
  }

  private build(project: Project): void {
    this.simulation?.dispose();
    this.simulation = new Simulation(project, this.lookup, {}, this.sandbox);
    this.applied = project;
    this.structure = Simulation.structureKey(project, this.lookup);
  }

  /** Brings the running circuit in line with an edited project. */
  private follow(project: Project): void {
    const current = this.simulation;
    const structure = Simulation.structureKey(project, this.lookup);
    if (current === null || structure !== this.structure) {
      // Parts or wiring changed: it is another circuit, powered up afresh.
      this.build(project);
      this.readings = [];
      if (this.status === 'failed') this.status = 'paused';
      return;
    }
    current.realisticDamage = project.settings.realisticDamage;
    // The same circuit: only values can differ, and those are applied as it runs.
    const before = new Map((this.applied ?? project).parts.map((part) => [part.instanceId, part]));
    for (const part of project.parts) {
      const old = before.get(part.instanceId);
      if (
        old === undefined ||
        (old.props === part.props && old.controlValues === part.controlValues)
      ) {
        continue;
      }
      const definition = this.lookup(part.partId)?.definition;
      for (const property of definition?.properties ?? []) {
        const value = part.props[property.id] ?? property.default;
        if (value !== (old.props[property.id] ?? property.default)) {
          this.tolerate(() => {
            current.setProperty(part.instanceId, property.id, value);
          });
        }
      }
      for (const control of definition?.controls ?? []) {
        const value = part.controlValues[control.id] ?? control.default;
        if (value !== (old.controlValues[control.id] ?? control.default)) {
          this.tolerate(() => {
            current.setControl(part.instanceId, control.id, value);
          });
        }
      }
      // A board's pin panel keeps its settings among the control values too.
      for (const [id, value] of Object.entries(part.controlValues)) {
        if (id.startsWith(PANEL_CONTROL) && value !== old.controlValues[id]) {
          current.setControl(part.instanceId, id, value);
        }
      }
    }
    this.applied = project;
  }

  /** A value the part refuses (out of range) is left as it was; the page checks values too. */
  private tolerate(change: () => void): void {
    try {
      change();
    } catch {
      // Deliberately ignored: see above.
    }
  }

  /** Advances by whole quanta. Returns false when the circuit could not be solved. */
  private advance(quanta: number): boolean {
    const simulation = this.simulation;
    if (simulation === null) return false;
    // Counting quanta from zero keeps the times exact: no sum of rounding errors.
    const done = Math.round(simulation.time / QUANTUM_S);
    for (let k = 1; k <= quanta; k++) {
      if (!simulation.advance((done + k) * QUANTUM_S)) {
        this.status = 'failed';
        return false;
      }
    }
    return true;
  }

  /** The same as `advance`, for a circuit with scripts. */
  private async advanceAsync(quanta: number): Promise<boolean> {
    const simulation = this.simulation;
    if (simulation === null) return false;
    const done = Math.round(simulation.time / QUANTUM_S);
    for (let k = 1; k <= quanta; k++) {
      if (!(await simulation.advanceAsync((done + k) * QUANTUM_S))) {
        this.status = 'failed';
        return false;
      }
    }
    return true;
  }

  private loop(): void {
    if (this.looping) return;
    this.looping = true;
    const tick = (): void => {
      if (this.status !== 'running') {
        this.looping = false;
        return;
      }
      const now = this.host.now();
      this.debt = Math.min(MAX_DEBT_S, this.debt + (now - this.lastTick) / 1000);
      this.lastTick = now;

      const slice = now + SLICE_MS;
      if (this.simulation?.scripted === true) {
        this.exclusive(async () => {
          let solved = true;
          while (solved && this.debt >= QUANTUM_S && this.status === 'running') {
            solved = await this.advanceAsync(1);
            this.debt -= QUANTUM_S;
            if (this.host.now() >= slice) break;
          }
          this.afterTick(solved);
          this.host.defer(tick);
        });
        return;
      }
      let solved = true;
      while (solved && this.debt >= QUANTUM_S) {
        solved = this.advance(1);
        this.debt -= QUANTUM_S;
        if (this.host.now() >= slice) break;
      }
      this.afterTick(solved);
      this.host.defer(tick);
    };
    this.host.defer(tick);
  }

  /** After a slice of computing: a frame when one is due, and the measured speed. */
  private afterTick(solved: boolean): void {
    const after = this.host.now();
    if (!solved || after - this.lastFrame >= FRAME_INTERVAL_MS) {
      const time = this.simulation?.time ?? 0;
      const oldest = this.readings[0];
      if (oldest !== undefined && time < oldest.time) {
        // The circuit was built afresh: start measuring again.
        this.readings = [];
      } else if (oldest !== undefined && after > oldest.wall) {
        this.speed = Math.min(1, (time - oldest.time) / ((after - oldest.wall) / 1000));
      }
      this.readings.push({ wall: after, time });
      while ((this.readings[1]?.wall ?? after) <= after - SPEED_WINDOW_MS) this.readings.shift();
      this.lastFrame = after;
      this.postFrame();
    }
  }

  private postFrame(): void {
    this.host.post({
      type: 'frame',
      status: this.status,
      speed: this.status === 'running' ? this.speed : 0,
      snapshot: this.simulation?.snapshot() ?? null,
      wiring: this.wiring,
      traces: this.simulation?.takeTraces() ?? {},
      serial: this.simulation?.takeSerial() ?? {},
      unsupported: this.simulation?.unsupported ?? [],
    });
  }
}
