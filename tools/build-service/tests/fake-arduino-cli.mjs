// A stand-in for arduino-cli in the service's tests: `compile` writes a tiny program, or
// fails with a compiler message when the sketch contains "BROKEN".
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
if (args[0] === 'version') {
  process.stdout.write('{"VersionString":"0.0.0-fake"}');
} else if (args[0] === 'lib') {
  process.stdout.write(`installed ${args[2]}`);
} else if (args[0] === 'compile') {
  const folder = args[args.length - 1];
  const output = args[args.indexOf('--output-dir') + 1];
  const main = readdirSync(folder).find((name) => name.endsWith('.ino'));
  const source = readFileSync(join(folder, main), 'utf8');
  if (source.includes('BROKEN')) {
    process.stderr.write(
      `${join(folder, main)}:3:7: error: 'BROKEN' was not declared in this scope\n`,
    );
    process.exit(1);
  }
  writeFileSync(join(output, `${main}.hex`), ':00000001FF\n');
  process.stdout.write(`Sketch uses 4 bytes for ${args[2]}.`);
} else {
  process.exit(3);
}
