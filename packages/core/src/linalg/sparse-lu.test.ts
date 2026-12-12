import { describe, expect, it } from 'vitest';
import { DenseLu } from './dense-lu.ts';
import { MatrixPattern, SparseLu } from './sparse-lu.ts';

/** A small deterministic generator, so a failure can be replayed. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

/** A sparse matrix shaped like a circuit's: a few neighbours a row, some zero diagonals. */
function circuitLike(n: number, seed: number): Float64Array {
  const next = random(seed);
  const matrix = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    if (next() < 0.8) matrix[i * n + i] = 1 + 10 * next();
    for (let k = 0; k < 3; k++) {
      const j = Math.floor(next() * n);
      const value = (next() - 0.5) * 20;
      matrix[i * n + j] = (matrix[i * n + j] ?? 0) + value;
      matrix[j * n + i] = (matrix[j * n + i] ?? 0) + value * (next() < 0.5 ? 1 : -1);
    }
  }
  return matrix;
}

function residual(matrix: Float64Array, n: number, x: Float64Array, rhs: Float64Array): number {
  let worst = 0;
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let j = 0; j < n; j++) sum += (matrix[i * n + j] ?? 0) * (x[j] ?? 0);
    worst = Math.max(worst, Math.abs(sum - (rhs[i] ?? 0)));
  }
  return worst;
}

describe('SparseLu', () => {
  it('solves what the dense factorisation solves, with or without a pattern', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const n = 2 + (seed % 40);
      const matrix = circuitLike(n, seed);
      const rhs = Float64Array.from({ length: n }, (_, i) => Math.sin(seed + i));
      const dense = new DenseLu();
      const denseStatus = dense.factor(matrix, n);

      const pattern = new MatrixPattern(n);
      for (let index = 0; index < n * n; index++) if (matrix[index] !== 0) pattern.mark(index);
      // A pattern may hold entries that are zero now: they must change nothing.
      pattern.mark(n * n - 1);
      for (const given of [pattern, undefined]) {
        const sparse = new SparseLu();
        const status = sparse.factor(matrix, n, given);
        expect(status < 0, `seed ${seed}`).toBe(denseStatus < 0);
        if (status >= 0) continue;
        const x = Float64Array.from(rhs);
        sparse.solve(x);
        const expected = Float64Array.from(rhs);
        dense.solve(expected);
        for (let i = 0; i < n; i++) {
          expect(x[i], `seed ${seed}, x${i}`).toBeCloseTo(expected[i] ?? Number.NaN, 6);
        }
        expect(residual(matrix, n, x, rhs)).toBeLessThan(1e-8);
      }
    }
  });

  it('pivots on the largest entry of a column, including a zero diagonal', () => {
    const matrix = Float64Array.from([0, 1, 1, 1e-12]);
    const lu = new SparseLu();
    expect(lu.factor(matrix, 2)).toBe(-1);
    const x = Float64Array.from([2, 3]);
    lu.solve(x);
    expect(x[0]).toBeCloseTo(3 - 2e-12, 12);
    expect(x[1]).toBeCloseTo(2, 12);
  });

  it('reports the unknown whose pivot vanished', () => {
    // The second column has nothing left once the first row is used: x1 is not determined.
    const matrix = Float64Array.from([1, 2, 0, 2, 4, 0, 0, 0, 3]);
    expect(new SparseLu().factor(matrix, 3)).toBe(1);
    expect(new DenseLu().factor(matrix, 3)).toBe(1);
    expect(new SparseLu().factor(Float64Array.from([1, Number.NaN, 0, 0]), 2)).toBe(1);
  });

  it('is reused across factorisations of different matrices of the same size', () => {
    const lu = new SparseLu();
    const n = 30;
    for (let seed = 1; seed <= 20; seed++) {
      const matrix = circuitLike(n, seed);
      if (lu.factor(matrix, n) >= 0) continue;
      const rhs = Float64Array.from({ length: n }, (_, i) => i - seed);
      const x = Float64Array.from(rhs);
      lu.solve(x);
      expect(residual(matrix, n, x, rhs)).toBeLessThan(1e-8);
    }
  });

  it('grows a pattern without repeating an entry', () => {
    const pattern = new MatrixPattern(100);
    for (let round = 0; round < 3; round++)
      for (let index = 0; index < 1000; index++) pattern.mark(index);
    expect(pattern.count).toBe(1000);
    expect([...pattern.entries.subarray(0, 3)]).toEqual([0, 1, 2]);
  });

  it('refuses a matrix too short for its size', () => {
    expect(() => new SparseLu().factor(new Float64Array(3), 2)).toThrow(RangeError);
  });
});
