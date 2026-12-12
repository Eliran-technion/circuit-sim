import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { boardsOf, targetBoard } from '../firmware/boards.ts';
import { lookupPart } from '../library/catalog.ts';
import { useEditorStore } from '../state/editor-store.ts';
import { useSimStore } from '../state/sim-store.ts';

const ENDINGS = {
  none: { label: 'No line ending', text: '' },
  lf: { label: 'Newline', text: '\n' },
  cr: { label: 'Carriage return', text: '\r' },
  crlf: { label: 'Both NL & CR', text: '\r\n' },
} as const;

type Ending = keyof typeof ENDINGS;

/**
 * The Serial Monitor (SPEC 7.2): what a board writes on its serial port, and a line to
 * send it. The text is taken from the chip's UART as bytes, so it reads right at any baud
 * rate the sketch chooses.
 */
export function SerialPanel() {
  const project = useEditorStore((state) => state.project);
  const boards = useMemo(() => boardsOf(project, lookupPart), [project]);
  const serial = useSimStore((state) => state.serial);
  const status = useSimStore((state) => state.status);
  const [chosen, setChosen] = useState<string | null>(null);
  const [line, setLine] = useState('');
  const [ending, setEnding] = useState<Ending>('lf');
  const [follow, setFollow] = useState(true);
  const output = useRef<HTMLPreElement>(null);
  const boardId = useId();
  const endingId = useId();

  const fallback = targetBoard(project, lookupPart)?.instance.instanceId;
  const board =
    chosen !== null && boards.some((entry) => entry.instance.instanceId === chosen)
      ? chosen
      : fallback;
  const text = board === undefined ? '' : (serial[board] ?? '');

  useEffect(() => {
    if (follow && output.current !== null) {
      output.current.scrollTop = output.current.scrollHeight;
    }
  }, [text, follow]);

  if (board === undefined) {
    return (
      <p className="panel__note">
        There is no microcontroller board on the bench, so there is no serial port to show.
      </p>
    );
  }

  const send = (): void => {
    if (status === 'stopped') return;
    useSimStore.getState().sendSerial(board, line + ENDINGS[ending].text);
    setLine('');
  };

  return (
    <div className="serial">
      <div className="serial__bar">
        {boards.length > 1 && (
          <label className="code-panel__field" htmlFor={boardId}>
            Board
            <select
              id={boardId}
              value={board}
              onChange={(event) => {
                setChosen(event.currentTarget.value);
              }}
            >
              {boards.map((entry) => (
                <option key={entry.instance.instanceId} value={entry.instance.instanceId}>
                  {entry.instance.instanceId} ({entry.definition.meta.name})
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="problems__setting">
          <input
            type="checkbox"
            checked={follow}
            onChange={(event) => {
              setFollow(event.currentTarget.checked);
            }}
          />
          Autoscroll
        </label>
        <button
          type="button"
          className="button"
          disabled={text === ''}
          onClick={() => {
            useSimStore.getState().clearSerial(board);
          }}
        >
          Clear
        </button>
      </div>
      <pre
        ref={output}
        className="serial__output"
        aria-label={`Serial output of ${board}`}
        tabIndex={0}
      >
        {text === ''
          ? status === 'stopped'
            ? `Start the circuit to see what ${board} writes on its serial port.`
            : `${board} has written nothing on its serial port yet.`
          : text}
      </pre>
      <form
        className="serial__input"
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        <input
          type="text"
          className="field__input"
          aria-label={`Text to send to ${board}`}
          placeholder={status === 'stopped' ? 'Start the circuit to send text' : 'Text to send'}
          disabled={status === 'stopped'}
          value={line}
          onChange={(event) => {
            setLine(event.currentTarget.value);
          }}
        />
        <label className="visually-hidden" htmlFor={endingId}>
          Line ending
        </label>
        <select
          id={endingId}
          value={ending}
          onChange={(event) => {
            setEnding(event.currentTarget.value as Ending);
          }}
        >
          {Object.entries(ENDINGS).map(([id, entry]) => (
            <option key={id} value={id}>
              {entry.label}
            </option>
          ))}
        </select>
        <button type="submit" className="button" disabled={status === 'stopped'}>
          Send
        </button>
      </form>
    </div>
  );
}
