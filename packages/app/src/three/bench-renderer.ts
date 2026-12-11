import type { PinRef } from '@circuit-sim/core';
import { parsePinKey } from '@circuit-sim/core';
import type { PartDefinition } from '@circuit-sim/parts';
import {
  INSERTION_TOLERANCE_MM,
  containsPoint,
  isBreadboard,
  localToBench,
  partBounds,
  type PartLookup,
  type Point,
} from '@circuit-sim/sim';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { HitTarget, Scene as BenchScene } from '../editor/scene.ts';
import type { Mode } from '../state/editor-store.ts';
import { PartFactory, seatHeight } from './part-model.ts';
import { wirePath, type WirePoint } from './wire-path.ts';

/** Everything the 3D view shows, as the editor knows it. */
export interface BenchState {
  readonly scene: BenchScene;
  readonly mode: Mode;
  readonly hover: HitTarget;
  readonly selectedParts: ReadonlySet<string>;
  readonly selectedWires: ReadonlySet<string>;
}

/** Where the pointer's line of sight meets the bench or something on it. */
export interface Pick {
  /** Bench position, mm. */
  readonly point: Point;
  /** Height above the bench at which it was met, mm. */
  readonly height: number;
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

function toVector(point: WirePoint): THREE.Vector3 {
  return new THREE.Vector3(point.x, point.height, point.y);
}

interface PartEntry {
  readonly object: THREE.Object3D;
  /** Which part it was built from; a different one means rebuild. */
  readonly key: string;
}

interface WireEntry {
  readonly object: THREE.Group;
  readonly signature: string;
  readonly tube: THREE.BufferGeometry | undefined;
  readonly material: THREE.MeshStandardMaterial;
}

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
  private readonly sun = new THREE.DirectionalLight(0xffffff, 1.85);
  private readonly factory: PartFactory;
  private readonly resizeObserver: ResizeObserver;

  private readonly ground: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  private readonly groundCanvas = document.createElement('canvas');
  private readonly groundTexture: THREE.CanvasTexture;
  private readonly environment: THREE.Texture;

  private readonly partsGroup = new THREE.Group();
  private readonly wiresGroup = new THREE.Group();
  private readonly overlayGroup = new THREE.Group();
  private readonly parts = new Map<string, PartEntry>();
  private readonly wires = new Map<string, WireEntry>();

  // Shapes and materials shared by many objects.
  private readonly stubGeometry = new THREE.CylinderGeometry(0.3, 0.3, 4, 10);
  private readonly stubMaterial = new THREE.MeshStandardMaterial({
    color: 0xb9bdc1,
    roughness: 0.3,
    metalness: 0.9,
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

  /** Throws when the browser cannot provide WebGL. */
  constructor(host: HTMLElement, lookup: PartLookup, onViewChange: () => void) {
    this.host = host;
    this.lookup = lookup;
    this.onViewChange = onViewChange;

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    const canvas = this.renderer.domElement;
    canvas.className = 'canvas__gl';
    host.append(canvas);

    this.factory = new PartFactory(this.renderer.capabilities.getMaxAnisotropy(), () => {
      this.dirty = true;
    });

    // Soft light from every side, with reflections for the metal leads...
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    this.world.environment = this.environment;
    this.world.environmentIntensity = 0.19;
    this.world.add(new THREE.HemisphereLight(0xffffff, 0x9aa7ae, 0.66));
    // ...and one lamp over the left shoulder, which is what casts the shadows.
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.25;
    this.world.add(this.sun, this.sun.target);

    // The bench: the same mat and the same 2.54 mm dot grid as the 2D view.
    this.groundCanvas.width = 64;
    this.groundCanvas.height = 64;
    this.groundTexture = new THREE.CanvasTexture(this.groundCanvas);
    this.groundTexture.colorSpace = THREE.SRGBColorSpace;
    this.groundTexture.wrapS = THREE.RepeatWrapping;
    this.groundTexture.wrapT = THREE.RepeatWrapping;
    this.groundTexture.repeat.set(GROUND_SIZE_MM / PITCH_MM, GROUND_SIZE_MM / PITCH_MM);
    this.groundTexture.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    this.ground = new THREE.Mesh(
      new THREE.PlaneGeometry(GROUND_SIZE_MM, GROUND_SIZE_MM),
      new THREE.MeshStandardMaterial({ map: this.groundTexture, roughness: 0.95 }),
    );
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.world.add(this.ground);

    const ring = new THREE.RingGeometry(0.75, 1.15, 28);
    ring.rotateX(-Math.PI / 2);
    this.netMarkers = new THREE.InstancedMesh(ring, this.accentMaterial, MAX_NET_MARKERS);
    this.netMarkers.count = 0;
    this.netMarkers.frustumCulled = false;

    this.world.add(this.partsGroup, this.wiresGroup, this.overlayGroup, this.netMarkers);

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
      if (moved || this.dirty) {
        this.dirty = false;
        this.renderer.render(this.world, this.camera);
      }
    };
    this.frameRequest = requestAnimationFrame(tick);
    this.ready = true;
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

  private syncParts({ scene }: BenchState): void {
    const present = new Set<string>();
    for (const instance of scene.project.parts) {
      present.add(instance.instanceId);
      const part = this.lookup(instance.partId);
      const key =
        part === undefined ? 'missing' : `${part.definition.id}@${part.definition.version}`;
      let entry = this.parts.get(instance.instanceId);
      if (entry?.key !== key) {
        if (entry !== undefined) this.partsGroup.remove(entry.object);
        const object =
          part === undefined
            ? new THREE.Mesh(this.missingGeometry, this.missingMaterial)
            : this.factory.instantiate(part);
        object.userData.instanceId = instance.instanceId;
        entry = { object, key };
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
    }
    for (const [instanceId, entry] of this.parts) {
      if (present.has(instanceId)) continue;
      this.partsGroup.remove(entry.object);
      this.parts.delete(instanceId);
    }
  }

  private syncWires({ scene, selectedWires }: BenchState): void {
    const present = new Set<string>();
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
      const signature = `${wire.color}|${selected}|${this.selectionColor.getHexString()}|${path
        .map((point) => `${point.x},${point.y},${point.height}`)
        .join(' ')}`;
      const previous = this.wires.get(wire.id);
      if (previous?.signature === signature) continue;
      if (previous !== undefined) this.removeWire(wire.id, previous);

      const object = new THREE.Group();
      const material = new THREE.MeshStandardMaterial({ color: wire.color, roughness: 0.55 });
      if (selected) {
        material.emissive.copy(this.selectionColor);
        material.emissiveIntensity = 0.6;
      }
      let tube: THREE.BufferGeometry | undefined;
      if (path.length >= 2) {
        const curve = new THREE.CatmullRomCurve3(path.map(toVector), false, 'centripetal');
        tube = new THREE.TubeGeometry(curve, path.length * 2, WIRE_RADIUS_MM, 10);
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
        for (const bend of wire.path) {
          const at = path.find((point) => point.x === bend.x && point.y === bend.y);
          if (at === undefined) continue;
          const handle = new THREE.Mesh(this.handleGeometry, this.accentMaterial);
          handle.position.copy(toVector(at));
          object.add(handle);
        }
      }
      this.wiresGroup.add(object);
      this.wires.set(wire.id, { object, signature, tube, material });
    }
    for (const [wireId, entry] of this.wires) {
      if (!present.has(wireId)) this.removeWire(wireId, entry);
    }
  }

  private removeWire(wireId: string, entry: WireEntry): void {
    this.wiresGroup.remove(entry.object);
    entry.tube?.dispose();
    entry.material.dispose();
    this.wires.delete(wireId);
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
      const box = new THREE.Box3().setFromObject(entry.object);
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
          point: { x: hit.point.x, y: hit.point.z },
          height: Math.max(0, hit.point.y),
          over,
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
      : { point: { x: at.x, y: at.z }, height, over: planeHeight === undefined ? null : undefined };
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
    for (const geometry of this.overlayGeometry) geometry.dispose();
    this.factory.dispose();
    this.ground.geometry.dispose();
    this.ground.material.dispose();
    this.groundTexture.dispose();
    this.environment.dispose();
    this.netMarkers.geometry.dispose();
    this.netMarkers.dispose();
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
