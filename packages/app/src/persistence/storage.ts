import { parseProject, serializeProject, type Project } from '@circuit-sim/sim';

/**
 * Projects are kept in IndexedDB (SPEC 4.1, 16): every project under its id, and the id
 * of the one that was open last. Where IndexedDB is missing or blocked the app still
 * works; it just does not remember anything between visits.
 */
const DATABASE = 'circuit-sim';
const PROJECTS = 'projects';
const SETTINGS = 'settings';
/** The user's own parts (SPEC 15.4), each as the text of its part file, by part id. */
const PARTS = 'parts';
const LAST_PROJECT = 'lastProjectId';
/** Settings key of the time a project was last stored, ms since 1970. */
const savedAtKey = (id: string): string => `savedAt:${id}`;

/** A project kept in the browser, as the project list shows it. */
export interface StoredProject {
  readonly id: string;
  readonly name: string;
  readonly parts: number;
  /** When it was last stored, ms since 1970; undefined for one stored before this was kept. */
  readonly savedAt: number | undefined;
}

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
      // Version 2 added the store of the user's parts.
      const opened = globalThis.indexedDB.open(DATABASE, 2);
      opened.onupgradeneeded = () => {
        const database = opened.result;
        if (!database.objectStoreNames.contains(PROJECTS)) database.createObjectStore(PROJECTS);
        if (!database.objectStoreNames.contains(SETTINGS)) database.createObjectStore(SETTINGS);
        if (!database.objectStoreNames.contains(PARTS)) database.createObjectStore(PARTS);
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
    transaction.objectStore(SETTINGS).put(Date.now(), savedAtKey(project.id));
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

/** Every project kept in the browser, the most recently stored first. */
export async function storedProjects(): Promise<StoredProject[]> {
  const database = await open();
  if (database === null) return [];
  try {
    const transaction = database.transaction([PROJECTS, SETTINGS], 'readonly');
    const projects = transaction.objectStore(PROJECTS);
    const ids: IDBValidKey[] = await request(projects.getAllKeys());
    const texts: unknown[] = await request(projects.getAll());
    const list: StoredProject[] = [];
    for (const [index, id] of ids.entries()) {
      const text = texts[index];
      if (typeof id !== 'string' || typeof text !== 'string') continue;
      const parsed = parseProject(text);
      if (!parsed.ok) continue;
      const savedAt: unknown = await request(transaction.objectStore(SETTINGS).get(savedAtKey(id)));
      list.push({
        id,
        name: parsed.project.name,
        parts: parsed.project.parts.length,
        savedAt: typeof savedAt === 'number' ? savedAt : undefined,
      });
    }
    return list.sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
  } catch {
    return [];
  }
}

/** A project kept in the browser, or null when there is no such project or it cannot be read. */
export async function loadStoredProject(id: string): Promise<Project | null> {
  const database = await open();
  if (database === null) return null;
  try {
    const transaction = database.transaction(PROJECTS, 'readonly');
    const text: unknown = await request(transaction.objectStore(PROJECTS).get(id));
    if (typeof text !== 'string') return null;
    const parsed = parseProject(text);
    return parsed.ok ? parsed.project : null;
  } catch {
    return null;
  }
}

/** Forgets a project kept in the browser. */
export async function deleteStoredProject(id: string): Promise<boolean> {
  const database = await open();
  if (database === null) return false;
  try {
    const transaction = database.transaction([PROJECTS, SETTINGS], 'readwrite');
    transaction.objectStore(PROJECTS).delete(id);
    transaction.objectStore(SETTINGS).delete(savedAtKey(id));
    await finished(transaction);
    return true;
  } catch {
    return false;
  }
}

function finished(transaction: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => {
      resolve();
    };
    transaction.onerror = () => {
      reject(transaction.error ?? new Error('IndexedDB transaction failed.'));
    };
    transaction.onabort = transaction.onerror;
  });
}

/** Keeps a part of the user's library. Returns false when nothing could be stored. */
export async function storePart(id: string, fileText: string): Promise<boolean> {
  const database = await open();
  if (database === null) return false;
  try {
    const transaction = database.transaction(PARTS, 'readwrite');
    transaction.objectStore(PARTS).put(fileText, id);
    await finished(transaction);
    return true;
  } catch {
    return false;
  }
}

/** Forgets a part of the user's library. */
export async function deleteStoredPart(id: string): Promise<boolean> {
  const database = await open();
  if (database === null) return false;
  try {
    const transaction = database.transaction(PARTS, 'readwrite');
    transaction.objectStore(PARTS).delete(id);
    await finished(transaction);
    return true;
  } catch {
    return false;
  }
}

/** The text of every part file in the user's library. */
export async function storedParts(): Promise<string[]> {
  const database = await open();
  if (database === null) return [];
  try {
    const transaction = database.transaction(PARTS, 'readonly');
    const values: unknown[] = await request(transaction.objectStore(PARTS).getAll());
    return values.filter((value): value is string => typeof value === 'string');
  } catch {
    return [];
  }
}
