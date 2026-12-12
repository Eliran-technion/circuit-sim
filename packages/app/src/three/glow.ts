import type { PartModel3d, Solid } from '@circuit-sim/parts';
import * as THREE from 'three';

/**
 * Light that a part gives off: an LED's halo, and the patch it lights on the board
 * under it (decision D128). Only the binding of the part file says how bright: the halo
 * is as strong as the solid's `emissive` value, which the simulation works out.
 */

/** A lamp of a part: the solids that glow with one expression, seen as one source. */
export interface LightSource {
  readonly expr: string;
  /** The solids that make it up; the first carries the glow. */
  readonly solidIds: readonly string[];
  /** Middle of the solids together, part-file millimetres. */
  readonly center: readonly [number, number, number];
  /** Largest extent of the solids together, mm. */
  readonly size: number;
  /** Height of their lowest point above the surface the part stands on, mm. */
  readonly bottom: number;
  readonly color: string;
}

/** Larger than this, a glowing solid is a backlit window, not a lamp, mm. */
const LAMP_SIZE_MM = 8;

/** A glow that follows a current or a voltage is light; one that follows anything else is not. */
const ELECTRICAL = /\b[IV]\s*\(/;

function extent(solid: Solid): [min: THREE.Vector3, max: THREE.Vector3] {
  const box = new THREE.Box3();
  switch (solid.shape) {
    case 'box': {
      const half = new THREE.Vector3(...solid.size).multiplyScalar(0.5);
      const reach =
        solid.rotate === undefined ? half : new THREE.Vector3().setScalar(half.length());
      box.setFromCenterAndSize(new THREE.Vector3(...solid.center), reach.multiplyScalar(2));
      break;
    }
    case 'cylinder': {
      const r = Math.max(solid.radius, solid.radiusTop ?? solid.radius);
      const axis = solid.axis ?? 'z';
      const size = new THREE.Vector3(
        axis === 'x' ? solid.height : 2 * r,
        axis === 'y' ? solid.height : 2 * r,
        axis === 'z' ? solid.height : 2 * r,
      );
      box.setFromCenterAndSize(new THREE.Vector3(...solid.center), size);
      break;
    }
    case 'sphere':
      box.setFromCenterAndSize(
        new THREE.Vector3(...solid.center),
        new THREE.Vector3().setScalar(2 * solid.radius),
      );
      break;
    case 'extrusion':
      for (const [x, y] of solid.outline) {
        box.expandByPoint(new THREE.Vector3(x, y, solid.base));
        box.expandByPoint(new THREE.Vector3(x, y, solid.base + solid.height));
      }
      break;
    case 'tube':
      for (const point of solid.path) box.expandByPoint(new THREE.Vector3(...point));
      box.expandByScalar(solid.radius);
      break;
  }
  return [box.min, box.max];
}

function luminance(color: string): number {
  const { r, g, b } = new THREE.Color(color);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The lamps of a part: small solids whose glow follows a current or a voltage. */
export function lightSources(model: PartModel3d): LightSource[] {
  const groups = new Map<string, string[]>();
  for (const binding of model.bindings ?? []) {
    if (binding.property !== 'emissive' || !ELECTRICAL.test(binding.expr)) continue;
    const ids = groups.get(binding.expr) ?? [];
    if (!ids.includes(binding.solid)) ids.push(binding.solid);
    groups.set(binding.expr, ids);
  }
  const sources: LightSource[] = [];
  for (const [expr, ids] of groups) {
    const solids = ids
      .map((id) => model.solids.find((solid) => solid.id === id))
      .filter((solid) => solid !== undefined);
    const first = solids[0];
    if (first === undefined) continue;
    const box = new THREE.Box3();
    for (const solid of solids) {
      const [min, max] = extent(solid);
      box.expandByPoint(min).expandByPoint(max);
    }
    const size = box.getSize(new THREE.Vector3());
    const largest = Math.max(size.x, size.y, size.z);
    if (largest > LAMP_SIZE_MM || luminance(first.color) < 0.04) continue;
    const center = box.getCenter(new THREE.Vector3());
    sources.push({
      expr,
      solidIds: solids.map((solid) => solid.id ?? ''),
      center: [center.x, center.y, center.z],
      size: largest,
      bottom: Math.max(0, box.min.z),
      color: first.color,
    });
  }
  return sources;
}

/** A soft round spot, bright in the middle: the picture of a halo, made once. */
export function glowTexture(): THREE.DataTexture {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const r = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) / (size / 2);
      // A bright core that falls off fast, over a wide faint skirt.
      const value = Math.max(0, 1 - r) ** 2 * 0.55 + Math.exp(-((r / 0.16) ** 2)) * 0.45;
      const i = (y * size + x) * 4;
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;
      data[i + 3] = Math.round(255 * Math.min(1, value));
    }
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/** How strong each piece of a glow is at full brightness. */
const HALO_STRENGTH = 0.7;
const POOL_STRENGTH = 0.45;

/**
 * Builds the glow of a lamp, in the frame of the part's object: centred on the lamp,
 * with its pool lying on the surface under it. Hidden until `setGlow` says otherwise.
 */
export function buildGlow(
  source: LightSource,
  scenePosition: THREE.Vector3,
  texture: THREE.Texture,
): THREE.Group {
  // On a white board, light added to the picture would only make white whiter: the glow
  // is laid over it in the lamp's own colour instead, as a camera sees a lit LED.
  const color = new THREE.Color(source.color);
  const group = new THREE.Group();
  group.position.copy(scenePosition);

  const halo = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: texture,
      color,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  const haloSize = Math.max(6, source.size * 3.2);
  halo.scale.set(haloSize, haloSize, 1);
  halo.userData.strength = HALO_STRENGTH;
  halo.renderOrder = 2;

  const pool = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({
      map: texture,
      color,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -8,
    }),
  );
  const poolSize = Math.max(8, source.size * 4.5);
  pool.scale.set(poolSize, poolSize, 1);
  pool.rotation.x = -Math.PI / 2;
  // On the surface the part stands on, just above its own contact shadow.
  pool.position.y = -scenePosition.y + 0.09;
  pool.userData.strength = POOL_STRENGTH;
  pool.renderOrder = 2;

  group.add(halo, pool);
  group.visible = false;
  return group;
}

/** Sets how bright a glow is, 0..1. A glow on a burnt part stays dark. */
export function setGlow(glow: THREE.Object3D, level: number): void {
  const lit = glow.userData.dark !== true && level > 0.01;
  glow.visible = lit;
  if (!lit) return;
  for (const child of glow.children) {
    const material = (child as THREE.Mesh | THREE.Sprite).material as THREE.Material | undefined;
    const strength = child.userData.strength as number | undefined;
    if (material !== undefined && strength !== undefined) {
      material.opacity = strength * Math.min(1, level);
    }
  }
}
