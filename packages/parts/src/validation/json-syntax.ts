/**
 * Finds where a JSON text first goes wrong. `JSON.parse` only says that it does, and
 * how it says so differs between JavaScript engines; a part author needs a line, a
 * column and a reason.
 */
export interface JsonSyntaxProblem {
  /** 1-based. */
  readonly line: number;
  /** 1-based. */
  readonly column: number;
  readonly message: string;
}

class Scanner {
  private readonly text: string;
  private index = 0;

  constructor(text: string) {
    this.text = text;
  }

  private fail(message: string, at = this.index): never {
    throw Object.assign(new Error(message), { at });
  }

  private skipSpace(): void {
    while (/[ \t\r\n]/.test(this.text[this.index] ?? '')) this.index += 1;
  }

  private found(): string {
    const character = this.text[this.index];
    return character === undefined ? 'the end of the file' : `"${character}"`;
  }

  document(): void {
    this.skipSpace();
    this.value();
    this.skipSpace();
    if (this.index < this.text.length)
      this.fail(`unexpected ${this.found()} after the end of the JSON value`);
  }

  private value(): void {
    const character = this.text[this.index];
    if (character === '{') {
      this.object();
    } else if (character === '[') {
      this.array();
    } else if (character === '"') {
      this.string();
    } else if (character !== undefined && /[-0-9]/.test(character)) {
      this.number();
    } else {
      const word = ['true', 'false', 'null'].find((candidate) =>
        this.text.startsWith(candidate, this.index),
      );
      if (word === undefined) {
        this.fail(
          character === "'"
            ? 'JSON text uses double quotes, not single quotes'
            : `expected a value, found ${this.found()}`,
        );
      }
      this.index += word.length;
    }
  }

  private object(): void {
    this.index += 1;
    this.skipSpace();
    if (this.text[this.index] === '}') {
      this.index += 1;
      return;
    }
    for (;;) {
      this.skipSpace();
      if (this.text[this.index] === '}')
        this.fail('there is a comma before this "}" with nothing after it');
      if (this.text[this.index] !== '"')
        this.fail(`expected a property name in double quotes, found ${this.found()}`);
      this.string();
      this.skipSpace();
      if (this.text[this.index] !== ':')
        this.fail(`expected ":" after the property name, found ${this.found()}`);
      this.index += 1;
      this.skipSpace();
      this.value();
      this.skipSpace();
      const next = this.text[this.index];
      this.index += 1;
      if (next === '}') return;
      if (next !== ',') {
        this.index -= 1;
        this.fail(`expected "," or "}", found ${this.found()}`);
      }
    }
  }

  private array(): void {
    this.index += 1;
    this.skipSpace();
    if (this.text[this.index] === ']') {
      this.index += 1;
      return;
    }
    for (;;) {
      this.skipSpace();
      if (this.text[this.index] === ']')
        this.fail('there is a comma before this "]" with nothing after it');
      this.value();
      this.skipSpace();
      const next = this.text[this.index];
      this.index += 1;
      if (next === ']') return;
      if (next !== ',') {
        this.index -= 1;
        this.fail(`expected "," or "]", found ${this.found()}`);
      }
    }
  }

  private string(): void {
    const start = this.index;
    this.index += 1;
    for (;;) {
      const character = this.text[this.index];
      if (character === undefined)
        this.fail('this text is never closed with a double quote', start);
      if (character === '\n') this.fail('a line break inside text; write it as \\n', this.index);
      this.index += 1;
      if (character === '"') return;
      if (character === '\\') {
        const escape = this.text[this.index] ?? '';
        if (escape === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(this.text.slice(this.index + 1, this.index + 5))) {
            this.fail('\\u must be followed by four hexadecimal digits', this.index - 1);
          }
          this.index += 5;
        } else if ('"\\/bfnrt'.includes(escape) && escape !== '') {
          this.index += 1;
        } else {
          this.fail(
            `"\\${escape}" is not a valid escape; write a backslash as \\\\`,
            this.index - 1,
          );
        }
      }
    }
  }

  private number(): void {
    const match = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(
      this.text.slice(this.index),
    );
    if (match === null) this.fail('this is not a valid number');
    this.index += match[0].length;
  }
}

/** The first syntax problem in a JSON text, or undefined when it is well formed. */
export function findJsonSyntaxProblem(text: string): JsonSyntaxProblem | undefined {
  try {
    new Scanner(text).document();
    return undefined;
  } catch (error) {
    const at = (error as { at?: unknown }).at;
    if (!(error instanceof Error) || typeof at !== 'number') throw error;
    const before = text.slice(0, at);
    return {
      line: before.split('\n').length,
      column: at - before.lastIndexOf('\n'),
      message: error.message,
    };
  }
}
