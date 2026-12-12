/**
 * The code editor (SPEC 7.2), loaded only when the Code tab is first opened. Monaco and
 * its worker come from this app's own files: nothing is fetched from elsewhere. Only the
 * C++ and JavaScript colouring is included.
 */
import * as monaco from 'monaco-editor/editor/editor.api';
import 'monaco-editor/languages/definitions/cpp/register';
import 'monaco-editor/languages/definitions/javascript/register';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';

declare global {
  interface Window {
    MonacoEnvironment?: { getWorker(workerId: string, label: string): Worker };
  }
}

window.MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};

export { monaco };
