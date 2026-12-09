import type { CircuitElement } from './element.ts';

/**
 * The set of elements a solver works on. Elements can be added and removed while a
 * simulation runs (a wire is added, a part burns open); the solver notices through
 * `version` and renumbers its unknowns before the next step.
 *
 * A circuit belongs to one solver at a time: elements hold the positions of their
 * unknowns in that solver.
 */
export class Circuit implements Iterable<CircuitElement> {
  private readonly elements = new Map<string, CircuitElement>();
  private revision = 0;

  /** Increases on every structural change. */
  get version(): number {
    return this.revision;
  }

  get size(): number {
    return this.elements.size;
  }

  /** Adds an element and returns it, so it can be kept for probing and control. */
  add<T extends CircuitElement>(element: T): T {
    if (this.elements.has(element.id)) {
      throw new RangeError(`The circuit already has an element with id "${element.id}".`);
    }
    this.elements.set(element.id, element);
    this.revision += 1;
    return element;
  }

  remove(id: string): boolean {
    const removed = this.elements.delete(id);
    if (removed) this.revision += 1;
    return removed;
  }

  has(id: string): boolean {
    return this.elements.has(id);
  }

  get(id: string): CircuitElement | undefined {
    return this.elements.get(id);
  }

  [Symbol.iterator](): Iterator<CircuitElement> {
    return this.elements.values();
  }
}
