import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { run, usage, versionLine } from './cli.ts';

const library = fileURLToPath(new URL('../../../packages/parts/library/', import.meta.url));
const libraryPart = (id: string): string => join(library, `${id}.part.json`);
const readPart = (id: string): Record<string, unknown> =>
  JSON.parse(readFileSync(libraryPart(id), 'utf8')) as Record<string, unknown>;

const scratch = mkdtempSync(join(tmpdir(), 'part-cli-test-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** Writes a part file into the scratch folder and returns its path. */
function writePart(name: string, content: unknown): string {
  const path = join(scratch, name);
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  return path;
}

/** A behavioral part around the given script. */
function scriptedPart(source: string): Record<string, unknown> {
  return {
    schemaVersion: '1.1',
    id: 'scripted',
    version: '1.0.0',
    meta: { name: 'Scripted', category: 'sensors' },
    pins: [{ id: 'OUT', name: 'Out', type: 'output', position: { x: 1, y: 1 } }],
    visual: {
      widthMm: 2,
      heightMm: 2,
      svg: "<svg viewBox='0 0 20 20'><rect id='body' width='20' height='20'/></svg>",
    },
    model: { kind: 'behavioral', language: 'js', source },
  };
}

describe('part-cli: help and usage errors', () => {
  it('prints usage with no arguments or with a help flag', async () => {
    for (const argv of [[], ['-h'], ['--help']]) {
      expect(await run(argv)).toEqual({ exitCode: 0, stdout: usage(), stderr: '' });
    }
  });

  it('prints the tool and part format versions', async () => {
    for (const flag of ['-v', '--version']) {
      const result = await run([flag]);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe(versionLine());
      expect(result.stdout).toMatch(/^part-cli \d+\.\d+\.\d+ \(part format 1\.2\)\n$/);
    }
  });

  it('documents every command of spec section 15', () => {
    for (const command of ['validate', 'test', 'preview'])
      expect(usage()).toContain(`  ${command} `);
  });

  it.each<[string, string[], string]>([
    ['an unknown command', ['explode', 'led.part.json'], 'Unknown command "explode".'],
    ['an inherited object key as a command', ['toString', 'x'], 'Unknown command "toString".'],
    ['no file', ['validate'], '"validate" needs a part file or a folder.'],
    ['an unknown option', ['validate', '--fast', 'x'], 'Unknown option "--fast".'],
    [
      '--svg without a value',
      ['preview', 'x', '--svg'],
      '--svg needs a file name and only works with preview.',
    ],
    [
      '--svg with another command',
      ['validate', 'x', '--svg', 'out.svg'],
      '--svg needs a file name and only works with preview.',
    ],
    ['a file that does not exist', ['validate', join(scratch, 'nope.part.json')], 'Cannot find "'],
    [
      'two files for preview',
      ['preview', libraryPart('resistor'), libraryPart('inductor')],
      'preview shows one part at a time, got 2 files.',
    ],
  ])('rejects %s with exit code 2', async (_, argv, message) => {
    const result = await run(argv);

    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain(message);
  });

  it('says so when a folder holds no part files', async () => {
    const empty = mkdtempSync(join(scratch, 'empty-'));
    const result = await run(['validate', empty]);

    expect(result).toMatchObject({
      exitCode: 2,
      stderr: 'No .part.json or .part.jsonc files found.\n',
    });
  });
});

describe('part-cli validate', () => {
  it('accepts a valid part', async () => {
    const result = await run(['validate', libraryPart('led-5mm-red')]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toMatch(
      /^ok {4}.*led-5mm-red\.part\.json {2}\(4 self-tests\)\n\n1 part is valid\.\n$/,
    );
  });

  it('validates and self-tests every part of the built-in library (the M2 acceptance check)', async () => {
    const result = await run(['validate', library]);
    const lines = result.stdout.trim().split('\n');

    expect(result.exitCode).toBe(0);
    expect(lines.filter((line) => line.startsWith('ok    '))).toHaveLength(25);
    expect(lines.filter((line) => line.startsWith('FAIL'))).toEqual([]);
    expect(lines.at(-1)).toBe('25 parts are valid.');
  });

  it('reports a bad file with precise errors and exit code 1', async () => {
    const part = readPart('led-5mm-red');
    (part.pins as Record<string, unknown>[])[1]!.limits = { vMax: '6.0' };
    part.id = 'LED Red';
    const result = await run(['validate', writePart('bad-schema.part.json', part)]);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('FAIL  ');
    expect(result.stdout).toContain('  pins[1].limits.vMax: expected number, got string\n');
    expect(result.stdout).toContain('  id: "LED Red" is not valid: expected kebab-case');
    expect(result.stdout).toContain('1 of 1 part failed.');
  });

  it('reports JSON that does not parse, with the line and column', async () => {
    const text = readFileSync(libraryPart('resistor'), 'utf8').replace(
      '"version": "1.0.0",',
      '"version": "1.0.0",,',
    );
    const result = await run(['validate', writePart('bad-json.part.json', text)]);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toMatch(
      /the file is not valid JSON \(line 4, column \d+\): expected a property name in double quotes, found ","/,
    );
  });

  it('reports a failing self-test with what was measured', async () => {
    const part = readPart('resistor');
    const tests = part.selfTests as {
      expect: { expr?: string; min?: number; max?: number }[];
    }[];
    tests[0]!.expect[0] = { expr: "I('DUT.1')", min: 0.5, max: 0.6 };
    const result = await run(['validate', writePart('bad-test.part.json', part)]);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('  self-test "5 mA at 5 V with the default 1 kΩ": failed');
    expect(result.stdout).toContain("    I('DUT.1') is 0.005, expected between 0.5 and 0.6");
  });

  it('shows warnings without failing the part', async () => {
    const part = readPart('resistor');
    (part.pins as Record<string, unknown>[]).push({
      id: 'NC',
      name: 'Unused',
      type: 'passive',
      position: { x: 0.62, y: 1.25 },
    });
    const result = await run(['validate', writePart('warning.part.json', part)]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      '  warning: pins[2]: pin "NC" is not connected to anything in the model',
    );
  });

  it('loads a behavior script in the sandbox to check it', async () => {
    const good = await run([
      'validate',
      writePart(
        'script-good.part.json',
        scriptedPart('export default { init(ctx) { ctx.pin("OUT").write(1); } }'),
      ),
    ]);
    expect(good.exitCode).toBe(0);

    const broken = await run([
      'validate',
      writePart('script-broken.part.json', scriptedPart('export default { init(ctx) { ')),
    ]);
    expect(broken.exitCode).toBe(1);
    expect(broken.stdout).toMatch(/model\.source: the script does not load: SyntaxError/);

    const empty = await run([
      'validate',
      writePart('script-empty.part.json', scriptedPart('export default { helper() {} }')),
    ]);
    expect(empty.exitCode).toBe(1);
    expect(empty.stdout).toContain(
      'model.source: the script does not load: Error: the script defines none of the callbacks',
    );
  });

  it('survives a script that hangs while loading, and still checks the next file', async () => {
    const hanging = writePart(
      'script-hang.part.json',
      scriptedPart('for (;;) {} export default { init() {} }'),
    );
    const result = await run(['validate', hanging, libraryPart('resistor')]);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('model.source: the script did not finish loading in time');
    expect(result.stdout).toMatch(/ok {4}.*resistor\.part\.json/);
    expect(result.stdout).toContain('1 of 2 parts failed.');
  }, 20_000);

  it('takes several files and folders at once', async () => {
    const result = await run(['validate', libraryPart('resistor'), libraryPart('inductor')]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('2 parts are valid.');
  });
});

describe('part-cli test', () => {
  it('shows every expectation of every self-test', async () => {
    const result = await run(['test', libraryPart('resistor')]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('  pass  5 mA at 5 V with the default 1 kΩ\n');
    expect(result.stdout).toContain(
      "          I('DUT.1') is 0.005, expected between 0.00499 and 0.00501\n",
    );
    expect(result.stdout).toContain(
      '          issue RESISTOR-OVERPOWER was not raised, expected no such issue\n',
    );
    expect(result.stdout).toContain(
      '          issue RESISTOR-OVERPOWER was raised, expected it to be raised\n',
    );
    expect(result.stdout).toContain('3 of 3 self-tests passed.');
  });

  it('marks a failing expectation and exits with 1', async () => {
    const part = readPart('resistor');
    const tests = part.selfTests as { expect: unknown[] }[];
    tests[0]!.expect[0] = { expr: "I('DUT.1')", max: 0.001 };
    const result = await run(['test', writePart('failing-test.part.json', part)]);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('  FAILED  5 mA at 5 V with the default 1 kΩ\n');
    expect(result.stdout).toContain("        x I('DUT.1') is 0.005, expected at most 0.001\n");
    expect(result.stdout).toContain('2 of 3 self-tests passed.');
  });

  it('says when a part has no self-tests', async () => {
    const part = readPart('resistor');
    delete part.selfTests;
    const result = await run(['test', writePart('no-tests.part.json', part)]);

    expect(result.stdout).toContain('  (no self-tests)');
    expect(result.stdout).toContain('0 of 0 self-tests passed.');
  });
});

describe('part-cli preview', () => {
  it('summarises a part: pins, properties, controls, rules, self-tests, notes', async () => {
    const result = await run(['preview', libraryPart('potentiometer')]);

    expect(result.exitCode).toBe(0);
    for (const text of [
      'Potentiometer  (potentiometer 1.1.0)',
      '  passive, Generic',
      'Drawing  9.9 x 9.9 mm, 3D model of 6 solids',
      'Model    subcircuit, 2 elements',
      'Pins',
      '  2   Wiper',
      'Properties',
      '  resistance: Track resistance (number, default 10000 Ω, 100 to 10000000)',
      'Controls',
      '  position: Position (knob, default 0.5, 0 to 1)',
      'Rules',
      '  POT-OVERPOWER (warning, runtime): Potentiometer dissipating more than its rating',
      'Self-tests',
      '  pass  Divides 5 V in half at mid travel',
      'Notes: Linear taper.',
    ]) {
      expect(result.stdout).toContain(text);
    }
  });

  it('warns that a part contains script code', async () => {
    const result = await run([
      'preview',
      writePart('script-preview.part.json', scriptedPart('export default { init() {} }')),
    ]);

    expect(result.stdout).toContain('This part contains script code that runs in the sandbox.');
  });

  it('shows the errors of a part that does not load', async () => {
    const result = await run([
      'preview',
      writePart('preview-bad.part.json', { schemaVersion: '1.1' }),
    ]);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('  id: is required');
  });

  it('writes the drawing to a file on request', async () => {
    const target = join(scratch, 'led.svg');
    const result = await run(['preview', libraryPart('led-5mm-red'), '--svg', target]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Drawing written to ');
    expect(readFileSync(target, 'utf8')).toMatch(/^<svg viewBox='0 0 59 59'/);
  });
});

describe('part-cli entry point', () => {
  const mainPath = fileURLToPath(new URL('./main.ts', import.meta.url));

  function runMain(args: string[]) {
    // Node warns on stderr when both colour variables are set; keep the child's stderr clean
    // so the assertions below see only what the CLI itself wrote.
    const { NO_COLOR: _noColor, FORCE_COLOR: _forceColor, ...env } = process.env;
    return spawnSync(process.execPath, [mainPath, ...args], { encoding: 'utf8', env });
  }

  it('runs directly under Node and resolves the workspace packages', () => {
    const result = runMain(['--version']);
    expect(result.stderr).toBe('');
    expect(result.stdout).toBe(versionLine());
    expect(result.status).toBe(0);
  });

  it('validates a part as a real process and exits cleanly', () => {
    const result = runMain(['validate', libraryPart('diode-1n4148')]);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('1 part is valid.');
    expect(result.status).toBe(0);
  });

  it('passes the exit code through to the shell', () => {
    const result = runMain(['explode']);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Unknown command "explode"');
  });

  it('waits for the script check of a scripted part instead of exiting half-way', () => {
    const examples = fileURLToPath(new URL('../../../docs/part-examples/', import.meta.url));
    const result = runMain(['validate', join(examples, 'sensor-dht22.part.jsonc')]);

    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('1 not run: this build cannot simulate the part yet');
    expect(result.stdout).toContain('1 part is valid.');
  });
});
