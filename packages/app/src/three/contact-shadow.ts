import type { Solid } from '@circuit-sim/parts';

/**
 * The soft dark patch under a part where it meets the surface it stands on: what the
 * lamp's shadow cannot give, light from all around being blocked near the contact
 * (ambient occlusion). Worked out once per kind of part from its solids, in plain
 * numbers, so it costs one textured square per part when drawn (decision D127).
 *
 * Frame: part-file millimetres, x and y as in the 2D drawing, z up from the surface.
 */

/** Above this height a solid no longer darkens the surface under it, mm. */
const REACH_MM = 3;
/** How dark the surface is right under a solid that rests on it, 0..1. */
const CORE_DARKNESS = 0.42;
/** How dark the wide, faint ring around the contact is, 0..1. */
const SPREAD_DARKNESS = 0.3;
const CORE_SIGMA_MM = 0.35;
const SPREAD_SIGMA_MM = 1.6;
/** Room left round the footprint for the blur to fade out in, mm. */
const MARGIN_MM = 3 * SPREAD_SIGMA_MM;
const MAX_PIXELS = 192;

/** A shape seen from above, with how strongly it darkens the surface (0..1). */
type Footprint =
  | { kind: 'rect'; x: number; y: number; hx: number; hy: number; angle: number; weight: number }
  | { kind: 'circle'; x: number; y: number; r: number; weight: number }
  | { kind: 'polygon'; points: readonly (readonly [number, number])[]; weight: number }
  | { kind: 'capsule'; ax: number; ay: number; bx: number; by: number; r: number; weight: number };

function weightAt(bottom: number): number {
  return Math.min(1, Math.max(0, 1 - Math.max(0, bottom) / REACH_MM));
}

/** What a solid presses onto the surface, or null when it is too high or invisible. */
export function footprintOf(solid: Solid): Footprint | null {
  if ((solid.opacity ?? 1) <= 0.05) return null;
  const angle = ((solid.rotate?.[2] ?? 0) * Math.PI) / 180;
  let footprint: Footprint;
  switch (solid.shape) {
    case 'box': {
      // Tipped about x or y, a box covers more ground: its bounding square is a fair guess.
      const tipped = (solid.rotate?.[0] ?? 0) !== 0 || (solid.rotate?.[1] ?? 0) !== 0;
      const half = tipped ? Math.max(...solid.size) / 2 : 0;
      footprint = {
        kind: 'rect',
        x: solid.center[0],
        y: solid.center[1],
        hx: tipped ? half : solid.size[0] / 2,
        hy: tipped ? half : solid.size[1] / 2,
        angle,
        weight: weightAt(solid.center[2] - (tipped ? half : solid.size[2] / 2)),
      };
      break;
    }
    case 'cylinder': {
      const r = Math.max(solid.radius, solid.radiusTop ?? solid.radius);
      const axis = solid.axis ?? 'z';
      if (axis === 'z') {
        footprint = {
          kind: 'circle',
          x: solid.center[0],
          y: solid.center[1],
          r,
          weight: weightAt(solid.center[2] - solid.height / 2),
        };
      } else {
        footprint = {
          kind: 'rect',
          x: solid.center[0],
          y: solid.center[1],
          hx: axis === 'x' ? solid.height / 2 : r,
          hy: axis === 'x' ? r : solid.height / 2,
          angle,
          weight: weightAt(solid.center[2] - r),
        };
      }
      break;
    }
    case 'sphere':
      footprint = {
        kind: 'circle',
        x: solid.center[0],
        y: solid.center[1],
        r: solid.radius,
        weight: weightAt(solid.center[2] - solid.radius),
      };
      break;
    case 'extrusion':
      footprint = { kind: 'polygon', points: solid.outline, weight: weightAt(solid.base) };
      break;
    case 'tube': {
      // Only the stretch nearest the surface counts: a lead going into a hole is a dot.
      const lowest = Math.min(...solid.path.map((point) => point[2])) - solid.radius;
      const low = solid.path.filter((point) => point[2] - solid.radius <= lowest + 0.5);
      const first = low[0] ?? solid.path[0];
      const last = low[low.length - 1] ?? first;
      if (first === undefined || last === undefined) return null;
      footprint = {
        kind: 'capsule',
        ax: first[0],
        ay: first[1],
        bx: last[0],
        by: last[1],
        r: solid.radius,
        weight: weightAt(lowest) * 0.6,
      };
      break;
    }
  }
  return footprint.weight > 0 ? footprint : null;
}

function bounds(footprint: Footprint): [number, number, number, number] {
  switch (footprint.kind) {
    case 'rect': {
      const c = Math.abs(Math.cos(footprint.angle));
      const s = Math.abs(Math.sin(footprint.angle));
      const ex = footprint.hx * c + footprint.hy * s;
      const ey = footprint.hx * s + footprint.hy * c;
      return [footprint.x - ex, footprint.y - ey, footprint.x + ex, footprint.y + ey];
    }
    case 'circle':
      return [
        footprint.x - footprint.r,
        footprint.y - footprint.r,
        footprint.x + footprint.r,
        footprint.y + footprint.r,
      ];
    case 'polygon': {
      const xs = footprint.points.map((point) => point[0]);
      const ys = footprint.points.map((point) => point[1]);
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    }
    case 'capsule':
      return [
        Math.min(footprint.ax, footprint.bx) - footprint.r,
        Math.min(footprint.ay, footprint.by) - footprint.r,
        Math.max(footprint.ax, footprint.bx) + footprint.r,
        Math.max(footprint.ay, footprint.by) + footprint.r,
      ];
  }
}

function covers(footprint: Footprint, x: number, y: number): boolean {
  switch (footprint.kind) {
    case 'rect': {
      const dx = x - footprint.x;
      const dy = y - footprint.y;
      const c = Math.cos(footprint.angle);
      const s = Math.sin(footprint.angle);
      return (
        Math.abs(dx * c + dy * s) <= footprint.hx && Math.abs(-dx * s + dy * c) <= footprint.hy
      );
    }
    case 'circle':
      return (x - footprint.x) ** 2 + (y - footprint.y) ** 2 <= footprint.r ** 2;
    case 'polygon': {
      let inside = false;
      const { points } = footprint;
      for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const [xi, yi] = points[i] ?? [0, 0];
        const [xj, yj] = points[j] ?? [0, 0];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    }
    case 'capsule': {
      const vx = footprint.bx - footprint.ax;
      const vy = footprint.by - footprint.ay;
      const length = vx * vx + vy * vy;
      const t =
        length === 0
          ? 0
          : Math.min(1, Math.max(0, ((x - footprint.ax) * vx + (y - footprint.ay) * vy) / length));
      const px = footprint.ax + t * vx - x;
      const py = footprint.ay + t * vy - y;
      return px * px + py * py <= footprint.r ** 2;
    }
  }
}

function blur(source: Float32Array, width: number, height: number, sigma: number): Float32Array {
  const radius = Math.max(1, Math.ceil(3 * sigma));
  const kernel: number[] = [];
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    const value = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel.push(value);
    sum += value;
  }
  const weights = kernel.map((value) => value / sum);
  const across = new Float32Array(source.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let total = 0;
      for (let k = -radius; k <= radius; k++) {
        const sx = x + k;
        if (sx >= 0 && sx < width)
          total += (source[y * width + sx] ?? 0) * (weights[k + radius] ?? 0);
      }
      across[y * width + x] = total;
    }
  }
  const result = new Float32Array(source.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let total = 0;
      for (let k = -radius; k <= radius; k++) {
        const sy = y + k;
        if (sy >= 0 && sy < height)
          total += (across[sy * width + x] ?? 0) * (weights[k + radius] ?? 0);
      }
      result[y * width + x] = total;
    }
  }
  return result;
}

/** The darkening under a part: one alpha value per pixel, row by row from the drawing's top. */
export interface ContactShadow {
  readonly width: number;
  readonly height: number;
  /** Darkness 0..255, `width × height` values; row 0 is at `minY`. */
  readonly alpha: Uint8Array;
  /** Part-file position of the shadow's top-left corner, and the size it covers, mm. */
  readonly minX: number;
  readonly minY: number;
  readonly widthMm: number;
  readonly heightMm: number;
}

/** The contact shadow of a part's solids, or null when nothing of it rests near the surface. */
export function contactShadow(solids: readonly Solid[]): ContactShadow | null {
  const footprints = solids.map(footprintOf).filter((footprint) => footprint !== null);
  if (footprints.length === 0) return null;
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const footprint of footprints) {
    const [x0, y0, x1, y1] = bounds(footprint);
    minX = Math.min(minX, x0);
    minY = Math.min(minY, y0);
    maxX = Math.max(maxX, x1);
    maxY = Math.max(maxY, y1);
  }
  minX -= MARGIN_MM;
  minY -= MARGIN_MM;
  maxX += MARGIN_MM;
  maxY += MARGIN_MM;
  const widthMm = maxX - minX;
  const heightMm = maxY - minY;
  const perMm = Math.min(10, MAX_PIXELS / Math.max(widthMm, heightMm));
  const width = Math.max(2, Math.round(widthMm * perMm));
  const height = Math.max(2, Math.round(heightMm * perMm));
  const pxX = widthMm / width;
  const pxY = heightMm / height;

  // Coverage, sampled four times per pixel so that small parts keep their shape.
  const coverage = new Float32Array(width * height);
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      let total = 0;
      for (const [sx, sy] of [
        [0.25, 0.25],
        [0.75, 0.25],
        [0.25, 0.75],
        [0.75, 0.75],
      ] as const) {
        const x = minX + (column + sx) * pxX;
        const y = minY + (row + sy) * pxY;
        let strongest = 0;
        for (const footprint of footprints) {
          if (footprint.weight > strongest && covers(footprint, x, y)) strongest = footprint.weight;
        }
        total += strongest;
      }
      coverage[row * width + column] = total / 4;
    }
  }

  const px = Math.min(pxX, pxY);
  const core = blur(coverage, width, height, Math.max(0.6, CORE_SIGMA_MM / px));
  const spread = blur(coverage, width, height, Math.max(1, SPREAD_SIGMA_MM / px));
  const alpha = new Uint8Array(width * height);
  for (let i = 0; i < alpha.length; i++) {
    const darkness =
      1 - (1 - CORE_DARKNESS * (core[i] ?? 0)) * (1 - SPREAD_DARKNESS * (spread[i] ?? 0));
    alpha[i] = Math.round(255 * Math.min(1, darkness));
  }
  return { width, height, alpha, minX, minY, widthMm, heightMm };
}
