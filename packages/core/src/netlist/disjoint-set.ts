/**
 * Union-find over string keys, with path compression and union by rank.
 * Used to merge pins into nets and circuit nodes into islands.
 */
export class DisjointSet {
  private readonly parent = new Map<string, string>();
  private readonly rank = new Map<string, number>();

  /** Registers a key as its own set. Does nothing when the key is already known. */
  add(key: string): void {
    if (!this.parent.has(key)) {
      this.parent.set(key, key);
      this.rank.set(key, 0);
    }
  }

  has(key: string): boolean {
    return this.parent.has(key);
  }

  get size(): number {
    return this.parent.size;
  }

  /** Representative of the set containing `key`. An unknown key is registered first. */
  find(key: string): string {
    this.add(key);
    let root = key;
    for (let next = this.parent.get(root); next !== undefined && next !== root;) {
      root = next;
      next = this.parent.get(root);
    }
    // Path compression: point every key on the walked path straight at the root.
    let current = key;
    while (current !== root) {
      const next = this.parent.get(current) ?? root;
      this.parent.set(current, root);
      current = next;
    }
    return root;
  }

  /** Merges the sets of `a` and `b`. Returns false when they were already one set. */
  union(a: string, b: string): boolean {
    const rootA = this.find(a);
    const rootB = this.find(b);
    if (rootA === rootB) return false;
    const rankA = this.rank.get(rootA) ?? 0;
    const rankB = this.rank.get(rootB) ?? 0;
    if (rankA < rankB) {
      this.parent.set(rootA, rootB);
    } else {
      this.parent.set(rootB, rootA);
      if (rankA === rankB) this.rank.set(rootA, rankA + 1);
    }
    return true;
  }

  connected(a: string, b: string): boolean {
    return this.find(a) === this.find(b);
  }

  /** Every set, keyed by its representative, members in registration order. */
  groups(): Map<string, string[]> {
    const result = new Map<string, string[]>();
    for (const key of this.parent.keys()) {
      const root = this.find(key);
      const members = result.get(root);
      if (members === undefined) {
        result.set(root, [key]);
      } else {
        members.push(key);
      }
    }
    return result;
  }
}
