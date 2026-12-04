import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { run, usage, versionLine } from './cli.ts';

describe('part-cli run()', () => {
  it('prints usage with no arguments', () => {
    expect(run([])).toEqual({ exitCode: 0, stdout: usage(), stderr: '' });
  });

  it.each(['-h', '--help'])('prints usage for %s', (flag) => {
    expect(run([flag])).toEqual({ exitCode: 0, stdout: usage(), stderr: '' });
  });

  it.each(['-v', '--version'])('prints the tool and part format versions for %s', (flag) => {
    const result = run([flag]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(versionLine());
    expect(result.stdout).toMatch(/^part-cli \d+\.\d+\.\d+ \(part format 1\.0\)\n$/);
  });

  it('documents every command of spec section 15', () => {
    for (const command of ['validate <file>', 'test <file>', 'preview <file>']) {
      expect(usage()).toContain(command);
    }
  });

  it('rejects an unknown command with a usage error', () => {
    const result = run(['explode', 'led.part.json']);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Unknown command "explode"');
  });

  it('does not treat inherited object keys as commands', () => {
    expect(run(['toString', 'led.part.json']).stderr).toContain('Unknown command "toString"');
  });

  it.each([
    [['validate'], 0],
    [['validate', 'a.part.json', 'b.part.json'], 2],
  ] as const)('requires exactly one file (%j)', (argv, count) => {
    const result = run(argv);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(`takes exactly one part file, got ${count}`);
  });

  it.each(['validate', 'test', 'preview'])(
    'refuses to run %s before the loader exists, instead of faking a result',
    (command) => {
      const result = run([command, 'led.part.json']);
      expect(result.exitCode).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('not available in this build yet');
    },
  );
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

  it('passes the exit code through to the shell', () => {
    const result = runMain(['explode']);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Unknown command "explode"');
  });
});
