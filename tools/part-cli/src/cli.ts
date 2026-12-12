import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  BehaviorSandbox,
  PART_SCHEMA_VERSION,
  formatPartError,
  formatQuantity,
  loadPartFromText,
  runSelfTestsAsync,
  type LoadedPart,
  type PartError,
  type PartPin,
  type SelfTestResult,
} from '@circuit-sim/parts';
import packageJson from '../package.json' with { type: 'json' };
import { createNodeSandboxWorker } from './node-sandbox.ts';

/** What a CLI invocation produced. `main.ts` writes it to the real process. */
export interface CliResult {
  /** 0 = success, 1 = a part file failed, 2 = the command line could not be carried out. */
  exitCode: 0 | 1 | 2;
  stdout: string;
  stderr: string;
}

/** Commands of spec section 15. */
const COMMANDS = {
  validate: 'Check part files: format, consistency, behavior script and self-tests.',
  test: 'Run the self-tests of part files and show every expectation.',
  preview: 'Show what a part file contains: pins, ratings, rules, self-test results.',
} as const;

type CommandName = keyof typeof COMMANDS;

function isCommandName(value: string): value is CommandName {
  return Object.hasOwn(COMMANDS, value);
}

export function usage(): string {
  return [
    'Usage: npm run part -- <command> <file.part.json or folder>...',
    '',
    'Commands:',
    ...Object.entries(COMMANDS).map(([name, summary]) => `  ${name.padEnd(10)}${summary}`),
    '',
    'Options:',
    '  --svg <file>      With preview: also write the part drawing to an SVG file.',
    '  -h, --help        Show this help.',
    '  -v, --version     Show the tool version and the part format version.',
    '',
    'A folder stands for every .part.json (or commented .part.jsonc) file inside it.',
    '',
  ].join('\n');
}

export function versionLine(): string {
  return `part-cli ${packageJson.version} (part format ${PART_SCHEMA_VERSION})\n`;
}

/** Thrown for problems with the command line or the file system, not with a part. */
class UsageError extends Error {}

function collectFiles(targets: readonly string[]): string[] {
  const files: string[] = [];
  const visit = (path: string, explicit: boolean): void => {
    let stats;
    try {
      stats = statSync(path);
    } catch {
      throw new UsageError(`Cannot find "${path}".`);
    }
    if (stats.isDirectory()) {
      for (const name of readdirSync(path).sort()) visit(join(path, name), false);
    } else if (explicit || path.endsWith('.part.json') || path.endsWith('.part.jsonc')) {
      files.push(path);
    }
  };
  for (const target of targets) visit(target, true);
  if (files.length === 0) throw new UsageError('No .part.json or .part.jsonc files found.');
  return files;
}

function displayPath(path: string): string {
  const local = relative(process.cwd(), path);
  return (local.startsWith('..') ? path : local).replaceAll('\\', '/');
}

interface Checked {
  readonly file: string;
  readonly part: LoadedPart | undefined;
  readonly errors: readonly PartError[];
  readonly warnings: readonly PartError[];
  readonly tests: readonly SelfTestResult[];
}

/** Everything SPEC 8.10 asks for: schema, semantic checks, script, self-tests. */
async function checkFile(file: string, sandbox: BehaviorSandbox): Promise<Checked> {
  const loaded = loadPartFromText(readFileSync(file, 'utf8'));
  if (!loaded.ok) {
    return { file, part: undefined, errors: loaded.errors, warnings: loaded.warnings, tests: [] };
  }
  const { part } = loaded;
  const errors: PartError[] = [];
  if (part.script !== undefined) {
    const props = Object.fromEntries(
      (part.definition.properties ?? []).map((property) => [property.id, property.default]),
    );
    const outcome = await sandbox.load(file, part.script, {
      pins: [...part.pinIds],
      props,
      seed: 1,
    });
    sandbox.unload(file);
    if (outcome.status === 'timeout') {
      errors.push({ path: 'model.source', message: 'the script did not finish loading in time' });
      sandbox.restart();
    } else if (outcome.status === 'error') {
      errors.push({
        path: 'model.source',
        message: `the script does not load: ${outcome.message}`,
      });
    }
  }
  return {
    file,
    part,
    errors,
    warnings: loaded.warnings,
    tests: await runSelfTestsAsync(part, sandbox),
  };
}

/** A test of a part this build cannot simulate yet (a board) is skipped, not failed. */
function testsPassed(checked: Checked): boolean {
  return checked.tests.every((test) => test.status === 'passed' || test.status === 'unsupported');
}

function skipped(checked: Checked): number {
  return checked.tests.filter((test) => test.status === 'unsupported').length;
}

function isValid(checked: Checked): boolean {
  return checked.part !== undefined && checked.errors.length === 0 && testsPassed(checked);
}

function describeTestFailure(test: SelfTestResult): string[] {
  const lines = [
    `  self-test "${test.name}": ${test.status}${test.message === undefined ? '' : ` - ${test.message}`}`,
  ];
  for (const expectation of test.expectations) {
    if (!expectation.passed) lines.push(`    ${expectation.subject} ${expectation.detail}`);
  }
  return lines;
}

function reportValidate(results: readonly Checked[]): string {
  const lines: string[] = [];
  for (const checked of results) {
    const count = checked.tests.length;
    const notRun = skipped(checked);
    lines.push(
      isValid(checked)
        ? `ok    ${displayPath(checked.file)}  (${count} self-${count === 1 ? 'test' : 'tests'}${notRun === 0 ? '' : `, ${notRun} not run: this build cannot simulate the part yet`})`
        : `FAIL  ${displayPath(checked.file)}`,
    );
    for (const error of checked.errors) lines.push(`  ${formatPartError(error)}`);
    for (const warning of checked.warnings) lines.push(`  warning: ${formatPartError(warning)}`);
    for (const test of checked.tests) {
      if (test.status !== 'passed' && test.status !== 'unsupported') {
        lines.push(...describeTestFailure(test));
      }
    }
  }
  const failed = results.filter((checked) => !isValid(checked)).length;
  lines.push('');
  lines.push(
    failed === 0
      ? `${results.length} ${results.length === 1 ? 'part is' : 'parts are'} valid.`
      : `${failed} of ${results.length} ${results.length === 1 ? 'part' : 'parts'} failed.`,
  );
  return `${lines.join('\n')}\n`;
}

function reportTest(results: readonly Checked[]): string {
  const lines: string[] = [];
  for (const checked of results) {
    lines.push(displayPath(checked.file));
    for (const error of checked.errors) lines.push(`  ${formatPartError(error)}`);
    if (checked.part !== undefined && checked.tests.length === 0) lines.push('  (no self-tests)');
    for (const test of checked.tests) {
      lines.push(
        `  ${test.status === 'passed' ? 'pass' : test.status.toUpperCase()}  ${test.name}`,
      );
      if (test.message !== undefined) lines.push(`        ${test.message}`);
      for (const expectation of test.expectations) {
        lines.push(
          `        ${expectation.passed ? ' ' : 'x'} ${expectation.subject} ${expectation.detail}`,
        );
      }
    }
    lines.push('');
  }
  const tests = results.flatMap((checked) => checked.tests);
  const passed = tests.filter((test) => test.status === 'passed').length;
  lines.push(`${passed} of ${tests.length} self-tests passed.`);
  return `${lines.join('\n')}\n`;
}

function pinLimits(pin: PartPin): string {
  const parts: string[] = [];
  const { limits } = pin;
  if (limits?.vMin !== undefined || limits?.vMax !== undefined) {
    parts.push(`${limits.vMin ?? '?'} to ${limits.vMax ?? '?'} V`);
  }
  if (limits?.iMaxSource !== undefined)
    parts.push(`source ${formatQuantity(limits.iMaxSource, 'A')}`);
  if (limits?.iMaxSink !== undefined) parts.push(`sink ${formatQuantity(limits.iMaxSink, 'A')}`);
  return parts.join(', ');
}

function reportPreview(checked: Checked): string {
  const { part } = checked;
  if (part === undefined) return reportValidate([checked]);
  const { definition } = part;
  const { meta } = definition;
  const lines = [
    `${meta.name}  (${definition.id} ${definition.version})`,
    `  ${meta.category}${meta.manufacturer === undefined ? '' : `, ${meta.manufacturer}`}${meta.mpn === undefined || meta.mpn === '' ? '' : ` ${meta.mpn}`}`,
  ];
  if (meta.description !== undefined) lines.push(`  ${meta.description}`);
  lines.push(
    '',
    `Drawing  ${definition.visual.widthMm} x ${definition.visual.heightMm} mm${definition.visual.model3d === undefined ? '' : `, 3D model of ${definition.visual.model3d.solids.length} solids`}`,
  );
  lines.push(
    `Model    ${definition.model.kind}${part.elements.length > 0 ? `, ${part.elements.length} ${part.elements.length === 1 ? 'element' : 'elements'}` : ''}`,
  );
  if (part.script !== undefined) {
    lines.push('         This part contains script code that runs in the sandbox.');
  }

  lines.push('', 'Pins');
  const idWidth = Math.max(...definition.pins.map((pin) => pin.id.length), 2);
  const nameWidth = Math.max(...definition.pins.map((pin) => pin.name.length), 4);
  for (const pin of definition.pins) {
    lines.push(
      `  ${pin.id.padEnd(idWidth)}  ${pin.name.padEnd(nameWidth)}  ${pin.type.padEnd(13)}  ${pinLimits(pin)}`.trimEnd(),
    );
  }
  for (const [title, items] of [
    ['Properties', definition.properties ?? []],
    ['Controls', definition.controls ?? []],
  ] as const) {
    if (items.length === 0) continue;
    lines.push('', title);
    for (const item of items) {
      const range =
        item.min !== undefined && item.max !== undefined ? `, ${item.min} to ${item.max}` : '';
      lines.push(
        `  ${item.id}: ${item.label} (${item.type}, default ${JSON.stringify(item.default)}${item.unit === undefined ? '' : ` ${item.unit}`}${range})`,
      );
    }
  }
  if (part.rules.length > 0) {
    lines.push('', 'Rules');
    for (const { rule } of part.rules) {
      lines.push(`  ${rule.id} (${rule.severity}, ${rule.phase}): ${rule.title}`);
    }
  }
  lines.push('', 'Self-tests');
  if (checked.tests.length === 0) lines.push('  (none)');
  for (const test of checked.tests) {
    lines.push(`  ${test.status === 'passed' ? 'pass' : test.status.toUpperCase()}  ${test.name}`);
  }
  for (const error of checked.errors) lines.push('', formatPartError(error));
  for (const warning of checked.warnings) lines.push(`warning: ${formatPartError(warning)}`);
  if (meta.notes !== undefined) lines.push('', `Notes: ${meta.notes}`);
  return `${lines.join('\n')}\n`;
}

export async function run(argv: readonly string[]): Promise<CliResult> {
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

  // Split the remaining arguments into targets and the one option that takes a value.
  const targets: string[] = [];
  let svgPath: string | undefined;
  for (let index = 0; index < rest.length; index++) {
    const argument = rest[index] ?? '';
    if (argument === '--svg') {
      svgPath = rest[index + 1];
      index += 1;
      if (svgPath === undefined || first !== 'preview') {
        return {
          exitCode: 2,
          stdout: '',
          stderr: `--svg needs a file name and only works with preview.\n\n${usage()}`,
        };
      }
    } else if (argument.startsWith('-')) {
      return { exitCode: 2, stdout: '', stderr: `Unknown option "${argument}".\n\n${usage()}` };
    } else {
      targets.push(argument);
    }
  }
  if (targets.length === 0) {
    return {
      exitCode: 2,
      stdout: '',
      stderr: `"${first}" needs a part file or a folder.\n\n${usage()}`,
    };
  }

  const sandbox = new BehaviorSandbox(createNodeSandboxWorker);
  try {
    const files = collectFiles(targets);
    if (first === 'preview' && files.length !== 1) {
      throw new UsageError(`preview shows one part at a time, got ${files.length} files.`);
    }
    const results: Checked[] = [];
    for (const file of files) results.push(await checkFile(file, sandbox));

    let stdout: string;
    if (first === 'validate') {
      stdout = reportValidate(results);
    } else if (first === 'test') {
      stdout = reportTest(results);
    } else {
      const [only] = results;
      stdout = only === undefined ? '' : reportPreview(only);
      if (svgPath !== undefined && only?.part !== undefined) {
        writeFileSync(svgPath, only.part.definition.visual.svg);
        stdout += `\nDrawing written to ${displayPath(svgPath)}\n`;
      }
    }
    return { exitCode: results.every(isValid) ? 0 : 1, stdout, stderr: '' };
  } catch (error) {
    if (error instanceof UsageError)
      return { exitCode: 2, stdout: '', stderr: `${error.message}\n` };
    throw error;
  } finally {
    sandbox.dispose();
  }
}
