import type { LoadedPart, ScreenArea, Solid } from '@circuit-sim/parts';
import type { ScreenReading } from '@circuit-sim/sim';
import * as THREE from 'three';
import { paintScreen, screenKey } from '../editor/screen.ts';
import { topHeight } from './part-model.ts';

/** Height of the picture above the surface under it, so that it never sinks into it, mm. */
const LIFT_MM = 0.05;

/** Whether a solid covers a point of the drawing, seen from above; and how high its top is. */
function coverAt(solid: Solid, x: number, y: number): number | undefined {
  switch (solid.shape) {
    case 'box': {
      const [cx, cy, cz] = solid.center;
      const [sx, sy, sz] = solid.size;
      return Math.abs(x - cx) <= sx / 2 && Math.abs(y - cy) <= sy / 2 ? cz + sz / 2 : undefined;
    }
    case 'cylinder': {
      if ((solid.axis ?? 'z') !== 'z') return undefined;
      const [cx, cy, cz] = solid.center;
      return Math.hypot(x - cx, y - cy) <= Math.max(solid.radius, solid.radiusTop ?? 0)
        ? cz + solid.height / 2
        : undefined;
    }
    case 'extrusion': {
      const xs = solid.outline.map((point) => point[0]);
      const ys = solid.outline.map((point) => point[1]);
      return x >= Math.min(...xs) &&
        x <= Math.max(...xs) &&
        y >= Math.min(...ys) &&
        y <= Math.max(...ys)
        ? solid.base + solid.height
        : undefined;
    }
    case 'sphere':
    case 'tube':
      return undefined;
  }
}

/**
 * Height at which a screen lies in 3D: on the top of the highest solid under the middle
 * of its rectangle (the glass of an OLED, the window of an LCD), or on the top of the
 * part when no solid is there.
 */
export function screenHeight(part: LoadedPart, area: ScreenArea): number {
  const solids = part.definition.visual.model3d?.solids ?? [];
  const x = area.x + area.width / 2;
  const y = area.y + area.height / 2;
  const tops = solids
    .map((solid) => coverAt(solid, x, y))
    .filter((top): top is number => top !== undefined);
  return tops.length > 0 ? Math.max(...tops) : topHeight(part.definition);
}

/**
 * The screen of a part in the 3D view: the picture its script drew, as a texture on a
 * plane over the display's rectangle, without smoothing so that pixels stay square.
 * It belongs to one part instance and goes with it.
 */
export class ScreenPlane {
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private readonly canvas = document.createElement('canvas');
  private readonly texture: THREE.CanvasTexture;
  private shown: string | undefined;

  constructor(part: LoadedPart, area: ScreenArea) {
    const { visual } = part.definition;
    // The texture keeps one size for its whole life: that of the display.
    this.canvas.width = visual.display?.widthPx ?? 1;
    this.canvas.height = visual.display?.heightPx ?? 1;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = false;
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(area.width, area.height),
      new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, toneMapped: false }),
    );
    this.mesh.rotation.x = -Math.PI / 2;
    this.mesh.position.set(
      area.x + area.width / 2 - visual.widthMm / 2,
      screenHeight(part, area) + LIFT_MM,
      area.y + area.height / 2 - visual.heightMm / 2,
    );
    this.mesh.visible = false;
    this.mesh.castShadow = false;
    this.mesh.userData.decal = true;
  }

  /** Shows a picture, or nothing when the screen is dark. True when the view changed. */
  update(screen: ScreenReading | undefined): boolean {
    if (screen === undefined) {
      const changed = this.mesh.visible;
      this.mesh.visible = false;
      this.shown = undefined;
      return changed;
    }
    const key = screenKey(screen);
    if (key === this.shown) return false;
    if (!paintScreen(this.canvas, screen)) return false;
    this.texture.needsUpdate = true;
    this.mesh.visible = true;
    this.shown = key;
    return true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.texture.dispose();
  }
}
