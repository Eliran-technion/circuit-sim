/* eslint-disable @typescript-eslint/no-non-null-assertion -- typed-array reads inside loops whose bounds are checked by construction */

import type { MatrixPattern } from './sparse-lu.ts';

/** Solves A x = b for the square systems of modified nodal analysis. */
export interface LinearSolver {
  /**
   * Factors the n x n matrix given in row-major order. The input is not modified.
   * Returns -1 on success, or the index of the unknown whose pivot vanished.
   */
  factor(matrix: Float64Array, n: number, pattern?: MatrixPattern): number;
  /** Solves with the last factorisation, overwriting `rhs` with the solution. */
  solve(rhs: Float64Array): void;
}

/**
 * LU decomposition with partial pivoting on a dense matrix.
 *
 * A pivot counts as vanished only when it is exactly zero or not finite. Structural
 * causes of a singular system (loops of ideal sources, current sources without a return
 * path) are found by topology analysis before the numbers are ever factored; this check
 * is the last line of defence, so it must not misread a legitimately tiny pivot such as
 * a node held only by gmin.
 */
export class DenseLu implements LinearSolver {
  private lu = new Float64Array(0);
  private permutation = new Int32Array(0);
  private scratch = new Float64Array(0);
  private n = 0;

  factor(matrix: Float64Array, n: number): number {
    if (matrix.length < n * n) {
      throw new RangeError(`Matrix has ${matrix.length} entries, expected ${n * n}.`);
    }
    if (this.lu.length !== n * n) {
      this.lu = new Float64Array(n * n);
      this.permutation = new Int32Array(n);
      this.scratch = new Float64Array(n);
    }
    this.n = n;
    const lu = this.lu;
    const permutation = this.permutation;
    lu.set(n * n === matrix.length ? matrix : matrix.subarray(0, n * n));
    for (let i = 0; i < n; i++) permutation[i] = i;

    for (let k = 0; k < n; k++) {
      let pivotRow = k;
      let pivotSize = Math.abs(lu[k * n + k]!);
      for (let i = k + 1; i < n; i++) {
        const size = Math.abs(lu[i * n + k]!);
        if (size > pivotSize) {
          pivotSize = size;
          pivotRow = i;
        }
      }
      if (!(pivotSize > 0) || !Number.isFinite(pivotSize)) return k;

      if (pivotRow !== k) {
        const rowK = k * n;
        const rowP = pivotRow * n;
        for (let j = 0; j < n; j++) {
          const value = lu[rowK + j]!;
          lu[rowK + j] = lu[rowP + j]!;
          lu[rowP + j] = value;
        }
        const index = permutation[k]!;
        permutation[k] = permutation[pivotRow]!;
        permutation[pivotRow] = index;
      }

      const pivot = lu[k * n + k]!;
      for (let i = k + 1; i < n; i++) {
        const rowI = i * n;
        const factor = lu[rowI + k]! / pivot;
        if (factor === 0) continue;
        lu[rowI + k] = factor;
        const rowK = k * n;
        for (let j = k + 1; j < n; j++) {
          lu[rowI + j] = lu[rowI + j]! - factor * lu[rowK + j]!;
        }
      }
    }
    return -1;
  }

  solve(rhs: Float64Array): void {
    const n = this.n;
    const lu = this.lu;
    const y = this.scratch;
    // Forward substitution on the permuted right-hand side (L has a unit diagonal).
    for (let i = 0; i < n; i++) {
      let sum = rhs[this.permutation[i]!]!;
      const row = i * n;
      for (let j = 0; j < i; j++) sum -= lu[row + j]! * y[j]!;
      y[i] = sum;
    }
    // Back substitution.
    for (let i = n - 1; i >= 0; i--) {
      let sum = y[i]!;
      const row = i * n;
      for (let j = i + 1; j < n; j++) sum -= lu[row + j]! * y[j]!;
      y[i] = sum / lu[row + i]!;
    }
    rhs.set(n === y.length ? y : y.subarray(0, n), 0);
  }
}
