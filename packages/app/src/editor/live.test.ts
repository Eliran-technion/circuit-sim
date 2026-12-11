import type { LoadedPart } from '@circuit-sim/parts';
import { addPart, createProject, type PartInstanceData } from '@circuit-sim/sim';
import { describe, expect, it } from 'vitest';
import { lookupPart } from '../library/catalog.ts';
import { useEditorStore } from '../state/editor-store.ts';
import {
  ControlGesture,
  handleIdOf,
  restingBindings,
  restingSolids,
  scopedSelector,
  valuesOf,
} from './live.ts';
import { FLOW_MAX_MM_PER_S, flowSpeed, voltageColor, voltageRange } from './overlay.ts';

function mustLookup(partId: string): LoadedPart {
  const part = lookupPart(partId);
  if (part === undefined) throw new Error(`no part ${partId}`);
  return part;
}

/** Puts one part on an otherwise empty bench and returns it as the editor holds it. */
function onBench(partId: string): { part: LoadedPart; instance: () => PartInstanceData } {
  const part = mustLookup(partId);
  const { project, instanceId } = addPart(createProject('p'), part.definition, { x: 0, y: 0 });
  useEditorStore.getState().loadProject(project);
  return {
    part,
    instance: () => {
      const found = useEditorStore
        .getState()
        .project.parts.find((candidate) => candidate.instanceId === instanceId);
      if (found === undefined) throw new Error('the part is gone');
      return found;
    },
  };
}

describe('how a part looks at rest', () => {
  it('shows an unpowered LED dark and a knob where it was left', () => {
    const led = onBench('led-5mm-red');
    expect(restingBindings(led.part, led.instance())).toEqual([0]);
    expect(restingSolids(led.part, led.instance())).toEqual([0, 0]);

    const pot = onBench('potentiometer');
    expect(restingBindings(pot.part, pot.instance())).toEqual(['rotate(0 49.5 42)']);
    useEditorStore.getState().setControl('RV1', 'position', 1);
    expect(restingBindings(pot.part, pot.instance())).toEqual(['rotate(135 49.5 42)']);
    expect(restingSolids(pot.part, pot.instance())).toEqual([135]);
  });

  it('takes property and control values from the part, falling back on its defaults', () => {
    const pot = onBench('potentiometer');
    expect(valuesOf(pot.part, pot.instance())).toEqual({
      prop: { resistance: 10_000 },
      ctl: { position: 0.5 },
    });

    useEditorStore.getState().setProperty('RV1', 'resistance', 470);
    useEditorStore.getState().setControl('RV1', 'position', 0.2);
    expect(valuesOf(pot.part, pot.instance())).toEqual({
      prop: { resistance: 470 },
      ctl: { position: 0.2 },
    });
  });

  it('finds on the page what a part file names in its own drawing', () => {
    expect(scopedSelector('#glow', 'LED3')).toBe('[id="LED3-glow"]');
    expect(scopedSelector('rect#body.burned', 'R1')).toBe('rect[id="R1-body"].burned');
    expect(scopedSelector('.segment', 'U2')).toBe('.segment');
    expect(scopedSelector('#a #b', 'U2')).toBeUndefined();
    expect(handleIdOf(mustLookup('potentiometer').definition.controls?.[0] ?? ({} as never))).toBe(
      'knob',
    );
  });
});

describe('operating a control with the pointer', () => {
  const control = (partId: string) => {
    const bench = onBench(partId);
    const definition = bench.part.definition.controls?.[0];
    if (definition === undefined) throw new Error('the part has no control');
    return {
      ...bench,
      gesture: () => new ControlGesture(bench.instance(), bench.part, definition, { x: 0, y: 0 }),
      value: () => bench.instance().controlValues[definition.id] ?? definition.default,
    };
  };

  it('holds a push button down for as long as the pointer is', () => {
    const button = control('push-button-6mm');

    const gesture = button.gesture();
    expect(button.value()).toBe(true);
    gesture.move({ x: 30, y: 10 });
    expect(button.value()).toBe(true);
    gesture.end();
    expect(button.value()).toBe(false);

    const interrupted = button.gesture();
    interrupted.cancel();
    expect(button.value()).toBe(false);
  });

  it('flips a slide switch when it is let go', () => {
    const slider = control('slide-switch-spdt');

    const gesture = slider.gesture();
    expect(slider.value()).toBe(false);
    gesture.end();
    expect(slider.value()).toBe(true);

    slider.gesture().end();
    expect(slider.value()).toBe(false);
  });

  it('turns a knob with the pointer: right or up is more, in steps, within its range', () => {
    const knob = control('potentiometer');

    const gesture = knob.gesture();
    gesture.move({ x: 40, y: 0 });
    expect(knob.value()).toBe(0.75);
    gesture.move({ x: 0, y: -16 });
    expect(knob.value()).toBe(0.6);
    gesture.move({ x: 21, y: 0 });
    // 0.5 + 21/160 = 0.63125, on the knob's 0.01 steps.
    expect(knob.value()).toBe(0.63);
    gesture.move({ x: 900, y: 0 });
    expect(knob.value()).toBe(1);
    gesture.move({ x: -900, y: 0 });
    expect(knob.value()).toBe(0);
    gesture.end();
    expect(knob.value()).toBe(0);
  });

  it('is not something undo goes back over', () => {
    const knob = control('potentiometer');
    const history = useEditorStore.getState().past.length;

    knob.gesture().move({ x: 40, y: 0 });

    expect(useEditorStore.getState().past).toHaveLength(history);
  });
});

describe('wire overlays', () => {
  it('scales voltages to the next round number', () => {
    expect(voltageRange({})).toBe(1);
    expect(voltageRange({ a: 0.3 })).toBe(1);
    expect(voltageRange({ a: 3.3, b: 0 })).toBe(5);
    expect(voltageRange({ a: 9, b: -1 })).toBe(10);
    expect(voltageRange({ a: -12 })).toBe(20);
    expect(voltageRange({ a: 5 })).toBe(5);
    expect(voltageRange({ a: 230 })).toBe(500);
  });

  it('colours 0 V grey, positive towards red and negative towards blue', () => {
    expect(voltageColor(0, 10)).toBe('#7d8790');
    expect(voltageColor(10, 10)).toBe('#d32f2f');
    expect(voltageColor(-10, 10)).toBe('#1565c0');
    expect(voltageColor(25, 10)).toBe('#d32f2f');
    expect(voltageColor(5, 10)).toBe('#a85b60');
  });

  it('moves the flow marks in proportion to the current, up to a limit, and not at all for none', () => {
    expect(flowSpeed(0)).toBe(0);
    expect(flowSpeed(1e-7)).toBe(0);
    expect(flowSpeed(0.01)).toBeCloseTo(10, 9);
    expect(flowSpeed(-0.02)).toBeCloseTo(-20, 9);
    expect(flowSpeed(0.02) / flowSpeed(0.01)).toBeCloseTo(2, 9);
    expect(flowSpeed(5)).toBe(FLOW_MAX_MM_PER_S);
    expect(flowSpeed(-5)).toBe(-FLOW_MAX_MM_PER_S);
  });
});
