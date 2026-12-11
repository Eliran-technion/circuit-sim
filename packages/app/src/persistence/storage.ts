import { parseProject, serializeProject, type Project } from '@circuit-sim/sim';

/**
 * Projects are kept in IndexedDB (SPEC 4.1, 16): every project under its id, and the id
 * of the one that was open last. Where IndexedDB is missing or blocked the app still
 * works; it just does not remember anything between visits.
 */
const DATABASE = 'circuit-sim';
const PROJECTS = 'projects';
const SETTINGS = 'settings';
const LAST_PROJECT = 'lastProjectId';

function request<T>(source: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    source.onsuccess = () => {
      resolve(source.result);
    };
    source.onerror = () => {
      reject(source.error ?? new Error('IndexedDB request failed.'));
    };
  });
}

let opening: Promise<IDBDatabase | null> | undefined;

function open(): Promise<IDBDatabase | null> {
  opening ??= (async () => {
    if (!('indexedDB' in globalThis)) return null;
    try {
      const opened = globalThis.indexedDB.open(DATABASE, 1);
      opened.onupgradeneeded = () => {
        const database = opened.result;
        if (!database.objectStoreNames.contains(PROJECTS)) database.createObjectStore(PROJECTS);
        if (!database.objectStoreNames.contains(SETTINGS)) database.createObjectStore(SETTINGS);
      };
      return await request(opened);
    } catch {
      return null;
    }
  })();
  return opening;
}

/** Stores the project and marks it as the one to reopen. Returns false when nothing could be stored. */
export async function saveProject(project: Project): Promise<boolean> {
  const database = await open();
  if (database === null) return false;
  try {
    const transaction = database.transaction([PROJECTS, SETTINGS], 'readwrite');
    // Stored as the same text as a project file, so one reader handles both.
    transaction.objectStore(PROJECTS).put(serializeProject(project), project.id);
    transaction.objectStore(SETTINGS).put(project.id, LAST_PROJECT);
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => {
        resolve();
      };
      transaction.onerror = () => {
        reject(transaction.error ?? new Error('IndexedDB transaction failed.'));
      };
      transaction.onabort = transaction.onerror;
    });
    return true;
  } catch {
    return false;
  }
}

/** The project that was open last, or null when there is none or it can no longer be read. */
export async function loadLastProject(): Promise<Project | null> {
  const database = await open();
  if (database === null) return null;
  try {
    const transaction = database.transaction([PROJECTS, SETTINGS], 'readonly');
    const id: unknown = await request(transaction.objectStore(SETTINGS).get(LAST_PROJECT));
    if (typeof id !== 'string') return null;
    const text: unknown = await request(transaction.objectStore(PROJECTS).get(id));
    if (typeof text !== 'string') return null;
    const parsed = parseProject(text);
    return parsed.ok ? parsed.project : null;
  } catch {
    return null;
  }
}
