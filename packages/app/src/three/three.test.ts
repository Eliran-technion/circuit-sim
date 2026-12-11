import type { LoadedPart } from '@circuit-sim/parts';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { catalogByCategory, lookupPart } from '../library/catalog.ts';
import { FLAT_BLOCK_HEIGHT_MM, PartFactory, meshOf, seatHeight, topHeight } from './part-model.ts';
import { wireLift, wirePath } from './wire-path.ts';

const parts: LoadedPart[] = [...catalogByCategory().values()].flat().map((entry) => entry.part);

function mustLookup(partId: string): LoadedPart {
  const part = lookupPart(partId);
  if (part === undefined) throw new Error(`no part ${partId}`);
  return part;
}

function meshesOf(object: THREE.Object3D): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  object.traverse((child) => {
    const mesh = meshOf(child);
    if (mesh !== undefined) meshes.push(mesh);
  });
  return meshes;
}

/** The box around an object, in the frame of the object itself. */
function boxOf(object: THREE.Object3D): THREE.Box3 {
  object.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(object);
}

describe('3D model of a part', () => {
  const factory = new PartFactory(1, () => undefined);

  it.each(parts.map((part) => [part.definition.id, part] as const))(
    '%s: is built from its solids, centred on its drawing, with no broken geometry',
    (_, part) => {
      const { visual } = part.definition;
      const object = factory.instantiate(part);
      const meshes = meshesOf(object);

      expect(meshes.length).toBeGreaterThanOrEqual(visual.model3d?.solids.length ?? 1);
      for (const mesh of meshes) {
        const positions = mesh.geometry.getAttribute('position').array;
        expect(positions.length).toBeGreaterThan(0);
        expect(Array.from(positions).every(Number.isFinite)).toBe(true);
      }

      // Seen from above, the model stays within a small margin of the part's drawing...
      const box = boxOf(object);
      const margin = 1.5;
      expect(box.min.x).toBeGreaterThanOrEqual(-visual.widthMm / 2 - margin);
      expect(box.max.x).toBeLessThanOrEqual(visual.widthMm / 2 + margin);
      expect(box.min.z).toBeGreaterThanOrEqual(-visual.heightMm / 2 - margin);
      expect(box.max.z).toBeLessThanOrEqual(visual.heightMm / 2 + margin);
      // ...and rises to the height the part says it has.
      expect(box.max.y).toBeCloseTo(
        topHeight(part.definition) + (visual.model3d?.drawingZ === undefined ? 0 : 0.03),
        1,
      );
    },
  );

  it('puts a lead of the model at every pin, in the scene frame', () => {
    // LED: anode 1.27 mm left of the centre of the drawing, lead going down into the board.
    const led = factory.instantiate(mustLookup('led-5mm-red'));
    const box = boxOf(led);

    expect(box.min.y).toBeLessThan(-2.5);
    const leads = meshesOf(led).filter((mesh) => new THREE.Box3().setFromObject(mesh).min.y < -2.5);
    const xs = leads.map((mesh) => mesh.getWorldPosition(new THREE.Vector3()).x);
    expect(Math.min(...xs)).toBeCloseTo(-1.27, 2);
    expect(Math.max(...xs)).toBeCloseTo(1.27, 2);
  });

  it('lays a cylinder along the axis its solid names', () => {
    // The resistor body lies along x: longer than it is tall or deep.
    const size = boxOf(factory.instantiate(mustLookup('resistor'))).getSize(new THREE.Vector3());

    expect(size.x).toBeGreaterThan(10);
    expect(size.z).toBeLessThan(3.5);
  });

  it('carries the 2D drawing on top of a breadboard, where parts are seated', () => {
    const board = mustLookup('breadboard-half');
    const decals = meshesOf(factory.instantiate(board)).filter(
      (mesh) => mesh.userData.decal === true,
    );

    expect(decals).toHaveLength(1);
    expect(decals[0]?.position.y).toBeCloseTo(8.53, 6);
    expect(seatHeight(board.definition)).toBe(8.5);
    expect((decals[0]?.material as THREE.MeshStandardMaterial).map).toBeInstanceOf(THREE.Texture);
  });

  it('shares shapes between instances but gives bound solids a material of their own', () => {
    const part = mustLookup('led-5mm-red');
    const a = meshesOf(factory.instantiate(part));
    const b = meshesOf(factory.instantiate(part));
    const dome = (meshes: THREE.Mesh[]) => meshes.find((mesh) => mesh.userData.solidId === 'dome');
    const lead = (meshes: THREE.Mesh[]) =>
      meshes.find((mesh) => mesh.userData.solidId === undefined);

    expect(dome(a)?.geometry).toBe(dome(b)?.geometry);
    expect(dome(a)?.material).not.toBe(dome(b)?.material);
    expect(lead(a)?.material).toBe(lead(b)?.material);
  });

  it('makes the part in hand see-through and shadowless', () => {
    const ghost = meshesOf(factory.ghost(mustLookup('resistor')));

    expect(ghost.length).toBeGreaterThan(0);
    for (const mesh of ghost) {
      const material = mesh.material as THREE.Material;
      expect(material.transparent).toBe(true);
      expect(material.opacity).toBeLessThan(0.6);
      expect(mesh.castShadow).toBe(false);
    }
  });

  it('stands a part with no 3D description in as a flat block carrying its drawing', () => {
    const resistor = mustLookup('resistor');
    const { model3d: _, ...visual } = resistor.definition.visual;
    const flat: LoadedPart = {
      ...resistor,
      definition: { ...resistor.definition, id: 'flat-test', visual },
    };

    const object = factory.instantiate(flat);
    const box = boxOf(object);

    expect(topHeight(flat.definition)).toBe(FLAT_BLOCK_HEIGHT_MM);
    expect(box.min.y).toBeCloseTo(0, 6);
    expect(box.getSize(new THREE.Vector3()).x).toBeCloseTo(visual.widthMm, 6);
    expect(meshesOf(object).some((mesh) => mesh.userData.decal === true)).toBe(true);
  });
});

describe('route of a wire in the air', () => {
  it('starts and ends on its pins, at their heights', () => {
    const path = wirePath(
      [
        { x: 0, y: 0 },
        { x: 30, y: 0 },
      ],
      8.5,
      0,
    );

    expect(path[0]).toEqual({ x: 0, y: 0, height: 8.5 });
    const last = path[path.length - 1];
    expect(last?.x).toBeCloseTo(30, 9);
    expect(last?.height).toBeCloseTo(0, 9);
  });

  it('arches over: highest in the middle, by more for a longer wire, within limits', () => {
    const top = (length: number): number =>
      Math.max(
        ...wirePath(
          [
            { x: 0, y: 0 },
            { x: length, y: 0 },
          ],
          0,
          0,
        ).map((point) => point.height),
      );

    expect(top(5)).toBeCloseTo(wireLift(5), 6);
    expect(top(5)).toBe(3.5);
    expect(top(40)).toBeCloseTo(9.7, 6);
    expect(top(400)).toBe(12);
    expect(top(40)).toBeGreaterThan(top(10));
  });

  it('leaves each end steeply, like a jumper pushed into a hole', () => {
    const path = wirePath(
      [
        { x: 0, y: 0 },
        { x: 20, y: 0 },
      ],
      0,
      0,
    );
    const second = path[1];

    // The first step rises much more than it travels.
    expect((second?.height ?? 0) / (second?.x ?? 1)).toBeGreaterThan(3);
  });

  it('follows the bends of the 2D route exactly, seen from above', () => {
    const route = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 20 },
    ];
    const path = wirePath(route, 0, 0);

    for (const bend of route) {
      expect(path.some((point) => point.x === bend.x && point.y === bend.y)).toBe(true);
    }
    // Every sample lies on one of the two legs.
    for (const point of path) {
      const onFirstLeg = Math.abs(point.y) < 1e-9 && point.x >= 0 && point.x <= 10;
      const onSecondLeg = Math.abs(point.x - 10) < 1e-9 && point.y >= 0 && point.y <= 20;
      expect(onFirstLeg || onSecondLeg).toBe(true);
    }
    // And they come in order along the route.
    const along = path.map((point) => point.x + point.y);
    expect([...along].sort((a, b) => a - b)).toEqual(along);
  });

  it('copes with a route that goes nowhere', () => {
    expect(wirePath([], 0, 0)).toEqual([]);
    expect(wirePath([{ x: 1, y: 2 }], 3, 3)).toEqual([{ x: 1, y: 2, height: 3 }]);
    expect(
      wirePath(
        [
          { x: 1, y: 2 },
          { x: 1, y: 2 },
        ],
        3,
        3,
      ),
    ).toEqual([{ x: 1, y: 2, height: 3 }]);
  });
});
