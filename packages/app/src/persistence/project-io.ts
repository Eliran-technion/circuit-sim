import { loadPart } from '@circuit-sim/parts';
import {
  embedPartDefinitions,
  parseProject,
  projectFileName,
  serializeProject,
  type Project,
} from '@circuit-sim/sim';
import { isBuiltIn, lookupPart, registerPart } from '../library/catalog.ts';
import { newProject, useEditorStore } from '../state/editor-store.ts';

/**
 * Makes a project the open one. The part definitions embedded in it go through the part
 * loader first, exactly like a part the user imports, so the project can be drawn.
 * Returns the embedded parts that were refused, with the reason.
 */
export function openProject(project: Project): string[] {
  const refused: string[] = [];
  for (const definition of project.embeddedPartDefs) {
    const result = loadPart(definition);
    if (result.ok) {
      registerPart(result.part);
    } else {
      const first = result.errors[0];
      refused.push(
        `${definition.id}: ${first === undefined ? 'invalid part' : `${first.path}: ${first.message}`}`,
      );
    }
  }
  useEditorStore.getState().loadProject(project);
  return refused;
}

export function startNewProject(): void {
  useEditorStore.getState().loadProject(newProject());
}

/** The text of the project file for the open project, with its custom parts embedded. */
export function projectFileText(project: Project): string {
  return serializeProject(
    embedPartDefinitions(project, (partId) => lookupPart(partId)?.definition, isBuiltIn),
  );
}

/** Hands a file made on the page to the browser as a download. */
export function downloadFile(content: Blob, fileName: string): void {
  const url = URL.createObjectURL(content);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  // Give the browser a moment to start the download before the URL goes away.
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

/** Hands the open project to the browser as a `.circuit.json` download. */
export function saveProjectAsFile(): void {
  const { project } = useEditorStore.getState();
  downloadFile(
    new Blob([projectFileText(project)], { type: 'application/json' }),
    projectFileName(project),
  );
}

/** Opens a project from the text of a `.circuit.json` file. Problems become a notice. */
export function openProjectFromText(text: string, fileName: string): boolean {
  const parsed = parseProject(text);
  if (!parsed.ok) {
    const more = parsed.errors.length - 1;
    useEditorStore.setState({
      notice: `${fileName} could not be opened. ${parsed.errors[0] ?? ''}${
        more > 0 ? ` (and ${more} more ${more === 1 ? 'problem' : 'problems'})` : ''
      }`,
    });
    return false;
  }
  const refused = openProject(parsed.project);
  if (refused.length > 0) {
    useEditorStore.setState({
      notice: `${fileName} was opened, but ${refused.length} custom ${
        refused.length === 1 ? 'part in it is' : 'parts in it are'
      } not valid: ${refused[0] ?? ''}`,
    });
  }
  return true;
}
