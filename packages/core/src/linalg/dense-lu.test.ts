import { describe, expect, it } from 'vitest';
import { DenseLu } from './dense-lu.ts';

function solve(matrix: number[][], rhs: number[]): { x: number[]; status: number } {
  const n = rhs.length;
  const lu = new DenseLu();
  const status = lu.factor(Float64Array.from(matrix.flat()), n);
  const x = Float64Array.from(rhs);
  if (status < 0) lu.solve(x);
  return { x: [...x], status };
}

function multiply(matrix: number[][], x: number[]): number[] {
  return matrix.map((row) => row.reduce((sum, value, j) => sum + value * (x[j] ?? 0), 0));
}

describe('DenseLu', () => {
  it('solves a small system exactly', () => {
    const { x, status } = solve(
      [
        [2, 1],
        [1, 3],
      ],
      [3, 5],
    );

    expect(status).toBe(-1);
    expect(x[0]).toBeCloseTo(0.8, 14);
    expect(x[1]).toBeCloseTo(1.4, 14);
  });

  it('pivots when the diagonal is zero, as in every voltage-source row', () => {
    // MNA of a 5 V source across 1 kΩ: unknowns [v, i].
    const { x, status } = solve(
      [
        [1e-3, 1],
        [1, 0],
      ],
      [0, 5],
    );

    expect(status).toBe(-1);
    expect(x[0]).toBeCloseTo(5, 12);
    expect(x[1]).toBeCloseTo(-5e-3, 15);
  });

  it('solves a badly scaled system, as gmin next to large conductances produces', () => {
    const matrix = [
      [1e3 + 1e-12, -1e3, 0],
      [-1e3, 1e3 + 1e-3, -1e-3],
      [0, -1e-3, 1e-3 + 1e-12],
    ];
    const expected = [1, 2, 3];
    const { x, status } = solve(matrix, multiply(matrix, expected));

    expect(status).toBe(-1);
    // The residual is small even though the matrix is nearly singular.
    const residual = multiply(matrix, x).map(
      (value, i) => value - (multiply(matrix, expected)[i] ?? 0),
    );
    for (const value of residual) expect(Math.abs(value)).toBeLessThan(1e-9);
  });

  it('solves a random 40 x 40 system to machine precision', () => {
    // A fixed linear congruential generator keeps the test deterministic.
    let seed = 12345;
    const random = (): number => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296 - 0.5;
    };
    const n = 40;
    const matrix = Array.from({ length: n }, (_, i) =>
      Array.from({ length: n }, (_, j) => random() + (i === j ? 5 : 0)),
    );
    const expected = Array.from({ length: n }, () => random() * 10);
    const { x, status } = solve(matrix, multiply(matrix, expected));

    expect(status).toBe(-1);
    x.forEach((value, i) => {
      expect(value).toBeCloseTo(expected[i] ?? 0, 10);
    });
  });

  it('reuses one factorisation for several right-hand sides', () => {
    const lu = new DenseLu();
    lu.factor(Float64Array.from([4, 1, 2, 3]), 2);
    const first = Float64Array.from([5, 5]);
    const second = Float64Array.from([9, 8]);
    lu.solve(first);
    lu.solve(second);

    expect([...first]).toEqual([1, 1]);
    expect(second[0]).toBeCloseTo(1.9, 14);
    expect(second[1]).toBeCloseTo(1.4, 14);
  });

  it('does not modify the matrix it is given', () => {
    const matrix = Float64Array.from([0, 2, 3, 4]);
    new DenseLu().factor(matrix, 2);

    expect([...matrix]).toEqual([0, 2, 3, 4]);
  });

  it('reports which unknown has no pivot when two rows repeat', () => {
    const { status } = solve(
      [
        [1, 2, 3],
        [2, 4, 6],
        [1, 0, 1],
      ],
      [1, 2, 3],
    );

    expect(status).toBe(2);
  });

  it('reports an all-zero column', () => {
    const { status } = solve(
      [
        [1, 0],
        [1, 0],
      ],
      [1, 1],
    );

    expect(status).toBe(1);
  });

  it('accepts a legitimately tiny pivot, such as a node held only by gmin', () => {
    const { x, status } = solve(
      [
        [1e-12, 0],
        [0, 1],
      ],
      [1e-12, 2],
    );

    expect(status).toBe(-1);
    expect(x).toEqual([1, 2]);
  });

  it('treats a matrix containing NaN as singular rather than solving garbage', () => {
    const { status } = solve(
      [
        [Number.NaN, 1],
        [1, 1],
      ],
      [1, 1],
    );

    expect(status).toBeGreaterThanOrEqual(0);
  });

  it('handles an empty system', () => {
    const lu = new DenseLu();
    expect(lu.factor(new Float64Array(0), 0)).toBe(-1);
    expect(() => {
      lu.solve(new Float64Array(0));
    }).not.toThrow();
  });

  it('rejects a matrix that is too small for the stated size', () => {
    expect(() => new DenseLu().factor(new Float64Array(3), 2)).toThrow(RangeError);
  });
});
