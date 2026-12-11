import { saveProjectAsFile } from '../persistence/project-io.ts';
import { useEditorStore } from '../state/editor-store.ts';
import { useSimStore } from '../state/sim-store.ts';

/** True while the user is typing somewhere; the editor's single-key shortcuts stay out of the way. */
function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement)
  );
}

/**
 * The editor's keyboard shortcuts (SPEC 12). Returns true when the key was used, so the
 * caller can stop the browser from also acting on it.
 */
export function handleShortcut(event: KeyboardEvent): boolean {
  if (isTyping(event.target)) return false;
  // A dialog answers its own keys.
  if (event.target instanceof Element && event.target.closest('[aria-modal="true"]') !== null) {
    return false;
  }
  const editor = useEditorStore.getState();
  const key = event.key.toLowerCase();
  const mod = event.ctrlKey || event.metaKey;

  if (mod && !event.altKey) {
    switch (key) {
      case 'z':
        if (event.shiftKey) {
          editor.redo();
        } else {
          editor.undo();
        }
        return true;
      case 'y':
        editor.redo();
        return true;
      case 'd':
        editor.duplicateSelection();
        return true;
      case 'c':
        // Leave copying of selected text alone.
        if ((window.getSelection()?.toString() ?? '') !== '') return false;
        editor.copySelection();
        return true;
      case 'v':
        editor.paste();
        return true;
      case 'a':
        editor.selectAll();
        return true;
      case 's':
        saveProjectAsFile();
        return true;
      case 'o':
        document.getElementById('open-project-file')?.click();
        return true;
      default:
        return false;
    }
  }
  if (event.altKey) return false;

  switch (key) {
    case 'escape':
      if (useSimStore.getState().probing && editor.mode.kind === 'idle') {
        useSimStore.getState().setProbing(false);
      } else {
        editor.cancel();
      }
      return true;
    case 'delete':
      editor.deleteSelection();
      return true;
    case 'backspace':
      if (editor.mode.kind === 'wiring') {
        editor.removeLastBend();
      } else {
        editor.deleteSelection();
      }
      return true;
    case 'r':
      editor.rotateSelection();
      return true;
    default:
      return false;
  }
}
