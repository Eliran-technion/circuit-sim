import type { Point } from '@circuit-sim/sim';

/** A point of a wire in the air: bench position and height above the bench, mm. */
export interface WirePoint {
  readonly x: number;
  readonly y: number;
  readonly height: number;
}

/** How high a jumper wire of a given length arches above its ends, mm. */
export function wireLift(length: number): number {
  return Math.min(12, Math.max(3.5, 2.5 + 0.18 * length));
}

/**
 * The centre line of a jumper wire in 3D. Seen from above it follows exactly the route
 * the wire has in the 2D view (its two ends and the bends between them); in height it
 * leaves each end vertically and arches over, like a real jumper pushed into two holes.
 */
export function wirePath(
  route: readonly Point[],
  startHeight: number,
  endHeight: number,
): WirePoint[] {
  const first = route[0];
  if (first === undefined) return [];

  // Distance along the route at each of its points.
  const along: number[] = [0];
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1] ?? first;
    const b = route[i] ?? first;
    along.push((along[i - 1] ?? 0) + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const total = along[along.length - 1] ?? 0;
  if (total === 0) return [{ x: first.x, y: first.y, height: startHeight }];

  // Sample where the arch needs it (closer together near the ends, where it is steep)
  // and at every bend, so that the route is followed exactly.
  // An even number of steps, so that one sample is the very top of the arch.
  const steps = 2 * Math.min(32, Math.max(8, Math.ceil(total / 3)));
  const fractions = new Set<number>();
  for (let k = 0; k <= steps; k++) fractions.add((1 - Math.cos((Math.PI * k) / steps)) / 2);
  for (const distance of along) fractions.add(distance / total);

  const lift = wireLift(total);
  let segment = 1;
  return (
    [...fractions]
      .sort((a, b) => a - b)
      // A bend that falls almost on a sample would give two points on top of each other.
      .filter((fraction, index, all) => index === 0 || fraction - (all[index - 1] ?? 0) > 1e-6)
      .map((fraction) => {
        const distance = fraction * total;
        while (segment < route.length - 1 && (along[segment] ?? total) < distance) segment++;
        const a = route[segment - 1] ?? first;
        const b = route[segment] ?? first;
        const from = along[segment - 1] ?? 0;
        const span = (along[segment] ?? total) - from;
        const t = span === 0 ? 0 : (distance - from) / span;
        // Half an ellipse: vertical at both ends, level in the middle.
        const arch = Math.sqrt(Math.max(0, 1 - (2 * fraction - 1) ** 2));
        return {
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t,
          height: startHeight + (endHeight - startHeight) * fraction + lift * arch,
        };
      })
  );
}
