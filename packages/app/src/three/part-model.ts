import {
  serializeSvgContent,
  type LoadedPart,
  type PartDefinition,
  type Scalar,
  type Solid,
} from '@circuit-sim/parts';
import * as THREE from 'three';

/**
 * Builds the 3D object of a part from the solids of its `visual.model3d` (decision D32).
 *
 * Frames. A part file gives solids in millimetres with x and y as in the 2D drawing
 * (origin at the drawing's top-left corner, y towards the viewer) and z up from the board
 * surface. The scene has x to the right, **y up** and z towards the viewer, and a part's
 * object has its origin at the centre of the drawing, on the surface the part stands on.
 * So a part-file point (x, y, z) becomes (x - width/2, z, y - height/2).
 */

/** Thickness of the block that stands in for a part without a 3D description (D31). */
export const FLAT_BLOCK_HEIGHT_MM = 1.6;
const FLAT_BLOCK_COLOR = '#3b4248';
/** How far above its surface a drawing floats, so the two do not fight for the same depth. */
const DECAL_LIFT_MM = 0.03;

const UP = new THREE.Vector3(0, 1, 0);

/** The object as a mesh, if it is one. */
export function meshOf(object: THREE.Object3D): THREE.Mesh | undefined {
  return object instanceof THREE.Mesh ? (object as THREE.Mesh) : undefined;
}

function materialOf(mesh: THREE.Mesh): THREE.Material {
  return Array.isArray(mesh.material) ? (mesh.material[0] ?? new THREE.Material()) : mesh.material;
}

function solidTop(solid: Solid): number {
  switch (solid.shape) {
    case 'box':
      return solid.center[2] + solid.size[2] / 2;
    case 'cylinder':
      return (
        solid.center[2] +
        ((solid.axis ?? 'z') === 'z'
          ? solid.height / 2
          : Math.max(solid.radius, solid.radiusTop ?? solid.radius))
      );
    case 'sphere':
      return solid.center[2] + solid.radius;
    case 'extrusion':
      return solid.base + solid.height;
    case 'tube':
      return Math.max(...solid.path.map((point) => point[2])) + solid.radius;
  }
}

/** Height of the top of a part above the surface it stands on, mm. */
export function topHeight(definition: PartDefinition): number {
  const model = definition.visual.model3d;
  if (model === undefined) return FLAT_BLOCK_HEIGHT_MM;
  return Math.max(model.drawingZ ?? 0, ...model.solids.map(solidTop));
}

/** Height of the surface of a breadboard that other parts plug into, mm. */
export function seatHeight(definition: PartDefinition): number {
  return definition.visual.model3d?.drawingZ ?? topHeight(definition);
}

function createMaterial(solid: Solid): THREE.MeshStandardMaterial {
  const opacity = solid.opacity ?? 1;
  const surface: Record<
    NonNullable<Solid['material']>,
    { roughness: number; metalness: number }
  > = {
    plastic: { roughness: 0.45, metalness: 0 },
    metal: { roughness: 0.3, metalness: 0.9 },
    glass: { roughness: 0.06, metalness: 0 },
    ceramic: { roughness: 0.75, metalness: 0 },
    rubber: { roughness: 0.95, metalness: 0 },
  };
  return new THREE.MeshStandardMaterial({
    color: new THREE.Color(solid.color),
    transparent: opacity < 1,
    opacity,
    ...surface[solid.material ?? 'plastic'],
  });
}

/**
 * The part file's `rotate`: degrees about x, then y, then z, each in the sense that takes
 * x towards y, y towards z and z towards x. About z that is clockwise seen from above,
 * the same sense as a part's rotation on the bench.
 */
function rotationOf(rotate: Solid['rotate']): THREE.Quaternion {
  const result = new THREE.Quaternion();
  if (rotate === undefined) return result;
  const turn = (axis: THREE.Vector3, degrees: number): THREE.Quaternion =>
    new THREE.Quaternion().setFromAxisAngle(axis, -THREE.MathUtils.degToRad(degrees));
  // Part x is scene x, part y is scene z, part z is scene y.
  result.premultiply(turn(new THREE.Vector3(1, 0, 0), rotate[0]));
  result.premultiply(turn(new THREE.Vector3(0, 0, 1), rotate[1]));
  result.premultiply(turn(new THREE.Vector3(0, 1, 0), rotate[2]));
  return result;
}

interface BuildContext {
  readonly halfWidth: number;
  readonly halfHeight: number;
  readonly materials: Map<string, THREE.MeshStandardMaterial>;
}

function materialFor(solid: Solid, context: BuildContext): THREE.MeshStandardMaterial {
  const key = `${solid.color}|${solid.material ?? 'plastic'}|${solid.opacity ?? 1}`;
  let material = context.materials.get(key);
  if (material === undefined) {
    material = createMaterial(solid);
    context.materials.set(key, material);
  }
  return material;
}

function toScene(point: readonly [number, number, number], context: BuildContext): THREE.Vector3 {
  return new THREE.Vector3(point[0] - context.halfWidth, point[2], point[1] - context.halfHeight);
}

function buildSolid(solid: Solid, context: BuildContext): THREE.Object3D {
  const material = materialFor(solid, context);
  switch (solid.shape) {
    case 'box': {
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(solid.size[0], solid.size[2], solid.size[1]),
        material,
      );
      mesh.position.copy(toScene(solid.center, context));
      mesh.quaternion.copy(rotationOf(solid.rotate));
      return mesh;
    }
    case 'cylinder': {
      // Built standing on the scene's y axis, with `radiusTop` at the far end.
      const mesh = new THREE.Mesh(
        new THREE.CylinderGeometry(solid.radiusTop ?? solid.radius, solid.radius, solid.height, 28),
        material,
      );
      mesh.position.copy(toScene(solid.center, context));
      const axis = solid.axis ?? 'z';
      const lay = new THREE.Quaternion();
      if (axis === 'x') lay.setFromUnitVectors(UP, new THREE.Vector3(1, 0, 0));
      if (axis === 'y') lay.setFromUnitVectors(UP, new THREE.Vector3(0, 0, 1));
      mesh.quaternion.copy(rotationOf(solid.rotate).multiply(lay));
      return mesh;
    }
    case 'sphere': {
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(solid.radius, 28, 18), material);
      mesh.position.copy(toScene(solid.center, context));
      return mesh;
    }
    case 'extrusion': {
      // The outline is drawn with y negated and the shape then tipped back, so that it
      // lies on the board the right way round and rises upwards.
      const shape = new THREE.Shape(
        solid.outline.map(
          ([x, y]) => new THREE.Vector2(x - context.halfWidth, -(y - context.halfHeight)),
        ),
      );
      const geometry = new THREE.ExtrudeGeometry(shape, {
        depth: solid.height,
        bevelEnabled: false,
      });
      geometry.rotateX(-Math.PI / 2);
      geometry.translate(0, solid.base, 0);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.quaternion.copy(rotationOf(solid.rotate));
      return mesh;
    }
    case 'tube': {
      // Straight pieces with a ball at every joint: a lead keeps its sharp bends.
      const group = new THREE.Group();
      const points = solid.path.map((point) => toScene(point, context));
      points.forEach((point, index) => {
        const next = points[index + 1];
        if (index > 0 && next !== undefined) {
          const joint = new THREE.Mesh(new THREE.SphereGeometry(solid.radius, 10, 8), material);
          joint.position.copy(point);
          group.add(joint);
        }
        if (next === undefined) return;
        const length = point.distanceTo(next);
        if (length === 0) return;
        const piece = new THREE.Mesh(
          new THREE.CylinderGeometry(solid.radius, solid.radius, length, 10),
          material,
        );
        piece.position.copy(point).add(next).multiplyScalar(0.5);
        piece.quaternion.setFromUnitVectors(UP, next.clone().sub(point).normalize());
        group.add(piece);
      });
      return group;
    }
  }
}

/** Marks every mesh under `object` as belonging to the solid with this id. */
function tagSolid(object: THREE.Object3D, solidId: string | undefined): void {
  if (solidId === undefined) return;
  object.traverse((child) => {
    child.userData.solidId = solidId;
  });
}

/** The SVG document of a part's drawing, for rasterising into a texture. */
function drawingDocument(part: LoadedPart, width: number, height: number): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ` +
    `viewBox="${part.svg.viewBox.join(' ')}" width="${width}" height="${height}">` +
    `${serializeSvgContent(part.svg, 'tex-')}</svg>`
  );
}

/** The resting place of a solid that a binding may move, kept on the solid's object. */
export interface SolidHome {
  readonly position: [number, number, number];
  readonly quaternion: [number, number, number, number];
  /** The axis an `angle` binding turns it about unless the binding names another. */
  readonly axis: 'x' | 'y' | 'z';
}

/** The scene direction of an axis of the part file: part z is up, which is scene y. */
export function sceneAxis(axis: 'x' | 'y' | 'z'): THREE.Vector3 {
  return axis === 'x'
    ? new THREE.Vector3(1, 0, 0)
    : axis === 'y'
      ? new THREE.Vector3(0, 0, 1)
      : new THREE.Vector3(0, 1, 0);
}

export interface PartTemplate {
  /** The part with its origin at the centre of its drawing, on its surface. Do not add to a scene. */
  readonly object: THREE.Group;
}

/**
 * Makes and keeps the 3D objects of parts. One per 3D view; everything it made is freed
 * by `dispose`.
 */
export class PartFactory {
  private readonly templates = new Map<string, PartTemplate>();
  private readonly owned = new Set<{ dispose(): void }>();
  private readonly maxAnisotropy: number;
  private readonly onChange: () => void;

  /** `onChange` is called when something already handed out changes, e.g. a drawing finishes loading. */
  constructor(maxAnisotropy: number, onChange: () => void) {
    this.maxAnisotropy = maxAnisotropy;
    this.onChange = onChange;
  }

  private drawingTexture(part: LoadedPart): THREE.Texture {
    const { widthMm, heightMm } = part.definition.visual;
    const scale = Math.min(24, 4096 / Math.max(widthMm, heightMm));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(widthMm * scale));
    canvas.height = Math.max(1, Math.round(heightMm * scale));
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = this.maxAnisotropy;
    this.owned.add(texture);

    const image = new Image();
    image.onload = () => {
      canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
      texture.needsUpdate = true;
      this.onChange();
    };
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
      drawingDocument(part, canvas.width, canvas.height),
    )}`;
    return texture;
  }

  private build(part: LoadedPart): PartTemplate {
    const { visual } = part.definition;
    const context: BuildContext = {
      halfWidth: visual.widthMm / 2,
      halfHeight: visual.heightMm / 2,
      materials: new Map(),
    };
    const object = new THREE.Group();
    const model = visual.model3d;
    const solids: readonly Solid[] = model?.solids ?? [
      {
        shape: 'box',
        center: [context.halfWidth, context.halfHeight, FLAT_BLOCK_HEIGHT_MM / 2],
        size: [visual.widthMm, visual.heightMm, FLAT_BLOCK_HEIGHT_MM],
        color: FLAT_BLOCK_COLOR,
      },
    ];
    for (const solid of solids) {
      const built = buildSolid(solid, context);
      tagSolid(built, solid.id);
      if (solid.id !== undefined) {
        // Where the solid rests, as plain numbers: they survive the copy made per instance.
        const home: SolidHome = {
          position: built.position.toArray(),
          quaternion: built.quaternion.toArray(),
          axis: solid.shape === 'cylinder' ? (solid.axis ?? 'z') : 'z',
        };
        built.userData.home = home;
      }
      object.add(built);
    }

    // The 2D drawing, lying flat: on a breadboard's top, or on the stand-in block.
    const drawingZ = model === undefined ? FLAT_BLOCK_HEIGHT_MM : model.drawingZ;
    if (drawingZ !== undefined) {
      const material = new THREE.MeshStandardMaterial({
        map: this.drawingTexture(part),
        roughness: 0.7,
        transparent: true,
        alphaTest: 0.02,
      });
      this.owned.add(material);
      const decal = new THREE.Mesh(
        new THREE.PlaneGeometry(visual.widthMm, visual.heightMm),
        material,
      );
      decal.rotation.x = -Math.PI / 2;
      decal.position.y = drawingZ + DECAL_LIFT_MM;
      decal.userData.decal = true;
      object.add(decal);
    }

    object.traverse((child) => {
      const mesh = meshOf(child);
      if (mesh === undefined) return;
      mesh.castShadow = mesh.userData.decal !== true;
      mesh.receiveShadow = true;
      this.owned.add(mesh.geometry);
    });
    for (const material of context.materials.values()) this.owned.add(material);
    return { object };
  }

  private template(part: LoadedPart): PartTemplate {
    const key = `${part.definition.id}@${part.definition.version}`;
    let template = this.templates.get(key);
    if (template === undefined) {
      template = this.build(part);
      this.templates.set(key, template);
    }
    return template;
  }

  /**
   * A fresh object for one instance of the part. It shares its shapes with every other
   * instance; solids that have an id get a material of their own, because bindings will
   * change them per instance.
   */
  instantiate(part: LoadedPart): THREE.Group {
    const object = this.template(part).object.clone(true);
    object.traverse((child) => {
      const mesh = meshOf(child);
      if (mesh?.userData.solidId === undefined) return;
      const own = materialOf(mesh).clone();
      this.owned.add(own);
      mesh.material = own;
    });
    return object;
  }

  /** A see-through copy of the part, for showing where it would land. */
  ghost(part: LoadedPart): THREE.Group {
    const object = this.template(part).object.clone(true);
    const faded = new Map<THREE.Material, THREE.Material>();
    object.traverse((child) => {
      const mesh = meshOf(child);
      if (mesh === undefined) return;
      const original = materialOf(mesh);
      let material = faded.get(original);
      if (material === undefined) {
        material = original.clone();
        material.transparent = true;
        material.opacity = original.opacity * 0.55;
        material.depthWrite = false;
        faded.set(original, material);
        this.owned.add(material);
      }
      mesh.material = material;
      mesh.castShadow = false;
    });
    return object;
  }

  dispose(): void {
    for (const resource of this.owned) resource.dispose();
    this.owned.clear();
    this.templates.clear();
  }
}

/** What is left of a surface that has burnt: soot. */
const SOOT = new THREE.Color(0x15110e);

/**
 * Shows a part burnt, or whole again (SPEC 11): everything of it that is not metal
 * turns to soot and stops glowing; the leads stay as they were. Each burnt mesh gets a
 * material of its own for the time, so that bindings go on working on it and other
 * instances of the part are left alone.
 */
export function showBurnt(object: THREE.Object3D, burnt: boolean): void {
  object.traverse((child) => {
    const mesh = meshOf(child);
    if (mesh === undefined || mesh.userData.decal === true) return;
    const whole: unknown = mesh.userData.whole;
    if (whole instanceof THREE.Material) {
      materialOf(mesh).dispose();
      mesh.material = whole;
      delete mesh.userData.whole;
    }
    const material = mesh.material;
    if (!burnt || !(material instanceof THREE.MeshStandardMaterial)) return;
    if (material.metalness > 0.5) return;
    const soot = material.clone();
    soot.color.lerp(SOOT, 0.94);
    soot.emissive.setScalar(0);
    soot.emissiveIntensity = 0;
    soot.roughness = 0.95;
    soot.opacity = Math.max(material.opacity, 0.96);
    mesh.userData.whole = material;
    mesh.material = soot;
  });
}

/** The solids of a part's object that a binding can reach, by id. */
export function movableSolids(object: THREE.Object3D): Map<string, THREE.Object3D> {
  const solids = new Map<string, THREE.Object3D>();
  object.traverse((child) => {
    const id: unknown = child.userData.solidId;
    if (typeof id === 'string' && child.userData.home !== undefined) solids.set(id, child);
  });
  return solids;
}

/**
 * Shows what a part's `model3d.bindings` say: a solid glows, fades, turns or shifts
 * with the value the simulation (or, at rest, the unpowered part) gives it.
 */
export function applySolidBindings(
  solids: ReadonlyMap<string, THREE.Object3D>,
  part: LoadedPart,
  values: readonly Scalar[],
): void {
  const { widthMm, heightMm } = part.definition.visual;
  // Several bindings may drive one solid; its place is worked out from all of them.
  const moved = new Map<
    THREE.Object3D,
    { turn: THREE.Quaternion; pivot: THREE.Vector3 | null; shift: THREE.Vector3 }
  >();
  part.solidBindings.forEach(({ binding }, index) => {
    const solid = solids.get(binding.solid);
    const value = values[index];
    if (solid === undefined || value === undefined) return;
    const number = typeof value === 'number' ? value : value === true ? 1 : 0;
    const home = solid.userData.home as SolidHome;
    let motion = moved.get(solid);
    if (motion === undefined) {
      motion = { turn: new THREE.Quaternion(), pivot: null, shift: new THREE.Vector3() };
      moved.set(solid, motion);
    }
    switch (binding.property) {
      case 'emissive':
      case 'opacity':
        solid.traverse((child) => {
          const material = meshOf(child)?.material;
          if (!(material instanceof THREE.MeshStandardMaterial)) return;
          const level = Math.min(1, Math.max(0, number));
          if (binding.property === 'emissive') {
            material.emissive.copy(material.color);
            material.emissiveIntensity = 1.8 * level;
          } else {
            material.opacity = level;
            material.transparent = level < 1;
            solid.visible = level > 0.004;
          }
        });
        break;
      case 'visible':
        solid.visible = number !== 0;
        break;
      case 'angle':
        motion.turn.setFromAxisAngle(
          sceneAxis(binding.axis ?? home.axis),
          -THREE.MathUtils.degToRad(number),
        );
        motion.pivot =
          binding.about === undefined
            ? null
            : new THREE.Vector3(
                binding.about[0] - widthMm / 2,
                binding.about[2],
                binding.about[1] - heightMm / 2,
              );
        break;
      case 'dx':
        motion.shift.x = number;
        break;
      case 'dy':
        motion.shift.z = number;
        break;
      case 'dz':
        motion.shift.y = number;
        break;
    }
  });
  for (const [solid, { turn, pivot, shift }] of moved) {
    const home = solid.userData.home as SolidHome;
    const rest = new THREE.Vector3().fromArray(home.position);
    const centre = pivot ?? rest;
    solid.position.copy(rest).sub(centre).applyQuaternion(turn).add(centre).add(shift);
    solid.quaternion.fromArray(home.quaternion).premultiply(turn);
  }
}
