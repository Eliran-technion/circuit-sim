import type { ScreenReading } from '@circuit-sim/sim';

/**
 * The screens of parts with `visual.display` (an OLED, an LCD): the pictures their scripts
 * draw, shown on the display's rectangle in the 2D drawing and in the 3D view.
 */

/** A short fingerprint of a picture, to tell whether it changed since it was last shown. */
export function screenKey(screen: ScreenReading): string {
  let hash = 0x811c9dc5;
  for (const value of screen.pixels) hash = Math.imul(hash ^ value, 0x01000193);
  return `${String(screen.width)}x${String(screen.height)}:${(hash >>> 0).toString(16)}`;
}

/** Copies a picture into a canvas. False where this browser cannot draw (as in unit tests). */
export function paintScreen(canvas: HTMLCanvasElement, screen: ScreenReading): boolean {
  if (typeof ImageData !== 'function') return false;
  const context = canvas.getContext('2d');
  if (context === null) return false;
  if (canvas.width !== screen.width) canvas.width = screen.width;
  if (canvas.height !== screen.height) canvas.height = screen.height;
  const pixels = new Uint8ClampedArray(screen.pixels);
  context.putImageData(new ImageData(pixels, screen.width, screen.height), 0, 0);
  return true;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Shows a screen's picture over its rectangle in a part's 2D drawing, as an image scaled
 * without smoothing so that each pixel stays a crisp square; takes it away when the
 * screen is dark (the circuit is not running, or the part is destroyed).
 */
export function showScreen(
  rect: Element,
  instanceId: string,
  screen: ScreenReading | undefined,
): void {
  const id = `${instanceId}--screen-picture`;
  const owner = rect.parentNode;
  let image = owner?.querySelector(`[id="${id}"]`) ?? null;
  if (screen === undefined) {
    image?.remove();
    return;
  }
  if (image === null) {
    image = document.createElementNS(SVG_NS, 'image');
    image.setAttribute('id', id);
    for (const name of ['x', 'y', 'width', 'height']) {
      image.setAttribute(name, rect.getAttribute(name) ?? '0');
    }
    image.setAttribute('preserveAspectRatio', 'none');
    image.setAttribute('style', 'image-rendering: pixelated; pointer-events: none');
    rect.after(image);
  }
  const key = screenKey(screen);
  if (image.getAttribute('data-picture') === key) return;
  const canvas = document.createElement('canvas');
  if (!paintScreen(canvas, screen)) return;
  image.setAttribute('href', canvas.toDataURL('image/png'));
  image.setAttribute('data-picture', key);
}
