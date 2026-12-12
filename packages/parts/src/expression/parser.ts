/**
 * Lexer and parser of the part expression language (docs/SPEC.md, section 8.9).
 * Hand-written on purpose: expressions come from part files, which are untrusted, so
 * they are never handed to `eval` or `Function`.
 */

/** A syntax error, with the 1-based column it was found at. */
export class ExpressionSyntaxError extends Error {
  readonly column: number;

  constructor(message: string, column: number) {
    super(`${message} (column ${column})`);
    this.name = 'ExpressionSyntaxError';
    this.column = column;
  }
}

export type Namespace = 'prop' | 'ctl' | 'state' | 'master';
export type UnaryOperator = '-' | '+' | '!';
export type BinaryOperator =
  '+' | '-' | '*' | '/' | '%' | '<' | '<=' | '>' | '>=' | '==' | '!=' | '&&' | '||';

export type ExpressionNode =
  | { readonly type: 'number'; readonly value: number }
  | { readonly type: 'string'; readonly value: string; readonly column: number }
  | { readonly type: 'boolean'; readonly value: boolean }
  | {
      readonly type: 'reference';
      readonly namespace: Namespace;
      readonly path: readonly string[];
      readonly column: number;
    }
  | { readonly type: 'unary'; readonly operator: UnaryOperator; readonly argument: ExpressionNode }
  | {
      readonly type: 'binary';
      readonly operator: BinaryOperator;
      readonly left: ExpressionNode;
      readonly right: ExpressionNode;
    }
  | {
      readonly type: 'conditional';
      readonly test: ExpressionNode;
      readonly consequent: ExpressionNode;
      readonly alternate: ExpressionNode;
    }
  | {
      readonly type: 'call';
      readonly name: string;
      readonly arguments: readonly ExpressionNode[];
      readonly column: number;
    };

interface Token {
  readonly kind: 'number' | 'string' | 'name' | 'symbol' | 'end';
  readonly text: string;
  readonly value: number;
  readonly column: number;
}

const SYMBOLS = [
  '&&',
  '||',
  '==',
  '!=',
  '<=',
  '>=',
  '+',
  '-',
  '*',
  '/',
  '%',
  '<',
  '>',
  '!',
  '(',
  ')',
  ',',
  '?',
  ':',
  '.',
];
const NUMBER = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*/;

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < source.length) {
    const character = source[index] ?? '';
    const column = index + 1;
    if (/\s/.test(character)) {
      index += 1;
      continue;
    }
    const rest = source.slice(index);
    const number = NUMBER.exec(rest)?.[0];
    if (number !== undefined) {
      tokens.push({ kind: 'number', text: number, value: Number(number), column });
      index += number.length;
      continue;
    }
    const name = NAME.exec(rest)?.[0];
    if (name !== undefined) {
      tokens.push({ kind: 'name', text: name, value: 0, column });
      index += name.length;
      continue;
    }
    if (character === "'" || character === '"') {
      const close = source.indexOf(character, index + 1);
      if (close < 0)
        throw new ExpressionSyntaxError('this text is missing its closing quote', column);
      tokens.push({ kind: 'string', text: source.slice(index + 1, close), value: 0, column });
      index = close + 1;
      continue;
    }
    const symbol = SYMBOLS.find((candidate) => rest.startsWith(candidate));
    if (symbol === undefined) {
      throw new ExpressionSyntaxError(`unexpected character "${character}"`, column);
    }
    tokens.push({ kind: 'symbol', text: symbol, value: 0, column });
    index += symbol.length;
  }
  tokens.push({ kind: 'end', text: '', value: 0, column: source.length + 1 });
  return tokens;
}

/** Binary operators by precedence, weakest first. All are left-associative. */
const PRECEDENCE: readonly (readonly BinaryOperator[])[] = [
  ['||'],
  ['&&'],
  ['==', '!='],
  ['<', '<=', '>', '>='],
  ['+', '-'],
  ['*', '/', '%'],
];

const NAMESPACES: readonly string[] = ['prop', 'ctl', 'state', 'master'];

class Parser {
  private readonly tokens: Token[];
  private position = 0;

  constructor(source: string) {
    this.tokens = tokenize(source);
  }

  parse(): ExpressionNode {
    if (this.peek().kind === 'end') {
      throw new ExpressionSyntaxError('the expression is empty', 1);
    }
    const node = this.conditional();
    const leftover = this.peek();
    if (leftover.kind !== 'end') {
      throw new ExpressionSyntaxError(`unexpected "${leftover.text}"`, leftover.column);
    }
    return node;
  }

  private peek(): Token {
    const token = this.tokens[this.position];
    if (token === undefined) throw new Error('Internal error: read past the end of the tokens.');
    return token;
  }

  private next(): Token {
    const token = this.peek();
    if (token.kind !== 'end') this.position += 1;
    return token;
  }

  private isSymbol(text: string): boolean {
    const token = this.peek();
    return token.kind === 'symbol' && token.text === text;
  }

  private expectSymbol(text: string, context: string): void {
    const token = this.peek();
    if (!this.isSymbol(text)) {
      const found = token.kind === 'end' ? 'the end of the expression' : `"${token.text}"`;
      throw new ExpressionSyntaxError(
        `expected "${text}" ${context}, found ${found}`,
        token.column,
      );
    }
    this.position += 1;
  }

  private conditional(): ExpressionNode {
    const test = this.binary(0);
    if (!this.isSymbol('?')) return test;
    this.position += 1;
    const consequent = this.conditional();
    this.expectSymbol(':', 'in a "test ? a : b" choice');
    const alternate = this.conditional();
    return { type: 'conditional', test, consequent, alternate };
  }

  private binary(level: number): ExpressionNode {
    const operators = PRECEDENCE[level];
    if (operators === undefined) return this.unary();
    let left = this.binary(level + 1);
    for (;;) {
      const token = this.peek();
      const operator = operators.find(
        (candidate) => token.kind === 'symbol' && token.text === candidate,
      );
      if (operator === undefined) return left;
      this.position += 1;
      left = { type: 'binary', operator, left, right: this.binary(level + 1) };
    }
  }

  private unary(): ExpressionNode {
    const token = this.peek();
    if (
      token.kind === 'symbol' &&
      (token.text === '-' || token.text === '+' || token.text === '!')
    ) {
      this.position += 1;
      return { type: 'unary', operator: token.text, argument: this.unary() };
    }
    return this.primary();
  }

  private primary(): ExpressionNode {
    const token = this.next();
    switch (token.kind) {
      case 'number':
        return { type: 'number', value: token.value };
      case 'string':
        return { type: 'string', value: token.text, column: token.column };
      case 'name':
        return this.named(token);
      case 'symbol':
        if (token.text === '(') {
          const inner = this.conditional();
          this.expectSymbol(')', 'to close the bracket');
          return inner;
        }
        throw new ExpressionSyntaxError(`unexpected "${token.text}"`, token.column);
      case 'end':
        throw new ExpressionSyntaxError('the expression ends too early', token.column);
    }
  }

  private named(token: Token): ExpressionNode {
    if (token.text === 'true' || token.text === 'false') {
      return { type: 'boolean', value: token.text === 'true' };
    }
    if (this.isSymbol('(')) {
      this.position += 1;
      const args: ExpressionNode[] = [];
      if (!this.isSymbol(')')) {
        do {
          args.push(this.conditional());
        } while (this.isSymbol(',') && this.next().kind === 'symbol');
      }
      this.expectSymbol(')', `to close the call to ${token.text}()`);
      return { type: 'call', name: token.text, arguments: args, column: token.column };
    }
    if (NAMESPACES.includes(token.text)) {
      const path: string[] = [];
      while (this.isSymbol('.')) {
        this.position += 1;
        const part = this.next();
        if (part.kind !== 'name') {
          throw new ExpressionSyntaxError(`expected a name after "."`, part.column);
        }
        path.push(part.text);
      }
      if (path.length === 0) {
        throw new ExpressionSyntaxError(
          `"${token.text}" must be followed by a name, as in ${token.text}.something`,
          token.column,
        );
      }
      return { type: 'reference', namespace: token.text as Namespace, path, column: token.column };
    }
    throw new ExpressionSyntaxError(
      `unknown name "${token.text}": values are written prop.name, ctl.name or state.name, and functions name(...)`,
      token.column,
    );
  }
}

/** Parses an expression into a syntax tree. Throws {@link ExpressionSyntaxError}. */
export function parseExpression(source: string): ExpressionNode {
  return new Parser(source).parse();
}
