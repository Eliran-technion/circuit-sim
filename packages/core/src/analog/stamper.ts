/* eslint-disable @typescript-eslint/no-non-null-assertion -- typed-array reads at indices the solver allocated */
import type { IterationStamper } from './types.ts';

/** Writes element stamps into a dense row-major matrix and a right-hand side. */
export class Stamper implements IterationStamper {
  private matrix: Float64Array = new Float64Array(0);
  private rhs: Float64Array = new Float64Array(0);
  private n = 0;

  /** Points the stamper at the arrays the next stamps go into. */
  target(matrix: Float64Array, rhs: Float64Array, n: number): void {
    this.matrix = matrix;
    this.rhs = rhs;
    this.n = n;
  }

  add(row: number, column: number, value: number): void {
    if (row < 0 || column < 0) return;
    const index = row * this.n + column;
    this.matrix[index] = this.matrix[index]! + value;
  }

  conductance(a: number, b: number, siemens: number): void {
    this.add(a, a, siemens);
    this.add(b, b, siemens);
    this.add(a, b, -siemens);
    this.add(b, a, -siemens);
  }

  addRhs(row: number, value: number): void {
    if (row < 0) return;
    this.rhs[row] = this.rhs[row]! + value;
  }

  current(from: number, to: number, amps: number): void {
    this.addRhs(from, -amps);
    this.addRhs(to, amps);
  }
}
