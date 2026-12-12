import type { Issue, PinRef } from '@circuit-sim/core';
import {
  checkProject,
  type Project,
  type SimulationStatus,
  type Snapshot,
  type UnsupportedPart,
} from '@circuit-sim/sim';
import { create } from 'zustand';
import { lookupPart } from '../library/catalog.ts';
import { SimClient } from '../sim/sim-client.ts';
import { useEditorStore } from './editor-store.ts';
import { clearScopes, feedScopes } from './scope-store.ts';

/** How wires are drawn while the circuit runs (SPEC 12, overlays). */
export type Overlay = 'plain' | 'voltage' | 'current';

/** A reading pinned to the bench (SPEC 13, probes): the voltage of a pin's net, or a wire's current. */
export type Probe =
  | { readonly id: string; readonly kind: 'pin'; readonly ref: PinRef }
  | { readonly id: string; readonly kind: 'wire'; readonly wireId: string };

export interface SimState {
  readonly status: SimulationStatus;
  /** Simulated seconds per second, 0 to 1; meaningful while running. */
  readonly speed: number;
  /** The latest readings; null while stopped. Never computed on this side (SPEC 5). */
  readonly snapshot: Snapshot | null;
  readonly unsupported: readonly UnsupportedPart[];
  /**
   * What the wiring alone gives away (SPEC 10.2), most serious first. Kept up to date
   * with every edit, running or not.
   */
  readonly wiring: readonly Issue[];
  /**
   * What has gone wrong since the circuit was started (SPEC 10.3, 10.4, 11). The same
   * list as the snapshot's, but replaced only when what it says changes, so that what
   * shows it is not redrawn with every frame.
   */
  readonly issues: readonly Issue[];
  /** Ids of those among `issues` whose cause is present right now. */
  readonly active: readonly string[];
  /**
   * The wiring errors Run was pressed in spite of, while the user is being asked what
   * to do about them (SPEC 10.5); null when no question is open.
   */
  readonly gate: readonly Issue[] | null;
  readonly overlay: Overlay;
  /** True while the next click on a pin or a wire places a probe instead of editing. */
  readonly probing: boolean;
  readonly probes: readonly Probe[];
  /** Why the simulation stopped by itself, if it did. */
  readonly crash: string | null;
  /**
   * What each board wrote on its serial port in this run, by part reference (SPEC 7.2,
   * the Serial Monitor). The oldest text goes once there is too much.
   */
  readonly serial: Readonly<Record<string, string>>;

  /**
   * What the Run button does: starts the circuit, unless its wiring has errors; then it
   * asks first (SPEC 10.5).
   */
  requestRun(): void;
  /** The answer to that question: run anyway, or go back and fix the wiring first. */
  answerGate(runAnyway: boolean): void;
  run(): void;
  pause(): void;
  step(): void;
  /** Stops and forgets every reading. */
  reset(): void;
  /** Has the wiring of the project checked now. Edits are checked by themselves. */
  checkNow(): void;
  setOverlay(overlay: Overlay): void;
  setProbing(probing: boolean): void;
  /** Adds a probe, or removes the one that is already there. */
  toggleProbe(target: { ref: PinRef } | { wireId: string }): void;
  removeProbe(id: string): void;
  /** Sends text to a board's serial port, as typed in the Serial Monitor. */
  sendSerial(instanceId: string, text: string): void;
  /** Presses a board's reset button: its program starts again, the circuit runs on. */
  resetBoard(instanceId: string): void;
  clearSerial(instanceId?: string): void;
  /** Stops and starts the circuit again: a new program or sketch then runs from the start. */
  restart(): void;
}

/** Serial Monitor text kept per board, in characters. */
export const SERIAL_KEPT = 200_000;

/** The text of each board with what a frame brought added; the same object when nothing came. */
function appendSerial(
  before: Readonly<Record<string, string>>,
  chunks: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  const entries = Object.entries(chunks);
  if (entries.length === 0) return before;
  const next: Record<string, string> = { ...before };
  for (const [instanceId, text] of entries) {
    const joined = (next[instanceId] ?? '') + text;
    next[instanceId] =
      joined.length > SERIAL_KEPT ? joined.slice(joined.length - SERIAL_KEPT) : joined;
  }
  return next;
}

const NO_ISSUES: readonly Issue[] = [];
const NO_IDS: readonly string[] = [];

/** True when two lists of issues say the same thing. */
function sameIssues(a: readonly Issue[], b: readonly Issue[]): boolean {
  return (
    a.length === b.length &&
    a.every((issue, index) => {
      const other = b[index];
      return (
        other?.id === issue.id &&
        other.severity === issue.severity &&
        other.explanation === issue.explanation
      );
    })
  );
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

let client: SimClient | null = null;
let unsubscribe: (() => void) | null = null;
/** The project the simulation has been sent. */
let sent: Project | null = null;

export const useSimStore = create<SimState>()((set, get) => {
  /** Sends the project if it has changed and is not in the middle of a drag. */
  const sync = (): void => {
    const { project, mode } = useEditorStore.getState();
    if (client === null || project === sent) return;
    // Half-way through a drag the project is not a circuit anyone means.
    if (mode.kind === 'dragging' || mode.kind === 'bending') return;
    sent = project;
    client.sendProject(project);
  };

  const connect = (): SimClient => {
    if (client !== null) return client;
    client = new SimClient(
      (frame) => {
        const before = get();
        // Stopped, nothing is recorded and nothing recorded is kept.
        if (frame.snapshot === null) {
          clearScopes();
        } else {
          feedScopes(frame.traces);
        }
        const issues = frame.snapshot?.issues ?? NO_ISSUES;
        const active = frame.snapshot?.active ?? NO_IDS;
        set({
          status: frame.status,
          speed: frame.speed,
          serial: appendSerial(before.serial, frame.serial),
          snapshot: frame.snapshot,
          unsupported: frame.unsupported,
          wiring: sameIssues(before.wiring, frame.wiring) ? before.wiring : frame.wiring,
          issues: sameIssues(before.issues, issues) ? before.issues : issues,
          active: sameIds(before.active, active) ? before.active : active,
        });
      },
      (reason) => {
        set({
          status: 'stopped',
          snapshot: null,
          issues: NO_ISSUES,
          active: NO_IDS,
          crash: reason,
        });
      },
    );
    sent = null;
    let projectId = useEditorStore.getState().project.id;
    unsubscribe = useEditorStore.subscribe((state) => {
      if (state.project.id !== projectId) {
        // Another project was opened: what was running belongs to the old one.
        projectId = state.project.id;
        if (get().status !== 'stopped') get().reset();
        set({ gate: null });
      }
      // Every edit is sent, running or not: the wiring is checked as it is drawn.
      sync();
    });
    return client;
  };

  return {
    status: 'stopped',
    speed: 0,
    snapshot: null,
    unsupported: [],
    wiring: NO_ISSUES,
    issues: NO_ISSUES,
    active: NO_IDS,
    gate: null,
    overlay: 'plain',
    probing: false,
    probes: [],
    crash: null,
    serial: {},

    requestRun: () => {
      if (get().status === 'stopped') {
        // Checked here and now, so that the answer is about the bench as it stands.
        const errors = checkProject(useEditorStore.getState().project, lookupPart).filter(
          (issue) => issue.severity === 'error',
        );
        if (errors.length > 0) {
          set({ gate: errors });
          return;
        }
      }
      get().run();
    },

    answerGate: (runAnyway) => {
      set({ gate: null });
      if (runAnyway) get().run();
    },

    run: () => {
      const simulation = connect();
      // A run from the start is a new session on the serial port.
      if (get().status === 'stopped') set({ serial: {} });
      set({ crash: null, gate: null });
      sync();
      simulation.command('run');
    },

    pause: () => {
      client?.command('pause');
    },

    step: () => {
      const simulation = connect();
      set({ crash: null });
      sync();
      simulation.command('step');
    },

    reset: () => {
      client?.command('reset');
      // Shown at once; the simulation's own confirmation follows.
      clearScopes();
      set({ status: 'stopped', snapshot: null, speed: 0, issues: NO_ISSUES, active: NO_IDS });
    },

    checkNow: () => {
      connect();
      sync();
    },

    setOverlay: (overlay) => {
      set({ overlay });
    },

    setProbing: (probing) => {
      set({ probing });
    },

    toggleProbe: (target) => {
      const { probes } = get();
      const same = (probe: Probe): boolean =>
        'ref' in target
          ? probe.kind === 'pin' &&
            probe.ref.instanceId === target.ref.instanceId &&
            probe.ref.pinId === target.ref.pinId
          : probe.kind === 'wire' && probe.wireId === target.wireId;
      if (probes.some(same)) {
        set({ probes: probes.filter((probe) => !same(probe)) });
        return;
      }
      const taken = new Set(probes.map((probe) => probe.id));
      let n = 1;
      while (taken.has(`P${n}`)) n++;
      const id = `P${n}`;
      set({
        probes: [
          ...probes,
          'ref' in target
            ? { id, kind: 'pin', ref: target.ref }
            : { id, kind: 'wire', wireId: target.wireId },
        ],
      });
    },

    removeProbe: (id) => {
      set({ probes: get().probes.filter((probe) => probe.id !== id) });
    },

    sendSerial: (instanceId, text) => {
      if (get().status === 'stopped') return;
      sync();
      client?.sendSerial(instanceId, text);
    },

    resetBoard: (instanceId) => {
      if (get().status === 'stopped') return;
      client?.resetBoard(instanceId);
    },

    clearSerial: (instanceId) => {
      if (instanceId === undefined) {
        set({ serial: {} });
        return;
      }
      const { [instanceId]: _cleared, ...rest } = get().serial;
      set({ serial: rest });
    },

    restart: () => {
      get().reset();
      get().run();
    },
  };
});

/**
 * Opens the connection to the simulation and sends it the project, so that the wiring
 * is checked from the first moment and not only once the circuit runs.
 */
export function startSimulation(): void {
  // Running does the connecting; stopped, there is nothing to run, only to check.
  useSimStore.getState().checkNow();
}

/** Ends the connection to the simulation. For tests, and for leaving the page. */
export function disconnectSimulation(): void {
  unsubscribe?.();
  unsubscribe = null;
  client?.close();
  client = null;
  sent = null;
}
