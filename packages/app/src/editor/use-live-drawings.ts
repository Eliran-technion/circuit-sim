import type { Project } from '@circuit-sim/sim';
import { useEffect, type RefObject } from 'react';
import { instrumentDisplay } from '../instruments/displays.ts';
import { lookupPart } from '../library/catalog.ts';
import { useEditorStore } from '../state/editor-store.ts';
import { useSimStore } from '../state/sim-store.ts';
import { handleIdOf, restingBindings, scopedSelector } from './live.ts';
import { showScreen } from './screen.ts';

/**
 * Keeps the 2D drawings of the parts showing what their part files say they should
 * (SPEC 8.5, `visual.bindings`): an LED's glow follows its current, a knob its control.
 *
 * The values are the simulation's while it runs or is paused, and those of an unpowered
 * circuit otherwise. They are written straight to the drawing's attributes, thirty
 * times a second, without re-rendering anything.
 */
export function useLiveDrawings(surface: RefObject<SVGSVGElement | null>, project: Project): void {
  useEffect(() => {
    const apply = (): void => {
      const root = surface.current;
      if (root === null) return;
      const { snapshot } = useSimStore.getState();
      for (const instance of useEditorStore.getState().project.parts) {
        const part = lookupPart(instance.partId);
        if (part === undefined) continue;
        const { controls = [] } = part.definition;
        const modes = Object.entries(part.damage);
        const instrument = part.definition.model.kind === 'instrument';
        const screen = part.definition.visual.display;
        if (
          part.bindings.length === 0 &&
          controls.length === 0 &&
          modes.length === 0 &&
          !instrument &&
          screen === undefined
        ) {
          continue;
        }
        const drawing = root.querySelector(`[data-part="${instance.instanceId}"]`);
        if (drawing === null) continue;

        // An instrument's display shows its readings (SPEC 13), written into the text
        // elements of its drawing; blank while the circuit is not running.
        const display = instrumentDisplay(
          part.definition,
          instance,
          snapshot?.parts[instance.instanceId],
        );
        for (const line of display?.lines ?? []) {
          const element = drawing.querySelector(`[id="${instance.instanceId}-${line.id}"]`);
          if (element !== null && element.textContent !== line.text) {
            element.textContent = line.text;
          }
        }

        // A part's screen shows what its script drew (SPEC 8.5, `visual.display`).
        if (screen !== undefined) {
          const selector = scopedSelector(screen.selector, instance.instanceId);
          const rect = selector === undefined ? null : drawing.querySelector(selector);
          if (rect !== null) {
            showScreen(rect, instance.instanceId, snapshot?.parts[instance.instanceId]?.screen);
          }
        }

        // A destroyed part looks it (SPEC 11): the class its failure mode names is put
        // on the piece of the drawing it names, and taken off again when the part is whole.
        const damage = snapshot?.parts[instance.instanceId]?.damage;
        const failed = damage?.state === 'destroyed' ? damage.mode : undefined;
        for (const [name, { mode }] of modes) {
          if (mode.visual === undefined) continue;
          const selector = scopedSelector(mode.visual.selector, instance.instanceId);
          if (selector === undefined) continue;
          for (const element of drawing.querySelectorAll(selector)) {
            element.classList.toggle(mode.visual.class, name === failed);
          }
        }
        drawing.classList.toggle('part--stressed', damage?.state === 'stressed');

        const values =
          snapshot?.parts[instance.instanceId]?.bindings ?? restingBindings(part, instance);
        part.bindings.forEach(({ binding }, index) => {
          const selector = scopedSelector(binding.selector, instance.instanceId);
          const value = values[index];
          if (selector === undefined || value === undefined) return;
          for (const element of drawing.querySelectorAll(selector)) {
            const text = String(value);
            if (element.getAttribute(binding.attr) !== text)
              element.setAttribute(binding.attr, text);
          }
        });

        // What a control is operated through says so to the pointer.
        for (const control of controls) {
          const id = handleIdOf(control);
          if (id === undefined) continue;
          drawing
            .querySelector(`[id="${instance.instanceId}-${id}"]`)
            ?.classList.add('part-control');
        }
      }
    };
    apply();
    return useSimStore.subscribe(apply);
    // The project is a dependency so that parts just drawn are brought up to date.
  }, [surface, project]);
}
