import { join } from 'node:path';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  allowedOrigin,
  readableLog,
  build,
  createHandler,
  parseMessages,
  readBuildRequest,
  readLibraries,
} from './service.ts';

const fake = fileURLToPath(new URL('../tests/fake-arduino-cli.mjs', import.meta.url));
// The stand-in is a Node script: run node with it, as arduino-cli would be run.
const options = { cli: process.execPath, version: 'test' };

/** The service with every arduino-cli call going to the stand-in. */
function handler() {
  return createHandler({ ...options, prefix: [fake] });
}

let server: Server | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

async function start(): Promise<string> {
  server = createServer(handler());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
}

describe('build service', () => {
  it('compiles a sketch and returns the program as Intel HEX', async () => {
    const result = await build({ ...options, prefix: [fake] }, 'arduino:avr:uno', [
      { name: 'sketch.ino', content: 'void setup() {}\nvoid loop() {}\n' },
    ]);
    expect(result).toEqual({
      ok: true,
      hex: ':00000001FF\n',
      log: 'Sketch uses 4 bytes for arduino:avr:uno.',
      messages: [],
    });
  });

  it('returns the compiler messages of a sketch that does not compile', async () => {
    const result = await build({ ...options, prefix: [fake] }, 'arduino:avr:uno', [
      { name: 'blink.ino', content: 'void setup() {\n}\nBROKEN\n' },
    ]);
    expect(result.ok).toBe(false);
    expect(result.messages).toEqual([
      {
        file: 'blink.ino',
        line: 3,
        column: 7,
        severity: 'error',
        message: "'BROKEN' was not declared in this scope",
      },
    ]);
  });

  it('installs the libraries libraries.txt lists before compiling', async () => {
    const result = await build({ ...options, prefix: [fake] }, 'arduino:avr:uno', [
      { name: 'sketch.ino', content: '' },
      { name: 'libraries.txt', content: '# needed\nServo@1.2.2\n\n' },
    ]);
    expect(result.log).toContain('$ arduino-cli lib install Servo@1.2.2\ninstalled Servo@1.2.2');
  });

  it('refuses what is not a sketch', () => {
    expect(() => readBuildRequest({ board: 'esp32:esp32:esp32', files: [] })).toThrow(
      /builds for arduino:avr:uno/,
    );
    expect(() =>
      readBuildRequest({ board: 'arduino:avr:uno', files: [{ name: '../x.ino', content: '' }] }),
    ).toThrow('"../x.ino" is not the name of a sketch file (.ino, .h, .c, .cpp).');
    expect(() =>
      readBuildRequest({ board: 'arduino:avr:uno', files: [{ name: 'a.h', content: '' }] }),
    ).toThrow('A sketch has exactly one .ino file.');
    expect(() => readLibraries('Servo; rm -rf /')).toThrow(/is not a library name/);
  });

  it('shows the compiler output without colours and without its temporary folder', () => {
    const root = join('tmp', 'circuit-sim-build-x');
    const sketch = join(root, 'sketch');
    const output = `\u001b[92mUsed platform\u001b[0m\r\n${join(sketch, 'sketch.ino')}:14:1: error: 'oops' does not name a type`;

    expect(readableLog(output, [root, sketch])).toBe(
      "Used platform\nsketch.ino:14:1: error: 'oops' does not name a type",
    );
  });

  it('reads compiler messages from the files of the sketch only', () => {
    const log = [
      "C:\\tmp\\s\\sketch\\sketch.ino:12:5: error: expected ';' before '}' token",
      '/core/wiring.c:3:1: warning: something in the core',
      'sketch/util.h:2:1: warning: unused variable',
    ].join('\n');
    expect(parseMessages(log, ['sketch.ino', 'util.h'])).toEqual([
      {
        file: 'sketch.ino',
        line: 12,
        column: 5,
        severity: 'error',
        message: "expected ';' before '}' token",
      },
      { file: 'util.h', line: 2, column: 1, severity: 'warning', message: 'unused variable' },
    ]);
  });

  it('answers pages from this computer and no others', async () => {
    expect(allowedOrigin('http://localhost:5173')).toBe(true);
    expect(allowedOrigin('http://127.0.0.1:4173')).toBe(true);
    expect(allowedOrigin('https://example.com')).toBe(false);
    expect(allowedOrigin(undefined)).toBe(false);
    // A published copy of the app, when the user starts the service to admit it.
    expect(allowedOrigin('https://example.github.io', ['https://example.github.io'])).toBe(true);
    expect(allowedOrigin('https://other.github.io', ['https://example.github.io'])).toBe(false);

    const url = await start();
    const health = await fetch(`${url}/health`, { headers: { Origin: 'http://localhost:5173' } });
    expect(health.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(await health.json()).toMatchObject({ ok: true, arduinoCli: '0.0.0-fake' });

    const foreign = await fetch(`${url}/build`, {
      method: 'POST',
      headers: { Origin: 'https://example.com', 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(foreign.status).toBe(403);

    const built = await fetch(`${url}/build`, {
      method: 'POST',
      headers: { Origin: 'http://localhost:5173', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        board: 'arduino:avr:uno',
        files: [{ name: 'sketch.ino', content: '' }],
      }),
    });
    expect(await built.json()).toMatchObject({ ok: true, hex: ':00000001FF\n' });
  });
});
