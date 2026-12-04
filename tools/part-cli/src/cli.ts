import { PART_SCHEMA_VERSION } from '@circuit-sim/parts';
import packageJson from '../package.json' with { type: 'json' };

/** What a CLI invocation produced. `main.ts` writes it to the real process. */
export interface CliResult {
  /** 0 = success, 1 = the part file failed, 2 = the command line could not be carried out. */
  exitCode: 0 | 1 | 2;
  stdout: string;
  stderr: string;
}

/** Commands of spec section 15, with the milestone that implements each. */
const COMMANDS = {
  validate: { summary: 'Check a part file against the schema and the semantic rules.' },
  test: { summary: 'Run the self-tests shipped inside a part file.' },
  preview: { summary: "Render a part's drawing and pin table." },
} as const;

type CommandName = keyof typeof COMMANDS;

function isCommandName(value: string): value is CommandName {
  return Object.hasOwn(COMMANDS, value);
}

export function usage(): string {
  const commandLines = Object.entries(COMMANDS).map(
    ([name, { summary }]) => `  ${`${name} <file>`.padEnd(18)}${summary}`,
  );
  return [
    'Usage: npm run part -- <command> <file.part.json>',
    '',
    'Commands:',
    ...commandLines,
    '',
    'Options:',
    '  -h, --help        Show this help.',
    '  -v, --version     Show the tool version and the part format version.',
    '',
  ].join('\n');
}

export function versionLine(): string {
  return `part-cli ${packageJson.version} (part format ${PART_SCHEMA_VERSION})\n`;
}

export function run(argv: readonly string[]): CliResult {
  const [first, ...rest] = argv;

  if (first === undefined || first === '-h' || first === '--help') {
    return { exitCode: 0, stdout: usage(), stderr: '' };
  }
  if (first === '-v' || first === '--version') {
    return { exitCode: 0, stdout: versionLine(), stderr: '' };
  }
  if (!isCommandName(first)) {
    return { exitCode: 2, stdout: '', stderr: `Unknown command "${first}".\n\n${usage()}` };
  }
  if (rest.length !== 1) {
    return {
      exitCode: 2,
      stdout: '',
      stderr: `"${first}" takes exactly one part file, got ${rest.length}.\n\n${usage()}`,
    };
  }

  // The loader, schema and self-test runner are milestone M2 (spec section 18).
  // Until then the command refuses to run rather than report a result it did not compute.
  return {
    exitCode: 2,
    stdout: '',
    stderr: `"${first}" is not available in this build yet: the part loader arrives with milestone M2.\n`,
  };
}
