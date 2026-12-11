import type { PinRef } from '@circuit-sim/core';
import type { Point, Project } from '@circuit-sim/sim';
import { sceneOf, type HitTarget } from './editor/scene.ts';
import { lookupPart } from './library/catalog.ts';
import { useEditorStore, type Mode } from './state/editor-store.ts';
import { useSimStore } from './state/sim-store.ts';

/**
 * A small read-only window into the app for the browser tests and for debugging from
 * the console: where things are on screen, and what the project contains. It changes
 * nothing but the zoom.
 */
export interface ViewApi {
  /**
   * Screen position (client pixels) of a bench position, in the active view. When the
   * position is that of a pin, naming the pin lets the 3D view use the pin's height.
   */
  benchToClient(point: Point, pin?: PinRef): Point;
  /** Brings the whole project into view. */
  fitView(): void;
  /**
   * Screen position of the thing a control is operated through: the element of the 2D
   * drawing, or the 3D solid, with this id. Null when the view shows no such thing.
   */
  handleToClient(instanceId: string, handleId: string): Point | null;
}

export interface DebugApi extends ViewApi {
  project(): Project;
  /** Screen position of a pin, e.g. `pinToClient('R1', '1')`, or null if there is no such pin. */
  pinToClient(instanceId: string, pinId: string): Point | null;
  /** Screen position of the centre of a part, or null if there is no such part. */
  partToClient(instanceId: string): Point | null;
  /** What the simulation last reported: its state, and the readings asked for. */
  simulation(): {
    status: string;
    time: number | null;
    speed: number;
    issues: string[];
    /** Rule ids of what the wiring check has found. */
    wiring: string[];
    probes: number;
  };
  /** How a part is faring in the running circuit: "ok", "stressed" or "destroyed"; null when not running. */
  condition(instanceId: string): string | null;
  /** Voltage of the net a pin is on, or null when there is no reading. */
  voltage(instanceId: string, pinId: string): number | null;
  /** Current flowing into a part at a pin, or null when there is no reading. */
  current(instanceId: string, pinId: string): number | null;
  /** What the editor is in the middle of, what the pointer is over and what is selected. */
  editor(): {
    mode: Mode;
    hover: HitTarget;
    selectedParts: string[];
    selectedWires: string[];
    notice: string | null;
  };
}

declare global {
  interface Window {
    circuitSim?: DebugApi;
  }
}

/** Publishes the active view's functions. Returns a function that withdraws them. */
export function exposeDebugApi(view: ViewApi): () => void {
  const project = (): Project => useEditorStore.getState().project;
  const published: DebugApi = {
    ...view,
    project,
    pinToClient: (instanceId, pinId) => {
      const position = sceneOf(project(), lookupPart).pinPosition({ instanceId, pinId });
      return position === undefined ? null : view.benchToClient(position, { instanceId, pinId });
    },
    simulation: () => {
      const state = useSimStore.getState();
      return {
        status: state.status,
        time: state.snapshot?.time ?? null,
        speed: state.speed,
        issues: state.issues.map((issue) => issue.ruleId),
        wiring: state.wiring.map((issue) => issue.ruleId),
        probes: state.probes.length,
      };
    },
    condition: (instanceId) => {
      const part = useSimStore.getState().snapshot?.parts[instanceId];
      return part === undefined ? null : (part.damage?.state ?? 'ok');
    },
    voltage: (instanceId, pinId) => {
      const net = sceneOf(project(), lookupPart).nets.netOf({ instanceId, pinId });
      return (net === undefined ? undefined : useSimStore.getState().snapshot?.nets[net]) ?? null;
    },
    current: (instanceId, pinId) =>
      useSimStore.getState().snapshot?.parts[instanceId]?.currents[pinId] ?? null,
    editor: () => {
      const state = useEditorStore.getState();
      return {
        mode: state.mode,
        hover: state.hover,
        selectedParts: [...state.selectedParts],
        selectedWires: [...state.selectedWires],
        notice: state.notice,
      };
    },
    partToClient: (instanceId) => {
      const part = project().parts.find((candidate) => candidate.instanceId === instanceId);
      return part === undefined ? null : view.benchToClient(part.position);
    },
  };
  window.circuitSim = published;
  return () => {
    if (window.circuitSim === published) delete window.circuitSim;
  };
}
