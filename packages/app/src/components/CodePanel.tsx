import type { FirmwareData, FirmwareMode } from '@circuit-sim/sim';
import { useId, useMemo, useRef, useState } from 'react';
import { buildSketch, type CompilerMessage } from '../firmware/build-client.ts';
import {
  LIBRARIES_TXT,
  SCRIPTED_LABEL,
  SKETCH_INO,
  SKETCH_JS,
  boardsOf,
  buildFiles,
  digestOf,
  fileText,
  fqbnOf,
  modeOf,
  programProblem,
  programSize,
  targetBoard,
  withFile,
} from '../firmware/boards.ts';
import { lookupPart } from '../library/catalog.ts';
import { useEditorStore } from '../state/editor-store.ts';
import { useSimStore } from '../state/sim-store.ts';
import { CodeEditor } from './CodeEditor.tsx';

type BuildState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'building' }
  | {
      readonly kind: 'done';
      readonly ok: boolean;
      readonly text: string;
      readonly log: string;
      readonly messages: readonly CompilerMessage[];
    };

const LANGUAGE: Record<string, 'cpp' | 'javascript' | 'plaintext'> = {
  [SKETCH_INO]: 'cpp',
  [SKETCH_JS]: 'javascript',
  [LIBRARIES_TXT]: 'plaintext',
};

/** The files shown for a mode: the sketch of that mode, and for programs libraries.txt. */
function filesOf(mode: FirmwareMode): string[] {
  return mode === 'scripted' ? [SKETCH_JS] : [SKETCH_INO, LIBRARIES_TXT];
}

/**
 * The Code tab (SPEC 7.2, 7.3): the sketch of the board, built by the local build service
 * or uploaded as a compiled file, or in scripted mode a JavaScript sketch.
 */
export function CodePanel() {
  const project = useEditorStore((state) => state.project);
  const firmware = project.firmware;
  const boards = useMemo(() => boardsOf(project, lookupPart), [project]);
  const target = targetBoard(project, lookupPart);
  const mode = modeOf(firmware);
  const status = useSimStore((state) => state.status);
  const [file, setFile] = useState<string>(mode === 'scripted' ? SKETCH_JS : SKETCH_INO);
  const [build, setBuild] = useState<BuildState>({ kind: 'idle' });
  const [uploadProblem, setUploadProblem] = useState<string | null>(null);
  const upload = useRef<HTMLInputElement>(null);
  const boardId = useId();
  const modeId = useId();

  const setFirmware = (next: FirmwareData): void => {
    useEditorStore.getState().setFirmware(next);
  };
  const shown = filesOf(mode).includes(file) ? file : (filesOf(mode)[0] ?? SKETCH_INO);

  if (target === undefined) {
    return (
      <p className="panel__note">
        There is no microcontroller board on the bench. Place one from Microcontrollers in the
        library to write code for it.
      </p>
    );
  }

  const fqbn = fqbnOf(target.definition);
  const files = buildFiles(firmware);
  const program = firmware.program;
  const size = program === undefined ? undefined : programSize(target.definition, program.hex);
  const current = program?.builtFrom !== undefined && program.builtFrom === digestOf(files);
  const running = status !== 'stopped';

  const programLine = (): string => {
    if (fqbn === undefined) {
      return `The ${target.definition.meta.name}'s firmware is not emulated in this build. Use scripted mode to run a JavaScript sketch on it, or set its pins by hand in the Inspector.`;
    }
    if (program === undefined) {
      return 'No program yet: Build the code, or upload a compiled .hex file. Until then the board’s pins are set by hand in the Inspector.';
    }
    if (size === undefined) return `${program.name} is not a program the board can run.`;
    if (program.builtFrom === undefined) {
      return `The board runs ${program.name} (${String(size)} bytes), an uploaded file.`;
    }
    return current
      ? `The board runs this code, built: ${String(size)} bytes of flash.`
      : `The code has changed since it was built. The board runs the last build (${String(size)} bytes); Build again to run the change.`;
  };

  const startBuild = async (): Promise<void> => {
    if (fqbn === undefined) return;
    setBuild({ kind: 'building' });
    const sent = buildFiles(useEditorStore.getState().project.firmware);
    const outcome = await buildSketch(fqbn, sent);
    if (outcome.kind === 'unavailable') {
      setBuild({ kind: 'done', ok: false, text: outcome.reason, log: '', messages: [] });
      return;
    }
    if (outcome.kind === 'failed') {
      const errors = outcome.messages.filter((message) => message.severity === 'error').length;
      setBuild({
        kind: 'done',
        ok: false,
        text:
          errors > 0
            ? `The code does not compile: ${String(errors)} error${errors === 1 ? '' : 's'}, marked in the editor.`
            : 'The build failed; the compiler’s output is below.',
        log: outcome.log,
        messages: outcome.messages,
      });
      return;
    }
    const latest = useEditorStore.getState().project.firmware;
    setFirmware({
      ...latest,
      mode: 'program',
      board: target.instance.instanceId,
      program: { name: `${SKETCH_INO}.hex`, hex: outcome.hex, builtFrom: digestOf(sent) },
    });
    setBuild({
      kind: 'done',
      ok: true,
      text: running
        ? 'Built. The circuit started again with the new program.'
        : 'Built. Press Run to start the circuit with the new program.',
      log: outcome.log,
      messages: outcome.messages,
    });
  };

  const onUpload = async (picked: File | undefined): Promise<void> => {
    if (picked === undefined) return;
    const hex = await picked.text();
    const problem = programProblem(target.definition, hex);
    if (problem !== undefined) {
      setUploadProblem(`${picked.name} cannot be used: ${problem}.`);
      return;
    }
    setUploadProblem(null);
    const latest = useEditorStore.getState().project.firmware;
    setFirmware({
      ...latest,
      mode: 'program',
      board: target.instance.instanceId,
      program: { name: picked.name, hex },
    });
  };

  const messages =
    build.kind === 'done' ? build.messages.filter((message) => message.file === shown) : [];

  return (
    <div className="code-panel">
      <div className="code-panel__bar">
        {boards.length > 1 && (
          <label className="code-panel__field" htmlFor={boardId}>
            Board
            <select
              id={boardId}
              value={target.instance.instanceId}
              onChange={(event) => {
                setFirmware({ ...firmware, board: event.currentTarget.value });
              }}
            >
              {boards.map((board) => (
                <option key={board.instance.instanceId} value={board.instance.instanceId}>
                  {board.instance.instanceId} ({board.definition.meta.name})
                </option>
              ))}
            </select>
          </label>
        )}
        {boards.length === 1 && (
          <span className="code-panel__board">
            {target.instance.instanceId} ({target.definition.meta.name})
          </span>
        )}
        <label className="code-panel__field" htmlFor={modeId}>
          Runs
          <select
            id={modeId}
            value={mode}
            onChange={(event) => {
              const next = event.currentTarget.value as FirmwareMode;
              // The sketch the editor shows is the one that runs: a new one is saved as such.
              const sketch = next === 'scripted' ? SKETCH_JS : SKETCH_INO;
              const kept = firmware.files.some((entry) => entry.name === sketch)
                ? firmware
                : withFile(firmware, sketch, fileText(firmware, sketch));
              setFirmware({ ...kept, mode: next });
              setFile(next === 'scripted' ? SKETCH_JS : SKETCH_INO);
            }}
          >
            <option value="program">Compiled firmware (C++)</option>
            <option value="scripted">Scripted mode (JavaScript)</option>
          </select>
        </label>
        {mode === 'program' ? (
          <>
            <button
              type="button"
              className="button button--primary"
              disabled={fqbn === undefined || build.kind === 'building'}
              title="Compile the code with the local build service (arduino-cli)"
              onClick={() => {
                void startBuild();
              }}
            >
              {build.kind === 'building' ? 'Building…' : 'Build'}
            </button>
            <button
              type="button"
              className="button"
              disabled={fqbn === undefined}
              title="Use a program compiled elsewhere: an Intel HEX file (.hex)"
              onClick={() => upload.current?.click()}
            >
              Upload .hex
            </button>
            <input
              ref={upload}
              type="file"
              accept=".hex,.ihex"
              hidden
              aria-label="Compiled program file"
              onChange={(event) => {
                const picked = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                void onUpload(picked);
              }}
            />
          </>
        ) : (
          <span className="code-panel__badge">{SCRIPTED_LABEL}</span>
        )}
        {running && (
          <button
            type="button"
            className="button"
            title="Stop the circuit and start it again, so that the code runs from the start"
            onClick={() => {
              useSimStore.getState().restart();
            }}
          >
            Restart
          </button>
        )}
      </div>

      <p className="code-panel__status" role="status">
        {mode === 'scripted'
          ? 'The sketch runs as JavaScript with an Arduino-like API (pinMode, digitalWrite, analogRead, await delay, Serial, Wire, SPI). It is not the board’s real firmware. An edit takes effect when the circuit is started again.'
          : programLine()}
      </p>
      {uploadProblem !== null && (
        <p className="panel__note panel__note--problem" role="alert">
          {uploadProblem}
        </p>
      )}
      {build.kind === 'done' && (
        <p
          className={build.ok ? 'panel__note' : 'panel__note panel__note--problem'}
          role={build.ok ? 'status' : 'alert'}
        >
          {build.text}
        </p>
      )}

      <div className="code-panel__files" role="tablist" aria-label="Files">
        {filesOf(mode).map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            aria-selected={name === shown}
            className="code-panel__file"
            onClick={() => {
              setFile(name);
            }}
          >
            {name}
          </button>
        ))}
      </div>
      <CodeEditor
        value={fileText(firmware, shown)}
        language={LANGUAGE[shown] ?? 'plaintext'}
        label={`Code: ${shown}`}
        markers={messages}
        onChange={(text) => {
          setFirmware(withFile(useEditorStore.getState().project.firmware, shown, text));
        }}
      />
      {build.kind === 'done' && build.log !== '' && (
        <details className="code-panel__log" open={!build.ok}>
          <summary>Compiler output</summary>
          <pre>{build.log}</pre>
        </details>
      )}
    </div>
  );
}
