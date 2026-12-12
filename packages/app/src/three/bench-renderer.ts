import type { PinRef } from '@circuit-sim/core';
import { parsePinKey } from '@circuit-sim/core';
import type { PartDefinition } from '@circuit-sim/parts';
import {
  INSERTION_TOLERANCE_MM,
  containsPoint,
  isBreadboard,
  localToBench,
  partBounds,
  pinPosition,
  type Bounds,
  type PartLookup,
  type Point,
  type Snapshot,
} from '@circuit-sim/sim';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { restingSolids } from '../editor/live.ts';
import { flowSpeed, voltageColor, voltageRange } from '../editor/overlay.ts';
import type { HitTarget, Scene as BenchScene } from '../editor/scene.ts';
import type { Mode } from '../state/editor-store.ts';
import type { Overlay } from '../state/sim-store.ts';
import {
  EFFECTS_LAYER,
  PartFactory,
  applySolidBindings,
  modelBox,
  movableSolids,
  seatHeight,
  showBurnt,
  topHeight,
  type RenderQuality,
} from './part-model.ts';
import { ScreenPlane } from './screen-plane.ts';
import { wirePath, type WirePoint } from './wire-path.ts';

/** Everything the 3D view shows, as the editor knows it. */
export interface BenchState {
  readonly scene: BenchScene;
  readonly mode: Mode;
  readonly hover: HitTarget;
  readonly selectedParts: ReadonlySet<string>;
  readonly selectedWires: ReadonlySet<string>;
  /** The simulation's latest readings; null while it is stopped. */
  readonly snapshot: Snapshot | null;
  readonly overlay: Overlay;
  /** True while simulation time advances: the flow marks move. */
  readonly running: boolean;
}

/** Where the pointer's line of sight meets the bench or something on it. */
export interface Pick {
  /** Bench position, mm. */
  readonly point: Point;
  /** Height above the bench at which it was met, mm. */
  readonly height: number;
  /** Id of the solid that was met, when it has one: a knob, a button cap. */
  readonly solid: string | undefined;
  /** The part whose solids were met, null for none; undefined when nothing was looked for. */
  readonly over: string | null | undefined;
}

const PITCH_MM = 2.54;
/** Side of the bench surface: a whole number of grid pitches, so the dots land on the grid. */
const GROUND_SIZE_MM = PITCH_MM * 1600;
const WIRE_RADIUS_MM = 0.45;
const MAX_NET_MARKERS = 512;

function cssColor(name: string, fallback: string): THREE.Color {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return new THREE.Color(value === '' ? fallback : value);
}

/**
 * Whether WebGL is drawn by the processor rather than a graphics card: SwiftShader,
 * llvmpipe, Microsoft's Basic Render Driver. Such a computer gets the fast look first.
 */
export function isSoftwareRenderer(gl: WebGLRenderingContext | WebGL2RenderingContext): boolean {
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(info === null ? gl.RENDERER : info.UNMASKED_RENDERER_WEBGL));
  return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
}

/** A tile of fine, even grain: the surface of a rubber bench mat, for bump and roughness. */
function grainTexture(): THREE.DataTexture {
  const size = 128;
  // Value noise on two scales, wrapping at the edges so that the tiles join unseen.
  const lattice = (cells: number, seed: number): ((x: number, y: number) => number) => {
    const values: number[] = [];
    let state = seed;
    for (let i = 0; i < cells * cells; i++) {
      state = (state * 1664525 + 1013904223) >>> 0;
      values.push(state / 4294967296);
    }
    const at = (x: number, y: number) =>
      values[((y + cells) % cells) * cells + ((x + cells) % cells)] ?? 0;
    return (x, y) => {
      const fx = (x / size) * cells;
      const fy = (y / size) * cells;
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const tx = fx - x0;
      const ty = fy - y0;
      const sx = tx * tx * (3 - 2 * tx);
      const sy = ty * ty * (3 - 2 * ty);
      const top = at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx;
      const bottom = at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx;
      return top * (1 - sy) + bottom * sy;
    };
  };
  const coarse = lattice(8, 7);
  const fine = lattice(32, 11);
  const finest = lattice(64, 13);
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const value = 0.3 * coarse(x, y) + 0.4 * fine(x, y) + 0.3 * finest(x, y);
      const i = (y * size + x) * 4;
      // As roughness, 0.78 to 1: matt everywhere, a little less so here and there.
      const byte = Math.round(255 * (0.78 + 0.22 * value));
      data[i] = byte;
      data[i + 1] = byte;
      data[i + 2] = byte;
      data[i + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

/** Side of one tile of the mat's grain, mm. */
const GRAIN_TILE_MM = 24;

function toVector(point: WirePoint): THREE.Vector3 {
  return new THREE.Vector3(point.x, point.height, point.y);
}

interface PartEntry {
  readonly object: THREE.Object3D;
  /** Which part it was built from; a different one means rebuild. */
  readonly key: string;
  /** The solids a binding can reach, by id. */
  readonly solids: ReadonlyMap<string, THREE.Object3D>;
  /** True while the part is shown burnt (SPEC 11). */
  charred: boolean;
  /** The picture on the part's screen, for a part with `visual.display`. */
  readonly screen: ScreenPlane | undefined;
}

interface WireEntry {
  readonly object: THREE.Group;
  /** Route and selection: when this changes the wire is built again. */
  readonly signature: string;
  readonly tube: THREE.BufferGeometry | undefined;
  readonly material: THREE.MeshStandardMaterial;
  /** The centre line, and the distance along it at each of its points. */
  readonly path: readonly THREE.Vector3[];
  readonly along: readonly number[];
}

/** How near the pointer must be, in space, to a pin that stands above the bench, mm. */
const RAISED_PIN_REACH_MM = 4;

/** Distance between two flow marks on a wire, mm. */
const FLOW_SPACING_MM = 3.5;
const MAX_FLOW_MARKS = 4000;

/**
 * The 3D bench (decision D31): the same project as the 2D view, drawn with three.js.
 * It only draws and answers "what is under the pointer"; every edit goes through the
 * same editor as the 2D view, in bench coordinates.
 *
 * Scene frame: x to the right, y up, z towards the viewer. A bench position (x, y) at
 * height h is the scene point (x, h, y).
 */
export class BenchRenderer {
  readonly controls: OrbitControls;

  private readonly host: HTMLElement;
  private readonly lookup: PartLookup;
  private readonly onViewChange: () => void;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly world = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(35, 1, 2, 6000);
  private readonly raycaster = new THREE.Raycaster();
  private readonly sun = new THREE.DirectionalLight(0xfffaf2, 2.1);
  private factory: PartFactory;
  private quality: RenderQuality;
  /** True when WebGL is drawn without a graphics card. */
  readonly software: boolean;
  private readonly resizeObserver: ResizeObserver;

  private readonly ground: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  private readonly groundCanvas = document.createElement('canvas');
  private readonly groundTexture: THREE.CanvasTexture;
  private readonly grain: THREE.DataTexture;
  private readonly environment: THREE.Texture;

  private readonly partsGroup = new THREE.Group();
  private readonly wiresGroup = new THREE.Group();
  private readonly overlayGroup = new THREE.Group();
  private readonly parts = new Map<string, PartEntry>();
  private readonly wires = new Map<string, WireEntry>();

  // Shapes and materials shared by many objects.
  private readonly stubGeometry = new THREE.CylinderGeometry(0.3, 0.3, 4, 10);
  private readonly stubMaterial = new THREE.MeshStandardMaterial({
    color: 0xc4c8cc,
    roughness: 0.26,
    metalness: 1,
  });
  private readonly handleGeometry = new THREE.SphereGeometry(0.9, 16, 12);
  private readonly missingGeometry = new THREE.BoxGeometry(5, 2, 5);
  private readonly missingMaterial = new THREE.MeshStandardMaterial({ color: 0x8a9299 });
  private readonly accentMaterial = new THREE.MeshBasicMaterial({ toneMapped: false });
  private readonly pendingMaterial = new THREE.MeshBasicMaterial({
    toneMapped: false,
    transparent: true,
    opacity: 0.75,
  });
  private readonly netMarkers: THREE.InstancedMesh;
  /** The marks of the current overlay: beads that travel along the wires. */
  private readonly flowMarks: THREE.InstancedMesh;
  private readonly flowOffsets = new Map<string, number>();
  private lastFlowTime = 0;
  private readonly selectionColor = new THREE.Color();

  private ghost: { partId: string; object: THREE.Group } | undefined;
  /** Geometry made for the overlays of the last sync, freed at the next one. */
  private overlayGeometry: THREE.BufferGeometry[] = [];
  private state: BenchState | undefined;
  private frameRequest = 0;
  private dirty = true;
  private disposed = false;
  /** False while the constructor runs: nobody holds the object yet, so nobody is told. */
  private ready = false;

  /**
   * Throws when the browser cannot provide WebGL. Without a `quality`, a computer with a
   * graphics card gets the high one and one without gets the fast one.
   */
  constructor(
    host: HTMLElement,
    lookup: PartLookup,
    onViewChange: () => void,
    quality?: RenderQuality,
  ) {
    this.host = host;
    this.lookup = lookup;
    this.onViewChange = onViewChange;

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.software = isSoftwareRenderer(this.renderer.getContext());
    this.quality = quality ?? (this.software ? 'fast' : 'high');
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    const canvas = this.renderer.domElement;
    canvas.className = 'canvas__gl';
    host.append(canvas);
    // Shadows and glows are drawn, but the pointer passes through them.
    this.camera.layers.enable(EFFECTS_LAYER);

    // Soft light from every side, with reflections for the metal leads and the gloss...
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    this.world.environment = this.environment;
    this.world.environmentIntensity = 0.3;
    this.world.add(new THREE.HemisphereLight(0xf4f8ff, 0x8f9ba3, 0.42));
    // ...and one lamp over the left shoulder, which is what casts the shadows.
    this.sun.castShadow = true;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.25;
    this.world.add(this.sun, this.sun.target);

    this.factory = this.makeFactory();

    // The bench: the same mat and the same 2.54 mm dot grid as the 2D view.
    this.groundCanvas.width = 64;
    this.groundCanvas.height = 64;
    this.groundTexture = new THREE.CanvasTexture(this.groundCanvas);
    this.groundTexture.colorSpace = THREE.SRGBColorSpace;
    this.groundTexture.wrapS = THREE.RepeatWrapping;
    this.groundTexture.wrapT = THREE.RepeatWrapping;
    this.groundTexture.repeat.set(GROUND_SIZE_MM / PITCH_MM, GROUND_SIZE_MM / PITCH_MM);
    this.groundTexture.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    // A rubber mat has a fine grain: it breaks up the light a little, and its sheen.
    this.grain = grainTexture();
    this.grain.repeat.set(GROUND_SIZE_MM / GRAIN_TILE_MM, GROUND_SIZE_MM / GRAIN_TILE_MM);
    this.ground = new THREE.Mesh(
      new THREE.PlaneGeometry(GROUND_SIZE_MM, GROUND_SIZE_MM),
      new THREE.MeshStandardMaterial({ map: this.groundTexture, roughness: 0.95 }),
    );
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.world.add(this.ground);
    this.applyQuality();

    const ring = new THREE.RingGeometry(0.75, 1.15, 28);
    ring.rotateX(-Math.PI / 2);
    this.netMarkers = new THREE.InstancedMesh(ring, this.accentMaterial, MAX_NET_MARKERS);
    this.netMarkers.count = 0;
    this.netMarkers.frustumCulled = false;

    this.flowMarks = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.62, 10, 8),
      new THREE.MeshBasicMaterial({ color: 0xfff3c4, toneMapped: false }),
      MAX_FLOW_MARKS,
    );
    this.flowMarks.count = 0;
    this.flowMarks.frustumCulled = false;

    this.world.add(
      this.partsGroup,
      this.wiresGroup,
      this.overlayGroup,
      this.netMarkers,
      this.flowMarks,
    );

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.14;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.06;
    this.controls.minDistance = 15;
    this.controls.maxDistance = 1800;
    this.controls.zoomToCursor = true;
    this.controls.screenSpacePanning = false;
    this.controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: THREE.MOUSE.PAN,
    };
    this.controls.addEventListener('change', () => {
      this.dirty = true;
      this.viewChanged();
    });

    this.applyTheme();
    this.resize();
    this.resizeObserver = new ResizeObserver(() => {
      this.resize();
    });
    this.resizeObserver.observe(host);

    const tick = (): void => {
      if (this.disposed) return;
      this.frameRequest = requestAnimationFrame(tick);
      const moved = this.controls.update();
      this.moveFlowMarks();
      if (moved || this.dirty) {
        this.dirty = false;
        this.renderer.render(this.world, this.camera);
      }
    };
    this.frameRequest = requestAnimationFrame(tick);
    this.ready = true;
  }

  private makeFactory(): PartFactory {
    return new PartFactory(
      this.renderer.capabilities.getMaxAnisotropy(),
      () => {
        this.dirty = true;
      },
      { quality: this.quality, environment: this.environment },
    );
  }

  /** What the quality changes outside the parts: the sharpness of the picture and of the shadows. */
  private applyQuality(): void {
    const high = this.quality === 'high';
    this.renderer.setPixelRatio(high ? Math.min(window.devicePixelRatio, 2) : 1);
    const size = high ? 2048 : 1024;
    if (this.sun.shadow.mapSize.x !== size) {
      this.sun.shadow.mapSize.set(size, size);
      // The shadow map is made again at the new size when it is next needed.
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
    // Soft edges, as from a lamp of some size rather than a point.
    this.sun.shadow.radius = high ? 3 : 2;
    // The grain of the mat is worked out for every pixel of the bench: only when it can be afforded.
    const ground = this.ground.material;
    ground.roughness = high ? 1 : 0.95;
    ground.roughnessMap = high ? this.grain : null;
    ground.bumpMap = high ? this.grain : null;
    ground.bumpScale = 2.5;
    ground.needsUpdate = true;
  }

  /** The quality the view is drawn at. */
  get renderQuality(): RenderQuality {
    return this.quality;
  }

  /** Draws the view at another quality: every part is built again. */
  setQuality(quality: RenderQuality): void {
    if (quality === this.quality) return;
    this.quality = quality;
    for (const [instanceId, entry] of this.parts) {
      // A burnt part holds materials of its own: given back first.
      this.char(entry, false);
      entry.screen?.dispose();
      this.partsGroup.remove(entry.object);
      this.parts.delete(instanceId);
    }
    for (const [wireId, entry] of this.wires) this.removeWire(wireId, entry);
    if (this.ghost !== undefined) {
      this.overlayGroup.remove(this.ghost.object);
      this.ghost = undefined;
    }
    this.factory.dispose();
    this.factory = this.makeFactory();
    this.applyQuality();
    this.resize();
    if (this.state !== undefined) this.sync(this.state);
    this.dirty = true;
  }

  private viewChanged(): void {
    if (this.ready) this.onViewChange();
  }

  // ----- appearance -----

  /** Re-reads the colours of the page's theme. */
  applyTheme(): void {
    const mat = cssColor('--mat', '#cfdbe1');
    const dot = cssColor('--mat-dot', '#9db1bc');
    const accent = cssColor('--accent', '#1e7a52');

    this.world.background = mat;
    this.world.fog = new THREE.Fog(mat, 700, 3200);

    const context = this.groundCanvas.getContext('2d');
    if (context !== null) {
      const size = this.groundCanvas.width;
      context.fillStyle = `#${mat.getHexString()}`;
      context.fillRect(0, 0, size, size);
      context.fillStyle = `#${dot.getHexString()}`;
      // A quarter of a dot in every corner: tiled, they make one dot on each grid point.
      for (const [x, y] of [
        [0, 0],
        [size, 0],
        [0, size],
        [size, size],
      ] as const) {
        context.beginPath();
        context.arc(x, y, size * 0.12, 0, 2 * Math.PI);
        context.fill();
      }
      this.groundTexture.needsUpdate = true;
    }

    this.accentMaterial.color.copy(accent);
    this.pendingMaterial.color.copy(accent);
    this.selectionColor.copy(accent);
    if (this.state !== undefined) this.sync(this.state);
    this.dirty = true;
  }

  private resize(): void {
    const width = Math.max(1, this.host.clientWidth);
    const height = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
    this.viewChanged();
  }

  // ----- heights -----

  private definitionById(scene: BenchScene, instanceId: string): PartDefinition | undefined {
    const instance = scene.project.parts.find((part) => part.instanceId === instanceId);
    return instance === undefined ? undefined : scene.definitionOf(instance);
  }

  /** Height of the surface a part stands on: the top of its breadboard, or the bench. */
  private baseHeight(scene: BenchScene, instanceId: string): number {
    const boardId = scene.boardOf.get(instanceId);
    const board = boardId === undefined ? undefined : this.definitionById(scene, boardId);
    return board === undefined ? 0 : seatHeight(board);
  }

  /** Height at which a wire attaches to a pin. */
  private pinHeight(scene: BenchScene, ref: PinRef): number {
    const definition = this.definitionById(scene, ref.instanceId);
    if (definition === undefined) return 0;
    if (isBreadboard(definition)) return seatHeight(definition);
    return (
      this.baseHeight(scene, ref.instanceId) +
      (definition.visual.model3d?.pinHeights?.[ref.pinId] ?? 0)
    );
  }

  /** Height of the surface at a bench position: the top of a breadboard there, or the bench. */
  heightAt(point: Point): number {
    const scene = this.state?.scene;
    if (scene === undefined) return 0;
    let height = 0;
    for (const instance of scene.project.parts) {
      const definition = scene.definitionOf(instance);
      if (definition === undefined || !isBreadboard(definition)) continue;
      if (containsPoint(partBounds(definition, instance), point)) {
        height = Math.max(height, seatHeight(definition));
      }
    }
    return height;
  }

  // ----- keeping the scene in step with the editor -----

  sync(state: BenchState): void {
    this.state = state;
    this.syncParts(state);
    this.syncWires(state);
    this.syncOverlays(state);
    this.dirty = true;
  }

  private syncParts({ scene, snapshot }: BenchState): void {
    const present = new Set<string>();
    for (const instance of scene.project.parts) {
      present.add(instance.instanceId);
      const part = this.lookup(instance.partId);
      const key =
        part === undefined ? 'missing' : `${part.definition.id}@${part.definition.version}`;
      let entry = this.parts.get(instance.instanceId);
      if (entry?.key !== key) {
        if (entry !== undefined) {
          this.partsGroup.remove(entry.object);
          entry.screen?.dispose();
        }
        const object =
          part === undefined
            ? new THREE.Mesh(this.missingGeometry, this.missingMaterial)
            : this.factory.instantiate(part);
        object.userData.instanceId = instance.instanceId;
        const screen = part?.screen === undefined ? undefined : new ScreenPlane(part, part.screen);
        if (screen !== undefined) object.add(screen.mesh);
        entry = { object, key, solids: movableSolids(object), charred: false, screen };
        this.parts.set(instance.instanceId, entry);
        this.partsGroup.add(object);
      }
      entry.object.position.set(
        instance.position.x,
        this.baseHeight(scene, instance.instanceId) + (part === undefined ? 1 : 0),
        instance.position.y,
      );
      // The bench turns parts clockwise as seen from above; about the up axis that is negative.
      entry.object.rotation.y = -THREE.MathUtils.degToRad(instance.rotation);
      const reading = snapshot?.parts[instance.instanceId];
      this.char(entry, reading?.damage?.state === 'destroyed');
      if (entry.screen?.update(reading?.screen) === true) this.dirty = true;
      if (part !== undefined && part.solidBindings.length > 0) {
        applySolidBindings(
          entry.solids,
          part,
          snapshot?.parts[instance.instanceId]?.solids ?? restingSolids(part, instance),
        );
      }
    }
    for (const [instanceId, entry] of this.parts) {
      if (present.has(instanceId)) continue;
      this.char(entry, false);
      entry.screen?.dispose();
      this.partsGroup.remove(entry.object);
      this.parts.delete(instanceId);
    }
  }

  /** Shows a part burnt, or whole again (SPEC 11). */
  private char(entry: PartEntry, burnt: boolean): void {
    if (entry.charred === burnt) return;
    entry.charred = burnt;
    showBurnt(entry.object, burnt);
    this.dirty = true;
  }

  private syncWires({ scene, selectedWires, snapshot, overlay }: BenchState): void {
    const present = new Set<string>();
    const voltages = overlay === 'voltage' && snapshot !== null ? snapshot.nets : null;
    const scale = voltages === null ? 1 : voltageRange(voltages);
    for (const wire of scene.project.wires) {
      const route = scene.wirePoints.get(wire.id);
      if (route === undefined) continue;
      present.add(wire.id);
      const path = wirePath(
        route,
        this.pinHeight(scene, wire.from),
        this.pinHeight(scene, wire.to),
      );
      const selected = selectedWires.has(wire.id);
      const signature = `${selected}|${path
        .map((point) => `${point.x},${point.y},${point.height}`)
        .join(' ')}`;
      let entry = this.wires.get(wire.id);
      if (entry?.signature !== signature) {
        if (entry !== undefined) this.removeWire(wire.id, entry);
        entry = this.buildWire(wire.path, path, signature, selected);
        this.wires.set(wire.id, entry);
        this.wiresGroup.add(entry.object);
      }
      // Colour and highlight change far more often than the route, and cost nothing.
      const net = voltages === null ? undefined : scene.nets.netOf(wire.from);
      const voltage = net === undefined ? undefined : voltages?.[net];
      entry.material.color.set(voltage === undefined ? wire.color : voltageColor(voltage, scale));
      entry.material.emissive.copy(selected ? this.selectionColor : new THREE.Color(0));
      entry.material.emissiveIntensity = selected ? 0.6 : 0;
    }
    for (const [wireId, entry] of this.wires) {
      if (!present.has(wireId)) this.removeWire(wireId, entry);
    }
  }

  private buildWire(
    bends: readonly Point[],
    path: readonly WirePoint[],
    signature: string,
    selected: boolean,
  ): WireEntry {
    const object = new THREE.Group();
    // PVC insulation: a smooth skin with a soft sheen along the wire.
    const material =
      this.quality === 'high'
        ? new THREE.MeshPhysicalMaterial({
            roughness: 0.42,
            clearcoat: 0.6,
            clearcoatRoughness: 0.22,
            envMap: this.environment,
            envMapIntensity: 0.5,
          })
        : new THREE.MeshStandardMaterial({
            roughness: 0.4,
            envMap: this.environment,
            envMapIntensity: 0.5,
          });
    const points = path.map(toVector);
    const along: number[] = [0];
    for (let i = 1; i < points.length; i++) {
      const from = points[i - 1];
      const to = points[i];
      along.push(
        (along[i - 1] ?? 0) + (from === undefined || to === undefined ? 0 : from.distanceTo(to)),
      );
    }
    let tube: THREE.BufferGeometry | undefined;
    if (points.length >= 2) {
      const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal');
      const high = this.quality === 'high';
      tube = new THREE.TubeGeometry(
        curve,
        points.length * (high ? 3 : 2),
        WIRE_RADIUS_MM,
        high ? 12 : 8,
      );
      const mesh = new THREE.Mesh(tube, material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      object.add(mesh);
    }
    // The bare ends that go into the holes.
    for (const end of [path[0], path[path.length - 1]]) {
      if (end === undefined) continue;
      const stub = new THREE.Mesh(this.stubGeometry, this.stubMaterial);
      stub.position.set(end.x, end.height - 1.3, end.y);
      object.add(stub);
    }
    if (selected) {
      for (const bend of bends) {
        const at = path.find((point) => point.x === bend.x && point.y === bend.y);
        if (at === undefined) continue;
        const handle = new THREE.Mesh(this.handleGeometry, this.accentMaterial);
        handle.position.copy(toVector(at));
        object.add(handle);
      }
    }
    return { object, signature, tube, material, path: points, along };
  }

  private removeWire(wireId: string, entry: WireEntry): void {
    this.wiresGroup.remove(entry.object);
    entry.tube?.dispose();
    entry.material.dispose();
    this.wires.delete(wireId);
    this.flowOffsets.delete(wireId);
  }

  /**
   * The current overlay: beads travel along each wire at a speed proportional to its
   * current, towards where the current goes. Called every frame; it moves them only
   * while simulation time advances and hides them when there is nothing to show.
   */
  private moveFlowMarks(): void {
    const state = this.state;
    const now = performance.now();
    const seconds = Math.min(0.1, (now - this.lastFlowTime) / 1000);
    this.lastFlowTime = now;
    if (state?.overlay !== 'current' || state.snapshot === null) {
      if (this.flowMarks.count > 0) {
        this.flowMarks.count = 0;
        this.dirty = true;
      }
      return;
    }
    const matrix = new THREE.Matrix4();
    let count = 0;
    for (const [wireId, entry] of this.wires) {
      const speed = flowSpeed(state.snapshot.wires[wireId] ?? 0);
      const length = entry.along[entry.along.length - 1] ?? 0;
      if (speed === 0 || length === 0) continue;
      let offset = this.flowOffsets.get(wireId) ?? 0;
      if (state.running)
        offset =
          (((offset + speed * seconds) % FLOW_SPACING_MM) + FLOW_SPACING_MM) % FLOW_SPACING_MM;
      this.flowOffsets.set(wireId, offset);
      let segment = 1;
      for (
        let distance = offset;
        distance < length && count < MAX_FLOW_MARKS;
        distance += FLOW_SPACING_MM
      ) {
        while (segment < entry.along.length - 1 && (entry.along[segment] ?? length) < distance)
          segment++;
        const from = entry.path[segment - 1];
        const to = entry.path[segment];
        if (from === undefined || to === undefined) break;
        const start = entry.along[segment - 1] ?? 0;
        const span = (entry.along[segment] ?? length) - start;
        const t = span === 0 ? 0 : (distance - start) / span;
        matrix.makeTranslation(
          from.x + (to.x - from.x) * t,
          from.y + (to.y - from.y) * t,
          from.z + (to.z - from.z) * t,
        );
        this.flowMarks.setMatrixAt(count++, matrix);
      }
    }
    this.flowMarks.count = count;
    this.flowMarks.instanceMatrix.needsUpdate = true;
    // The marks move, or have just stopped: either way the picture has changed.
    if (state.running || count > 0) this.dirty = true;
  }

  /** Height of the top of a part, where a mark on it belongs. */
  partTop(instanceId: string): number {
    const scene = this.state?.scene;
    const definition = scene === undefined ? undefined : this.definitionById(scene, instanceId);
    if (scene === undefined || definition === undefined) return 0;
    return this.baseHeight(scene, instanceId) + topHeight(definition);
  }

  /** Height at which a probe's label belongs: on its pin, or at the top of its wire. */
  anchorHeight(target: { ref: PinRef } | { wireId: string }): number {
    const scene = this.state?.scene;
    if (scene === undefined) return 0;
    if ('ref' in target) return this.pinHeight(scene, target.ref);
    const entry = this.wires.get(target.wireId);
    return entry === undefined ? 0 : Math.max(0, ...entry.path.map((point) => point.y));
  }

  private syncOverlays({ scene, mode, hover, selectedParts }: BenchState): void {
    this.overlayGroup.clear();
    for (const geometry of this.overlayGeometry) geometry.dispose();
    this.overlayGeometry = [];

    // A frame around every selected part.
    for (const instanceId of selectedParts) {
      const entry = this.parts.get(instanceId);
      if (entry === undefined) continue;
      entry.object.updateMatrixWorld(true);
      const box = modelBox(entry.object);
      // Leads reach down into the board; the frame stops at the surface.
      box.min.y = Math.max(box.min.y, this.baseHeight(scene, instanceId));
      box.expandByScalar(0.4);
      const frame = new THREE.Box3Helper(box, this.selectionColor);
      this.overlayGroup.add(frame);
      this.overlayGeometry.push(frame.geometry);
    }

    // Every pin on the net of the pin under the pointer, or of the wire being drawn.
    const ref = hover.kind === 'pin' ? hover.ref : mode.kind === 'wiring' ? mode.from : undefined;
    let markers = 0;
    if (ref !== undefined) {
      const matrix = new THREE.Matrix4();
      for (const key of scene.nets.pinsOnNetOf(ref)) {
        if (markers === MAX_NET_MARKERS) break;
        const pin = parsePinKey(key);
        const position = scene.pinPosition(pin);
        if (position === undefined) continue;
        matrix.makeTranslation(position.x, this.pinHeight(scene, pin) + 0.12, position.y);
        this.netMarkers.setMatrixAt(markers++, matrix);
      }
      this.netMarkers.instanceMatrix.needsUpdate = true;
    }
    this.netMarkers.count = markers;

    // The part in hand, where it would land.
    if (mode.kind === 'placing' && mode.position !== null) {
      const part = this.lookup(mode.partId);
      if (part !== undefined) {
        if (this.ghost?.partId !== mode.partId) {
          this.ghost = { partId: mode.partId, object: this.factory.ghost(part) };
        }
        const { definition } = part;
        const anchor = definition.pins[0];
        const hole =
          anchor === undefined || isBreadboard(definition)
            ? undefined
            : scene.holes.nearest(
                localToBench(
                  definition,
                  { position: mode.position, rotation: mode.rotation },
                  anchor.position,
                ),
                INSERTION_TOLERANCE_MM,
              );
        const board =
          hole === undefined ? undefined : this.definitionById(scene, hole.ref.instanceId);
        this.ghost.object.position.set(
          mode.position.x,
          board === undefined ? 0 : seatHeight(board),
          mode.position.y,
        );
        this.ghost.object.rotation.y = -THREE.MathUtils.degToRad(mode.rotation);
        this.overlayGroup.add(this.ghost.object);
      }
    }

    // The wire being drawn.
    if (mode.kind === 'wiring') {
      const start = scene.pinPosition(mode.from);
      if (start !== undefined) {
        const end = hover.kind === 'pin' ? hover.position : mode.pointer;
        const endHeight =
          hover.kind === 'pin' ? this.pinHeight(scene, hover.ref) : this.heightAt(mode.pointer);
        const path = wirePath(
          [start, ...mode.bends, end],
          this.pinHeight(scene, mode.from),
          endHeight,
        );
        if (path.length >= 2) {
          const curve = new THREE.CatmullRomCurve3(path.map(toVector), false, 'centripetal');
          const geometry = new THREE.TubeGeometry(curve, path.length * 2, 0.4, 8);
          this.overlayGroup.add(new THREE.Mesh(geometry, this.pendingMaterial));
          this.overlayGeometry.push(geometry);
        }
      }
    }
  }

  // ----- camera -----

  /** Points the camera at the whole project from the front, a little above. */
  frame(): void {
    const scene = this.state?.scene;
    const bounds = new THREE.Box2();
    for (const instance of scene?.project.parts ?? []) {
      const definition = scene?.definitionOf(instance);
      if (definition === undefined) continue;
      const box = partBounds(definition, instance);
      bounds.expandByPoint(new THREE.Vector2(box.minX, box.minY));
      bounds.expandByPoint(new THREE.Vector2(box.maxX, box.maxY));
    }
    const centre = bounds.isEmpty()
      ? new THREE.Vector2(40, 25)
      : bounds.getCenter(new THREE.Vector2());
    const radius = bounds.isEmpty()
      ? 70
      : Math.max(35, bounds.getSize(new THREE.Vector2()).length() / 2);

    const elevation = THREE.MathUtils.degToRad(48);
    const halfFov = THREE.MathUtils.degToRad(this.camera.fov / 2);
    // Fit the narrower of the two directions of the view.
    const fit = Math.min(1, this.camera.aspect);
    const distance = (radius * 1.15) / Math.sin(Math.atan(Math.tan(halfFov) * fit));
    this.controls.target.set(centre.x, 0, centre.y);
    this.camera.position.set(
      centre.x,
      distance * Math.sin(elevation),
      centre.y + distance * Math.cos(elevation),
    );
    this.camera.lookAt(this.controls.target);

    // The lamp follows the project so its shadows stay sharp where the parts are.
    const reach = radius + 60;
    this.sun.target.position.set(centre.x, 0, centre.y);
    // From the upper left, a little in front: faces towards the viewer are lit, and the
    // shadows fall to the right where they can be seen.
    this.sun.position.set(centre.x - 0.75 * reach, 1.3 * reach, centre.y + 0.25 * reach);
    const shadow = this.sun.shadow.camera;
    shadow.left = -reach;
    shadow.right = reach;
    shadow.top = reach;
    shadow.bottom = -reach;
    shadow.near = 1;
    shadow.far = 4 * reach;
    shadow.updateProjectionMatrix();

    this.controls.update();
    this.dirty = true;
    this.viewChanged();
  }

  /**
   * Turns the camera to a piece of the bench and comes close enough to see it, keeping
   * the direction it is looking from. It never backs away: what is asked for is to see.
   */
  show(box: Bounds): void {
    const centre = new THREE.Vector3((box.minX + box.maxX) / 2, 0, (box.minY + box.maxY) / 2);
    const radius = Math.max(32, Math.hypot(box.maxX - box.minX, box.maxY - box.minY) / 2);
    const halfFov = THREE.MathUtils.degToRad(this.camera.fov / 2);
    const fit = Math.min(1, this.camera.aspect);
    const needed = (radius * 1.15) / Math.sin(Math.atan(Math.tan(halfFov) * fit));
    const offset = this.camera.position.clone().sub(this.controls.target);
    const distance = Math.max(this.controls.minDistance, Math.min(offset.length(), needed));
    this.controls.target.copy(centre);
    this.camera.position.copy(centre).addScaledVector(offset.normalize(), distance);
    this.camera.lookAt(centre);
    this.controls.update();
    this.dirty = true;
    this.viewChanged();
  }

  /** Size of one screen pixel on the bench at the point the camera looks at, mm. */
  pixelSize(): number {
    const distance = this.camera.position.distanceTo(this.controls.target);
    const halfFov = THREE.MathUtils.degToRad(this.camera.fov / 2);
    return (2 * distance * Math.tan(halfFov)) / Math.max(1, this.host.clientHeight);
  }

  // ----- pointer -----

  private aim(clientX: number, clientY: number): void {
    const rect = this.host.getBoundingClientRect();
    // Positions are normally worked out when a frame is drawn. A pick must not depend on
    // one having been drawn since the last change: a browser draws no frames for a tab
    // in the background, and the answer would be about a scene that no longer exists.
    this.world.updateMatrixWorld();
    this.camera.updateMatrixWorld();
    this.raycaster.setFromCamera(
      new THREE.Vector2(
        ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
        -(((clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1),
      ),
      this.camera,
    );
  }

  /**
   * What the pointer is over. With `planeHeight` the answer is where the line of sight
   * crosses that height, whatever is in the way: a drag stays on the level it started on.
   */
  pick(clientX: number, clientY: number, planeHeight?: number): Pick | null {
    this.aim(clientX, clientY);
    if (planeHeight === undefined) {
      const [hit] = this.raycaster.intersectObjects(
        [this.ground, this.partsGroup, this.wiresGroup],
        true,
      );
      if (hit !== undefined) {
        let over: string | null = null;
        const solidId: unknown = hit.object.userData.solidId;
        for (
          let object: THREE.Object3D | null = hit.object;
          object !== null;
          object = object.parent
        ) {
          const instanceId: unknown = object.userData.instanceId;
          if (typeof instanceId === 'string') {
            over = instanceId;
            break;
          }
        }
        return {
          point: this.raisedPinNear(over, hit.point) ?? { x: hit.point.x, y: hit.point.z },
          height: Math.max(0, hit.point.y),
          over,
          solid: typeof solidId === 'string' ? solidId : undefined,
        };
      }
    }
    const height = planeHeight ?? 0;
    const at = this.raycaster.ray.intersectPlane(
      new THREE.Plane(new THREE.Vector3(0, 1, 0), -height),
      new THREE.Vector3(),
    );
    return at === null
      ? null
      : {
          point: { x: at.x, y: at.z },
          height,
          over: planeHeight === undefined ? null : undefined,
          solid: undefined,
        };
  }

  /**
   * The terminals of a battery or a motor are above the bench, so the line of sight meets
   * them away from the spot on the bench that the editor knows them by. When the pointer
   * is on a part, within reach of one of its raised pins, the answer is that pin's place.
   */
  private raisedPinNear(instanceId: string | null, hit: THREE.Vector3): Point | undefined {
    const scene = this.state?.scene;
    const instance =
      instanceId === null
        ? undefined
        : scene?.project.parts.find((part) => part.instanceId === instanceId);
    const definition = instance === undefined ? undefined : scene?.definitionOf(instance);
    const heights = definition?.visual.model3d?.pinHeights;
    if (
      scene === undefined ||
      instance === undefined ||
      definition === undefined ||
      heights === undefined
    ) {
      return undefined;
    }
    const base = this.baseHeight(scene, instance.instanceId);
    let best: { position: Point; distance: number } | undefined;
    for (const [pinId, height] of Object.entries(heights)) {
      const position = pinPosition(definition, instance, pinId);
      if (position === undefined || height <= 0) continue;
      const distance = hit.distanceTo(new THREE.Vector3(position.x, base + height, position.y));
      if (distance <= RAISED_PIN_REACH_MM && (best === undefined || distance < best.distance)) {
        best = { position, distance };
      }
    }
    return best?.position;
  }

  /** Where the middle of a solid of a part appears on screen, or null when there is none. */
  solidToClient(instanceId: string, solidId: string): Point | null {
    const solid = this.parts.get(instanceId)?.solids.get(solidId);
    if (solid === undefined) return null;
    this.world.updateMatrixWorld();
    const box = modelBox(solid);
    const centre = box.getCenter(new THREE.Vector3());
    // Aim at its top, which is what is in sight from above.
    const top = box.max.y;
    return this.toClient({ x: centre.x, y: centre.z }, top);
  }

  /** Where a bench position at a height appears on screen, in client pixels. */
  toClient(point: Point, height: number): Point {
    const rect = this.host.getBoundingClientRect();
    this.camera.updateMatrixWorld();
    const projected = new THREE.Vector3(point.x, height, point.y).project(this.camera);
    return {
      x: rect.left + ((projected.x + 1) / 2) * rect.width,
      y: rect.top + ((1 - projected.y) / 2) * rect.height,
    };
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameRequest);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    for (const [wireId, entry] of this.wires) this.removeWire(wireId, entry);
    // Burnt parts hold materials of their own.
    for (const entry of this.parts.values()) {
      entry.charred = true;
      this.char(entry, false);
      entry.screen?.dispose();
    }
    for (const geometry of this.overlayGeometry) geometry.dispose();
    this.factory.dispose();
    this.ground.geometry.dispose();
    this.ground.material.dispose();
    this.groundTexture.dispose();
    this.grain.dispose();
    this.environment.dispose();
    this.netMarkers.geometry.dispose();
    this.netMarkers.dispose();
    this.flowMarks.geometry.dispose();
    (this.flowMarks.material as THREE.Material).dispose();
    this.flowMarks.dispose();
    for (const resource of [
      this.stubGeometry,
      this.stubMaterial,
      this.handleGeometry,
      this.missingGeometry,
      this.missingMaterial,
      this.accentMaterial,
      this.pendingMaterial,
    ]) {
      resource.dispose();
    }
    this.sun.shadow.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
