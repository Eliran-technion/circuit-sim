import { parsePinKey } from '@circuit-sim/core';
import { PIN_GRID_PITCH_MM } from '@circuit-sim/parts';
import { isBreadboard, partBounds, type Point } from '@circuit-sim/sim';
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { exposeDebugApi } from '../debug.ts';
import { sceneOf } from '../editor/scene.ts';
import { lookupPart } from '../library/catalog.ts';
import { useEditorStore } from '../state/editor-store.ts';
import { PartGraphic } from './PartGraphic.tsx';
import { PinTooltip } from './PinTooltip.tsx';

/** How the bench maps to the screen: screen = bench * scale + offset. */
interface View {
  /** Pixels per millimetre. */
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

const MIN_SCALE = 1.2;
const MAX_SCALE = 80;
const DEFAULT_VIEW: View = { scale: 5, x: 80, y: 80 };

/** The part whose drawing the pointer is on, or null when it is on none. */
function partUnder(target: EventTarget | null): string | null {
  return target instanceof Element
    ? (target.closest('[data-part]')?.getAttribute('data-part') ?? null)
    : null;
}

/** How near the pointer must be to a hole for the hole to be meant, mm. */
const HOLE_REACH_MM = 0.8;
/** Half the side of a hole as breadboards draw it, less a hair, mm. */
const HOLE_CORNER_MM = 0.45;

interface Pan {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly view: View;
}

/** The 2D view of the bench: every part seen from above (decision D31). */
export function Canvas() {
  const project = useEditorStore((state) => state.project);
  const mode = useEditorStore((state) => state.mode);
  const hover = useEditorStore((state) => state.hover);
  const selectedParts = useEditorStore((state) => state.selectedParts);
  const selectedWires = useEditorStore((state) => state.selectedWires);

  const svgRef = useRef<SVGSVGElement>(null);
  const [view, setView] = useState<View>(DEFAULT_VIEW);
  const viewRef = useRef(view);
  const panRef = useRef<Pan | null>(null);
  const spaceRef = useRef(false);
  const [size, setSize] = useState({ width: 800, height: 600 });

  const scene = useMemo(() => sceneOf(project, lookupPart), [project]);

  useEffect(() => {
    viewRef.current = view;
    useEditorStore.getState().setPixelSize(1 / view.scale);
  }, [view]);

  const toBench = useCallback((clientX: number, clientY: number): Point => {
    const rect = svgRef.current?.getBoundingClientRect();
    const current = viewRef.current;
    return {
      x: (clientX - (rect?.left ?? 0) - current.x) / current.scale,
      y: (clientY - (rect?.top ?? 0) - current.y) / current.scale,
    };
  }, []);

  const toClient = useCallback((point: Point): Point => {
    const rect = svgRef.current?.getBoundingClientRect();
    const current = viewRef.current;
    return {
      x: (rect?.left ?? 0) + point.x * current.scale + current.x,
      y: (rect?.top ?? 0) + point.y * current.scale + current.y,
    };
  }, []);

  /**
   * The part whose drawing the pointer is on. Seen from above, a part often overlaps the
   * holes next to it: the rim of an LED reaches over its neighbours. A hole that still
   * peeks out from under the part is what the user is aiming at, so there the answer is
   * "no part". A hole wholly hidden under a part's body stays hidden.
   */
  const bodyUnder = useCallback(
    (target: EventTarget | null, bench: Point): string | null => {
      const part = partUnder(target);
      if (part === null) return null;
      const scene = sceneOf(useEditorStore.getState().project, lookupPart);
      const hole = scene.holes.nearest(bench, HOLE_REACH_MM);
      if (hole === undefined) return part;
      for (const [dx, dy] of [
        [-1, -1],
        [1, -1],
        [-1, 1],
        [1, 1],
      ] as const) {
        const corner = toClient({
          x: hole.position.x + dx * HOLE_CORNER_MM,
          y: hole.position.y + dy * HOLE_CORNER_MM,
        });
        if (partUnder(document.elementFromPoint(corner.x, corner.y)) !== part) return null;
      }
      return part;
    },
    [toClient],
  );

  /** Centres the project in the view at a comfortable zoom. */
  const fitView = useCallback(() => {
    const svg = svgRef.current;
    const { parts } = useEditorStore.getState().project;
    if (svg === null) return;
    const { width, height } = svg.getBoundingClientRect();
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const part of parts) {
      const definition = lookupPart(part.partId)?.definition;
      if (definition === undefined) continue;
      const bounds = partBounds(definition, part);
      minX = Math.min(minX, bounds.minX);
      minY = Math.min(minY, bounds.minY);
      maxX = Math.max(maxX, bounds.maxX);
      maxY = Math.max(maxY, bounds.maxY);
    }
    if (!Number.isFinite(minX) || width === 0 || height === 0) {
      setView(DEFAULT_VIEW);
      return;
    }
    const margin = 60;
    const scale = Math.min(
      12,
      Math.max(
        MIN_SCALE,
        Math.min((width - 2 * margin) / (maxX - minX), (height - 2 * margin) / (maxY - minY)),
      ),
    );
    setView({
      scale,
      x: width / 2 - ((minX + maxX) / 2) * scale,
      y: height / 2 - ((minY + maxY) / 2) * scale,
    });
  }, []);

  // A different project (opened, restored, new) is brought into view once.
  const projectId = project.id;
  useEffect(() => {
    fitView();
  }, [projectId, fitView]);

  useEffect(() => {
    const svg = svgRef.current;
    if (svg === null) return;
    const measure = (): void => {
      const rect = svg.getBoundingClientRect();
      setSize({ width: rect.width, height: rect.height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(svg);

    // React registers wheel listeners as passive; zooming has to prevent the page scroll.
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const rect = svg.getBoundingClientRect();
      const current = viewRef.current;
      const scale = Math.min(
        MAX_SCALE,
        Math.max(MIN_SCALE, current.scale * Math.exp(-event.deltaY * 0.0015)),
      );
      const pointerX = event.clientX - rect.left;
      const pointerY = event.clientY - rect.top;
      // Keep the bench point under the pointer where it is.
      setView({
        scale,
        x: pointerX - ((pointerX - current.x) / current.scale) * scale,
        y: pointerY - ((pointerY - current.y) / current.scale) * scale,
      });
    };
    svg.addEventListener('wheel', onWheel, { passive: false });

    const onKey = (event: KeyboardEvent): void => {
      if (event.code === 'Space') spaceRef.current = event.type === 'keydown';
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    return () => {
      observer.disconnect();
      svg.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
    };
  }, []);

  useEffect(
    () =>
      exposeDebugApi({
        benchToClient: toClient,
        fitView,
      }),
    [fitView, toClient],
  );

  const onPointerDown = (event: PointerEvent<SVGSVGElement>): void => {
    event.currentTarget.setPointerCapture(event.pointerId);
    if (event.button !== 0 || spaceRef.current) {
      panRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        view: viewRef.current,
      };
      return;
    }
    const bench = toBench(event.clientX, event.clientY);
    useEditorStore.getState().pointerDown(bench, {
      shift: event.shiftKey,
      over: bodyUnder(event.target, bench),
    });
  };

  const onPointerMove = (event: PointerEvent<SVGSVGElement>): void => {
    const pan = panRef.current;
    if (pan !== null) {
      setView({
        scale: pan.view.scale,
        x: pan.view.x + event.clientX - pan.startX,
        y: pan.view.y + event.clientY - pan.startY,
      });
      return;
    }
    const bench = toBench(event.clientX, event.clientY);
    // While a button is down the pointer is captured, and the target says nothing.
    useEditorStore
      .getState()
      .pointerMove(bench, event.buttons === 0 ? bodyUnder(event.target, bench) : undefined);
  };

  const onPointerUp = (event: PointerEvent<SVGSVGElement>): void => {
    if (panRef.current !== null) {
      panRef.current = null;
      return;
    }
    if (event.button === 0)
      useEditorStore.getState().pointerUp(toBench(event.clientX, event.clientY));
  };

  // ----- what to draw -----
  const pitch = PIN_GRID_PITCH_MM;
  const visible = {
    x: -view.x / view.scale,
    y: -view.y / view.scale,
    width: size.width / view.scale,
    height: size.height / view.scale,
  };
  const hairline = 1 / view.scale;

  const netPins = useMemo(() => {
    const ref = hover.kind === 'pin' ? hover.ref : mode.kind === 'wiring' ? mode.from : undefined;
    if (ref === undefined) return [];
    const positions: Point[] = [];
    for (const key of scene.nets.pinsOnNetOf(ref).slice(0, 400)) {
      const position = scene.pinPosition(parsePinKey(key));
      if (position !== undefined) positions.push(position);
    }
    return positions;
  }, [hover, mode, scene]);

  const ghost =
    mode.kind === 'placing' && mode.position !== null ? lookupPart(mode.partId) : undefined;
  const rubberBand =
    mode.kind === 'wiring'
      ? [scene.pinPosition(mode.from), ...mode.bends, mode.pointer].filter(
          (point) => point !== undefined,
        )
      : [];
  // A breadboard that is not selected does not move when dragged; anything else does.
  const hoveredPart =
    hover.kind === 'part'
      ? project.parts.find((candidate) => candidate.instanceId === hover.instanceId)
      : undefined;
  const hoveredDefinition = hoveredPart === undefined ? undefined : scene.definitionOf(hoveredPart);
  const hoverIsLoose = hoveredDefinition === undefined || !isBreadboard(hoveredDefinition);
  const cursor =
    mode.kind === 'placing' || mode.kind === 'wiring'
      ? 'crosshair'
      : mode.kind === 'dragging'
        ? 'grabbing'
        : hover.kind === 'pin'
          ? 'crosshair'
          : hover.kind === 'part' && (hoverIsLoose || selectedParts.has(hover.instanceId))
            ? 'grab'
            : hover.kind === 'wire' || hover.kind === 'bend'
              ? 'pointer'
              : 'default';

  return (
    <main className="canvas" aria-label="Canvas">
      <svg
        ref={svgRef}
        className="canvas__surface"
        style={{ cursor }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => {
          useEditorStore.getState().pointerLeave();
        }}
        onContextMenu={(event) => {
          event.preventDefault();
        }}
      >
        <defs>
          <pattern
            id="canvas-grid"
            width={pitch}
            height={pitch}
            patternUnits="userSpaceOnUse"
            patternTransform={`translate(${-pitch / 2} ${-pitch / 2})`}
          >
            <circle
              cx={pitch / 2}
              cy={pitch / 2}
              r={Math.max(0.1, 0.9 * hairline)}
              className="canvas__grid-dot"
            />
          </pattern>
        </defs>
        <g transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
          {view.scale >= 2.5 && (
            <rect
              x={visible.x}
              y={visible.y}
              width={visible.width}
              height={visible.height}
              fill="url(#canvas-grid)"
            />
          )}

          {scene.drawOrder.map((instance) => {
            const part = lookupPart(instance.partId);
            return part === undefined ? (
              <g
                key={instance.instanceId}
                data-part={instance.instanceId}
                transform={`translate(${instance.position.x} ${instance.position.y})`}
              >
                <rect
                  x={-2.5}
                  y={-2.5}
                  width={5}
                  height={5}
                  className="canvas__missing"
                  strokeWidth={hairline}
                />
                <text className="canvas__missing-label" fontSize={2.5} textAnchor="middle" y={0.9}>
                  ?
                </text>
              </g>
            ) : (
              <PartGraphic
                key={instance.instanceId}
                part={part}
                scope={instance.instanceId}
                position={instance.position}
                rotation={instance.rotation}
              />
            );
          })}

          {project.wires.map((wire) => {
            const points = scene.wirePoints.get(wire.id);
            if (points === undefined) return null;
            const path = points.map((point) => `${point.x},${point.y}`).join(' ');
            const selected = selectedWires.has(wire.id);
            const first = points[0];
            const last = points[points.length - 1];
            return (
              <g key={wire.id} data-wire={wire.id}>
                {selected && (
                  <polyline points={path} className="wire__halo" strokeWidth={1.1 + 5 * hairline} />
                )}
                <polyline points={path} className="wire" stroke={wire.color} strokeWidth={0.9} />
                {first !== undefined && (
                  <circle cx={first.x} cy={first.y} r={0.6} fill={wire.color} />
                )}
                {last !== undefined && <circle cx={last.x} cy={last.y} r={0.6} fill={wire.color} />}
                {selected &&
                  wire.path.map((bend, index) => (
                    <rect
                      // Bends have no identity of their own: their place in the wire is it.
                      key={index}
                      x={bend.x - 0.7}
                      y={bend.y - 0.7}
                      width={1.4}
                      height={1.4}
                      className="wire__bend"
                      strokeWidth={hairline}
                    />
                  ))}
              </g>
            );
          })}

          {scene.drawOrder.map((instance) => {
            const definition = scene.definitionOf(instance);
            if (!selectedParts.has(instance.instanceId) || definition === undefined) return null;
            const bounds = partBounds(definition, instance);
            const pad = 0.6;
            return (
              <rect
                key={instance.instanceId}
                className="canvas__selection"
                x={bounds.minX - pad}
                y={bounds.minY - pad}
                width={bounds.maxX - bounds.minX + 2 * pad}
                height={bounds.maxY - bounds.minY + 2 * pad}
                rx={0.8}
                strokeWidth={1.5 * hairline}
                strokeDasharray={`${6 * hairline} ${4 * hairline}`}
              />
            );
          })}

          {netPins.map((position, index) => (
            // Positions on a net have no identity beyond their order.
            <circle
              key={index}
              cx={position.x}
              cy={position.y}
              r={0.95}
              className="canvas__net-pin"
              strokeWidth={1.5 * hairline}
            />
          ))}

          {ghost !== undefined && mode.kind === 'placing' && mode.position !== null && (
            <PartGraphic
              part={ghost}
              scope="ghost"
              position={mode.position}
              rotation={mode.rotation}
              opacity={0.6}
            />
          )}

          {rubberBand.length >= 2 && (
            <polyline
              className="wire wire--pending"
              points={rubberBand.map((point) => `${point.x},${point.y}`).join(' ')}
              strokeWidth={0.9}
              strokeDasharray="1.2 0.9"
            />
          )}

          {mode.kind === 'marquee' && (
            <rect
              className="canvas__marquee"
              x={Math.min(mode.start.x, mode.current.x)}
              y={Math.min(mode.start.y, mode.current.y)}
              width={Math.abs(mode.current.x - mode.start.x)}
              height={Math.abs(mode.current.y - mode.start.y)}
              strokeWidth={hairline}
            />
          )}
        </g>
      </svg>

      {project.parts.length === 0 && mode.kind === 'idle' && (
        <div className="canvas__empty">
          <p className="canvas__empty-title">The bench is empty</p>
          <p className="canvas__empty-text">
            Pick a part from the library on the left, then click here to put it down.
          </p>
        </div>
      )}

      {hover.kind === 'pin' && (
        <PinTooltip
          target={hover.ref}
          scene={scene}
          left={hover.position.x * view.scale + view.x}
          top={hover.position.y * view.scale + view.y}
        />
      )}

      <div
        className="scale-bar"
        role="img"
        aria-label={`Scale bar: 10 millimetres. Grid pitch ${pitch} millimetres.`}
        style={{ '--scale-bar-width': `${10 * view.scale}px` } as React.CSSProperties}
      >
        <span className="scale-bar__rule" />
        <span className="scale-bar__label">10 mm</span>
      </div>
    </main>
  );
}
