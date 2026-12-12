/* eslint-disable @typescript-eslint/no-non-null-assertion -- typed-array reads inside loops whose bounds are checked by construction */
import type { LinearSolver } from './dense-lu.ts';

/**
 * Where a matrix can be nonzero: the entries anything has ever written. It only grows, so
 * one pattern serves every matrix the solver assembles for the same circuit.
 */
export class MatrixPattern {
  readonly n: number;
  private readonly marked: Uint8Array;
  private list: Int32Array;
  private size = 0;

  constructor(n: number) {
    this.n = n;
    this.marked = new Uint8Array(n * n);
    this.list = new Int32Array(Math.max(16, 4 * n));
  }

  /** Records that entry `index` (row * n + column) can be nonzero. */
  mark(index: number): void {
    if (this.marked[index] === 1) return;
    this.marked[index] = 1;
    if (this.size === this.list.length) {
      const longer = new Int32Array(this.list.length * 2);
      longer.set(this.list);
      this.list = longer;
    }
    this.list[this.size++] = index;
  }

  get count(): number {
    return this.size;
  }

  /** The marked entries, in the order they were first marked. */
  get entries(): Int32Array {
    return this.list;
  }
}

/**
 * LU decomposition with partial pivoting that visits only the entries that can be
 * nonzero (SPEC 6.5: the matrices of circuits are mostly zeros). Columns are eliminated
 * in their natural order and each pivot is the largest entry left in its column, the
 * rule of {@link DenseLu}; only the zeros are skipped. Fill-in is followed as it appears.
 *
 * Given a {@link MatrixPattern} the work per factorisation grows with the entries of the
 * factors, not with n²; without one, the pattern is read from the matrix first.
 */
export class SparseLu implements LinearSolver {
  private n = 0;
  /** The factors, in place, row-major and in the rows' own order (no rows are moved). */
  private values = new Float64Array(0);
  /** 1 where the factors have an entry, so fill-in is noticed once. */
  private structural = new Uint8Array(0);
  /** For each row, its columns with an entry: `n` slots a row. */
  private rowColumns = new Int32Array(0);
  private rowLength = new Int32Array(0);
  /** For each column, its rows with an entry: `n` slots a column. */
  private columnRows = new Int32Array(0);
  private columnLength = new Int32Array(0);
  /** The row chosen as pivot at each step, and the step at which each row was chosen. */
  private pivotRow = new Int32Array(0);
  private stepOf = new Int32Array(0);
  private scratch = new Float64Array(0);

  factor(matrix: Float64Array, n: number, pattern?: MatrixPattern): number {
    if (matrix.length < n * n) {
      throw new RangeError(`Matrix has ${matrix.length} entries, expected ${n * n}.`);
    }
    if (this.n !== n) this.allocate(n);
    else this.clear();
    const source = pattern?.n === n ? pattern : this.scan(matrix, n);

    const values = this.values;
    const structural = this.structural;
    const rowColumns = this.rowColumns;
    const rowLength = this.rowLength;
    const columnRows = this.columnRows;
    const columnLength = this.columnLength;
    const entries = source.entries;
    for (let e = 0; e < source.count; e++) {
      const index = entries[e]!;
      const row = (index / n) | 0;
      const column = index - row * n;
      structural[index] = 1;
      values[index] = matrix[index]!;
      rowColumns[row * n + rowLength[row]!] = column;
      rowLength[row]! += 1;
      columnRows[column * n + columnLength[column]!] = row;
      columnLength[column]! += 1;
    }

    const stepOf = this.stepOf;
    stepOf.fill(-1);
    for (let k = 0; k < n; k++) {
      // The pivot: the largest entry of column k among the rows not yet used.
      let pivot = -1;
      let pivotSize = 0;
      const rowsOfK = k * n;
      for (let c = 0; c < columnLength[k]!; c++) {
        const row = columnRows[rowsOfK + c]!;
        if (stepOf[row] !== -1) continue;
        const size = Math.abs(values[row * n + k]!);
        if (size > pivotSize) {
          pivotSize = size;
          pivot = row;
        }
      }
      if (pivot < 0 || !Number.isFinite(pivotSize)) return k;
      stepOf[pivot] = k;
      this.pivotRow[k] = pivot;

      const pivotBase = pivot * n;
      const pivotValue = values[pivotBase + k]!;
      for (let c = 0; c < columnLength[k]!; c++) {
        const row = columnRows[rowsOfK + c]!;
        if (stepOf[row] !== -1) continue;
        const rowBase = row * n;
        const factor = values[rowBase + k]! / pivotValue;
        values[rowBase + k] = factor;
        if (factor === 0) continue;
        for (let p = 0; p < rowLength[pivot]!; p++) {
          const column = rowColumns[pivotBase + p]!;
          if (column <= k) continue;
          const index = rowBase + column;
          if (structural[index] === 0) {
            // Fill-in: a new entry of the factors.
            structural[index] = 1;
            values[index] = 0;
            rowColumns[rowBase + rowLength[row]!] = column;
            rowLength[row]! += 1;
            columnRows[column * n + columnLength[column]!] = row;
            columnLength[column]! += 1;
          }
          values[index] = values[index]! - factor * values[pivotBase + column]!;
        }
      }
    }
    return -1;
  }

  solve(rhs: Float64Array): void {
    const n = this.n;
    const values = this.values;
    const y = this.scratch;
    // Forward substitution: L has a unit diagonal; row k of it is the pivot row of step k.
    for (let k = 0; k < n; k++) {
      const row = this.pivotRow[k]!;
      const base = row * n;
      let sum = rhs[row]!;
      for (let p = 0; p < this.rowLength[row]!; p++) {
        const column = this.rowColumns[base + p]!;
        if (column < k) sum -= values[base + column]! * y[column]!;
      }
      y[k] = sum;
    }
    // Back substitution, unknown by unknown: no columns were moved.
    for (let k = n - 1; k >= 0; k--) {
      const row = this.pivotRow[k]!;
      const base = row * n;
      let sum = y[k]!;
      for (let p = 0; p < this.rowLength[row]!; p++) {
        const column = this.rowColumns[base + p]!;
        if (column > k) sum -= values[base + column]! * y[column]!;
      }
      y[k] = sum / values[base + k]!;
    }
    rhs.set(n === y.length ? y : y.subarray(0, n), 0);
  }

  private allocate(n: number): void {
    this.n = n;
    this.values = new Float64Array(n * n);
    this.structural = new Uint8Array(n * n);
    this.rowColumns = new Int32Array(n * n);
    this.rowLength = new Int32Array(n);
    this.columnRows = new Int32Array(n * n);
    this.columnLength = new Int32Array(n);
    this.pivotRow = new Int32Array(n);
    this.stepOf = new Int32Array(n);
    this.scratch = new Float64Array(n);
  }

  /** Forgets the last factorisation, touching only the entries it had. */
  private clear(): void {
    const n = this.n;
    for (let row = 0; row < n; row++) {
      const base = row * n;
      for (let p = 0; p < this.rowLength[row]!; p++) {
        const index = base + this.rowColumns[base + p]!;
        this.structural[index] = 0;
        this.values[index] = 0;
      }
    }
    this.rowLength.fill(0);
    this.columnLength.fill(0);
  }

  /** The nonzero entries of a matrix given without a pattern. */
  private scan(matrix: Float64Array, n: number): MatrixPattern {
    const pattern = new MatrixPattern(n);
    for (let index = 0; index < n * n; index++) if (matrix[index] !== 0) pattern.mark(index);
    return pattern;
  }
}
