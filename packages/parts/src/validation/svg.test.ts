import { describe, expect, it } from 'vitest';
import {
  parseSelector,
  parseSvg,
  selectElements,
  selectorProblem,
  serializeSvgContent,
} from './svg.ts';

const wrap = (body: string, attributes = "viewBox='0 0 50 86'"): string =>
  `<svg ${attributes} xmlns='http://www.w3.org/2000/svg'>${body}</svg>`;

function problems(source: string): readonly string[] {
  const result = parseSvg(source);
  return result.ok ? [] : result.errors;
}

function parse(source: string) {
  const result = parseSvg(source);
  if (!result.ok) throw new Error(result.errors.join(' | '));
  return result.document;
}

describe('parseSvg: what it reads', () => {
  it('reads elements, attributes, the viewBox and ids', () => {
    const document = parse(
      wrap(
        "<g id='leads'><rect id='body' class='shell' x='1' y='2' width='3' height='4'/></g><circle id=\"glow\" r='5'/>",
      ),
    );

    expect(document.viewBox).toEqual([0, 0, 50, 86]);
    expect(document.root.tag).toBe('svg');
    expect(document.root.children.map((child) => child.tag)).toEqual(['g', 'circle']);
    expect([...document.ids.keys()]).toEqual(['leads', 'body', 'glow']);
    expect(document.ids.get('body')?.attributes).toEqual({
      id: 'body',
      class: 'shell',
      x: '1',
      y: '2',
      width: '3',
      height: '4',
    });
  });

  it('skips comments, the XML prolog and text, and decodes entities', () => {
    const document = parse(
      `<?xml version="1.0"?><!-- drawn by hand -->${wrap("<title>R &amp; D</title><text id='t' data-label='a &lt; b &#65;'>5 V</text>")}`,
    );

    expect(document.ids.get('t')?.attributes['data-label']).toBe('a < b A');
  });

  it('accepts a viewBox with commas and gradients, filters and internal references', () => {
    const document = parse(
      wrap(
        "<defs><radialGradient id='g'><stop offset='0' stop-color='#fff'/></radialGradient>" +
          "<filter id='blur'><feGaussianBlur stdDeviation='2'/></filter></defs>" +
          "<circle r='5' fill='url(#g)' filter='url(#blur)' style='fill: url(#g); opacity: 0.5'/>" +
          "<use href='#g'/><use xlink:href='#g'/>",
        "viewBox='0,0,10,20' xmlns:xlink='http://www.w3.org/1999/xlink'",
      ),
    );

    expect(document.viewBox).toEqual([0, 0, 10, 20]);
  });

  it('accepts an embedded raster image', () => {
    expect(
      problems(wrap("<image href='data:image/png;base64,iVBORw0KGgo=' width='5' height='5'/>")),
    ).toEqual([]);
  });
});

describe('serializeSvgContent', () => {
  it('writes the drawing back out with every id and reference scoped to one instance', () => {
    const document = parse(
      wrap(
        "<defs><linearGradient id='g'><stop offset='0' stop-color='#fff'/></linearGradient></defs>" +
          "<rect id='body' width='10' height='10' fill='url(#g)'/>" +
          "<use href='#body' x='20'/><circle r='2' style='fill:url(  \"#g\" )'/>",
      ),
    );

    expect(serializeSvgContent(document, 'R1-')).toBe(
      '<defs><linearGradient id="R1-g"><stop offset="0" stop-color="#fff"/></linearGradient></defs>' +
        '<rect id="R1-body" width="10" height="10" fill="url(#R1-g)"/>' +
        '<use href="#R1-body" x="20"/><circle r="2" style="fill:url(&quot;#R1-g&quot;)"/>',
    );
  });

  it('keeps text, escaped, and leaves the namespace declarations to the page', () => {
    const document = parse(wrap("<text x='1' y='2'>a &lt; b &amp; c</text>"));

    expect(document.root.children[0]?.text).toBe('a < b & c');
    expect(serializeSvgContent(document, 'x-')).toBe('<text x="1" y="2">a &lt; b &amp; c</text>');
  });

  it('gives two instances of one drawing different ids', () => {
    const document = parse(wrap("<rect id='body' width='1' height='1'/>"));

    expect(serializeSvgContent(document, 'LED1-')).not.toBe(serializeSvgContent(document, 'LED2-'));
  });
});

describe('parseSvg: what it rejects (SPEC 8.5)', () => {
  it.each([
    [
      'a script element',
      '<script>alert(1)</script>',
      'the drawing contains a <script>; scripts are not allowed',
    ],
    [
      'a script element in capitals',
      '<SCRIPT>alert(1)</SCRIPT>',
      'the drawing contains a <script>; scripts are not allowed',
    ],
    [
      'foreignObject',
      '<foreignObject><div/></foreignObject>',
      'the element <foreignObject> is not allowed in a part drawing',
    ],
    [
      'a style element',
      '<style>rect { fill: red }</style>',
      'the element <style> is not allowed in a part drawing',
    ],
    [
      'an animation',
      "<animate attributeName='href' to='javascript:alert(1)'/>",
      'the element <animate> is not allowed in a part drawing',
    ],
    ['a link', "<a href='#x'><rect/></a>", 'the element <a> is not allowed in a part drawing'],
    [
      'an iframe',
      "<iframe src='https://example.com'/>",
      'the element <iframe> is not allowed in a part drawing',
    ],
    [
      'an event handler',
      "<rect onclick='alert(1)'/>",
      '<rect> has the event handler "onclick"; scripts are not allowed',
    ],
    [
      'an event handler in capitals',
      "<rect ONLOAD='alert(1)'/>",
      '<rect> has the event handler "ONLOAD"; scripts are not allowed',
    ],
    [
      'an external use reference',
      "<use href='https://example.com/a.svg#x'/>",
      'only references to ids inside the drawing ("#id") are allowed',
    ],
    [
      'an external xlink reference',
      "<use xlink:href='other.svg#x'/>",
      'only references to ids inside the drawing ("#id") are allowed',
    ],
    [
      'an external image',
      "<image href='https://example.com/a.png'/>",
      'links to an external image',
    ],
    [
      'an embedded SVG image, which could carry a script',
      "<image href='data:image/svg+xml;base64,PHN2Zy8+'/>",
      'links to an external image',
    ],
    [
      'an external fill',
      "<rect fill='url(https://example.com/p.svg#x)'/>",
      '<rect> refers to an external resource in "fill"',
    ],
    [
      'an external url in a style',
      '<rect style=\'fill: url("http://x/y")\'/>',
      '<rect> refers to an external resource in "style"',
    ],
    ['a script URL', "<rect fill='javascript:alert(1)'/>", '<rect> has a script URL in "fill"'],
    [
      'a script URL hidden behind whitespace',
      "<use href='#' fill='java\tscript:alert(1)'/>",
      'has a script URL in "fill"',
    ],
    [
      'a style that imports',
      "<rect style='@import url(#x)'/>",
      'has a style that loads or runs something',
    ],
  ])('%s', (_, body, message) => {
    const found = problems(wrap(body));
    expect(
      found.some((problem) => problem.includes(message)),
      found.join(' | '),
    ).toBe(true);
  });

  it('reports every problem, not just the first', () => {
    const found = problems(wrap("<script/><rect onclick='x'/><foreignObject/>"));
    expect(found).toHaveLength(3);
  });

  it.each([
    [
      'a document type declaration',
      "<!DOCTYPE svg [<!ENTITY x 'y'>]><svg viewBox='0 0 1 1'/>",
      'document type declarations and entities are not allowed (character 1)',
    ],
    ['a missing closing tag', "<svg viewBox='0 0 1 1'><g>", '<g> is never closed'],
    [
      'a mismatched closing tag',
      "<svg viewBox='0 0 1 1'><g></rect></svg>",
      '</rect> does not match the open <g>',
    ],
    [
      'an unquoted attribute',
      "<svg viewBox='0 0 1 1'><rect x=1/></svg>",
      'the <rect> tag has a malformed attribute; values must be quoted',
    ],
    [
      'text outside the root',
      "hello<svg viewBox='0 0 1 1'/>",
      'text outside the <svg> element (character 1)',
    ],
    ['a stray closing tag', '</svg>', '</svg> closes nothing'],
    ['an unfinished tag', "<svg viewBox='0 0 1 1'", 'the <svg> tag is never finished'],
    ['an unclosed comment', "<svg viewBox='0 0 1 1'><!-- oops</svg>", 'a comment is never closed'],
  ])('malformed: %s', (_, source, message) => {
    const found = problems(source);
    expect(
      found.some((problem) => problem.includes(message)),
      found.join(' | '),
    ).toBe(true);
  });

  it('needs an <svg> root with a usable viewBox', () => {
    expect(problems("<g viewBox='0 0 1 1'/>")).toContain(
      'the top-level element must be <svg>, found <g>',
    );
    expect(problems('<svg/>')).toContain(
      'the <svg> element needs a viewBox of four numbers with a positive width and height',
    );
    expect(problems("<svg viewBox='0 0 10'/>")).toHaveLength(1);
    expect(problems("<svg viewBox='0 0 0 10'/>")).toHaveLength(1);
    expect(problems('')).toEqual(['the drawing is empty']);
    expect(problems("<svg viewBox='0 0 1 1'/><svg viewBox='0 0 1 1'/>")).toContain(
      'the drawing has more than one top-level element',
    );
  });

  it('rejects duplicate ids and repeated attributes', () => {
    expect(problems(wrap("<rect id='a'/><circle id='a'/>"))).toEqual([
      'the id "a" is used more than once',
    ]);
    expect(problems(wrap("<rect x='1' x='2'/>"))).toEqual(['<rect> repeats the attribute "x"']);
  });

  it('rejects a drawing that is absurdly large or deeply nested', () => {
    expect(problems(wrap(`<path d='${'M0 0 '.repeat(120_000)}'/>`))[0]).toMatch(
      /characters long; the limit is/,
    );
    const nested = `${'<g>'.repeat(40)}${'</g>'.repeat(40)}`;
    expect(problems(wrap(nested))[0]).toMatch(/nested more than 32 deep/);
  });
});

describe('selectors', () => {
  const document = parse(
    wrap(
      "<g id='leads'><rect id='body' class='shell main'/><rect class='shell'/></g><circle id='glow'/>",
    ),
  );

  it.each([
    ['#body', 1],
    ['.shell', 2],
    ['.shell.main', 1],
    ['rect', 2],
    ['rect#body', 1],
    ['rect.shell', 2],
    ['circle#glow', 1],
    ['g', 1],
    ['#nope', 0],
    ['rect#glow', 0],
  ])('%s matches %i', (selector, count) => {
    const parsed = parseSelector(selector);
    expect(parsed).toBeDefined();
    if (parsed !== undefined) expect(selectElements(document, parsed)).toHaveLength(count);
  });

  it.each(['', '  ', 'g rect', 'g > rect', '#a, #b', '[x=1]', '*', 'rect:hover', '#', '.'])(
    'does not support %j',
    (selector) => {
      expect(parseSelector(selector)).toBeUndefined();
    },
  );

  it('explains a selector that is unsupported or matches nothing', () => {
    expect(selectorProblem(document, '#body')).toBeUndefined();
    expect(selectorProblem(document, 'g > rect')).toBe(
      '"g > rect" is not a supported selector; use #id, .class, a tag name, or a combination such as rect#body',
    );
    expect(selectorProblem(document, '#glov')).toBe(
      '"#glov" matches nothing in the drawing (ids in the drawing: leads, body, glow)',
    );
  });
});
