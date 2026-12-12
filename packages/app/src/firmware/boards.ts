import { isAvrCore, parseIntelHex, AVR_CORES, HexError } from '@circuit-sim/mcu';
import type { PartDefinition } from '@circuit-sim/parts';
import type {
  BoardMode,
  FirmwareData,
  FirmwareMode,
  PartInstanceData,
  PartLookup,
  Project,
} from '@circuit-sim/sim';

/** The sketch of a board running compiled firmware (SPEC 7.2). */
export const SKETCH_INO = 'sketch.ino';
/** The sketch of a board in scripted mode (SPEC 7.3). */
export const SKETCH_JS = 'sketch.js';
/** The libraries the build service installs before compiling (SPEC 7.2). */
export const LIBRARIES_TXT = 'libraries.txt';

export const SCRIPTED_LABEL = 'Scripted mode — not real firmware';

/** What is written in a new sketch. */
export const TEMPLATES: Readonly<Record<string, string>> = {
  [SKETCH_INO]: `// Blink: the LED on pin 13 on for half a second, off for half a second.
void setup() {
  pinMode(LED_BUILTIN, OUTPUT);
  Serial.begin(9600);
  Serial.println("Hello from the board");
}

void loop() {
  digitalWrite(LED_BUILTIN, HIGH);
  delay(500);
  digitalWrite(LED_BUILTIN, LOW);
  delay(500);
}
`,
  [SKETCH_JS]: `// Scripted mode: JavaScript with an Arduino-like API. Not real firmware.
// delay() takes simulated time: write "await delay(ms)" in an async function.
function setup() {
  pinMode(LED_BUILTIN, OUTPUT);
  Serial.println("Hello from the scripted sketch");
}

async function loop() {
  digitalWrite(LED_BUILTIN, HIGH);
  await delay(500);
  digitalWrite(LED_BUILTIN, LOW);
  await delay(500);
}
`,
  [LIBRARIES_TXT]: `# One library per line, as the Arduino Library Manager names it, e.g.
# Servo@1.2.2
`,
};

export interface BoardOnBench {
  readonly instance: PartInstanceData;
  readonly definition: PartDefinition;
}

/** The microcontroller boards on the bench, in the order they were placed. */
export function boardsOf(project: Project, lookup: PartLookup): BoardOnBench[] {
  const boards: BoardOnBench[] = [];
  for (const instance of project.parts) {
    const definition = lookup(instance.partId)?.definition;
    if (definition?.model.kind === 'mcu') boards.push({ instance, definition });
  }
  return boards;
}

/** The board the project's code is for: the one it names, else the first on the bench. */
export function targetBoard(project: Project, lookup: PartLookup): BoardOnBench | undefined {
  const boards = boardsOf(project, lookup);
  const named = project.firmware.board;
  return boards.find((board) => board.instance.instanceId === named) ?? boards[0];
}

/** The arduino-cli board a part's program is compiled for; none for a chip not emulated. */
export function fqbnOf(definition: PartDefinition): string | undefined {
  const model = definition.model;
  if (model.kind !== 'mcu' || !isAvrCore(model.core)) return undefined;
  if (definition.id === 'arduino-nano') return 'arduino:avr:nano:cpu=atmega328';
  return 'arduino:avr:uno';
}

export function modeOf(firmware: FirmwareData): FirmwareMode {
  return firmware.mode ?? 'program';
}

/** How a board will run when the circuit is started: the simulation's own choice, foreseen. */
export function expectedBoardMode(
  project: Project,
  lookup: PartLookup,
  instanceId: string,
): BoardMode {
  const target = targetBoard(project, lookup);
  if (target?.instance.instanceId !== instanceId) return 'panel';
  const { firmware } = project;
  if (modeOf(firmware) === 'scripted') {
    return firmware.files.some((file) => file.name === SKETCH_JS) ? 'scripted' : 'panel';
  }
  if (firmware.program === undefined || fqbnOf(target.definition) === undefined) return 'panel';
  return programSize(target.definition, firmware.program.hex) === undefined ? 'panel' : 'program';
}

/** The number of bytes of a program, or undefined when the file is not one. */
export function programSize(definition: PartDefinition, hex: string): number | undefined {
  const model = definition.model;
  const capacity =
    model.kind === 'mcu' && isAvrCore(model.core) ? AVR_CORES[model.core].flashBytes : 32768;
  try {
    return parseIntelHex(hex, capacity).size;
  } catch (error) {
    if (error instanceof HexError) return undefined;
    throw error;
  }
}

/** Why a file is not a program the board can run, or undefined when it is one. */
export function programProblem(definition: PartDefinition, hex: string): string | undefined {
  const model = definition.model;
  const capacity =
    model.kind === 'mcu' && isAvrCore(model.core) ? AVR_CORES[model.core].flashBytes : 32768;
  try {
    parseIntelHex(hex, capacity);
    return undefined;
  } catch (error) {
    if (error instanceof HexError) return error.message;
    throw error;
  }
}

/** The text of a file of the sketch, or what a new sketch starts with. */
export function fileText(firmware: FirmwareData, name: string): string {
  return firmware.files.find((file) => file.name === name)?.content ?? TEMPLATES[name] ?? '';
}

/** The firmware with one file written. */
export function withFile(firmware: FirmwareData, name: string, content: string): FirmwareData {
  const others = firmware.files.filter((file) => file.name !== name);
  const index = firmware.files.findIndex((file) => file.name === name);
  const files = [...others];
  files.splice(index === -1 ? files.length : index, 0, { name, content });
  return { ...firmware, files };
}

/** The files sent to the build service: the sketch, and libraries.txt when it lists any. */
export function buildFiles(firmware: FirmwareData): { name: string; content: string }[] {
  const files = [{ name: SKETCH_INO, content: fileText(firmware, SKETCH_INO) }];
  for (const file of firmware.files) {
    if (file.name === SKETCH_INO || file.name === SKETCH_JS) continue;
    files.push({ name: file.name, content: file.content });
  }
  return files;
}

/** A short fingerprint of the files a program was built from, to tell when they change. */
export function digestOf(files: readonly { name: string; content: string }[]): string {
  let hash = 2166136261;
  const text = JSON.stringify(files.map((file) => [file.name, file.content]));
  for (let index = 0; index < text.length; index++) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
