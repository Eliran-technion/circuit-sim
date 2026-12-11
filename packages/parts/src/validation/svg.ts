/**
 * Reads and vets the SVG drawing of a part (docs/SPEC.md, section 8.5): "no scripts, no
 * external references, no foreignObject; sanitise on import and reject anything else".
 *
 * The drawing comes from an untrusted file and ends up in the page, so nothing is
 * stripped or repaired: a drawing either uses only what is on the allow-list or the part
 * is rejected, with the reason. The parser is written here because the part loader also
 * runs where there is no DOM (Node, a Worker).
 */

export interface SvgElement {
  readonly tag: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly children: readonly SvgElement[];
  /** Text directly inside the element, e.g. the label of a `<text>`. */
  readonly text?: string;
}

export interface SvgDocument {
  readonly root: SvgElement;
  /** min-x, min-y, width, height of the root viewBox. */
  readonly viewBox: readonly [number, number, number, number];
  readonly ids: ReadonlyMap<string, SvgElement>;
}

export type SvgResult =
  | { readonly ok: true; readonly document: SvgDocument }
  | { readonly ok: false; readonly errors: readonly string[] };

/** Elements a part drawing may contain. Everything else is rejected. */
const ALLOWED_ELEMENTS = new Set([
  'svg',
  'g',
  'defs',
  'symbol',
  'use',
  'title',
  'desc',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'image',
  'linearGradient',
  'radialGradient',
  'stop',
  'clipPath',
  'mask',
  'pattern',
  'filter',
  'feGaussianBlur',
  'feOffset',
  'feMerge',
  'feMergeNode',
  'feColorMatrix',
  'feComposite',
  'feFlood',
  'feBlend',
  'feDropShadow',
]);

const MAX_LENGTH = 512 * 1024;
const MAX_DEPTH = 32;
const ATTRIBUTE_NAME = /^[A-Za-z_][A-Za-z0-9_.:-]*$/;
const EMBEDDED_IMAGE = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/;
const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);/g, (whole, body: string) => {
    if (body.startsWith('#x')) return String.fromCodePoint(Number.parseInt(body.slice(2), 16));
    if (body.startsWith('#')) return String.fromCodePoint(Number.parseInt(body.slice(1), 10));
    return ENTITIES[body] ?? whole;
  });
}

interface MutableElement {
  tag: string;
  attributes: Record<string, string>;
  children: MutableElement[];
  text?: string;
}

/** What is wrong with one attribute, or undefined when it is acceptable. */
function attributeProblem(tag: string, name: string, value: string): string | undefined {
  const lower = name.toLowerCase();
  if (!ATTRIBUTE_NAME.test(name)) return `has an invalid attribute name "${name}"`;
  if (lower.startsWith('on')) return `has the event handler "${name}"; scripts are not allowed`;
  // Control characters and spaces are ignored by browsers inside "javascript:" URLs.
  const compact = Array.from(value)
    .filter((character) => character > ' ')
    .join('')
    .toLowerCase();
  if (compact.includes('javascript:') || compact.includes('vbscript:')) {
    return `has a script URL in "${name}"`;
  }
  if (lower === 'href' || lower === 'xlink:href') {
    const internal = value.startsWith('#');
    const embedded = tag === 'image' && EMBEDDED_IMAGE.test(value);
    if (!internal && !embedded) {
      return tag === 'image'
        ? `links to an external image; only embedded data:image/png, jpeg, gif or webp is allowed`
        : `has ${name}="${value}"; only references to ids inside the drawing ("#id") are allowed`;
    }
  }
  // url(...) may only point at an id inside the drawing.
  for (const match of compact.matchAll(/url\(([^)]*)\)/g)) {
    const target = (match[1] ?? '').replace(/^['"]|['"]$/g, '');
    if (!target.startsWith('#')) return `refers to an external resource in "${name}"`;
  }
  if (lower === 'style' && (compact.includes('@import') || compact.includes('expression('))) {
    return 'has a style that loads or runs something';
  }
  return undefined;
}

/** Parses the drawing and checks it against the allow-list. Collects every problem. */
export function parseSvg(source: string): SvgResult {
  const errors: string[] = [];
  if (source.length > MAX_LENGTH) {
    return {
      ok: false,
      errors: [`the drawing is ${source.length} characters long; the limit is ${MAX_LENGTH}`],
    };
  }

  const roots: MutableElement[] = [];
  const stack: MutableElement[] = [];
  const ids = new Map<string, MutableElement>();
  let index = 0;
  const fatal = (message: string): SvgResult => ({
    ok: false,
    errors: [...errors, `${message} (character ${index + 1})`],
  });

  while (index < source.length) {
    const open = source.indexOf('<', index);
    const text = source.slice(index, open < 0 ? source.length : open);
    const owner = stack[stack.length - 1];
    if (owner === undefined && text.trim() !== '') {
      return fatal('text outside the <svg> element');
    }
    if (owner !== undefined && text.trim() !== '') {
      owner.text = (owner.text ?? '') + decodeEntities(text);
    }
    if (open < 0) break;
    index = open;

    if (source.startsWith('<!--', index)) {
      const end = source.indexOf('-->', index + 4);
      if (end < 0) return fatal('a comment is never closed');
      index = end + 3;
      continue;
    }
    if (source.startsWith('<?', index)) {
      const end = source.indexOf('?>', index + 2);
      if (end < 0) return fatal('a processing instruction is never closed');
      index = end + 2;
      continue;
    }
    if (source.startsWith('<![CDATA[', index)) {
      const end = source.indexOf(']]>', index + 9);
      if (end < 0) return fatal('a CDATA section is never closed');
      index = end + 3;
      continue;
    }
    if (source.startsWith('<!', index)) {
      return fatal('document type declarations and entities are not allowed');
    }

    if (source.startsWith('</', index)) {
      const end = source.indexOf('>', index);
      if (end < 0) return fatal('a closing tag is never finished');
      const name = source.slice(index + 2, end).trim();
      const current = stack.pop();
      if (current === undefined) return fatal(`</${name}> closes nothing`);
      if (current.tag !== name) return fatal(`</${name}> does not match the open <${current.tag}>`);
      index = end + 1;
      continue;
    }

    // An opening tag.
    const nameMatch = /^<([A-Za-z_][A-Za-z0-9_.:-]*)/.exec(source.slice(index, index + 80));
    if (nameMatch === null) return fatal('a "<" that does not start a tag');
    const tag = nameMatch[1] ?? '';
    index += nameMatch[0].length;
    const element: MutableElement = { tag, attributes: {}, children: [] };
    let selfClosing = false;
    for (;;) {
      while (/\s/.test(source[index] ?? '')) index += 1;
      if (index >= source.length) return fatal(`the <${tag}> tag is never finished`);
      if (source.startsWith('/>', index)) {
        selfClosing = true;
        index += 2;
        break;
      }
      if (source[index] === '>') {
        index += 1;
        break;
      }
      const attribute = /^([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(source.slice(index));
      if (attribute === null) {
        return fatal(`the <${tag}> tag has a malformed attribute; values must be quoted`);
      }
      const name = attribute[1] ?? '';
      const value = decodeEntities(attribute[2] ?? attribute[3] ?? '');
      if (name in element.attributes) errors.push(`<${tag}> repeats the attribute "${name}"`);
      element.attributes[name] = value;
      index += attribute[0].length;
    }

    if (!ALLOWED_ELEMENTS.has(tag)) {
      errors.push(
        tag.toLowerCase() === 'script'
          ? 'the drawing contains a <script>; scripts are not allowed'
          : `the element <${tag}> is not allowed in a part drawing`,
      );
    }
    for (const [name, value] of Object.entries(element.attributes)) {
      const problem = attributeProblem(tag, name, value);
      if (problem !== undefined) errors.push(`<${tag}> ${problem}`);
    }
    const id = element.attributes.id;
    if (id !== undefined) {
      if (ids.has(id)) errors.push(`the id "${id}" is used more than once`);
      ids.set(id, element);
    }

    const parent = stack[stack.length - 1];
    if (parent === undefined) {
      roots.push(element);
    } else {
      parent.children.push(element);
    }
    if (!selfClosing) {
      stack.push(element);
      if (stack.length > MAX_DEPTH) return fatal(`elements are nested more than ${MAX_DEPTH} deep`);
    }
  }

  const unclosed = stack[stack.length - 1];
  if (unclosed !== undefined) {
    index = source.length;
    return fatal(`<${unclosed.tag}> is never closed`);
  }
  const root = roots[0];
  if (root === undefined) return { ok: false, errors: [...errors, 'the drawing is empty'] };
  if (roots.length > 1) errors.push('the drawing has more than one top-level element');
  if (root.tag !== 'svg') errors.push(`the top-level element must be <svg>, found <${root.tag}>`);

  const numbers = (root.attributes.viewBox ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const [minX = Number.NaN, minY = Number.NaN, width = Number.NaN, height = Number.NaN] = numbers;
  const viewBoxValid =
    numbers.length === 4 && numbers.every(Number.isFinite) && width > 0 && height > 0;
  if (root.tag === 'svg' && !viewBoxValid) {
    errors.push(
      'the <svg> element needs a viewBox of four numbers with a positive width and height',
    );
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, document: { root, viewBox: [minX, minY, width, height], ids } };
}

interface ParsedSelector {
  readonly tag: string | undefined;
  readonly id: string | undefined;
  readonly classes: readonly string[];
}

const SELECTOR =
  /^([A-Za-z][A-Za-z0-9]*)?(#[A-Za-z_][A-Za-z0-9_-]*)?((?:\.[A-Za-z_][A-Za-z0-9_-]*)*)$/;

/** Parses the simple selectors a part may use: `#id`, `.class`, `tag` and combinations. */
export function parseSelector(selector: string): ParsedSelector | undefined {
  const match = SELECTOR.exec(selector.trim());
  if (match === null || selector.trim() === '') return undefined;
  return {
    tag: match[1],
    id: match[2]?.slice(1),
    classes: (match[3] ?? '').split('.').filter((name) => name !== ''),
  };
}

function matches(element: SvgElement, selector: ParsedSelector): boolean {
  if (selector.tag !== undefined && element.tag !== selector.tag) return false;
  if (selector.id !== undefined && element.attributes.id !== selector.id) return false;
  const classes = (element.attributes.class ?? '').split(/\s+/);
  return selector.classes.every((name) => classes.includes(name));
}

/** Every element of the drawing that the selector picks. */
export function selectElements(document: SvgDocument, selector: ParsedSelector): SvgElement[] {
  const found: SvgElement[] = [];
  const visit = (element: SvgElement): void => {
    if (matches(element, selector)) found.push(element);
    for (const child of element.children) visit(child);
  };
  visit(document.root);
  return found;
}

/**
 * What is wrong with a selector for this drawing, or undefined when it picks something.
 */
export function selectorProblem(document: SvgDocument, selector: string): string | undefined {
  const parsed = parseSelector(selector);
  if (parsed === undefined) {
    return `"${selector}" is not a supported selector; use #id, .class, a tag name, or a combination such as rect#body`;
  }
  if (selectElements(document, parsed).length === 0) {
    const ids = [...document.ids.keys()];
    return `"${selector}" matches nothing in the drawing${
      ids.length > 0 ? ` (ids in the drawing: ${ids.join(', ')})` : ''
    }`;
  }
  return undefined;
}

function escapeAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/**
 * Writes the contents of a checked drawing back out as markup, for placing inside an
 * `<svg>` element of the page. Every id, and every reference to one, gets `idPrefix` in
 * front of it, so two instances of the same part never share an id (SPEC 8.5: "element
 * ids are scoped per instance at render time").
 *
 * The markup is rebuilt from the parsed tree, never copied from the part file, so only
 * what passed the allow-list can reach the page.
 */
export function serializeSvgContent(document: SvgDocument, idPrefix: string): string {
  const scopeReferences = (value: string): string =>
    value.replace(
      /url\(\s*(['"]?)#([^'")\s]+)\1\s*\)/g,
      (_, quote: string, id: string) => `url(${quote}#${idPrefix}${id}${quote})`,
    );
  const write = (element: SvgElement): string => {
    let markup = `<${element.tag}`;
    for (const [name, raw] of Object.entries(element.attributes)) {
      if (name === 'xmlns' || name.startsWith('xmlns:')) continue;
      let value: string;
      if (name === 'id') {
        value = `${idPrefix}${raw}`;
      } else if ((name === 'href' || name === 'xlink:href') && raw.startsWith('#')) {
        value = `#${idPrefix}${raw.slice(1)}`;
      } else {
        value = scopeReferences(raw);
      }
      markup += ` ${name}="${escapeAttribute(value)}"`;
    }
    const inner = element.children.map(write).join('') + escapeAttribute(element.text ?? '');
    return inner === '' ? `${markup}/>` : `${markup}>${inner}</${element.tag}>`;
  };
  return document.root.children.map(write).join('');
}
