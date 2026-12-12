import {
  serializeSvgContent,
  type LoadedPart,
  type PartDefinition,
  type Scalar,
  type Solid,
} from '@circuit-sim/parts';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { contactShadow } from './contact-shadow.ts';
import { buildGlow, glowTexture, lightSources, setGlow } from './glow.ts';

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

/**
 * How much the 3D view spends on looks (decision D129). "high": glossy clear coats and
 * lenses that let light through. "fast": plain surfaces, for a computer without a
 * graphics card. Both have the contact shadows, the rounded edges and the glow.
 */
export type RenderQuality = 'high' | 'fast';

export interface FactoryOptions {
  readonly quality?: RenderQuality;
  /** Reflections for the materials; without it they take the scene's. */
  readonly environment?: THREE.Texture | null;
}

/** Objects that only add to the picture (shadows, glows): the pointer passes through them. */
export const EFFECTS_LAYER = 1;

/** Marks an object and everything under it as an effect: not picked, not in the part's box. */
function markEffect(object: THREE.Object3D): void {
  object.traverse((child) => {
    child.userData.effect = true;
    child.layers.set(EFFECTS_LAYER);
    child.castShadow = false;
    child.receiveShadow = false;
  });
}

/**
 * The box around a part's object as built from its solids, in the world frame, leaving
 * out its effects: the shadow under it and the glow round it are not part of it.
 */
export function modelBox(object: THREE.Object3D): THREE.Box3 {
  object.updateWorldMatrix(true, true);
  const box = new THREE.Box3();
  object.traverse((child) => {
    const mesh = meshOf(child);
    if (mesh === undefined || mesh.userData.effect === true) return;
    if (mesh.geometry.boundingBox === null) mesh.geometry.computeBoundingBox();
    const own = mesh.geometry.boundingBox;
    if (own !== null) box.union(own.clone().applyMatrix4(mesh.matrixWorld));
  });
  return box;
}

/** Luminance of a colour, 0..1. */
function luminance(color: THREE.Color): number {
  return 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
}

/**
 * The surface of a solid. The part file says only what it is made of; how that looks
 * is the renderer's business: moulded plastic has a gloss, black epoxy is duller, tinned
 * leads are bright metal that reflects the room, and a coloured lens lets light through.
 */
function createMaterial(
  solid: Solid,
  quality: RenderQuality,
  environment: THREE.Texture | null,
): THREE.MeshStandardMaterial {
  const opacity = solid.opacity ?? 1;
  const color = new THREE.Color(solid.color);
  const kind = solid.material ?? 'plastic';
  const high = quality === 'high';
  const reflections = (intensity: number) =>
    environment === null ? {} : { envMap: environment, envMapIntensity: intensity };

  if (kind === 'metal') {
    return new THREE.MeshStandardMaterial({
      color,
      metalness: 1,
      roughness: 0.28,
      transparent: opacity < 1,
      opacity,
      ...reflections(1),
    });
  }
  if (opacity <= 0.05) {
    // Not seen until a binding shows it: a glow inside a lens, the blur of a propeller.
    return new THREE.MeshStandardMaterial({
      color,
      roughness: 0.4,
      transparent: true,
      opacity,
      ...reflections(0.5),
    });
  }
  if (opacity < 1 && (kind === 'plastic' || kind === 'glass')) {
    // A lens: clear coloured epoxy.
    return high
      ? new THREE.MeshPhysicalMaterial({
          color,
          userData: { lens: true, color: color.getHex() },
          roughness: 0.12,
          transmission: 1,
          thickness: 2.5,
          ior: 1.5,
          specularIntensity: 1,
          ...reflections(1),
        })
      : new THREE.MeshStandardMaterial({
          color,
          userData: { lens: true, color: color.getHex() },
          roughness: 0.12,
          transparent: true,
          opacity,
          ...reflections(1),
        });
  }
  if (kind === 'rubber') {
    return new THREE.MeshStandardMaterial({ color, roughness: 0.92, ...reflections(0.3) });
  }
  const dark = luminance(color) < 0.02;
  const surface =
    kind === 'glass'
      ? { roughness: 0.05, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 1 }
      : kind === 'ceramic'
        ? { roughness: 0.58, clearcoat: 0.25, clearcoatRoughness: 0.45, envMapIntensity: 0.55 }
        : dark
          ? // Black epoxy of a chip or a transistor: satin rather than gloss.
            { roughness: 0.5, clearcoat: 0.12, clearcoatRoughness: 0.6, envMapIntensity: 0.6 }
          : { roughness: 0.36, clearcoat: 0.35, clearcoatRoughness: 0.3, envMapIntensity: 0.6 };
  const { envMapIntensity, clearcoat, clearcoatRoughness, roughness } = surface;
  return high
    ? new THREE.MeshPhysicalMaterial({
        color,
        roughness,
        clearcoat,
        clearcoatRoughness,
        transparent: opacity < 1,
        opacity,
        ...reflections(envMapIntensity),
      })
    : new THREE.MeshStandardMaterial({
        color,
        roughness: roughness * 0.9,
        transparent: opacity < 1,
        opacity,
        ...reflections(envMapIntensity),
      });
}

/** How far the edges of a box or a cylinder are rounded off, mm: a little, as moulded. */
function edgeRadius(...sizes: number[]): number {
  return Math.min(0.35, 0.14 * Math.min(...sizes));
}

/**
 * A cylinder, or a cone, whose two rims are rounded off by `bevel`: turned on a lathe
 * about the y axis, like THREE.CylinderGeometry, with `radiusTop` at +y.
 */
function roundedCylinder(
  radiusTop: number,
  radiusBottom: number,
  height: number,
  bevel: number,
  segments: number,
): THREE.BufferGeometry {
  const steps = 3;
  const bottom = -height / 2;
  const top = height / 2;
  const points = [new THREE.Vector2(0, top)];
  // From the middle of the top face out to its rim, round it and down the side...
  for (let i = 0; i <= steps; i++) {
    const angle = (Math.PI / 2) * (1 - i / steps);
    points.push(
      new THREE.Vector2(
        radiusTop - bevel + bevel * Math.cos(angle),
        top - bevel + bevel * Math.sin(angle),
      ),
    );
  }
  // ...round the bottom rim and in to the middle of the bottom face.
  for (let i = 0; i <= steps; i++) {
    const angle = -(Math.PI / 2) * (i / steps);
    points.push(
      new THREE.Vector2(
        radiusBottom - bevel + bevel * Math.cos(angle),
        bottom + bevel + bevel * Math.sin(angle),
      ),
    );
  }
  points.push(new THREE.Vector2(0, bottom));
  // The lathe faces outwards when its profile runs upwards.
  return new THREE.LatheGeometry(points.reverse(), segments);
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
  readonly quality: RenderQuality;
  readonly environment: THREE.Texture | null;
}

function materialFor(solid: Solid, context: BuildContext): THREE.MeshStandardMaterial {
  const key = `${solid.color}|${solid.material ?? 'plastic'}|${solid.opacity ?? 1}`;
  let material = context.materials.get(key);
  if (material === undefined) {
    material = createMaterial(solid, context.quality, context.environment);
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
      const [width, depth, height] = solid.size;
      const radius = edgeRadius(width, depth, height);
      // Moulded and cut things have softened edges; below a tenth of a millimetre it would not show.
      const geometry =
        radius >= 0.1
          ? new RoundedBoxGeometry(width, height, depth, 2, radius)
          : new THREE.BoxGeometry(width, height, depth);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.copy(toScene(solid.center, context));
      mesh.quaternion.copy(rotationOf(solid.rotate));
      return mesh;
    }
    case 'cylinder': {
      // Built standing on the scene's y axis, with `radiusTop` at the far end.
      const top = solid.radiusTop ?? solid.radius;
      const bevel = edgeRadius(solid.radius, top, solid.height / 2) * 0.8;
      const geometry =
        bevel >= 0.05
          ? roundedCylinder(
              top,
              solid.radius,
              solid.height,
              bevel,
              context.quality === 'high' ? 32 : 20,
            )
          : new THREE.CylinderGeometry(
              top,
              solid.radius,
              solid.height,
              context.quality === 'high' ? 28 : 20,
            );
      const mesh = new THREE.Mesh(geometry, material);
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
      // A bevel softens the rims; it is cut from inside the outline and the height, so the
      // solid keeps the size the part file gives it.
      const bevel = Math.min(0.18, solid.height * 0.12);
      const geometry = new THREE.ExtrudeGeometry(
        shape,
        bevel >= 0.05
          ? {
              depth: solid.height - 2 * bevel,
              bevelEnabled: true,
              bevelThickness: bevel,
              bevelSize: bevel,
              bevelOffset: -bevel,
              bevelSegments: 2,
            }
          : { depth: solid.height, bevelEnabled: false },
      );
      geometry.translate(0, 0, bevel >= 0.05 ? bevel : 0);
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
  readonly quality: RenderQuality;
  private readonly environment: THREE.Texture | null;
  private glowMap: THREE.Texture | undefined;

  /** `onChange` is called when something already handed out changes, e.g. a drawing finishes loading. */
  constructor(maxAnisotropy: number, onChange: () => void, options: FactoryOptions = {}) {
    this.maxAnisotropy = maxAnisotropy;
    this.onChange = onChange;
    this.quality = options.quality ?? 'high';
    this.environment = options.environment ?? null;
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

  /** The surface a drawing lies on: the plastic of a breadboard, or the solder mask of a board. */
  private decalMaterial(part: LoadedPart): THREE.MeshStandardMaterial {
    const map = this.drawingTexture(part);
    const common = { map, transparent: true, alphaTest: 0.02 };
    const reflections =
      this.environment === null ? {} : { envMap: this.environment, envMapIntensity: 0.5 };
    if (part.definition.model.kind === 'breadboard' && this.quality === 'high') {
      // The holes sink into the board; a relief worked out for every pixel of it.
      const holes = holeRelief(part);
      this.owned.add(holes);
      return new THREE.MeshStandardMaterial({
        ...common,
        ...reflections,
        roughness: 0.62,
        bumpMap: holes,
        bumpScale: 3,
      });
    }
    return this.quality === 'high'
      ? new THREE.MeshPhysicalMaterial({
          ...common,
          ...reflections,
          roughness: 0.45,
          clearcoat: 0.3,
          clearcoatRoughness: 0.35,
        })
      : new THREE.MeshStandardMaterial({ ...common, ...reflections, roughness: 0.55 });
  }

  private glowTexture(): THREE.Texture {
    if (this.glowMap === undefined) {
      this.glowMap = glowTexture();
      this.owned.add(this.glowMap);
    }
    return this.glowMap;
  }

  private build(part: LoadedPart): PartTemplate {
    const { visual } = part.definition;
    const context: BuildContext = {
      halfWidth: visual.widthMm / 2,
      halfHeight: visual.heightMm / 2,
      materials: new Map(),
      quality: this.quality,
      environment: this.environment,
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
      const material = this.decalMaterial(part);
      this.owned.add(material);
      const decal = new THREE.Mesh(
        new THREE.PlaneGeometry(visual.widthMm, visual.heightMm),
        material,
      );
      decal.rotation.x = -Math.PI / 2;
      decal.position.y = drawingZ + DECAL_LIFT_MM;
      decal.userData.decal = true;
      // Drawn before the shadows that fall on it, see `contactShadowMesh`.
      decal.renderOrder = -2;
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

    // What only adds to the picture comes last, so that nothing above counts it as solid.
    const shadow = contactShadowMesh(solids, context);
    if (shadow !== undefined) {
      this.owned.add(shadow.geometry);
      this.owned.add(shadow.material);
      if (shadow.material.map !== null) this.owned.add(shadow.material.map);
      markEffect(shadow);
      object.add(shadow);
    }
    for (const source of model === undefined ? [] : lightSources(model)) {
      const glow = buildGlow(
        source,
        toScene([source.center[0], source.center[1], source.center[2]], context),
        this.glowTexture(),
      );
      glow.userData.lightOf = source.solidIds[0];
      glow.traverse((child) => {
        const mesh = meshOf(child);
        if (mesh !== undefined) this.owned.add(mesh.geometry);
      });
      markEffect(glow);
      object.add(glow);
    }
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
   * change them per instance, and so does the glow of each of its lamps.
   */
  instantiate(part: LoadedPart): THREE.Group {
    const object = this.template(part).object.clone(true);
    object.traverse((child) => {
      const own =
        child.userData.solidId !== undefined || child.parent?.userData.lightOf !== undefined;
      if (!own) return;
      if (child instanceof THREE.Mesh || child instanceof THREE.Sprite) {
        const material: unknown = child.material;
        if (!(material instanceof THREE.Material)) return;
        const copy = material.clone();
        this.owned.add(copy);
        child.material = copy;
      }
    });
    return object;
  }

  /** A see-through copy of the part, for showing where it would land. */
  ghost(part: LoadedPart): THREE.Group {
    const object = this.template(part).object.clone(true);
    // Something in hand casts no shadow and gives no light.
    const effects: THREE.Object3D[] = [];
    for (const child of object.children) if (child.userData.effect === true) effects.push(child);
    for (const effect of effects) object.remove(effect);
    const faded = new Map<THREE.Material, THREE.Material>();
    object.traverse((child) => {
      const mesh = meshOf(child);
      if (mesh === undefined) return;
      const original = materialOf(mesh);
      let material = faded.get(original);
      if (material === undefined) {
        material = original.clone();
        // A lens that lets light through is drawn in a pass of its own; faded, it is plain.
        if (material instanceof THREE.MeshPhysicalMaterial) material.transmission = 0;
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
    this.glowMap = undefined;
  }
}

/** Raised everywhere but in the holes, which sink in with a chamfered rim. */
const HOLE_PX_PER_MM = 8;
const HOLE_MM = 1;
const CHAMFER_MM = 0.3;

/**
 * A height map of a breadboard's top for the bump of its surface: a hole at every one of
 * its pins, which are its holes. Light then catches the far rim of each and the near one
 * falls in shade, as it does on a real board.
 */
function holeRelief(part: LoadedPart): THREE.DataTexture {
  const { widthMm, heightMm } = part.definition.visual;
  const width = Math.max(2, Math.round(widthMm * HOLE_PX_PER_MM));
  const height = Math.max(2, Math.round(heightMm * HOLE_PX_PER_MM));
  const depth = new Float32Array(width * height);
  const half = HOLE_MM / 2;
  const reach = Math.ceil((half + CHAMFER_MM) * HOLE_PX_PER_MM) + 1;
  for (const pin of part.definition.pins) {
    const cx = pin.position.x * HOLE_PX_PER_MM;
    const cy = pin.position.y * HOLE_PX_PER_MM;
    for (let y = Math.floor(cy) - reach; y <= Math.ceil(cy) + reach; y++) {
      if (y < 0 || y >= height) continue;
      for (let x = Math.floor(cx) - reach; x <= Math.ceil(cx) + reach; x++) {
        if (x < 0 || x >= width) continue;
        // Distance outside the square hole, mm: 0 inside it.
        const dx = Math.max(0, Math.abs((x + 0.5 - cx) / HOLE_PX_PER_MM) - half);
        const dy = Math.max(0, Math.abs((y + 0.5 - cy) / HOLE_PX_PER_MM) - half);
        const outside = Math.hypot(dx, dy);
        const sunk = Math.max(0, 1 - outside / CHAMFER_MM);
        const i = y * width + x;
        depth[i] = Math.max(depth[i] ?? 0, sunk);
      }
    }
  }
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    // Texture rows run from the bottom of the drawing up.
    const row = height - 1 - y;
    for (let x = 0; x < width; x++) {
      const value = Math.round(255 * (1 - (depth[y * width + x] ?? 0)));
      const i = (row * width + x) * 4;
      data[i] = value;
      data[i + 1] = value;
      data[i + 2] = value;
      data[i + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, width, height);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

/** How far above the surface the contact shadow lies: over a drawing, under everything else. */
const CONTACT_LIFT_MM = 0.06;

/** The soft shadow where a part meets its surface, as a textured square lying on it. */
function contactShadowMesh(
  solids: readonly Solid[],
  context: BuildContext,
): THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> | undefined {
  const shadow = contactShadow(solids);
  if (shadow === null) return undefined;
  const data = new Uint8Array(shadow.width * shadow.height * 4);
  for (let y = 0; y < shadow.height; y++) {
    // Row 0 of the shadow is at the back of the part; row 0 of a texture is at its bottom.
    const row = shadow.height - 1 - y;
    for (let x = 0; x < shadow.width; x++) {
      data[(row * shadow.width + x) * 4 + 3] = shadow.alpha[y * shadow.width + x] ?? 0;
    }
  }
  const texture = new THREE.DataTexture(data, shadow.width, shadow.height);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(shadow.widthMm, shadow.heightMm),
    new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -4,
    }),
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(
    shadow.minX + shadow.widthMm / 2 - context.halfWidth,
    CONTACT_LIFT_MM,
    shadow.minY + shadow.heightMm / 2 - context.halfHeight,
  );
  // After the drawings it falls on, before anything see-through above it.
  mesh.renderOrder = -1;
  return mesh;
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
    if (child.userData.lightOf !== undefined) {
      // A burnt lamp gives no light, whatever the simulation goes on saying.
      child.userData.dark = burnt;
      if (burnt) child.visible = false;
      return;
    }
    const mesh = meshOf(child);
    if (mesh === undefined || mesh.userData.decal === true || mesh.userData.effect === true) return;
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
    // Soot is no lens: a binding that still drives it keeps it soot.
    soot.userData = { ...material.userData, lens: false };
    soot.emissive.setScalar(0);
    soot.emissiveIntensity = 0;
    soot.roughness = 0.95;
    soot.opacity = Math.max(material.opacity, 0.96);
    if (soot instanceof THREE.MeshPhysicalMaterial) {
      // Charred epoxy neither shines nor lets light through.
      soot.transmission = 0;
      soot.clearcoat = 0;
    }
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

/** Emissive intensity of a glowing surface, and of a glowing lens, at full brightness. */
const SURFACE_GLOW = 1.8;
const LENS_GLOW = 1;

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
            if (material.userData.lens === true) {
              // A lens glows through its whole body, in the pure colour of its light. What
              // it shows of the room (its surface, the board behind it) fades as it lights
              // up; mixed in, that would wash its colour out to pink.
              const base = new THREE.Color(material.userData.color as number);
              const { h } = base.getHSL({ h: 0, s: 0, l: 0 });
              material.emissive.setHSL(h, 1, 0.5);
              material.emissiveIntensity = LENS_GLOW * level;
              material.color.copy(base).multiplyScalar(1 - 0.7 * level);
              if (material instanceof THREE.MeshPhysicalMaterial) {
                material.transmission = 1 - 0.85 * level;
              }
            } else {
              material.emissive.copy(material.color);
              material.emissiveIntensity = SURFACE_GLOW * level;
            }
          } else {
            material.opacity = level;
            material.transparent = level < 1;
            solid.visible = level > 0.004;
          }
        });
        if (binding.property === 'emissive') {
          for (const glow of solid.parent?.children ?? []) {
            if (glow.userData.lightOf === binding.solid)
              setGlow(glow, Math.min(1, Math.max(0, number)));
          }
        }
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
