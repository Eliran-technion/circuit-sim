import type { PinRef } from '../issues.ts';
import { DisjointSet } from './disjoint-set.ts';

/** A connected set of pins (SPEC 5.1). */
export interface Net {
  /** The smallest pin key in the net: stable while that pin stays in it. */
  readonly id: string;
  /** Pin keys, sorted. */
  readonly pins: readonly string[];
}

/** Key of a pin inside a netlist, e.g. `R1.2`. Instance ids must not contain a dot. */
export function pinKey(ref: PinRef): string {
  return `${ref.instanceId}.${ref.pinId}`;
}

/** Inverse of {@link pinKey}: splits at the first dot. */
export function parsePinKey(key: string): PinRef {
  const dot = key.indexOf('.');
  if (dot <= 0 || dot === key.length - 1) {
    throw new RangeError(`"${key}" is not a pin key of the form "instance.pin".`);
  }
  return { instanceId: key.slice(0, dot), pinId: key.slice(dot + 1) };
}

function compareKeys(a: string, b: string): number {
  // Code-unit order: deterministic and independent of the machine's locale.
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Pins and the connections between them, resolved into nets (SPEC 6.1).
 *
 * A connection is anything that makes pins the same electrical node: a wire, a breadboard
 * strip, a header pass-through, a part's internal bus. Adding pins and connections updates
 * the nets incrementally; removing one marks the nets for a rebuild on the next query.
 */
export class Netlist {
  private readonly pins = new Set<string>();
  private readonly connections = new Map<string, readonly string[]>();
  private sets = new DisjointSet();
  private stale = false;
  private netCache: Net[] | null = null;
  private netIdByRoot: Map<string, string> | null = null;

  get pinCount(): number {
    return this.pins.size;
  }

  get connectionCount(): number {
    return this.connections.size;
  }

  hasPin(pin: string): boolean {
    return this.pins.has(pin);
  }

  addPin(pin: string): void {
    if (this.pins.has(pin)) return;
    this.pins.add(pin);
    this.sets.add(pin);
    this.invalidateCache();
  }

  /**
   * Removes a pin. Connections that still name it simply stop including it; the other
   * pins of such a connection stay joined.
   */
  removePin(pin: string): boolean {
    if (!this.pins.delete(pin)) return false;
    this.stale = true;
    this.invalidateCache();
    return true;
  }

  /** Joins two or more pins under a connection id (a wire id, a strip id, ...). */
  connect(connectionId: string, pins: readonly string[]): void {
    if (this.connections.has(connectionId)) {
      throw new RangeError(`Connection "${connectionId}" already exists.`);
    }
    if (pins.length < 2) {
      throw new RangeError(`Connection "${connectionId}" needs at least two pins.`);
    }
    for (const pin of pins) {
      if (!this.pins.has(pin)) {
        throw new RangeError(`Connection "${connectionId}" names the unknown pin "${pin}".`);
      }
    }
    this.connections.set(connectionId, [...pins]);
    if (!this.stale) this.unite(pins);
    this.invalidateCache();
  }

  disconnect(connectionId: string): boolean {
    if (!this.connections.delete(connectionId)) return false;
    this.stale = true;
    this.invalidateCache();
    return true;
  }

  /** True when the two pins are on the same net. */
  connected(a: string, b: string): boolean {
    this.requirePin(a);
    this.requirePin(b);
    this.refresh();
    return this.sets.connected(a, b);
  }

  /** Id of the net the pin belongs to. */
  netOf(pin: string): string {
    this.requirePin(pin);
    this.buildCache();
    const id = this.netIdByRoot?.get(this.sets.find(pin));
    if (id === undefined) throw new Error(`Internal error: pin "${pin}" has no net.`);
    return id;
  }

  /** Every net, including single-pin nets, sorted by id. */
  nets(): readonly Net[] {
    return this.buildCache();
  }

  private requirePin(pin: string): void {
    if (!this.pins.has(pin)) throw new RangeError(`Unknown pin "${pin}".`);
  }

  private unite(pins: readonly string[]): void {
    let first: string | undefined;
    for (const pin of pins) {
      if (!this.pins.has(pin)) continue;
      if (first === undefined) {
        first = pin;
      } else {
        this.sets.union(first, pin);
      }
    }
  }

  /** Rebuilds the union-find from scratch after a removal. */
  private refresh(): void {
    if (!this.stale) return;
    this.sets = new DisjointSet();
    for (const pin of this.pins) this.sets.add(pin);
    for (const pins of this.connections.values()) this.unite(pins);
    this.stale = false;
  }

  private invalidateCache(): void {
    this.netCache = null;
    this.netIdByRoot = null;
  }

  private buildCache(): Net[] {
    if (this.netCache !== null) return this.netCache;
    this.refresh();
    const nets: Net[] = [];
    const idByRoot = new Map<string, string>();
    for (const [root, members] of this.sets.groups()) {
      const pins = [...members].sort(compareKeys);
      const id = pins[0] ?? root;
      nets.push({ id, pins });
      idByRoot.set(root, id);
    }
    nets.sort((a, b) => compareKeys(a.id, b.id));
    this.netCache = nets;
    this.netIdByRoot = idByRoot;
    return nets;
  }
}
