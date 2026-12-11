import type { PinRef } from '@circuit-sim/core';
import type { Point } from '@circuit-sim/sim';
import { useEffect, useRef, useState } from 'react';
import { exposeDebugApi } from '../debug.ts';
import { sceneOf } from '../editor/scene.ts';
import { lookupPart } from '../library/catalog.ts';
import { useEditorStore } from '../state/editor-store.ts';
import { useUiStore } from '../state/ui-store.ts';
import { BenchRenderer } from '../three/bench-renderer.ts';
import { PinTooltip } from './PinTooltip.tsx';

interface Tooltip {
  readonly ref: PinRef;
  readonly left: number;
  readonly top: number;
}

/** A press of the main button that the editor has taken: a click on, or a drag of, something. */
interface Grab {
  readonly pointerId: number;
  /** The level the press landed on; the drag stays on it. */
  readonly height: number;
  last: Point;
}

/**
 * A press that may still become either of two things: held and moved, it turns the
 * camera; let go where it went down, it is a click for the editor.
 */
interface OpenPress {
  readonly clientX: number;
  readonly clientY: number;
  readonly point: Point;
  readonly shift: boolean;
  readonly over: string | null | undefined;
}

const CLICK_SLOP_PX = 4;
const NO_WEBGL =
  'The 3D view needs WebGL 2, which this browser or device does not provide. Everything can be done in the 2D view.';

/** Whether the browser can give out a WebGL 2 context at all. */
function hasWebGl(): boolean {
  try {
    const context = document.createElement('canvas').getContext('webgl2');
    context?.getExtension('WEBGL_lose_context')?.loseContext();
    return context !== null;
  } catch {
    return false;
  }
}

/**
 * The 3D view of the bench (decision D31). It shows the same project as the 2D view and
 * edits it through the same editor: the pointer is turned into a bench position, and
 * from there on nothing knows which view it came from.
 */
export default function Bench3D() {
  const hostRef = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState<string | null>(() => (hasWebGl() ? null : NO_WEBGL));
  const [tooltip, setTooltip] = useState<Tooltip | null>(null);
  const empty = useEditorStore(
    (state) => state.project.parts.length === 0 && state.mode.kind === 'idle',
  );
  const project = useEditorStore((state) => state.project);

  useEffect(() => {
    const host = hostRef.current;
    if (host === null || problem !== null) return;

    let bench: BenchRenderer;
    try {
      bench = new BenchRenderer(host, lookupPart, () => {
        useEditorStore.getState().setPixelSize(bench.pixelSize());
        placeTooltip();
      });
    } catch (error) {
      // The probe said yes but the renderer could not start: say why, once this effect is over.
      const reason = error instanceof Error ? error.message : String(error);
      const report = window.setTimeout(() => {
        setProblem(
          `The 3D view could not start (${reason}). Everything can be done in the 2D view.`,
        );
      });
      return () => {
        window.clearTimeout(report);
      };
    }

    function placeTooltip(): void {
      const { hover } = useEditorStore.getState();
      if (hover.kind !== 'pin') {
        setTooltip(null);
        return;
      }
      const rect = host?.getBoundingClientRect();
      const at = bench.toClient(hover.position, bench.heightAt(hover.position));
      setTooltip({ ref: hover.ref, left: at.x - (rect?.left ?? 0), top: at.y - (rect?.top ?? 0) });
    }

    let projectId: string | undefined;
    const sync = (): void => {
      const state = useEditorStore.getState();
      bench.sync({
        scene: sceneOf(state.project, lookupPart),
        mode: state.mode,
        hover: state.hover,
        selectedParts: state.selectedParts,
        selectedWires: state.selectedWires,
      });
      // A different project (opened, restored, new) is brought into view once.
      if (state.project.id !== projectId) {
        projectId = state.project.id;
        bench.frame();
      }
      placeTooltip();
    };
    sync();
    const stopEditor = useEditorStore.subscribe(sync);
    const stopTheme = useUiStore.subscribe((state, previous) => {
      if (state.theme !== previous.theme) bench.applyTheme();
    });
    const withdrawDebug = exposeDebugApi({
      benchToClient: (point) => bench.toClient(point, bench.heightAt(point)),
      fitView: () => {
        bench.frame();
      },
    });

    // ----- pointer -----
    let grab: Grab | null = null;
    let openPress: OpenPress | null = null;

    const onPointerDown = (event: PointerEvent): void => {
      // Alt keeps the pointer for the camera, even over a part.
      if (event.button !== 0 || event.altKey) return;
      const editor = useEditorStore.getState();
      const hit = bench.pick(event.clientX, event.clientY);
      if (hit === null) return;
      // Only something the editor would drag takes the press at once: a part, a bend, a
      // hole to pull a wire from, while nothing else is going on. Everywhere else (the
      // empty bench, a breadboard that is not selected, and any press while a part is in
      // hand or a wire is being drawn) the camera may turn; there is no selection box in 3D.
      const action = editor.pressActionAt(hit.point, hit.over);
      if (editor.mode.kind !== 'idle' || action === 'marquee' || action === 'none') {
        openPress = {
          clientX: event.clientX,
          clientY: event.clientY,
          point: hit.point,
          shift: event.shiftKey,
          over: hit.over,
        };
        return;
      }
      // The editor takes this press; the camera must not turn with it.
      bench.controls.enabled = false;
      grab = { pointerId: event.pointerId, height: hit.height, last: hit.point };
      host.setPointerCapture(event.pointerId);
      editor.pointerDown(hit.point, { shift: event.shiftKey, over: hit.over });
    };

    const onPointerMove = (event: PointerEvent): void => {
      const editor = useEditorStore.getState();
      if (grab !== null) {
        if (event.pointerId !== grab.pointerId) return;
        const hit = bench.pick(event.clientX, event.clientY, grab.height);
        if (hit === null) return;
        grab.last = hit.point;
        editor.pointerMove(hit.point);
        return;
      }
      // A button is down without a grab: the camera is being moved.
      if (event.buttons !== 0) return;
      const hit = bench.pick(event.clientX, event.clientY);
      if (hit === null) {
        editor.pointerLeave();
      } else {
        editor.pointerMove(hit.point, hit.over);
      }
    };

    const release = (): void => {
      if (grab !== null && host.hasPointerCapture(grab.pointerId)) {
        host.releasePointerCapture(grab.pointerId);
      }
      grab = null;
      bench.controls.enabled = true;
    };

    const onPointerUp = (event: PointerEvent): void => {
      const editor = useEditorStore.getState();
      if (grab !== null) {
        if (event.pointerId !== grab.pointerId) return;
        const hit = bench.pick(event.clientX, event.clientY, grab.height);
        editor.pointerUp(hit?.point ?? grab.last);
        release();
        return;
      }
      if (openPress !== null && event.button === 0) {
        const moved = Math.hypot(
          event.clientX - openPress.clientX,
          event.clientY - openPress.clientY,
        );
        if (moved < CLICK_SLOP_PX) {
          // It was a click after all: the same as in the 2D view.
          editor.pointerDown(openPress.point, { shift: openPress.shift, over: openPress.over });
          editor.pointerUp(openPress.point);
        }
        openPress = null;
      }
    };

    const onPointerCancel = (): void => {
      if (grab !== null) useEditorStore.getState().cancel();
      openPress = null;
      release();
    };

    const onPointerLeave = (): void => {
      if (grab === null) useEditorStore.getState().pointerLeave();
    };

    const onContextMenu = (event: MouseEvent): void => {
      event.preventDefault();
    };

    // Capturing listeners on the host run before the camera controls on the canvas inside it.
    host.addEventListener('pointerdown', onPointerDown, { capture: true });
    host.addEventListener('pointermove', onPointerMove);
    host.addEventListener('pointerup', onPointerUp);
    host.addEventListener('pointercancel', onPointerCancel);
    host.addEventListener('pointerleave', onPointerLeave);
    host.addEventListener('contextmenu', onContextMenu);

    return () => {
      host.removeEventListener('pointerdown', onPointerDown, { capture: true });
      host.removeEventListener('pointermove', onPointerMove);
      host.removeEventListener('pointerup', onPointerUp);
      host.removeEventListener('pointercancel', onPointerCancel);
      host.removeEventListener('pointerleave', onPointerLeave);
      host.removeEventListener('contextmenu', onContextMenu);
      stopEditor();
      stopTheme();
      withdrawDebug();
      bench.dispose();
    };
  }, [problem]);

  return (
    <main className="canvas canvas--3d" aria-label="Canvas">
      <div ref={hostRef} className="canvas__surface" data-view="3d" />

      {problem !== null && (
        <div className="canvas__empty" role="alert">
          <p className="canvas__empty-title">The 3D view is not available</p>
          <p className="canvas__empty-text">{problem}</p>
        </div>
      )}

      {problem === null && empty && (
        <div className="canvas__empty">
          <p className="canvas__empty-title">The bench is empty</p>
          <p className="canvas__empty-text">
            Pick a part from the library on the left, then click here to put it down.
          </p>
        </div>
      )}

      {tooltip !== null && (
        <PinTooltip
          target={tooltip.ref}
          scene={sceneOf(project, lookupPart)}
          left={tooltip.left}
          top={tooltip.top}
        />
      )}

      {problem === null && (
        <p className="canvas__help">
          Drag the bench to turn the view, right-drag to slide it, scroll to zoom. Alt+drag turns it
          from anywhere.
        </p>
      )}
    </main>
  );
}
