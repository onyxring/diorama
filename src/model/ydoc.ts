import * as Y from 'yjs';
import { IndexeddbPersistence } from 'y-indexeddb';
import { WebsocketProvider } from 'y-websocket';
import type { World, Room, Property } from './world';
import { migrateKinds } from './world';

// Maps and the type library are Yjs documents. Each is cached in IndexedDB (so it opens
// instantly and works offline) and synced with the store server (store/server.js) when it
// can be reached, so every open device holds a copy and edits show up live on the others.
//
// The editor keeps working on a plain World object. writeWorld copies local edits into the
// document field by field; observeWorld applies everyone else's changes back into that same
// object, in place, so references held by the canvas and panel stay valid.

/** Transaction origin for this device's own writes, so observers can skip them. */
export const LOCAL = Symbol('local');

export interface DocHandle {
  doc: Y.Doc;
  /** Resolves once the IndexedDB copy has loaded. */
  local: Promise<unknown>;
  ws: WebsocketProvider;
  destroy(): void;
  /** Delete the IndexedDB copy (then destroy). */
  clear(): Promise<void>;
}

export function openDoc(name: string): DocHandle {
  const doc = new Y.Doc();
  const idb = new IndexeddbPersistence(`diorama-${name.replace('/', '-')}`, doc);
  const ws = new WebsocketProvider(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/sync`, name, doc, { maxBackoffTime: 10000 });
  const destroy = () => { ws.destroy(); void idb.destroy(); doc.destroy(); };
  return { doc, local: idb.whenSynced, ws, destroy, clear: async () => { ws.destroy(); await idb.clearData(); doc.destroy(); } };
}

// ── World ↔ document ─────────────────────────────────────────────────────────
// meta: { title }   rooms: { <id>: Y.Map { name, type, x, y, parent, shape, properties,
// exits, things, created } }. Lists are stored as whole values, so two devices editing the
// same object's properties at once keep the later write; different objects and different
// fields merge.

const FIELDS = ['name', 'type', 'x', 'y', 'parent', 'shape', 'properties', 'exits', 'things'] as const;

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

export function writeWorld(doc: Y.Doc, world: World): void {
  doc.transact(() => {
    const meta = doc.getMap('meta');
    if (meta.get('title') !== world.name) meta.set('title', world.name);
    const rooms = doc.getMap<Y.Map<unknown>>('rooms');
    const ids = new Set(world.rooms.map((r) => r.id));
    for (const k of [...rooms.keys()]) if (!ids.has(k)) rooms.delete(k);
    world.rooms.forEach((r, i) => {
      let m = rooms.get(r.id);
      if (!m) {
        m = new Y.Map();
        rooms.set(r.id, m);
        m.set('created', Date.now() * 1000 + i);     // a stable order on every device
      }
      for (const f of FIELDS) {
        const v = (r as unknown as Record<string, unknown>)[f];
        if (v === undefined) { if (m.has(f)) m.delete(f); }
        else if (!same(m.get(f), v)) m.set(f, structuredClone(v));
      }
    });
  }, LOCAL);
}

/** Copy the document into `world`, reusing its Room objects. */
export function readWorld(doc: Y.Doc, world: World): void {
  const title = doc.getMap('meta').get('title');
  if (typeof title === 'string') world.name = title;
  const rooms = doc.getMap<Y.Map<unknown>>('rooms');
  const byId = new Map(world.rooms.map((r) => [r.id, r]));
  const entries = [...rooms.entries()].sort((a, b) =>
    (Number(a[1].get('created')) || 0) - (Number(b[1].get('created')) || 0));
  const next: Room[] = [];
  for (const [id, m] of entries) {
    const r = (byId.get(id) ?? { id }) as unknown as Record<string, unknown>;
    for (const f of FIELDS) {
      const v = m.get(f);
      if (v === undefined) delete r[f];
      else r[f] = typeof v === 'object' ? structuredClone(v) : v;   // the editor mutates lists in place
    }
    r.name ??= ''; r.type ??= 'object'; r.x ??= 0; r.y ??= 0;
    r.properties ??= []; r.exits ??= []; r.things ??= [];
    migrateKinds(r.properties as Property[]);
    next.push(r as unknown as Room);
  }
  world.rooms.splice(0, world.rooms.length, ...next);
}

/** Apply other devices' (and the local cache's) changes to `world`; returns an unsubscribe. */
export function observeWorld(doc: Y.Doc, world: World, onRemote: () => void): () => void {
  const h = (_u: Uint8Array, origin: unknown) => {
    if (origin === LOCAL) return;
    readWorld(doc, world);
    onRemote();
  };
  doc.on('update', h);
  return () => doc.off('update', h);
}
