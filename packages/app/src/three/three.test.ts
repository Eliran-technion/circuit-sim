import type { LoadedPart } from '@circuit-sim/parts';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { catalogByCategory, lookupPart } from '../library/catalog.ts';
import { contactShadow } from './contact-shadow.ts';
import { lightSources } from './glow.ts';
import {
  EFFECTS_LAYER,
  FLAT_BLOCK_HEIGHT_MM,
  PartFactory,
  applySolidBindings,
  meshOf,
  modelBox,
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

/** The meshes the part is made of, leaving out its shadow and its glow. */
function meshesOf(object: THREE.Object3D): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  object.traverse((child) => {
    const mesh = meshOf(child);
    if (mesh !== undefined && mesh.userData.effect !== true) meshes.push(mesh);
  });
  return meshes;
}

/** Everything under an object that only adds to the picture: its shadow, its glow. */
function effectsOf(object: THREE.Object3D): THREE.Object3D[] {
  const effects: THREE.Object3D[] = [];
  object.traverse((child) => {
    if (child.userData.effect === true) effects.push(child);
  });
  return effects;
}

/** The glows of an object's lamps. */
function glowsOf(object: THREE.Object3D): THREE.Object3D[] {
  return object.children.filter((child) => child.userData.lightOf !== undefined);
}

/** The box around an object's solids, in the frame of the object itself. */
function boxOf(object: THREE.Object3D): THREE.Box3 {
  return modelBox(object);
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

    const colour = dome.color.clone();
    applySolidBindings(led.solids, led.part, [0.5, 0.5]);
    // The lens glows in the pure colour of its light: the hue of the lens, fully saturated.
    const glow = dome.emissive.getHSL({ h: 0, s: 0, l: 0 });
    expect(glow.h).toBeCloseTo(colour.getHSL({ h: 0, s: 0, l: 0 }).h, 6);
    expect(glow.s).toBeCloseTo(1, 6);
    expect(dome.emissiveIntensity).toBeCloseTo(0.5, 9);
    // What it shows of the room fades as it lights up.
    expect(dome.color.r).toBeLessThan(colour.r);
    // A board's indicator, a lit surface, glows in its own colour.
    const board = live('arduino-uno-r3');
    const indicator = materialOf(board.solid('ledOn'));
    applySolidBindings(board.solids, board.part, [1, 1]);
    expect(indicator.emissive.getHexString()).toBe(indicator.color.getHexString());
    expect(indicator.emissiveIntensity).toBeCloseTo(1.8, 9);

    applySolidBindings(led.solids, led.part, [0, 0]);
    expect(dome.emissiveIntensity).toBe(0);
    expect(dome.color.getHex()).toBe(colour.getHex());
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

    expect(materialOf(first.solid('dome')).emissiveIntensity).toBeCloseTo(1, 9);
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
    for (const mesh of meshesOf(led)) {
      if (!metal.includes(mesh)) expect(brightness(mesh)).toBeLessThan(0.12);
    }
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

describe('the look of the 3D bench (D127–D129)', () => {
  const high = new PartFactory(1, () => undefined, { quality: 'high' });
  const fast = new PartFactory(1, () => undefined, { quality: 'fast' });

  /** Darkness of a contact shadow at a part-file position, 0..255. */
  const darknessAt = (
    shadow: NonNullable<ReturnType<typeof contactShadow>>,
    x: number,
    y: number,
  ) => {
    const column = Math.floor(((x - shadow.minX) / shadow.widthMm) * shadow.width);
    const row = Math.floor(((y - shadow.minY) / shadow.heightMm) * shadow.height);
    return shadow.alpha[row * shadow.width + column] ?? -1;
  };

  it('darkens the surface under a part where it rests, fading out around it', () => {
    const board = mustLookup('breadboard-half').definition;
    const shadow = contactShadow(board.visual.model3d?.solids ?? []);
    if (shadow === null) throw new Error('no shadow');
    const { widthMm, heightMm } = board.visual;

    const middle = darknessAt(shadow, widthMm / 2, heightMm / 2);
    const nearEdge = darknessAt(shadow, widthMm + 1, heightMm / 2);
    const corner = darknessAt(shadow, shadow.minX + 0.1, shadow.minY + 0.1);
    expect(middle).toBeGreaterThan(150);
    expect(nearEdge).toBeGreaterThan(10);
    expect(nearEdge).toBeLessThan(middle);
    expect(corner).toBeLessThan(5);
  });

  it('casts no contact shadow from what floats above the surface or cannot be seen', () => {
    expect(
      contactShadow([
        { shape: 'box', center: [5, 5, 10], size: [4, 4, 2], color: '#333333' },
        { shape: 'sphere', center: [5, 5, 1], radius: 1, color: '#333333', opacity: 0 },
      ]),
    ).toBeNull();
    const led = contactShadow(mustLookup('led-5mm-red').definition.visual.model3d?.solids ?? []);
    if (led === null) throw new Error('no shadow');
    // Under the rim of the lens, which sits on the board.
    expect(darknessAt(led, 2.95, 2.95)).toBeGreaterThan(100);
  });

  it('keeps shadows and glows out of the way: not picked, casting no shadow, outside the part', () => {
    const led = high.instantiate(mustLookup('led-5mm-red'));
    const effects = effectsOf(led);

    expect(effects.length).toBeGreaterThanOrEqual(3);
    for (const effect of effects) {
      expect(effect.layers.isEnabled(EFFECTS_LAYER)).toBe(true);
      expect(effect.layers.isEnabled(0)).toBe(false);
      expect(effect.castShadow).toBe(false);
    }
    const ghost = high.ghost(mustLookup('led-5mm-red'));
    expect(effectsOf(ghost)).toHaveLength(0);
  });

  it('finds the lamps of a part: the glows that follow a current or a voltage, small enough to be one', () => {
    const lamps = (partId: string) => {
      const model = mustLookup(partId).definition.visual.model3d;
      return model === undefined ? [] : lightSources(model);
    };

    // Lens and dome of an LED glow together: one lamp, in its own colour, above the board.
    const [led, ...more] = lamps('led-5mm-red');
    expect(more).toHaveLength(0);
    expect(led?.solidIds).toEqual(['body', 'dome']);
    expect(led?.color).toBe('#c62828');
    expect(led?.center[2]).toBeGreaterThan(2);
    expect(lamps('led-rgb-cc').map((lamp) => lamp.color)).toEqual([
      '#ff1744',
      '#00e676',
      '#2979ff',
    ]);
    expect(lamps('arduino-uno-r3').map((lamp) => lamp.solidIds[0])).toEqual(['ledL', 'ledOn']);
    // A backlit window, a sound indicator and a warm body are not lamps.
    expect(lamps('lcd1602')).toHaveLength(0);
    expect(lamps('buzzer-active')).toHaveLength(0);
    expect(lamps('thermistor-ntc-10k')).toHaveLength(0);
  });

  it('lights the halo of an LED by the amount its binding says, and not at all once burnt', () => {
    const part = mustLookup('led-5mm-red');
    const led = high.instantiate(part);
    const other = high.instantiate(part);
    const [glow] = glowsOf(led);
    if (glow === undefined) throw new Error('no glow');
    const opacities = () =>
      glow.children.map((child) => {
        const mesh = child instanceof THREE.Mesh || child instanceof THREE.Sprite ? child : null;
        const material: unknown = mesh?.material;
        return material instanceof THREE.Material ? material.opacity : -1;
      });

    applySolidBindings(movableSolids(led), part, [0, 0]);
    expect(glow.visible).toBe(false);

    applySolidBindings(movableSolids(led), part, [0.5, 0.5]);
    expect(glow.visible).toBe(true);
    const half = opacities();
    applySolidBindings(movableSolids(led), part, [1, 1]);
    opacities().forEach((full, index) => {
      expect(full).toBeCloseTo(2 * (half[index] ?? 0), 9);
    });
    // Another LED of the same kind stays dark.
    expect(glowsOf(other)[0]?.visible).toBe(false);

    showBurnt(led, true);
    applySolidBindings(movableSolids(led), part, [1, 1]);
    expect(glow.visible).toBe(false);
    showBurnt(led, false);
    applySolidBindings(movableSolids(led), part, [1, 1]);
    expect(glow.visible).toBe(true);
  });

  it('rounds off the edges of boxes and cylinders, keeping their size and facing outwards', () => {
    const board = high.instantiate(mustLookup('breadboard-half'));
    const body = meshesOf(board).find((mesh) => mesh.userData.solidId === 'body');
    expect(body?.geometry.getAttribute('position').count).toBeGreaterThan(24);
    const size = boxOf(board).getSize(new THREE.Vector3());
    expect(size.x).toBeCloseTo(82.06, 4);
    expect(size.z).toBeCloseTo(57.52, 4);

    // The lens of an LED: 2.5 mm round, its normals pointing away from its axis.
    const lens = meshesOf(high.instantiate(mustLookup('led-5mm-red'))).find(
      (mesh) => mesh.userData.solidId === 'body',
    );
    if (lens === undefined) throw new Error('no lens');
    lens.geometry.computeBoundingBox();
    expect(lens.geometry.boundingBox?.max.x).toBeCloseTo(2.5, 4);
    const positions = lens.geometry.getAttribute('position');
    const normals = lens.geometry.getAttribute('normal');
    let outwards = 0;
    for (let i = 0; i < positions.count; i++) {
      const radial = new THREE.Vector2(positions.getX(i), positions.getZ(i));
      if (radial.length() < 2.4) continue;
      if (radial.dot(new THREE.Vector2(normals.getX(i), normals.getZ(i))) > 0) outwards++;
      else outwards--;
    }
    expect(outwards).toBeGreaterThan(0);

    // A bevelled extrusion keeps the height the part file gives it.
    const transistor = mustLookup('transistor-2n2222');
    const solid = transistor.definition.visual.model3d?.solids.find(
      (candidate) => candidate.shape === 'extrusion',
    );
    if (solid?.shape !== 'extrusion') throw new Error('no extrusion');
    const extruded = meshesOf(high.instantiate(transistor)).find(
      (mesh) => mesh.geometry instanceof THREE.ExtrudeGeometry,
    );
    if (extruded === undefined) throw new Error('no extruded mesh');
    extruded.geometry.computeBoundingBox();
    expect(extruded.geometry.boundingBox?.min.y).toBeCloseTo(solid.base, 4);
    expect(extruded.geometry.boundingBox?.max.y).toBeCloseTo(solid.base + solid.height, 4);
  });

  it('gives the high quality clear lenses and gloss, and the fast one plain surfaces', () => {
    const part = mustLookup('led-5mm-red');
    const lens = (factory: PartFactory) =>
      meshesOf(factory.instantiate(part)).find((mesh) => mesh.userData.solidId === 'dome')
        ?.material as THREE.MeshStandardMaterial;

    const clear = lens(high);
    if (!(clear instanceof THREE.MeshPhysicalMaterial)) throw new Error('the lens is not clear');
    expect(clear.transmission).toBe(1);
    expect(clear.transparent).toBe(false);

    const plain = lens(fast);
    expect(plain).not.toBeInstanceOf(THREE.MeshPhysicalMaterial);
    expect(plain.transparent).toBe(true);
    expect(plain.opacity).toBeCloseTo(0.85, 9);
    for (const id of ['arduino-uno-r3', 'breadboard-half', 'resistor', 'led-rgb-cc']) {
      for (const mesh of meshesOf(fast.instantiate(mustLookup(id)))) {
        expect(mesh.material).not.toBeInstanceOf(THREE.MeshPhysicalMaterial);
      }
    }
  });

  it('sinks the holes of a breadboard into its top, at its pins', () => {
    const part = mustLookup('breadboard-half');
    const decal = meshesOf(high.instantiate(part)).find((mesh) => mesh.userData.decal === true);
    const relief = (decal?.material as THREE.MeshStandardMaterial | undefined)?.bumpMap;
    if (!(relief instanceof THREE.DataTexture)) throw new Error('no relief');
    const { width, height, data } = relief.image as {
      width: number;
      height: number;
      data: Uint8Array;
    };
    const heightAt = (x: number, y: number) => {
      const column = Math.floor((x / part.definition.visual.widthMm) * width);
      // Texture rows run from the bottom of the drawing up.
      const row = height - 1 - Math.floor((y / part.definition.visual.heightMm) * height);
      return data[(row * width + column) * 4] ?? -1;
    };
    const a1 = part.definition.pins.find((pin) => pin.id === 'a1');
    if (a1 === undefined) throw new Error('no a1');

    expect(heightAt(a1.position.x, a1.position.y)).toBe(0);
    // Half-way between two holes the top is flat.
    expect(heightAt(a1.position.x + 1.27, a1.position.y + 1.27)).toBe(255);
    // The fast look has no relief.
    const plain = meshesOf(fast.instantiate(part)).find((mesh) => mesh.userData.decal === true);
    expect((plain?.material as THREE.MeshStandardMaterial).bumpMap).toBeNull();
  });
});
