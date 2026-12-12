import { describe, expect, it } from 'vitest';
import {
  EXPRESSION_FUNCTIONS,
  ExpressionEvaluationError,
  WindowState,
  compileExpression,
  type Capability,
  type ExpressionScope,
} from './compile.ts';
import { ExpressionSyntaxError, parseExpression } from './parser.ts';

const EVERYTHING: readonly Capability[] = [
  'props',
  'controls',
  'state',
  'electrical',
  'topology',
  'time',
  'window',
  'visual',
];

const scope: ExpressionScope = {
  prop: { resistance: 1000, color: 'red', enabled: true },
  ctl: { position: 0.25, pressed: false },
  state: { angle: 90, nested: { count: 3 } },
  master: { width: 0.002 },
  voltage: (pin, reference) => {
    const volts: Record<string, number> = { A: 5, K: 3, GND: 0 };
    return (volts[pin] ?? 0) - (reference === undefined ? 0 : (volts[reference] ?? 0));
  },
  current: (pin) => (pin === 'A' ? 0.02 : -0.02),
  power: () => 0.04,
  time: () => 1.5,
  connected: (pin) => pin === 'A',
  floating: (pin) => pin !== 'A',
  driven: (pin) => pin === 'A',
  netHasType: (pin, type) => pin === 'A' && type === 'power_out',
};

function evaluate(source: string): unknown {
  return compileExpression(source, { allow: EVERYTHING }).evaluate(scope);
}

function syntaxError(source: string, allow: readonly Capability[] = EVERYTHING): string {
  try {
    compileExpression(source, {
      allow,
      props: new Set(['resistance']),
      controls: new Set(['position']),
    });
  } catch (error) {
    if (error instanceof ExpressionSyntaxError) return error.message;
    throw error;
  }
  throw new Error(`"${source}" compiled, but a syntax error was expected`);
}

describe('expression language: arithmetic and logic (SPEC 8.9)', () => {
  it.each([
    ['1 + 2 * 3', 7],
    ['(1 + 2) * 3', 9],
    ['10 / 4', 2.5],
    ['10 % 4', 2],
    ['-3 + 5', 2],
    ['- -3', 3],
    ['+4', 4],
    ['2 - 3 - 4', -5],
    ['100 / 10 / 5', 2],
    ['1.5e3 + .5', 1500.5],
    ['2E-3', 0.002],
    ['1 < 2', true],
    ['2 <= 2', true],
    ['3 > 4', false],
    ['4 >= 5', false],
    ['1 == 1', true],
    ['1 != 1', false],
    ['1 < 2 && 2 < 3', true],
    ['1 > 2 || 2 > 1', true],
    ['!(1 > 2)', true],
    ['!true', false],
    ['true && false || true', true],
    ['1 + 1 == 2 && 3 * 3 == 9', true],
    ['1 > 2 ? 10 : 20', 20],
    ['true ? 1 : false ? 2 : 3', 1],
    ['false ? 1 : false ? 2 : 3', 3],
    ["'a' == 'a'", true],
    ['"a" != "b"', true],
    ['true + true', 2],
    ['5 ? 1 : 0', 1],
    ['0 ? 1 : 0', 0],
  ])('%s = %j', (source, expected) => {
    expect(evaluate(source)).toBe(expected);
  });

  it('follows IEEE arithmetic for division by zero rather than throwing', () => {
    expect(evaluate('1 / 0')).toBe(Infinity);
    expect(Number.isNaN(evaluate('0 / 0'))).toBe(true);
  });

  it('does not evaluate the branch of a choice that is not taken', () => {
    // sqrt of text would throw if it were evaluated.
    expect(evaluate("true ? 1 : sqrt('x')")).toBe(1);
  });
});

describe('expression language: namespaces', () => {
  it('reads prop.*, ctl.* and state.*', () => {
    expect(evaluate('prop.resistance * ctl.position')).toBe(250);
    expect(evaluate("prop.color == 'red'")).toBe(true);
    expect(evaluate('prop.enabled && !ctl.pressed')).toBe(true);
    expect(evaluate('state.angle + state.nested.count')).toBe(93);
  });

  it('reads state that no script has written yet as zero', () => {
    expect(evaluate('state.missing + 1')).toBe(1);
    expect(evaluate('state.nested.deeper.still')).toBe(0);
  });

  it('rejects a property or control the part does not have, listing the ones it has', () => {
    expect(syntaxError('prop.resistence')).toBe(
      'the part has no property "resistence" (it has: resistance) (column 1)',
    );
    expect(syntaxError('1 + ctl.speed')).toBe(
      'the part has no control "speed" (it has: position) (column 5)',
    );
  });

  it('rejects a path below a property or control', () => {
    expect(syntaxError('prop.resistance.max')).toContain('is a single value and has no ".max"');
  });
});

describe('expression language: functions', () => {
  it.each([
    ['min(3, 1, 2)', 1],
    ['max(3, 1, 2)', 3],
    ['min(5)', 5],
    ['abs(-2.5)', 2.5],
    ['clamp(5, 0, 1)', 1],
    ['clamp(-5, 0, 1)', 0],
    ['clamp(0.3, 0, 1)', 0.3],
    ['sqrt(16)', 4],
    ['exp(0)', 1],
    ['log(1)', 0],
    ['pow(2, 10)', 1024],
    ["V('A')", 5],
    ["V('A', 'K')", 2],
    ["I('A')", 0.02],
    ['P()', 0.04],
    ['t()', 1.5],
    ["connected('A')", true],
    ["floating('A')", false],
    ["driven('K')", false],
    ["netHasType('A', 'power_out')", true],
    ["netHasType('A', 'ground')", false],
    ["clamp(I('A') / 0.02, 0, 1)", 1],
  ])('%s = %j', (source, expected) => {
    expect(evaluate(source)).toBe(expected);
  });

  it('log is the natural logarithm and exp its inverse', () => {
    expect(evaluate('log(exp(2.5))')).toBeCloseTo(2.5, 12);
  });

  it('builds SVG transforms for visual bindings', () => {
    expect(evaluate('rotate(state.angle)')).toBe('rotate(90)');
    expect(evaluate('rotate(270 * ctl.position - 135, 49.5, 42)')).toBe('rotate(-67.5 49.5 42)');
    expect(evaluate('translate(ctl.pressed ? 21 : 0, 0)')).toBe('translate(0 0)');
    expect(evaluate('scale(1 / 3)')).toBe('scale(0.3333)');
  });

  it('documents every function SPEC 8.9 lists', () => {
    for (const name of [
      'V',
      'I',
      'P',
      'connected',
      'floating',
      'driven',
      'netHasType',
      't',
      'min',
      'max',
      'abs',
      'clamp',
      'sqrt',
      'exp',
      'log',
      'pow',
      'avg',
      'rms',
    ]) {
      expect(EXPRESSION_FUNCTIONS).toContain(name);
    }
  });

  it('rejects an unknown function, the wrong number of arguments and unquoted pin names', () => {
    expect(syntaxError('sin(1)')).toMatch(/^unknown function sin\(\) \(known: V, I, P/);
    expect(syntaxError('abs(1, 2)')).toBe('abs() takes 1 argument, got 2 (column 1)');
    expect(syntaxError('clamp(1)')).toBe('clamp() takes 3 arguments, got 1 (column 1)');
    expect(syntaxError('min()')).toBe('min() takes at least 1 arguments, got 0 (column 1)');
    expect(syntaxError('V(A)')).toContain('unknown name "A"');
    expect(syntaxError('V(1)')).toBe("V() takes a pin name in quotes, as in V('A') (column 1)");
    expect(syntaxError("netHasType('A', 'supply')")).toContain(
      'must be a pin type in quotes, one of: power_in',
    );
  });

  it('checks pin names with the function it is given', () => {
    const checkPin = (name: string): string | undefined =>
      name === 'A' ? undefined : `the part has no pin "${name}"`;
    expect(() => compileExpression("V('A')", { allow: EVERYTHING, checkPin })).not.toThrow();
    expect(() => compileExpression("I('X')", { allow: EVERYTHING, checkPin })).toThrow(
      'the part has no pin "X" (column 3)',
    );
  });
});

describe('expression language: what is allowed where', () => {
  it('refuses a capability the place does not allow, naming it', () => {
    expect(syntaxError("V('A') > 1", ['props'])).toBe(
      'V(), I() and P() cannot be used in this place (column 1)',
    );
    expect(syntaxError('t() > 1', ['props'])).toBe('t() cannot be used in this place (column 1)');
    expect(syntaxError("connected('A')", ['electrical'])).toContain(
      'connected(), floating(), driven() and netHasType()',
    );
    expect(syntaxError('avg(1, 0.05)', ['props'])).toContain('avg() and rms()');
    expect(syntaxError('rotate(1)', ['props'])).toContain('rotate(), translate() and scale()');
    expect(syntaxError('state.x', ['props'])).toBe(
      'state.* values cannot be used in this place (column 1)',
    );
    expect(syntaxError('ctl.position', ['props'])).toBe(
      'ctl.* values cannot be used in this place (column 1)',
    );
  });

  it('reports what an expression uses', () => {
    const { analysis } = compileExpression(
      "avg(I('A'), 0.05) > prop.limit && V('K', 'GND') < ctl.max",
      {
        allow: EVERYTHING,
      },
    );
    expect([...analysis.pins].sort()).toEqual(['A', 'GND', 'K']);
    expect([...analysis.props]).toEqual(['limit']);
    expect([...analysis.controls]).toEqual(['max']);
    expect([...analysis.uses].sort()).toEqual(['controls', 'electrical', 'props', 'window']);
  });

  it('fails clearly when the scope lacks something the expression needs', () => {
    const expression = compileExpression("V('A') + prop.x", { allow: EVERYTHING });
    expect(() => expression.evaluate({ prop: { x: 1 } })).toThrow(
      'V() is not available where this expression runs',
    );
    expect(() => expression.evaluate({ voltage: () => 1, prop: {} })).toThrow(
      'prop.x has no value',
    );
  });
});

describe('expression language: types', () => {
  it('refuses text where a number is needed, and the other way round', () => {
    expect(() => evaluate("1 + 'a'")).toThrow(ExpressionEvaluationError);
    expect(() => evaluate("1 + 'a'")).toThrow(
      'a value beside "+" must be a number, got the text "a"',
    );
    expect(() => evaluate("'a' ? 1 : 2")).toThrow('the test before "?" must be true or false');
    expect(() => evaluate("'a' == 1")).toThrow('cannot compare the text "a" with 1');
    expect(() => evaluate("sqrt('x')")).toThrow('an argument of sqrt() must be a number');
  });

  it('converts results on request', () => {
    const compile = (source: string) => compileExpression(source, { allow: EVERYTHING });
    expect(compile('1 < 2').number(scope)).toBe(1);
    expect(compile('0.5').boolean(scope)).toBe(true);
    expect(compile('0').boolean(scope)).toBe(false);
    expect(() => compile("'x'").number(scope)).toThrow('the result must be a number');
  });
});

describe('expression language: syntax errors', () => {
  it.each([
    ['', 'the expression is empty (column 1)'],
    ['   ', 'the expression is empty (column 1)'],
    ['1 +', 'the expression ends too early (column 4)'],
    ['(1 + 2', 'expected ")" to close the bracket, found the end of the expression (column 7)'],
    ['1 + 2)', 'unexpected ")" (column 6)'],
    ['1 2', 'unexpected "2" (column 3)'],
    [
      '1 ? 2',
      'expected ":" in a "test ? a : b" choice, found the end of the expression (column 6)',
    ],
    [
      'abs(1',
      'expected ")" to close the call to abs(), found the end of the expression (column 6)',
    ],
    ["V('A'", 'expected ")" to close the call to V(), found the end of the expression (column 6)'],
    ["'abc", 'this text is missing its closing quote (column 1)'],
    ['1 # 2', 'unexpected character "#" (column 3)'],
    ['prop', '"prop" must be followed by a name, as in prop.something (column 1)'],
    ['prop.', 'expected a name after "." (column 6)'],
    ['* 2', 'unexpected "*" (column 1)'],
  ])('%j -> %s', (source, message) => {
    expect(syntaxError(source)).toBe(message);
  });

  it('explains a bare name', () => {
    expect(syntaxError('resistance * 2')).toBe(
      'unknown name "resistance": values are written prop.name, ctl.name or state.name, and functions name(...) (column 1)',
    );
  });

  it('never executes anything: JavaScript is not the expression language', () => {
    for (const source of [
      'constructor',
      'globalThis',
      'process.exit(1)',
      '(() => 1)()',
      'this',
      'prop.constructor.constructor("return 1")()',
      '[1, 2]',
      'a = 1',
      '1; 2',
      '`x`',
    ]) {
      expect(() => compileExpression(source, { allow: EVERYTHING })).toThrow(ExpressionSyntaxError);
    }
  });

  it('parses into a tree', () => {
    expect(parseExpression('1 + 2 * 3')).toEqual({
      type: 'binary',
      operator: '+',
      left: { type: 'number', value: 1 },
      right: {
        type: 'binary',
        operator: '*',
        left: { type: 'number', value: 2 },
        right: { type: 'number', value: 3 },
      },
    });
  });
});

describe('expression language: avg() and rms()', () => {
  /** Evaluates an expression at a series of times, with `current` as the pin current. */
  function overTime(source: string, samples: readonly (readonly [number, number])[]): number[] {
    const expression = compileExpression(source, { allow: EVERYTHING });
    const windows = expression.createWindows();
    return samples.map(([time, current]) =>
      expression.number({ current: () => current, time: () => time }, windows),
    );
  }

  it('averages a constant to itself once the window is full', () => {
    const values = overTime("avg(I('A'), 0.05)", [
      [0, 0.02],
      [0.025, 0.02],
      [0.05, 0.02],
      [0.1, 0.02],
    ]);
    expect(values[2]).toBeCloseTo(0.02, 12);
    expect(values[3]).toBeCloseTo(0.02, 12);
  });

  it('counts the time before the simulation started as zero', () => {
    const values = overTime("avg(I('A'), 0.05)", [
      [0, 0.02],
      [0.01, 0.02],
    ]);
    // 10 ms of 20 mA in a 50 ms window.
    expect(values[1]).toBeCloseTo(0.004, 12);
  });

  it('lets a brief spike pass without reaching a sustained threshold', () => {
    const values = overTime("avg(I('A'), 0.05) > 0.03", [
      [0.1, 0.01],
      [0.2, 0.01],
      [0.2001, 1],
      [0.2002, 0.01],
      [0.25, 0.01],
    ]);
    expect(values).toEqual([0, 0, 0, 0, 0]);
  });

  it('forgets what left the window', () => {
    const values = overTime("avg(I('A'), 0.01)", [
      [0, 1],
      [0.01, 1],
      [0.02, 0],
      [0.03, 0],
      [0.05, 0],
    ]);
    expect(values[1]).toBeCloseTo(1, 12);
    expect(values[2]).toBeCloseTo(0.5, 12);
    expect(values[3]).toBeCloseTo(0, 12);
    expect(values[4]).toBeCloseTo(0, 12);
  });

  it('rms of a sine is its amplitude over the square root of two', () => {
    const samples: [number, number][] = [];
    for (let k = 0; k <= 2000; k++) {
      const time = k * 1e-5;
      samples.push([time, 3 * Math.sin(2 * Math.PI * 1000 * time)]);
    }
    const values = overTime("rms(I('A'), 0.01)", samples);
    expect(values[values.length - 1]).toBeCloseTo(3 / Math.SQRT2, 3);
  });

  it('keeps a separate history for each call and for each set of windows', () => {
    const expression = compileExpression("avg(I('A'), 0.01) + avg(I('A'), 0.1)", {
      allow: EVERYTHING,
    });
    expect(expression.createWindows().map((window) => window.duration)).toEqual([0.01, 0.1]);
    expect(expression.createWindows()[0]).not.toBe(expression.createWindows()[0]);
  });

  it('keeps a window filling while a condition skips the branch it is in', () => {
    // A rule that waits for its window: the average must already be full when it is read.
    const expression = compileExpression("t() > 0.1 && avg(V('A'), 0.1) < 4.5", {
      allow: EVERYTHING,
    });
    const windows = expression.createWindows();
    const at = (time: number): boolean =>
      expression.boolean({ voltage: () => 5, time: () => time }, windows);
    for (let k = 0; k <= 100; k++) expect(at(k * 0.001)).toBe(false);
    for (let k = 101; k <= 200; k++) expect(at(k * 0.001)).toBe(false);
  });

  it('brings an inner window up to date before an outer one reads it', () => {
    const expression = compileExpression("avg(avg(V('A'), 0.01) * 2, 0.01)", { allow: EVERYTHING });
    const windows = expression.createWindows();
    let value = 0;
    for (let k = 0; k <= 40; k++) {
      value = expression.number({ voltage: () => 1, time: () => k * 0.001 }, windows);
    }
    // After 40 ms both windows are full of a steady 1 V: the inner mean is 1, the outer 2.
    expect(value).toBeCloseTo(2, 12);
  });

  it('reports a failed sample only when the expression reads that window', () => {
    const expression = compileExpression("ctl.level > 0 ? avg(V('A'), 0.01) : -1", {
      allow: EVERYTHING,
    });
    const windows = expression.createWindows();
    // No voltage in the scope: the window cannot be sampled, but the branch is not taken.
    expect(expression.number({ ctl: { level: 0 }, time: () => 0 }, windows)).toBe(-1);
    expect(() => expression.number({ ctl: { level: 1 }, time: () => 0.001 }, windows)).toThrow();
  });

  it('starts again when time goes backwards (the simulation was reset)', () => {
    const window = new WindowState(0.01);
    window.update(0, 5);
    expect(window.update(0.01, 5)).toBeCloseTo(5, 12);
    expect(window.update(0, 5)).toBe(0);
    expect(window.update(0.005, 5)).toBeCloseTo(2.5, 12);
  });

  it('needs a positive literal duration', () => {
    expect(syntaxError("avg(I('A'), 0)")).toContain('must be a positive number of seconds');
    expect(syntaxError("avg(I('A'), prop.resistance)")).toContain(
      'must be a positive number of seconds',
    );
  });

  it('fails clearly when evaluated without its history', () => {
    const expression = compileExpression("avg(I('A'), 0.05)", { allow: EVERYTHING });
    expect(() => expression.number({ current: () => 1, time: () => 0 })).toThrow(
      'avg() needs its history, which was not provided',
    );
  });
});
