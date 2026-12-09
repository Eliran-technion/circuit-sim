import { describe, expect, it } from 'vitest';
import { DisjointSet } from './disjoint-set.ts';
import { Netlist, parsePinKey, pinKey } from './netlist.ts';

describe('DisjointSet', () => {
  it('starts with every key in its own set', () => {
    const sets = new DisjointSet();
    sets.add('a');
    sets.add('b');

    expect(sets.size).toBe(2);
    expect(sets.connected('a', 'b')).toBe(false);
    expect(sets.find('a')).toBe('a');
  });

  it('merges sets transitively', () => {
    const sets = new DisjointSet();
    expect(sets.union('a', 'b')).toBe(true);
    expect(sets.union('c', 'd')).toBe(true);
    expect(sets.connected('a', 'd')).toBe(false);
    expect(sets.union('b', 'c')).toBe(true);

    expect(sets.connected('a', 'd')).toBe(true);
    expect(sets.union('a', 'd')).toBe(false);
  });

  it('registers unknown keys on first use', () => {
    const sets = new DisjointSet();
    expect(sets.has('x')).toBe(false);
    expect(sets.find('x')).toBe('x');
    expect(sets.has('x')).toBe(true);
  });

  it('lists groups with members in registration order', () => {
    const sets = new DisjointSet();
    for (const key of ['a', 'b', 'c', 'd', 'e']) sets.add(key);
    sets.union('a', 'c');
    sets.union('e', 'c');

    const groups = [...sets.groups().values()];
    expect(groups).toHaveLength(3);
    expect(groups).toContainEqual(['a', 'c', 'e']);
    expect(groups).toContainEqual(['b']);
    expect(groups).toContainEqual(['d']);
  });

  it('stays correct on a long chain (path compression)', () => {
    const sets = new DisjointSet();
    for (let i = 1; i < 5000; i++) sets.union(`n${i - 1}`, `n${i}`);

    expect(sets.connected('n0', 'n4999')).toBe(true);
    expect(sets.groups().size).toBe(1);
  });
});

describe('pin keys', () => {
  it('round-trips a pin reference', () => {
    const ref = { instanceId: 'R1', pinId: '2' };
    expect(pinKey(ref)).toBe('R1.2');
    expect(parsePinKey('R1.2')).toEqual(ref);
  });

  it('splits at the first dot, so pin ids may contain dots and symbols', () => {
    expect(parsePinKey('V1.+')).toEqual({ instanceId: 'V1', pinId: '+' });
    expect(parsePinKey('U1.PB5.alt')).toEqual({ instanceId: 'U1', pinId: 'PB5.alt' });
  });

  it.each(['R1', '.2', 'R1.', ''])('rejects the malformed key %j', (key) => {
    expect(() => parsePinKey(key)).toThrow(RangeError);
  });
});

describe('Netlist', () => {
  function seriesCircuit(): Netlist {
    // V1(+) - R1 - R2 - V1(-), wired with three wires.
    const netlist = new Netlist();
    for (const pin of ['V1.+', 'V1.-', 'R1.1', 'R1.2', 'R2.1', 'R2.2']) netlist.addPin(pin);
    netlist.connect('w1', ['V1.+', 'R1.1']);
    netlist.connect('w2', ['R1.2', 'R2.1']);
    netlist.connect('w3', ['R2.2', 'V1.-']);
    return netlist;
  }

  it('groups wired pins into nets named after their smallest pin', () => {
    const nets = seriesCircuit().nets();

    expect(nets).toEqual([
      { id: 'R1.1', pins: ['R1.1', 'V1.+'] },
      { id: 'R1.2', pins: ['R1.2', 'R2.1'] },
      { id: 'R2.2', pins: ['R2.2', 'V1.-'] },
    ]);
  });

  it('keeps an unconnected pin as a net of one', () => {
    const netlist = new Netlist();
    netlist.addPin('LED1.A');

    expect(netlist.nets()).toEqual([{ id: 'LED1.A', pins: ['LED1.A'] }]);
    expect(netlist.netOf('LED1.A')).toBe('LED1.A');
  });

  it('joins many pins through one connection, like a breadboard strip', () => {
    const netlist = new Netlist();
    const holes = ['BB1.a1', 'BB1.b1', 'BB1.c1', 'BB1.d1', 'BB1.e1'];
    for (const hole of holes) netlist.addPin(hole);
    netlist.connect('BB1.strip1', holes);

    expect(netlist.nets()).toHaveLength(1);
    expect(netlist.connected('BB1.a1', 'BB1.e1')).toBe(true);
  });

  it('merges nets incrementally when a wire is added', () => {
    const netlist = seriesCircuit();
    expect(netlist.connected('V1.+', 'V1.-')).toBe(false);

    netlist.connect('short', ['V1.+', 'V1.-']);

    expect(netlist.connected('V1.+', 'V1.-')).toBe(true);
    expect(netlist.nets()).toHaveLength(2);
  });

  it('splits a net when a wire is removed', () => {
    const netlist = seriesCircuit();
    expect(netlist.disconnect('w2')).toBe(true);

    expect(netlist.connected('R1.2', 'R2.1')).toBe(false);
    expect(netlist.nets()).toHaveLength(4);
    expect(netlist.disconnect('w2')).toBe(false);
  });

  it('keeps pins joined by a second path when one wire is removed', () => {
    const netlist = seriesCircuit();
    netlist.connect('w2b', ['R1.2', 'R2.1']);
    netlist.disconnect('w2');

    expect(netlist.connected('R1.2', 'R2.1')).toBe(true);
  });

  it('drops a removed pin from its net but keeps the rest of the strip joined', () => {
    const netlist = new Netlist();
    for (const pin of ['BB1.a1', 'BB1.b1', 'BB1.c1']) netlist.addPin(pin);
    netlist.connect('strip', ['BB1.a1', 'BB1.b1', 'BB1.c1']);

    expect(netlist.removePin('BB1.a1')).toBe(true);

    expect(netlist.hasPin('BB1.a1')).toBe(false);
    expect(netlist.nets()).toEqual([{ id: 'BB1.b1', pins: ['BB1.b1', 'BB1.c1'] }]);
    expect(netlist.removePin('BB1.a1')).toBe(false);
  });

  it('gives the same nets regardless of the order things were added in', () => {
    const forward = seriesCircuit();
    const backward = new Netlist();
    for (const pin of ['R2.2', 'R2.1', 'R1.2', 'R1.1', 'V1.-', 'V1.+']) backward.addPin(pin);
    backward.connect('w3', ['V1.-', 'R2.2']);
    backward.connect('w2', ['R2.1', 'R1.2']);
    backward.connect('w1', ['R1.1', 'V1.+']);

    expect(backward.nets()).toEqual(forward.nets());
  });

  it('counts pins and connections', () => {
    const netlist = seriesCircuit();
    expect(netlist.pinCount).toBe(6);
    expect(netlist.connectionCount).toBe(3);
  });

  it('rejects a duplicate connection id', () => {
    const netlist = seriesCircuit();
    expect(() => {
      netlist.connect('w1', ['R1.1', 'R2.2']);
    }).toThrow('Connection "w1" already exists.');
  });

  it('rejects a connection to an unknown pin, naming it', () => {
    const netlist = seriesCircuit();
    expect(() => {
      netlist.connect('w9', ['R1.1', 'R9.1']);
    }).toThrow('Connection "w9" names the unknown pin "R9.1".');
  });

  it('rejects a connection with fewer than two pins', () => {
    const netlist = seriesCircuit();
    expect(() => {
      netlist.connect('w9', ['R1.1']);
    }).toThrow(RangeError);
  });

  it('rejects queries about unknown pins', () => {
    const netlist = seriesCircuit();
    expect(() => netlist.netOf('nope.1')).toThrow('Unknown pin "nope.1".');
    expect(() => netlist.connected('R1.1', 'nope.1')).toThrow(RangeError);
  });
});
