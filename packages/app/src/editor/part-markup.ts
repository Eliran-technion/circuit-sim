import { serializeSvgContent, type LoadedPart } from '@circuit-sim/parts';

/** By the loaded part itself: a part replaced under the same id and version is another object. */
const cache = new WeakMap<LoadedPart, Map<string, string>>();

/**
 * Markup of a part's drawing for one place it is shown, with its ids made unique by
 * `scope`. Built from the checked drawing, never from the raw text of the part file.
 */
export function partMarkup(part: LoadedPart, scope: string): string {
  let byScope = cache.get(part);
  if (byScope === undefined) {
    byScope = new Map();
    cache.set(part, byScope);
  }
  let markup = byScope.get(scope);
  if (markup === undefined) {
    markup = serializeSvgContent(part.svg, `${scope}-`);
    byScope.set(scope, markup);
  }
  return markup;
}

/** The `viewBox` attribute of a part's drawing. */
export function partViewBox(part: LoadedPart): string {
  return part.svg.viewBox.join(' ');
}
