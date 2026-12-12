import { createServer } from 'node:http';
import process from 'node:process';
import { createHandler } from './service.ts';

/**
 * Starts the build service:
 * `npm run build-service [-- --port 3220 --cli <arduino-cli> --allow-origin <origin>]`.
 * arduino-cli is found on the PATH, or where ARDUINO_CLI or --cli says.
 */
const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};
const port = Number(option('--port') ?? process.env.BUILD_SERVICE_PORT ?? 3220);
const cli = option('--cli') ?? process.env.ARDUINO_CLI ?? 'arduino-cli';
// A copy of the app published on the web: --allow-origin https://name.github.io (repeatable).
const allowOrigins = args.flatMap((arg, index) =>
  arg === '--allow-origin' && args[index + 1] !== undefined ? [args[index + 1] ?? ''] : [],
);

if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  process.stderr.write(`Not a port number: ${String(port)}\n`);
  process.exit(2);
}

const server = createServer(createHandler({ cli, version: '0.1.0', allowOrigins }));
server.on('error', (error) => {
  process.stderr.write(`The build service could not start: ${error.message}\n`);
  process.exit(1);
});
// The loopback interface only: nothing on the network can reach the compiler.
server.listen(port, '127.0.0.1', () => {
  process.stdout.write(
    `circuit-sim build service on http://127.0.0.1:${String(port)} using ${cli}\n` +
      "The editor's Build button sends sketches here. Stop it with Ctrl+C.\n",
  );
});
