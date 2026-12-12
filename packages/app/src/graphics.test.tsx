import { addPart, addWire, createProject, type Project } from '@circuit-sim/sim';
import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from './App.tsx';
import { GRAPHICS_STORAGE_KEY, readStoredGraphics, storeGraphics } from './graphics.ts';
import { lookupPart } from './library/catalog.ts';
import { useEditorStore } from './state/editor-store.ts';
import { useUiStore } from './state/ui-store.ts';

describe('the look the user picked for the 3D view (D129)', () => {
  it('is not there until the user picks one: the view then chooses', () => {
    expect(readStoredGraphics()).toBeNull();
    expect(useUiStore.getState().graphics).toBeNull();
  });

  it('is remembered, and a stored value that means nothing is ignored', () => {
    useUiStore.getState().setGraphics('fast');
    expect(useUiStore.getState().graphics).toBe('fast');
    expect(window.localStorage.getItem(GRAPHICS_STORAGE_KEY)).toBe('fast');
    storeGraphics('high');
    expect(readStoredGraphics()).toBe('high');
    window.localStorage.setItem(GRAPHICS_STORAGE_KEY, 'ultra');
    expect(readStoredGraphics()).toBeNull();
  });
});

/** A breadboard with a resistor on it and a wire beside it. */
function smallBench(): Project {
  const definitionOf = (partId: string) => {
    const part = lookupPart(partId);
    if (part === undefined) throw new Error(`no part ${partId}`);
    return part.definition;
  };
  let project = createProject('test');
  ({ project } = addPart(project, definitionOf('breadboard-half'), { x: 0, y: 0 }));
  ({ project } = addPart(project, definitionOf('resistor'), { x: 80, y: 40 }));
  ({ project } = addPart(project, definitionOf('led-5mm-red'), { x: 110, y: 40 }));
  ({ project } = addWire(
    project,
    { instanceId: 'R1', pinId: '2' },
    { instanceId: 'LED1', pinId: 'A' },
    '#1565c0',
  ));
  return project;
}

function surface(): Element {
  const svg = screen.getByRole('main', { name: 'Canvas' }).querySelector('svg');
  if (svg === null) throw new Error('no drawing surface');
  return svg;
}

/** The filter a part's drawing is drawn through on the 2D bench, or null for none. */
function filterOf(instanceId: string): string | null {
  return (
    surface().querySelector(`[data-part="${instanceId}"]`)?.parentElement?.getAttribute('filter') ??
    null
  );
}

describe('light and shade on the 2D bench (D130)', () => {
  it('shades small parts all round and gives boards a shadow, lit from the upper left', () => {
    render(<App />);
    act(() => {
      useEditorStore.getState().loadProject(smallBench());
    });

    expect(filterOf('R1')).toBe('url(#part-relief)');
    expect(filterOf('LED1')).toBe('url(#part-relief)');
    expect(filterOf('BB1')).toBe('url(#board-shadow)');
    const light = surface().querySelector('#part-relief feDistantLight');
    expect(light?.getAttribute('azimuth')).toBe('225');
    // The wire stands off the board: a shadow under it, a sheen along it.
    expect(surface().querySelectorAll('[data-wire] .wire__shadow')).toHaveLength(1);
    expect(surface().querySelectorAll('[data-wire] .wire__sheen')).toHaveLength(1);
  });

  it('leaves the parts flat in the fast look', () => {
    render(<App />);
    act(() => {
      useEditorStore.getState().loadProject(smallBench());
      useUiStore.getState().setGraphics('fast');
    });

    expect(filterOf('R1')).toBeNull();
    expect(filterOf('BB1')).toBeNull();
    expect(surface().querySelectorAll('.wire__shadow, .wire__sheen')).toHaveLength(0);
  });
});
