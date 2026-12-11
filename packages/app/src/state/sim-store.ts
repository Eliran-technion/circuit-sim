import type { PinRef } from '@circuit-sim/core';
import type { Project, SimulationStatus, Snapshot, UnsupportedPart } from '@circuit-sim/sim';
import { create } from 'zustand';
import { SimClient } from '../sim/sim-client.ts';
import { useEditorStore } from './editor-store.ts';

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
  readonly overlay: Overlay;
  /** True while the next click on a pin or a wire places a probe instead of editing. */
  readonly probing: boolean;
  readonly probes: readonly Probe[];
  /** Why the simulation stopped by itself, if it did. */
  readonly crash: string | null;

  run(): void;
  pause(): void;
  step(): void;
  /** Stops and forgets every reading. */
  reset(): void;
  setOverlay(overlay: Overlay): void;
  setProbing(probing: boolean): void;
  /** Adds a probe, or removes the one that is already there. */
  toggleProbe(target: { ref: PinRef } | { wireId: string }): void;
  removeProbe(id: string): void;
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
        set({
          status: frame.status,
          speed: frame.speed,
          snapshot: frame.snapshot,
          unsupported: frame.unsupported,
        });
      },
      (reason) => {
        set({ status: 'stopped', snapshot: null, crash: reason });
      },
    );
    sent = null;
    let projectId = useEditorStore.getState().project.id;
    unsubscribe = useEditorStore.subscribe((state) => {
      if (state.project.id !== projectId) {
        // Another project was opened: what was running belongs to the old one.
        projectId = state.project.id;
        if (get().status !== 'stopped') get().reset();
        return;
      }
      if (get().status !== 'stopped') sync();
    });
    return client;
  };

  return {
    status: 'stopped',
    speed: 0,
    snapshot: null,
    unsupported: [],
    overlay: 'plain',
    probing: false,
    probes: [],
    crash: null,

    run: () => {
      const simulation = connect();
      set({ crash: null });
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
      set({ status: 'stopped', snapshot: null, speed: 0 });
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
  };
});

/** Ends the connection to the simulation. For tests, and for leaving the page. */
export function disconnectSimulation(): void {
  unsubscribe?.();
  unsubscribe = null;
  client?.close();
  client = null;
  sent = null;
}
