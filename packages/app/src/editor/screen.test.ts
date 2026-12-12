import { describe, expect, it } from 'vitest';
import { screenKey, showScreen } from './screen.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

function picture(fill: number) {
  return { width: 2, height: 1, revision: 1, pixels: new Uint8ClampedArray(8).fill(fill) };
}

describe('screens in the 2D drawing', () => {
  it('tells pictures apart by their pixels, not by their revision', () => {
    expect(screenKey(picture(0))).toBe(screenKey({ ...picture(0), revision: 7 }));
    expect(screenKey(picture(0))).not.toBe(screenKey(picture(255)));
    expect(screenKey(picture(0))).not.toBe(screenKey({ ...picture(0), width: 1, height: 2 }));
  });

  it('lays the picture over the rectangle, and takes it away when the screen goes dark', () => {
    const svg = document.createElementNS(SVG_NS, 'svg');
    const rect = document.createElementNS(SVG_NS, 'rect');
    for (const [name, value] of [
      ['x', '80'],
      ['y', '120'],
      ['width', '640'],
      ['height', '120'],
    ] as const) {
      rect.setAttribute(name, value);
    }
    svg.append(rect);

    showScreen(rect, 'LCD1', picture(255));
    const image = svg.querySelector('[id="LCD1--screen-picture"]');
    expect(image?.tagName).toBe('image');
    expect(image?.previousElementSibling).toBe(rect);
    expect(['x', 'y', 'width', 'height'].map((name) => image?.getAttribute(name))).toEqual([
      '80',
      '120',
      '640',
      '120',
    ]);
    expect(image?.getAttribute('preserveAspectRatio')).toBe('none');

    // Shown again, it is the same element.
    showScreen(rect, 'LCD1', picture(0));
    expect(svg.querySelectorAll('image')).toHaveLength(1);

    showScreen(rect, 'LCD1', undefined);
    expect(svg.querySelector('image')).toBeNull();
  });
});
