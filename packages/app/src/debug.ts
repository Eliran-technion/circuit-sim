import type { Point, Project } from '@circuit-sim/sim';
import { sceneOf, type HitTarget } from './editor/scene.ts';
import { lookupPart } from './library/catalog.ts';
import { useEditorStore, type Mode } from './state/editor-store.ts';

/**
 * A small read-only window into the app for the browser tests and for debugging from
 * the console: where things are on screen, and what the project contains. It changes
 * nothing but the zoom.
 */
export interface ViewApi {
  /** Screen position (client pixels) of a bench position, in the active view. */
  benchToClient(point: Point): Point;
  /** Brings the whole project into view. */
  fitView(): void;
}

export interface DebugApi extends ViewApi {
  project(): Project;
  /** Screen position of a pin, e.g. `pinToClient('R1', '1')`, or null if there is no such pin. */
  pinToClient(instanceId: string, pinId: string): Point | null;
  /** Screen position of the centre of a part, or null if there is no such part. */
  partToClient(instanceId: string): Point | null;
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
      return position === undefined ? null : view.benchToClient(position);
    },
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
