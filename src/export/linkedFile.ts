// A map's export can be linked to a file on this computer (File System Access API: Chromium
// desktop browsers). While the page is open, every change to the map — made here or synced
// from another device — rewrites the linked file. Links are per map and per target, and live
// in this browser only.

interface WritableHandle extends FileSystemFileHandle {
  queryPermission(d: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission(d: { mode: 'readwrite' }): Promise<PermissionState>;
}
type SavePicker = (o: { suggestedName: string; types?: { description: string; accept: Record<string, string[]> }[] }) => Promise<WritableHandle>;

export const canSaveFiles = typeof (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker === 'function';

const DB = 'diorama-files', STORE = 'links';
function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function tx<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const req = f(d.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error);
  });
}

const key = (mapId: string, target: string) => `${mapId}:${target}`;

export function linkedFile(mapId: string, target: string): Promise<WritableHandle | undefined> {
  return tx('readonly', (s) => s.get(key(mapId, target)));
}

export async function unlinkFile(mapId: string, target: string): Promise<void> {
  await tx('readwrite', (s) => s.delete(key(mapId, target)));
}

async function write(h: WritableHandle, text: string): Promise<void> {
  const w = await h.createWritable();
  await w.write(text);
  await w.close();
}

/** Ask where to save, write the file there and link it. Returns the file name, or null if cancelled. */
export async function saveAs(mapId: string, target: string, suggestedName: string, extension: string, text: string): Promise<string | null> {
  const picker = (window as unknown as { showSaveFilePicker: SavePicker }).showSaveFilePicker;
  let h: WritableHandle;
  try {
    h = await picker({ suggestedName, types: [{ description: 'Source', accept: { 'text/plain': [extension] } }] });
  } catch (e) {
    if ((e as DOMException).name === 'AbortError') return null;
    throw e;
  }
  await write(h, text);
  await tx('readwrite', (s) => s.put(h, key(mapId, target)));
  return h.name;
}

/** Write the linked file. `ask` (from a click) may prompt for permission; otherwise a lapsed
 *  permission (after a reload) reports 'needs-permission'. */
export async function writeLinked(mapId: string, target: string, text: string, ask: boolean):
    Promise<'written' | 'unlinked' | 'needs-permission'> {
  const h = await linkedFile(mapId, target);
  if (!h) return 'unlinked';
  let p = await h.queryPermission({ mode: 'readwrite' });
  if (p !== 'granted' && ask) p = await h.requestPermission({ mode: 'readwrite' });
  if (p !== 'granted') return 'needs-permission';
  await write(h, text);
  return 'written';
}
