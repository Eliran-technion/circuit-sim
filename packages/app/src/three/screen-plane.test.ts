import type { LoadedPart } from '@circuit-sim/parts';
import { describe, expect, it } from 'vitest';
import { lookupPart } from '../library/catalog.ts';
import { topHeight } from './part-model.ts';
import { ScreenPlane, screenHeight } from './screen-plane.ts';

function mustLookup(partId: string): LoadedPart {
  const part = lookupPart(partId);
  if (part === undefined) throw new Error(`no part ${partId}`);
  return part;
}

describe('the screen of a part in 3D', () => {
  it('lies on the glass over the display rectangle of the drawing', () => {
    const lcd = mustLookup('lcd1602');
    // The drawing's #screen is 640 × 120 units at (80, 120) of 800 × 360, on an 80 × 36 mm part.
    expect(lcd.screen).toEqual({ x: 8, y: 12, width: 64, height: 12 });
    const area = lcd.screen ?? { x: 0, y: 0, width: 0, height: 0 };
    // The glass, 0.2 mm thick around 16.2 mm, is the highest solid under the middle.
    expect(screenHeight(lcd, area)).toBeCloseTo(16.3, 6);

    const plane = new ScreenPlane(lcd, area);
    // Centred on the rectangle, in a frame whose origin is the middle of the part.
    expect(plane.mesh.position.x).toBeCloseTo(0, 6);
    expect(plane.mesh.position.z).toBeCloseTo(0, 6);
    expect(plane.mesh.position.y).toBeGreaterThan(16.3);
    expect(plane.mesh.position.y).toBeLessThan(16.4);
    // Dark until the script has drawn something; going dark again changes nothing more.
    expect(plane.mesh.visible).toBe(false);
    expect(plane.update(undefined)).toBe(false);
    plane.dispose();
  });

  it('lies on the top of the part where no solid is under the screen', () => {
    const lcd = mustLookup('lcd1602');
    // A rectangle off to the side, beyond every solid.
    const area = { x: -50, y: -50, width: 4, height: 4 };
    expect(screenHeight(lcd, area)).toBe(topHeight(lcd.definition));
  });

  it('is built for every part with a display', () => {
    for (const id of ['lcd1602', 'lcd1602-i2c', 'ssd1306-oled']) {
      const part = mustLookup(id);
      expect(part.screen, id).toBeDefined();
      const height = screenHeight(part, part.screen ?? { x: 0, y: 0, width: 0, height: 0 });
      expect(height, id).toBeGreaterThan(0);
      expect(height, id).toBeLessThanOrEqual(topHeight(part.definition));
    }
  });
});
