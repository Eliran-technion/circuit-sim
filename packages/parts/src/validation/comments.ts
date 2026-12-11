/**
 * Removes `// line` and `/* block *\/` comments, and commas left before a closing bracket,
 * from a JSON text, leaving everything
 * inside strings alone. Each comment is replaced by spaces (its line breaks kept), so
 * that the line and column of a syntax error still point into the file as written.
 *
 * A part file is JSON; comments and trailing commas are tolerated so that a commented
 * example (as the authoring guide has them) can be imported as it is.
 */
export function stripJsonComments(text: string): string {
  let out = '';
  let index = 0;
  let inString = false;
  while (index < text.length) {
    const character = text[index] ?? '';
    const next = text[index + 1] ?? '';
    if (inString) {
      out += character;
      if (character === '\\') {
        out += next;
        index += 2;
        continue;
      }
      if (character === '"') inString = false;
      index += 1;
      continue;
    }
    if (character === '"') {
      inString = true;
      out += character;
      index += 1;
      continue;
    }
    if (character === '/' && next === '/') {
      while (index < text.length && text[index] !== '\n') {
        out += ' ';
        index += 1;
      }
      continue;
    }
    if (character === '/' && next === '*') {
      const end = text.indexOf('*/', index + 2);
      const stop = end === -1 ? text.length : end + 2;
      for (; index < stop; index++) out += text[index] === '\n' ? '\n' : ' ';
      continue;
    }
    out += character;
    index += 1;
  }
  return withoutTrailingCommas(out);
}

/** Replaces by a space every comma that only whitespace separates from a closing bracket. */
function withoutTrailingCommas(text: string): string {
  let out = '';
  let inString = false;
  for (let index = 0; index < text.length; index++) {
    const character = text[index] ?? '';
    if (inString) {
      out += character;
      if (character === '\\') {
        out += text[index + 1] ?? '';
        index += 1;
      } else if (character === '"') {
        inString = false;
      }
      continue;
    }
    if (character === '"') inString = true;
    if (character === ',') {
      let next = index + 1;
      while (/\s/.test(text[next] ?? '')) next += 1;
      if (text[next] === '}' || text[next] === ']') {
        out += ' ';
        continue;
      }
    }
    out += character;
  }
  return out;
}
