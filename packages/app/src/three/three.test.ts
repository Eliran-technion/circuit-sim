import type { LoadedPart } from '@circuit-sim/parts';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { catalogByCategory, lookupPart } from '../library/catalog.ts';
import {
  FLAT_BLOCK_HEIGHT_MM,
  PartFactory,
  applySolidBindings,
  meshOf,
  movableSolids,
  seatHeight,
  showBurnt,
  topHeight,
} from './part-model.ts';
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

describe('3D bindings', () => {
  const factory = new PartFactory(1, () => undefined);
  const live = (partId: string) => {
    const part = mustLookup(partId);
    const object = factory.instantiate(part);
    const solids = movableSolids(object);
    return {
      part,
      solids,
      solid: (id: string): THREE.Object3D => {
        const found = solids.get(id);
        if (found === undefined) throw new Error(`no solid ${id}`);
        return found;
      },
    };
  };
  const materialOf = (object: THREE.Object3D): THREE.MeshStandardMaterial =>
    meshesOf(object)[0]?.material as THREE.MeshStandardMaterial;

  it('makes an LED glow in its own colour, by the amount the binding says', () => {
    const led = live('led-5mm-red');
    const dome = materialOf(led.solid('dome'));
    expect(dome.emissiveIntensity).toBe(1);
    expect(dome.emissive.getHex()).toBe(0);

    applySolidBindings(led.solids, led.part, [0.5, 0.5]);
    expect(dome.emissive.getHexString()).toBe(dome.color.getHexString());
    expect(dome.emissiveIntensity).toBeCloseTo(0.9, 9);

    applySolidBindings(led.solids, led.part, [0, 0]);
    expect(dome.emissiveIntensity).toBe(0);
  });

  it('turns the pointer of a potentiometer about the knob, clockwise seen from above', () => {
    const pot = live('potentiometer');
    const pointer = pot.solid('pointer');
    const rest = pointer.position.clone();
    // At rest the pointer lies from the knob's centre towards the far side (scene -z).
    expect(rest.z).toBeLessThan(-0.7);

    applySolidBindings(pot.solids, pot.part, [90]);
    // A quarter turn clockwise seen from above: it now points to the right (scene +x).
    expect(pointer.position.x).toBeCloseTo(1.1, 6);
    expect(pointer.position.z).toBeCloseTo(-0.75, 6);
    expect(pointer.position.y).toBeCloseTo(rest.y, 9);

    applySolidBindings(pot.solids, pot.part, [0]);
    expect(pointer.position.distanceTo(rest)).toBeCloseTo(0, 9);
    expect(pointer.quaternion.angleTo(new THREE.Quaternion())).toBeCloseTo(0, 9);
  });

  it('pushes a button cap down and slides a switch along', () => {
    const button = live('push-button-6mm');
    const cap = button.solid('cap');
    const up = cap.position.y;
    applySolidBindings(button.solids, button.part, [-0.8]);
    expect(cap.position.y).toBeCloseTo(up - 0.8, 9);
    applySolidBindings(button.solids, button.part, [0]);
    expect(cap.position.y).toBeCloseTo(up, 9);

    const slide = live('slide-switch-spdt');
    const slider = slide.solid('slider');
    const left = slider.position.x;
    applySolidBindings(slide.solids, slide.part, [2.1]);
    expect(slider.position.x).toBeCloseTo(left + 2.1, 9);
  });

  it('spins the propeller of a motor and fades it into a blur', () => {
    const motor = live('motor-dc');
    const rotor = motor.solid('rotor');
    const blur = motor.solid('blur');
    expect(blur.visible).toBe(true);

    applySolidBindings(motor.solids, motor.part, [0, 1, 0]);
    expect(blur.visible).toBe(false);
    expect(materialOf(rotor).opacity).toBe(1);

    applySolidBindings(motor.solids, motor.part, [90, 0.25, 0.45]);
    // A quarter turn about the shaft: the blade that lay along x now lies along z.
    const along = new THREE.Vector3(1, 0, 0).applyQuaternion(rotor.quaternion);
    expect(Math.abs(along.z)).toBeCloseTo(1, 6);
    expect(rotor.position.y).toBeCloseTo(33.5, 6);
    expect(materialOf(rotor).opacity).toBe(0.25);
    expect(materialOf(rotor).transparent).toBe(true);
    expect(blur.visible).toBe(true);
    expect(materialOf(blur).opacity).toBe(0.45);
  });

  it('leaves other instances of the same part alone', () => {
    const first = live('led-5mm-red');
    const second = live('led-5mm-red');

    applySolidBindings(first.solids, first.part, [1, 1]);

    expect(materialOf(first.solid('dome')).emissiveIntensity).toBeCloseTo(1.8, 9);
    expect(materialOf(second.solid('dome')).emissive.getHex()).toBe(0);
  });
});

describe('a destroyed part (SPEC 11)', () => {
  const factory = new PartFactory(1, () => undefined);
  const colours = (object: THREE.Object3D): string[] =>
    meshesOf(object).map((mesh) =>
      (mesh.material as THREE.MeshStandardMaterial).color.getHexString(),
    );
  const brightness = (mesh: THREE.Mesh): number => {
    const { r, g, b } = (mesh.material as THREE.MeshStandardMaterial).color;
    return (r + g + b) / 3;
  };

  it('turns to soot, all but its metal leads, and no longer glows', () => {
    const part = mustLookup('led-5mm-red');
    const led = factory.instantiate(part);
    applySolidBindings(movableSolids(led), part, [1, 1]);
    const metal = meshesOf(led).filter(
      (mesh) => (mesh.material as THREE.MeshStandardMaterial).metalness > 0.5,
    );
    const leads = metal.map((mesh) => mesh.material);
    expect(metal.length).toBeGreaterThanOrEqual(2);

    showBurnt(led, true);

    for (const mesh of meshesOf(led)) {
      const material = mesh.material as THREE.MeshStandardMaterial;
      if (metal.includes(mesh)) continue;
      expect(brightness(mesh)).toBeLessThan(0.12);
      expect(material.emissiveIntensity).toBe(0);
      expect(material.opacity).toBeGreaterThan(0.95);
    }
    expect(metal.map((mesh) => mesh.material)).toEqual(leads);
    // The simulation says "no light" from now on, and that changes nothing.
    applySolidBindings(movableSolids(led), part, [0, 0]);
    expect(meshesOf(led).some((mesh) => brightness(mesh) > 0.5 && !metal.includes(mesh))).toBe(
      false,
    );
  });

  it('is whole again when the simulation is reset, exactly as it was', () => {
    const led = factory.instantiate(mustLookup('led-5mm-red'));
    const before = colours(led);
    const materials = meshesOf(led).map((mesh) => mesh.material);

    showBurnt(led, true);
    showBurnt(led, true);
    expect(colours(led)).not.toEqual(before);
    showBurnt(led, false);

    expect(colours(led)).toEqual(before);
    expect(meshesOf(led).map((mesh) => mesh.material)).toEqual(materials);
  });

  it('leaves other instances of the same part as they are', () => {
    const part = mustLookup('resistor');
    const burnt = factory.instantiate(part);
    const other = factory.instantiate(part);
    const before = colours(other);

    showBurnt(burnt, true);

    expect(colours(other)).toEqual(before);
    expect(colours(burnt)).not.toEqual(before);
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
