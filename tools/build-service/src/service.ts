import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';

/**
 * The local build service (SPEC 4.3, 7.2): the editor's Build button sends the sketch's
 * files here, `arduino-cli` compiles them, and the compiled program goes back to the page
 * as Intel HEX text. It listens on the loopback interface only and answers only pages
 * served from this computer.
 */

/** The boards the service builds for, by the fully qualified board name arduino-cli uses. */
export const BOARDS: readonly string[] = [
  'arduino:avr:uno',
  'arduino:avr:nano:cpu=atmega328',
  'arduino:avr:nano:cpu=atmega328old',
];

/** Source files a sketch may hold, besides `libraries.txt`. */
const SOURCE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*\.(ino|h|hpp|c|cpp)$/;
/** A line of `libraries.txt`: a library name as the Library Manager knows it, and a version. */
const LIBRARY = /^[A-Za-z0-9][A-Za-z0-9 _.-]*(@[0-9][0-9A-Za-z.-]*)?$/;
const MAX_REQUEST_BYTES = 2_000_000;
const COMPILE_TIMEOUT_MS = 180_000;

export interface SketchFile {
  readonly name: string;
  readonly content: string;
}

/** Where a compiler message points, for the editor to mark. */
export interface BuildMessage {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly severity: 'error' | 'warning';
  readonly message: string;
}

export type BuildResult =
  | {
      readonly ok: true;
      readonly hex: string;
      readonly log: string;
      readonly messages: readonly BuildMessage[];
    }
  | { readonly ok: false; readonly log: string; readonly messages: readonly BuildMessage[] };

export interface ServiceOptions {
  /** The arduino-cli executable. */
  readonly cli: string;
  /** Arguments put before every command: for a CLI that is run by an interpreter. */
  readonly prefix?: readonly string[];
  /** Environment for arduino-cli, e.g. its ARDUINO_DIRECTORIES_* settings. */
  readonly env?: NodeJS.ProcessEnv;
  /** Version of this service, reported by /health. */
  readonly version: string;
  /**
   * Origins besides this computer's that may build, exactly as the browser sends them
   * (`https://name.github.io`): a copy of the app published on the web.
   */
  readonly allowOrigins?: readonly string[];
}

/** A request the service refuses, with the reason the page is told. */
export class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface Run {
  readonly code: number;
  readonly output: string;
}

function run(options: ServiceOptions, args: readonly string[]): Promise<Run> {
  return new Promise((resolve) => {
    execFile(
      options.cli,
      [...(options.prefix ?? []), ...args],
      {
        env: { ...process.env, ...options.env },
        timeout: COMPILE_TIMEOUT_MS,
        maxBuffer: 8_000_000,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const code =
          error === null ? 0 : typeof error.code === 'number' ? error.code : error.killed ? -2 : -1;
        const missing = error !== null && (error as NodeJS.ErrnoException).code === 'ENOENT';
        resolve({
          code: missing ? -3 : code,
          output: missing
            ? `arduino-cli was not found at "${options.cli}".`
            : `${stdout}${stderr}`.trim(),
        });
      },
    );
  });
}

/**
 * The compiler's output as the page shows it: without terminal colours, and with the
 * service's temporary folder taken out of file paths, so that `sketch.ino:14:1` reads as
 * the user's own file.
 */
export function readableLog(output: string, folders: readonly string[]): string {
  // eslint-disable-next-line no-control-regex -- terminal colour codes start with ESC
  let text = output.replace(/\u001b\[[0-9;]*m/g, '');
  // The deepest folder first, so that its parent does not leave a piece of it behind.
  const sorted = [...folders].sort((a, b) => b.length - a.length);
  for (const folder of sorted) {
    for (const prefix of [folder + sep, folder + '/']) text = text.split(prefix).join('');
  }
  return text.replace(/\r\n/g, '\n');
}

/** Reads the compiler's `file:line:column: error: message` lines. */
export function parseMessages(log: string, files: readonly string[]): BuildMessage[] {
  const messages: BuildMessage[] = [];
  for (const line of log.split(/\r?\n/)) {
    const match = /^(.*?):(\d+):(\d+): (fatal error|error|warning): (.*)$/.exec(line);
    if (match === null) continue;
    const [, path = '', lineNo = '0', column = '0', kind = 'error', message = ''] = match;
    const file = files.find((name) => path.endsWith(name));
    if (file === undefined) continue;
    messages.push({
      file,
      line: Number(lineNo),
      column: Number(column),
      severity: kind === 'warning' ? 'warning' : 'error',
      message,
    });
  }
  return messages;
}

/** Checks what the page sent: the board, and files a sketch can hold. */
export function readBuildRequest(body: unknown): { board: string; files: SketchFile[] } {
  if (typeof body !== 'object' || body === null) {
    throw new RequestError(400, 'The request is not a build request.');
  }
  const { board, files } = body as { board?: unknown; files?: unknown };
  if (typeof board !== 'string' || !BOARDS.includes(board)) {
    throw new RequestError(
      400,
      `The service builds for ${BOARDS.join(', ')}; not "${String(board)}".`,
    );
  }
  if (!Array.isArray(files)) throw new RequestError(400, 'The request has no files.');
  const checked: SketchFile[] = [];
  for (const file of files as unknown[]) {
    const { name, content } = (file ?? {}) as { name?: unknown; content?: unknown };
    if (typeof name !== 'string' || typeof content !== 'string') {
      throw new RequestError(400, 'Every file needs a name and a content.');
    }
    if (name !== 'libraries.txt' && !SOURCE.test(name)) {
      throw new RequestError(
        400,
        `"${name}" is not the name of a sketch file (.ino, .h, .c, .cpp).`,
      );
    }
    if (checked.some((other) => other.name === name)) {
      throw new RequestError(400, `"${name}" is sent twice.`);
    }
    checked.push({ name, content });
  }
  const sketches = checked.filter((file) => file.name.endsWith('.ino'));
  if (sketches.length !== 1) {
    throw new RequestError(400, 'A sketch has exactly one .ino file.');
  }
  return { board, files: checked };
}

/** The libraries `libraries.txt` asks for: one per line, `#` starts a comment. */
export function readLibraries(text: string): string[] {
  const libraries: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    if (line === '') continue;
    if (!LIBRARY.test(line)) {
      throw new RequestError(
        400,
        `libraries.txt: "${line}" is not a library name (Name or Name@1.2.3).`,
      );
    }
    libraries.push(line);
  }
  return libraries;
}

/** Compiles a sketch. The files are written to a folder of their own, removed afterwards. */
export async function build(
  options: ServiceOptions,
  board: string,
  files: readonly SketchFile[],
): Promise<BuildResult> {
  const main = files.find((file) => file.name.endsWith('.ino'));
  if (main === undefined) throw new RequestError(400, 'A sketch has exactly one .ino file.');
  const libraries = readLibraries(
    files.find((file) => file.name === 'libraries.txt')?.content ?? '',
  );
  const sources = files.filter((file) => file.name !== 'libraries.txt');
  const root = await mkdtemp(join(tmpdir(), 'circuit-sim-build-'));
  try {
    // arduino-cli wants the sketch in a folder named after its .ino file.
    const sketchName = main.name.slice(0, -'.ino'.length);
    const folder = join(root, sketchName);
    const output = join(root, 'out');
    await mkdir(folder);
    await mkdir(output);
    const folders = [root, folder, output];
    for (const file of sources) await writeFile(join(folder, file.name), file.content, 'utf8');

    let log = '';
    for (const library of libraries) {
      const installed = await run(options, ['lib', 'install', library]);
      log += `$ arduino-cli lib install ${library}\n${readableLog(installed.output, folders)}\n`;
      if (installed.code !== 0) return { ok: false, log, messages: [] };
    }
    const compiled = await run(options, [
      'compile',
      '--fqbn',
      board,
      '--output-dir',
      output,
      folder,
    ]);
    const shown = readableLog(compiled.output, folders);
    log += shown;
    const messages = parseMessages(
      shown,
      sources.map((file) => file.name),
    );
    if (compiled.code !== 0) {
      if (compiled.code === -2) log += '\nThe build took too long and was stopped.';
      return { ok: false, log, messages };
    }
    const hex = await readFile(join(output, `${main.name}.hex`), 'utf8');
    return { ok: true, hex, log, messages };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * Pages served from this computer may call the service, and the origins the user named
 * when starting it; nothing else may.
 */
export function allowedOrigin(
  origin: string | undefined,
  allowOrigins: readonly string[] = [],
): boolean {
  if (origin === undefined) return false;
  if (allowOrigins.includes(origin)) return true;
  try {
    const url = new URL(origin);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    );
  } catch {
    return false;
  }
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_REQUEST_BYTES) throw new RequestError(413, 'The sketch is too large.');
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new RequestError(400, 'The request is not JSON.');
  }
}

/** The HTTP handler: GET /health and POST /build, one build at a time. */
export function createHandler(
  options: ServiceOptions,
): (request: IncomingMessage, response: ServerResponse) => void {
  let queue: Promise<unknown> = Promise.resolve();
  const send = (response: ServerResponse, status: number, body: unknown): void => {
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body));
  };

  return (request, response) => {
    const origin = request.headers.origin;
    if (origin !== undefined) {
      if (!allowedOrigin(origin, options.allowOrigins)) {
        send(response, 403, {
          ok: false,
          error:
            'Only pages served from this computer may build. Start the service with --allow-origin to admit another.',
        });
        return;
      }
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Vary', 'Origin');
      response.setHeader('Access-Control-Allow-Methods', 'GET, POST');
      response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      // Chrome asks before a public page reaches a private address (Private Network Access).
      response.setHeader('Access-Control-Allow-Private-Network', 'true');
    }
    const path = (request.url ?? '/').split('?')[0];
    if (request.method === 'OPTIONS') {
      response.writeHead(204);
      response.end();
      return;
    }
    if (request.method === 'GET' && path === '/health') {
      void run(options, ['version', '--format', 'json']).then((version) => {
        let arduinoCli: string | null = null;
        if (version.code === 0) {
          try {
            arduinoCli = String(
              (JSON.parse(version.output) as { VersionString?: unknown }).VersionString,
            );
          } catch {
            arduinoCli = version.output;
          }
        }
        send(response, 200, {
          ok: true,
          service: 'circuit-sim-build',
          version: options.version,
          arduinoCli,
          boards: BOARDS,
        });
      });
      return;
    }
    if (request.method === 'POST' && path === '/build') {
      const job = queue.then(async () => {
        try {
          const { board, files } = readBuildRequest(await readBody(request));
          send(response, 200, await build(options, board, files));
        } catch (error) {
          if (error instanceof RequestError) {
            send(response, error.status, { ok: false, error: error.message });
          } else {
            send(response, 500, { ok: false, error: String(error) });
          }
        }
      });
      queue = job;
      return;
    }
    send(response, 404, {
      ok: false,
      error: 'Not found. The service answers GET /health and POST /build.',
    });
  };
}
