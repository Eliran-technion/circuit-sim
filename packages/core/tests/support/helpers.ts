import { expect } from 'vitest';
import type { Solver } from '../../src/index.ts';

/** Asserts |actual - expected| <= tolerance * |expected|. */
export function expectWithin(
  actual: number,
  expected: number,
  relativeTolerance: number,
  label = 'value',
): void {
  const error = Math.abs(actual - expected) / Math.abs(expected);
  expect(
    error,
    `${label}: got ${actual}, expected ${expected} (off by ${(error * 100).toPrecision(3)} %, allowed ${relativeTolerance * 100} %)`,
  ).toBeLessThanOrEqual(relativeTolerance);
}

/**
 * Root of a function that changes sign between `low` and `high`, by bisection.
 * The golden tests use it to solve a circuit's equation on their own, without any of the
 * engine's code, so the two answers can be compared.
 */
export function bisect(f: (x: number) => number, low: number, high: number): number {
  let a = low;
  let b = high;
  let fa = f(a);
  const fb = f(b);
  if (fa === 0) return a;
  if (fb === 0) return b;
  if (fa * fb > 0) throw new Error(`bisect: no sign change between ${low} and ${high}.`);
  for (let i = 0; i < 200; i++) {
    const middle = (a + b) / 2;
    const fm = f(middle);
    if (fm === 0 || b - a < 1e-15 * Math.max(1, Math.abs(middle))) return middle;
    if (fa * fm < 0) {
      b = middle;
    } else {
      a = middle;
      fa = fm;
    }
  }
  return (a + b) / 2;
}

export interface Sample {
  readonly time: number;
  readonly value: number;
}

/** Steps the solver to `until`, recording `probe()` after every accepted step. */
export function record(solver: Solver, until: number, probe: () => number): Sample[] {
  const samples: Sample[] = [{ time: solver.time, value: probe() }];
  while (solver.time < until) {
    if (!solver.step(until)) {
      throw new Error(
        `The solver stopped: ${solver.issues.map((issue) => issue.title).join('; ')}`,
      );
    }
    samples.push({ time: solver.time, value: probe() });
  }
  return samples;
}

/** Times at which the recorded signal crosses `level` going up, by linear interpolation. */
export function risingCrossings(samples: readonly Sample[], level: number): number[] {
  const times: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    const before = samples[i - 1];
    const after = samples[i];
    if (before === undefined || after === undefined) continue;
    if (before.value < level && after.value >= level) {
      const fraction = (level - before.value) / (after.value - before.value);
      times.push(before.time + fraction * (after.time - before.time));
    }
  }
  return times;
}

/** Mean spacing of a list of event times. */
export function meanPeriod(times: readonly number[]): number {
  const first = times[0];
  const last = times[times.length - 1];
  if (first === undefined || last === undefined || times.length < 2) {
    throw new Error(`Need at least two events to measure a period, got ${times.length}.`);
  }
  return (last - first) / (times.length - 1);
}
