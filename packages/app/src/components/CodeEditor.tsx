import type * as MonacoApi from 'monaco-editor/editor/editor.api';
import { useEffect, useRef, useState } from 'react';
import { useUiStore } from '../state/ui-store.ts';

type Monaco = typeof MonacoApi;
type Editor = ReturnType<Monaco['editor']['create']>;

export interface CodeMarker {
  readonly line: number;
  readonly column: number;
  readonly severity: 'error' | 'warning';
  readonly message: string;
}

/** Monaco does not run in a test's simulated DOM; the plain text area stands in there. */
const canLoadMonaco = typeof navigator !== 'undefined' && !navigator.userAgent.includes('jsdom');

/**
 * The text of one file of the sketch. Monaco is loaded the first time this is shown; until
 * it is there, and wherever it cannot run, a plain text area edits the same text.
 */
export function CodeEditor({
  value,
  language,
  label,
  markers,
  onChange,
}: {
  value: string;
  language: 'cpp' | 'javascript' | 'plaintext';
  label: string;
  markers: readonly CodeMarker[];
  onChange: (text: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<{ monaco: Monaco; editor: Editor } | null>(null);
  const [ready, setReady] = useState(false);
  const theme = useUiStore((state) => state.theme);
  const change = useRef(onChange);
  useEffect(() => {
    change.current = onChange;
  });
  const initial = useRef({ value, language, theme });

  useEffect(() => {
    if (!canLoadMonaco) return;
    let disposed = false;
    void import('../firmware/monaco.ts')
      .then(({ monaco }) => {
        if (disposed || host.current === null) return;
        const created = monaco.editor.create(host.current, {
          value: initial.current.value,
          language: initial.current.language,
          theme: initial.current.theme === 'dark' ? 'vs-dark' : 'vs',
          automaticLayout: true,
          minimap: { enabled: false },
          fontSize: 13,
          tabSize: 2,
          scrollBeyondLastLine: false,
          ariaLabel: label,
        });
        created.onDidChangeModelContent(() => {
          change.current(created.getValue());
        });
        editor.current = { monaco, editor: created };
        setReady(true);
      })
      .catch(() => {
        // Monaco could not be loaded: the text area stays, and does the same job.
      });
    return () => {
      disposed = true;
      editor.current?.editor.dispose();
      editor.current = null;
    };
    // The editor is made once; what changes afterwards is applied by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const current = editor.current;
    if (current === null) return;
    // Only text that came from elsewhere (another file, a template): typing is already there.
    if (current.editor.getValue() !== value) current.editor.setValue(value);
  }, [value, ready]);

  useEffect(() => {
    const current = editor.current;
    const model = current?.editor.getModel();
    if (current === null || model === null || model === undefined) return;
    current.monaco.editor.setModelLanguage(model, language);
  }, [language, ready]);

  useEffect(() => {
    editor.current?.monaco.editor.setTheme(theme === 'dark' ? 'vs-dark' : 'vs');
  }, [theme, ready]);

  useEffect(() => {
    const current = editor.current;
    const model = current?.editor.getModel();
    if (current === null || model === null || model === undefined) return;
    current.monaco.editor.setModelMarkers(
      model,
      'build',
      markers.map((marker) => ({
        startLineNumber: marker.line,
        startColumn: marker.column,
        endLineNumber: marker.line,
        endColumn: model.getLineMaxColumn(Math.min(marker.line, model.getLineCount())),
        message: marker.message,
        severity:
          marker.severity === 'error'
            ? current.monaco.MarkerSeverity.Error
            : current.monaco.MarkerSeverity.Warning,
      })),
    );
  }, [markers, ready]);

  return (
    <div className="code-editor">
      <div ref={host} className="code-editor__monaco" hidden={!ready} />
      {!ready && (
        <textarea
          className="code-editor__text"
          aria-label={label}
          spellCheck={false}
          value={value}
          onChange={(event) => {
            onChange(event.currentTarget.value);
          }}
        />
      )}
    </div>
  );
}
