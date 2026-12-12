import type { PinRef } from '@circuit-sim/core';
import type { Point } from '@circuit-sim/sim';
import { useEffect, useRef, useState } from 'react';
import { exposeDebugApi } from '../debug.ts';
import { ControlGesture, handleIdOf } from '../editor/live.ts';
import { probeAnchor } from '../editor/readings.ts';
import { sceneOf } from '../editor/scene.ts';
import { lookupPart } from '../library/catalog.ts';
import { useEditorStore } from '../state/editor-store.ts';
import { useSimStore } from '../state/sim-store.ts';
import { useUiStore } from '../state/ui-store.ts';
import { BenchRenderer } from '../three/bench-renderer.ts';
import type { RenderQuality } from '../three/part-model.ts';
import { BenchTools } from './BenchTools.tsx';
import { PinTooltip } from './PinTooltip.tsx';
import { InstrumentTags } from './InstrumentTags.tsx';
import { ProblemMarks } from './ProblemMarks.tsx';
import { ProbeLabels, WireTooltip } from './Readings.tsx';
import { EmptyBench } from './EmptyBench.tsx';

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

const QUALITIES: readonly { id: RenderQuality; label: string; title: string }[] = [
  {
    id: 'high',
    label: 'Realistic',
    title:
      'Glossy surfaces, clear LED lenses and fine shadows: for a computer with a graphics card',
  },
  {
    id: 'fast',
    label: 'Fast',
    title: 'Plainer surfaces that draw quicker: for a computer without a graphics card',
  },
];

/** The choice between the realistic and the fast look of the 3D view. */
function QualitySwitch({ quality }: { quality: RenderQuality }) {
  return (
    <div className="segmented bench-quality" role="group" aria-label="3D look">
      {QUALITIES.map(({ id, label, title }) => (
        <button
          key={id}
          type="button"
          className="segmented__option"
          aria-pressed={quality === id}
          title={title}
          onClick={() => {
            useUiStore.getState().setGraphics(id);
          }}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** Readings pinned to the bench, placed where their pin or wire is on screen right now. */
function Overlays({
  stage,
  hoveredWire,
}: {
  stage: { bench: BenchRenderer; left: number; top: number };
  hoveredWire: string | undefined;
}) {
  const { bench } = stage;
  const project = useEditorStore((state) => state.project);
  const scene = sceneOf(project, lookupPart);
  const toView = (anchor: Point, height: number): { left: number; top: number } => {
    const at = bench.toClient(anchor, height);
    return { left: at.x - stage.left, top: at.y - stage.top };
  };
  const wireAnchor =
    hoveredWire === undefined
      ? undefined
      : probeAnchor(scene, { id: '', kind: 'wire', wireId: hoveredWire });
  return (
    <>
      {hoveredWire !== undefined && wireAnchor !== undefined && (
        <WireTooltip
          wireId={hoveredWire}
          scene={scene}
          {...toView(wireAnchor, bench.anchorHeight({ wireId: hoveredWire }))}
        />
      )}
      <ProbeLabels
        scene={scene}
        place={(probe, anchor) =>
          toView(
            anchor,
            bench.anchorHeight(
              probe.kind === 'pin' ? { ref: probe.ref } : { wireId: probe.wireId },
            ),
          )
        }
      />
      <InstrumentTags
        scene={scene}
        place={(instanceId, centre) => toView(centre, bench.partTop(instanceId) + 6)}
      />
      <ProblemMarks
        scene={scene}
        // Seen at an angle, a mark belongs over the middle of the part, at its top.
        placePart={(instanceId, _, centre) => toView(centre, bench.partTop(instanceId))}
        placePin={(ref, position) => toView(position, bench.anchorHeight({ ref }))}
      />
    </>
  );
}

/**
 * The 3D view of the bench (decision D31). It shows the same project as the 2D view and
 * edits it through the same editor: the pointer is turned into a bench position, and
 * from there on nothing knows which view it came from.
 */
export default function Bench3D() {
  const hostRef = useRef<HTMLDivElement>(null);
  // The renderer and where its view is on the page. Replaced whenever the camera or the
  // scene changes, so that what is pinned to the bench is placed again.
  const [stage, setStage] = useState<{ bench: BenchRenderer; left: number; top: number } | null>(
    null,
  );
  const hoveredWire = useEditorStore((state) =>
    state.hover.kind === 'wire' ? state.hover.wireId : undefined,
  );
  const [problem, setProblem] = useState<string | null>(() => (hasWebGl() ? null : NO_WEBGL));
  const [tooltip, setTooltip] = useState<Tooltip | null>(null);
  const empty = useEditorStore(
    (state) => state.project.parts.length === 0 && state.mode.kind === 'idle',
  );
  const project = useEditorStore((state) => state.project);
  // The look the view is drawn with: the user's choice, or what suits the computer.
  const [quality, setQuality] = useState<RenderQuality | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (host === null || problem !== null) return;

    let bench: BenchRenderer;
    try {
      bench = new BenchRenderer(
        host,
        lookupPart,
        () => {
          useEditorStore.getState().setPixelSize(bench.pixelSize());
          placeTooltip();
          publish();
        },
        useUiStore.getState().graphics ?? undefined,
      );
      setQuality(bench.renderQuality);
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

    function publish(): void {
      const rect = host?.getBoundingClientRect();
      setStage({ bench, left: rect?.left ?? 0, top: rect?.top ?? 0 });
    }

    function placeTooltip(): void {
      const { hover } = useEditorStore.getState();
      if (hover.kind !== 'pin') {
        setTooltip(null);
        return;
      }
      const rect = host?.getBoundingClientRect();
      const at = bench.toClient(hover.position, bench.anchorHeight({ ref: hover.ref }));
      setTooltip({ ref: hover.ref, left: at.x - (rect?.left ?? 0), top: at.y - (rect?.top ?? 0) });
    }

    let projectId: string | undefined;
    const sync = (): void => {
      const state = useEditorStore.getState();
      const simulation = useSimStore.getState();
      bench.sync({
        scene: sceneOf(state.project, lookupPart),
        mode: state.mode,
        hover: state.hover,
        selectedParts: state.selectedParts,
        selectedWires: state.selectedWires,
        snapshot: simulation.snapshot,
        overlay: simulation.overlay,
        running: simulation.status === 'running',
      });
      // A different project (opened, restored, new) is brought into view once.
      if (state.project.id !== projectId) {
        projectId = state.project.id;
        bench.frame();
      }
      placeTooltip();
      publish();
    };
    sync();
    const stopEditor = useEditorStore.subscribe(sync);
    const stopSimulation = useSimStore.subscribe(sync);
    const stopTheme = useUiStore.subscribe((state, previous) => {
      if (state.theme !== previous.theme) bench.applyTheme();
      if (state.graphics !== previous.graphics && state.graphics !== null) {
        bench.setQuality(state.graphics);
        setQuality(bench.renderQuality);
      }
      // Asked to show a piece of the bench: a problem was clicked.
      if (state.lookAt !== null && state.lookAt !== previous.lookAt) bench.show(state.lookAt.box);
    });
    const withdrawDebug = exposeDebugApi({
      benchToClient: (point, pin) =>
        bench.toClient(
          point,
          pin === undefined ? bench.heightAt(point) : bench.anchorHeight({ ref: pin }),
        ),
      fitView: () => {
        bench.frame();
      },
      handleToClient: (instanceId, handleId) => bench.solidToClient(instanceId, handleId),
    });

    // ----- pointer -----
    let grab: Grab | null = null;
    let openPress: OpenPress | null = null;
    let operating: { gesture: ControlGesture; pointerId: number; x: number; y: number } | null =
      null;

    /** The control a solid of a part is the handle of: a knob, a button cap. */
    const controlOn = (instanceId: string | null | undefined, solid: string | undefined) => {
      if (instanceId === null || instanceId === undefined || solid === undefined) return null;
      const instance = useEditorStore
        .getState()
        .project.parts.find((candidate) => candidate.instanceId === instanceId);
      const part = instance === undefined ? undefined : lookupPart(instance.partId);
      const control = part?.definition.controls?.find(
        (candidate) => handleIdOf(candidate) === solid,
      );
      return instance === undefined || part === undefined || control === undefined
        ? null
        : new ControlGesture(instance, part, control, { x: 0, y: 0 });
    };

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
      if (useSimStore.getState().probing) {
        // The probe tool: a pin or a wire gets a probe, or loses the one it has.
        const target = editor.targetAt(hit.point, hit.over);
        if (target.kind === 'pin') useSimStore.getState().toggleProbe({ ref: target.ref });
        if (target.kind === 'wire' || target.kind === 'bend') {
          useSimStore.getState().toggleProbe({ wireId: target.wireId });
        }
        bench.controls.enabled = false;
        window.setTimeout(() => {
          bench.controls.enabled = true;
        });
        return;
      }
      if (editor.mode.kind === 'idle') {
        const gesture = controlOn(hit.over, hit.solid);
        if (gesture !== null) {
          // Operating a part is not editing it, and must not turn the camera either.
          bench.controls.enabled = false;
          host.setPointerCapture(event.pointerId);
          operating = { gesture, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
          if (typeof hit.over === 'string') {
            useEditorStore.setState({
              selectedParts: new Set([hit.over]),
              selectedWires: new Set(),
            });
          }
          return;
        }
      }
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
      if (operating !== null) {
        if (event.pointerId === operating.pointerId) {
          operating.gesture.move({
            x: event.clientX - operating.x,
            y: event.clientY - operating.y,
          });
        }
        return;
      }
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
      if (operating !== null) {
        if (event.pointerId !== operating.pointerId) return;
        operating.gesture.end();
        if (host.hasPointerCapture(operating.pointerId)) {
          host.releasePointerCapture(operating.pointerId);
        }
        operating = null;
        bench.controls.enabled = true;
        return;
      }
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
      operating?.gesture.cancel();
      operating = null;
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
      stopSimulation();
      stopTheme();
      setStage(null);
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

      {problem === null && empty && <EmptyBench />}

      {tooltip !== null && (
        <PinTooltip
          target={tooltip.ref}
          scene={sceneOf(project, lookupPart)}
          left={tooltip.left}
          top={tooltip.top}
        />
      )}

      {problem === null && stage !== null && <Overlays stage={stage} hoveredWire={hoveredWire} />}
      {problem === null && <BenchTools />}
      {problem === null && quality !== null && <QualitySwitch quality={quality} />}

      {problem === null && (
        <p className="canvas__help">
          Drag the bench to turn the view, right-drag to slide it, scroll to zoom. Alt+drag turns it
          from anywhere.
        </p>
      )}
    </main>
  );
}
