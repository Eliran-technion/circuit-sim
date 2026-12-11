import { serializeSvgContent, type LoadedPart } from '@circuit-sim/parts';

const cache = new Map<string, string>();

/**
 * Markup of a part's drawing for one place it is shown, with its ids made unique by
 * `scope`. Built from the checked drawing, never from the raw text of the part file.
 */
export function partMarkup(part: LoadedPart, scope: string): string {
  const key = `${part.definition.id}@${part.definition.version}|${scope}`;
  let markup = cache.get(key);
  if (markup === undefined) {
    markup = serializeSvgContent(part.svg, `${scope}-`);
    cache.set(key, markup);
  }
  return markup;
}

/** The `viewBox` attribute of a part's drawing. */
export function partViewBox(part: LoadedPart): string {
  return part.svg.viewBox.join(' ');
}
