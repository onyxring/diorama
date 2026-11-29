import type { World } from './world';
import { emptyWorld, migrateExits } from './world';
import { mergeTypes, ensureTypeDef, saveTypes } from './types';
import type { Shape, TypeDef } from './types';
import * as Y from 'yjs';
import { openDoc, readWorld, writeWorld, observeWorld, LOCAL, type DocHandle } from './ydoc';

// The map library. Each map is a Yjs document (see ydoc.ts) keyed by a stable id, so renaming
// never breaks anything. The list of maps comes from the store server and is cached here so
// the app also starts offline. A map created offline lives only on this device until it first
// syncs; one deleted on another device disappears here at the next refresh.

export interface MapInfo {
  id: string;
  title: string;
  updated: number;
  synced?: boolean;            // seen in the server's list at least once
}

const LIST_KEY = 'diorama.maps';
const CURRENT_KEY = 'diorama.current';
const OLD_KEY = 'diorama.store';                 // the earlier localStorage-only format
const MIGRATED_KEY = 'diorama.migrated';
const DEFAULT_TITLE = 'My World';

let maps: MapInfo[] = readList();
let current: { id: string; handle: DocHandle; world: World; unobserve: () => void; undo: Y.UndoManager } | null = null;
const remoteListeners = new Set<() => void>();
const statusListeners = new Set<(online: boolean) => void>();

function readList(): MapInfo[] {
  try { return JSON.parse(localStorage.getItem(LIST_KEY) || '[]'); } catch { return []; }
}
function writeList(): void { localStorage.setItem(LIST_KEY, JSON.stringify(maps)); }

function newId(): string {
  return (crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9-]/g, '');
}

// Bring older data up to the current shape (rooms predating `type`, types kept per map).
function normalize(world: World): World {
  for (const r of world.rooms) {
    if (typeof (r as { type?: unknown }).type !== 'string') r.type = 'object';
  }
  const legacy = world as { types?: Record<string, TypeDef>; typeShapes?: Record<string, Shape> };
  if (legacy.types) { mergeTypes(legacy.types); delete legacy.types; }
  if (legacy.typeShapes) {
    for (const [t, sh] of Object.entries(legacy.typeShapes)) ensureTypeDef(t).shape ??= sh;
    saveTypes();
    delete legacy.typeShapes;
  }
  return world;
}

/** Write a world into a new map document and add it to the list. */
async function addMap(world: World): Promise<string> {
  const id = newId();
  const h = openDoc(`map/${id}`);
  await h.local;
  writeWorld(h.doc, world);
  maps.unshift({ id, title: world.name, updated: Date.now() });
  writeList();
  // Give the cache (and the server, if reachable) a moment to take the first write.
  setTimeout(() => h.destroy(), 3000);
  return id;
}

/** One-time move of maps from the earlier localStorage-only format into documents. */
async function migrateOld(): Promise<void> {
  if (localStorage.getItem(MIGRATED_KEY)) return;
  try {
    const old = JSON.parse(localStorage.getItem(OLD_KEY) || 'null') as { current?: string; worlds?: Record<string, World> } | null;
    let currentId = '';
    for (const w of Object.values(old?.worlds ?? {})) {
      if (!w || !Array.isArray(w.rooms)) continue;
      const id = await addMap(normalize(w));
      if (w.name === old?.current) currentId = id;
    }
    if (currentId) localStorage.setItem(CURRENT_KEY, currentId);
  } catch { /* unreadable: start fresh; the old key is left in place */ }
  localStorage.setItem(MIGRATED_KEY, String(Date.now()));
}

async function open(id: string): Promise<World> {
  if (current) { current.unobserve(); current.undo.destroy(); current.handle.destroy(); current = null; }
  const handle = openDoc(`map/${id}`);
  await handle.local;
  const world = emptyWorld(maps.find((m) => m.id === id)?.title ?? DEFAULT_TITLE);
  readWorld(handle.doc, world);
  if (migrateExits(world)) writeWorld(handle.doc, world);     // exits → direction properties
  const unobserve = observeWorld(handle.doc, world, () => {
    const info = maps.find((m) => m.id === id);
    if (info && info.title !== world.name) { info.title = world.name; writeList(); }
    for (const f of remoteListeners) f();
  });
  handle.ws.on('status', (e: { status: string }) => { for (const f of statusListeners) f(e.status === 'connected'); });
  // Undo covers this device's own edits only; edits arriving from other devices are left alone.
  const undo = new Y.UndoManager([handle.doc.getMap('meta'), handle.doc.getMap('rooms')], { trackedOrigins: new Set([LOCAL]) });
  current = { id, handle, world, unobserve, undo };
  localStorage.setItem(CURRENT_KEY, id);
  return world;
}

// ── public API ────────────────────────────────────────────────────────────────

/** Open the map in use last time (or the first, or a new one). Call once at startup. */
export async function openCurrent(): Promise<World> {
  await migrateOld();
  // A device with nothing cached asks the server first, so it doesn't start a blank map.
  if (!maps.length) await Promise.race([refreshMaps(), new Promise((r) => setTimeout(r, 3000))]);
  const want = localStorage.getItem(CURRENT_KEY);
  const id = maps.find((m) => m.id === want)?.id ?? maps[0]?.id ?? await addMap(emptyWorld(DEFAULT_TITLE));
  return open(id);
}

export function currentId(): string { return current?.id ?? ''; }

/** Save the open map: copies whatever changed into its document. */
export function saveCurrent(world: World): void {
  if (!current || current.world !== world) return;
  writeWorld(current.handle.doc, world);
  const info = maps.find((m) => m.id === current!.id);
  if (info) { info.title = world.name; info.updated = Date.now(); writeList(); }
}

/** The cached list of maps, newest first. */
export function listMaps(): MapInfo[] { return maps; }

/** Merge the server's list into the cached one; returns the result. */
export async function refreshMaps(): Promise<MapInfo[]> {
  let server: MapInfo[];
  try {
    const res = await fetch('/api/maps', { headers: { accept: 'application/json' } });
    signedOut(res.status === 401);
    if (!res.ok || !(res.headers.get('content-type') || '').includes('json')) return maps;
    server = await res.json();
  } catch { return maps; }
  const onServer = new Set(server.map((m) => m.id));
  const gone = maps.filter((m) => m.synced && !onServer.has(m.id) && m.id !== current?.id);
  for (const m of gone) void openDoc(`map/${m.id}`).clear();
  const pending = maps.filter((m) => !m.synced && !onServer.has(m.id));
  maps = [...server.map((m) => ({ ...m, synced: true })), ...pending].sort((a, b) => b.updated - a.updated);
  writeList();
  return maps;
}

export function switchTo(id: string): Promise<World> { return open(id); }

/** Create an empty map and open it. */
export async function createMap(title: string): Promise<World> {
  return open(await addMap(emptyWorld(title.trim() || DEFAULT_TITLE)));
}

/** Rename any map (the open one directly; others by briefly opening their document). */
export async function renameMap(id: string, title: string): Promise<void> {
  const t = title.trim();
  if (!t) return;
  if (current?.id === id) { current.world.name = t; saveCurrent(current.world); return; }
  const h = openDoc(`map/${id}`);
  await h.local;
  h.doc.getMap('meta').set('title', t);
  const info = maps.find((m) => m.id === id);
  if (info) { info.title = t; writeList(); }
  setTimeout(() => h.destroy(), 3000);
}

/** Delete a map everywhere; returns the map that is open afterward. */
export async function deleteMap(id: string): Promise<World> {
  try { await fetch(`/api/maps/${id}`, { method: 'DELETE' }); } catch { /* offline: removed here only */ }
  const wasCurrent = current?.id === id;
  if (wasCurrent) { current!.unobserve(); await current!.handle.clear(); current = null; }
  else await openDoc(`map/${id}`).clear();
  maps = maps.filter((m) => m.id !== id);
  writeList();
  if (wasCurrent || !current) {
    return maps.length ? open(maps[0].id) : open(await addMap(emptyWorld(DEFAULT_TITLE)));
  }
  return current.world;
}

/** Undo / redo this device's last edit to the open map. The editor refreshes through
 *  onRemoteChange, like any change that didn't come from the editor itself. */
export function undo(): void { current?.undo.undo(); }
/** End the current undo step, so the next edit undoes on its own (typing groups otherwise). */
export function checkpoint(): void { current?.undo.stopCapturing(); }
export function redo(): void { current?.undo.redo(); }

/** Called after another device (or the local cache) changes the open map. */
export function onRemoteChange(f: () => void): void { remoteListeners.add(f); }

// Outside the house the site sits behind the onyxring sign-in; when the session lapses the store
// answers 401 and the app offers to sign in again (the cached app keeps working meanwhile).
const signInListeners = new Set<(out: boolean) => void>();
let isSignedOut = false;
function signedOut(out: boolean): void {
  if (out === isSignedOut) return;
  isSignedOut = out;
  for (const f of signInListeners) f(out);
}
export function onSignedOut(f: (out: boolean) => void): void { signInListeners.add(f); }

/** Called when the open map's connection to the server comes up or goes down. */
export function onSyncStatus(f: (online: boolean) => void): void { statusListeners.add(f); }
