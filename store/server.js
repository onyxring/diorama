// diorama-store: per-user storage and live sync for maps and the type library.
//
// Every map, and each user's type library, is a Yjs document. Clients sync them over
// WebSockets with the standard Yjs sync protocol, so every open device holds a copy, edits
// show up live on the others, and offline edits merge when a device reconnects.
//
//   WS     /sync/map/<id>      a map
//   WS     /sync/types         the user's type library
//   GET    /api/maps           [{ id, title, updated }] for the signed-in user
//   DELETE /api/maps/<id>      delete a map
//   GET    /api/health
//
// The user comes from the X-Auth-User header that nginx sets after sign-in; the service binds
// to localhost so only the proxy can set it. DIORAMA_DEV_USER supplies a user when there is
// no proxy (development on the LAN).
//
//   DIORAMA_STORE_PORT  (8770)   DIORAMA_STORE_DATA  (./data)   DIORAMA_DEV_USER  (unset)
//   DIORAMA_STORE_HOST  (127.0.0.1; 0.0.0.0 inside a container whose port is published on localhost only)

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';

const PORT = Number(process.env.DIORAMA_STORE_PORT || 8770);
const HOST = process.env.DIORAMA_STORE_HOST || '127.0.0.1';
const DATA = path.resolve(process.env.DIORAMA_STORE_DATA || new URL('./data', import.meta.url).pathname);
const DEV_USER = process.env.DIORAMA_DEV_USER || '';
const MSG_SYNC = 0;
const MSG_AWARENESS = 1;
const PERSIST_MS = 1000;
const SAFE = /^[A-Za-z0-9_-]{1,64}$/;

const log = (...a) => console.log('[diorama-store]', ...a);

function userOf(req) {
  const u = req.headers['x-auth-user'] || DEV_USER;
  return typeof u === 'string' && SAFE.test(u) ? u : null;
}

const userDir = (user) => path.join(DATA, 'users', user);
const docFile = (user, name) => path.join(userDir(user), name.replace('/', '_') + '.ydoc');

// ── live documents ───────────────────────────────────────────────────────────
// One in-memory Y.Doc per (user, document) while anyone has it open; written to disk a
// second after the last change and when the last connection closes.

const docs = new Map();   // key "user/name" → { doc, conns: Set<ws>, timer, user, name }

async function openDoc(user, name) {
  const key = `${user}/${name}`;
  let d = docs.get(key);
  if (d) return d;
  const doc = new Y.Doc();
  try { Y.applyUpdate(doc, await fs.readFile(docFile(user, name))); } catch { /* new document */ }
  if (docs.has(key)) return docs.get(key);           // another connection loaded it meanwhile
  d = { doc, conns: new Set(), timer: null, user, name };
  docs.set(key, d);
  doc.on('update', (update, origin) => {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeUpdate(enc, update);
    const msg = encoding.toUint8Array(enc);
    for (const c of d.conns) if (c !== origin && c.readyState === 1) c.send(msg);
    clearTimeout(d.timer);
    d.timer = setTimeout(() => persist(d), PERSIST_MS);
  });
  return d;
}

async function persist(d) {
  clearTimeout(d.timer);
  d.timer = null;
  await fs.mkdir(userDir(d.user), { recursive: true });
  const file = docFile(d.user, d.name);
  await fs.writeFile(file + '.tmp', Y.encodeStateAsUpdate(d.doc));
  await fs.rename(file + '.tmp', file);
  if (d.name.startsWith('map/')) await updateIndex(d.user, d.name.slice(4), d.doc);
}

// ── map index ────────────────────────────────────────────────────────────────
// index.json per user: { <id>: { title, updated } }, refreshed whenever a map is written.

const indexFile = (user) => path.join(userDir(user), 'index.json');

async function readIndex(user) {
  try { return JSON.parse(await fs.readFile(indexFile(user), 'utf8')); } catch { return {}; }
}

async function writeIndex(user, idx) {
  await fs.mkdir(userDir(user), { recursive: true });
  await fs.writeFile(indexFile(user) + '.tmp', JSON.stringify(idx, null, 1));
  await fs.rename(indexFile(user) + '.tmp', indexFile(user));
}

async function updateIndex(user, id, doc) {
  const idx = await readIndex(user);
  if (idx[id]?.deleted) return;
  idx[id] = { title: String(doc.getMap('meta').get('title') || 'Untitled'), updated: Date.now() };
  await writeIndex(user, idx);
}

// ── sync connections ─────────────────────────────────────────────────────────

async function onConnection(ws, user, name) {
  const d = await openDoc(user, name);
  d.conns.add(ws);
  ws.binaryType = 'arraybuffer';
  ws.on('message', (data) => {
    try {
      const dec = decoding.createDecoder(new Uint8Array(data));
      const type = decoding.readVarUint(dec);
      if (type === MSG_SYNC) {
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, MSG_SYNC);
        syncProtocol.readSyncMessage(dec, enc, d.doc, ws);
        if (encoding.length(enc) > 1) ws.send(encoding.toUint8Array(enc));
      } else if (type === MSG_AWARENESS) {
        for (const c of d.conns) if (c !== ws && c.readyState === 1) c.send(data);   // relay presence
      }
    } catch (err) { log('bad message', err.message); }
  });
  ws.on('close', async () => {
    d.conns.delete(ws);
    if (d.conns.size === 0) {
      if (d.timer) await persist(d);
      if (d.conns.size === 0) { docs.delete(`${user}/${name}`); d.doc.destroy(); }
    }
  });
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MSG_SYNC);
  syncProtocol.writeSyncStep1(enc, d.doc);
  ws.send(encoding.toUint8Array(enc));
}

// ── HTTP ─────────────────────────────────────────────────────────────────────

function json(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/api/health') return json(res, 200, { ok: true });
  const user = userOf(req);
  if (!user) return json(res, 401, { error: 'not signed in' });

  if (req.method === 'GET' && url.pathname === '/api/maps') {
    const idx = await readIndex(user);
    const list = Object.entries(idx).filter(([, v]) => !v.deleted)
      .map(([id, v]) => ({ id, title: v.title, updated: v.updated }))
      .sort((a, b) => b.updated - a.updated);
    return json(res, 200, list);
  }
  const m = url.pathname.match(/^\/api\/maps\/([A-Za-z0-9_-]{1,64})$/);
  if (req.method === 'DELETE' && m) {
    const id = m[1];
    const idx = await readIndex(user);
    // Keep a tombstone so a device that was offline can't resurrect the map by syncing it.
    idx[id] = { ...(idx[id] || { title: '' }), deleted: true, updated: Date.now() };
    await writeIndex(user, idx);
    const d = docs.get(`${user}/map/${id}`);
    if (d) { for (const c of d.conns) c.close(4404, 'deleted'); }
    await fs.rm(docFile(user, `map/${id}`), { force: true });
    return json(res, 200, { ok: true });
  }
  json(res, 404, { error: 'not found' });
});

const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', async (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  const user = userOf(req);
  const m = url.pathname.match(/^\/sync\/(types|map\/[A-Za-z0-9_-]{1,64})$/);
  if (!user || !m) { socket.write('HTTP/1.1 404 Not Found\r\n\r\n'); socket.destroy(); return; }
  const name = m[1];
  if (name.startsWith('map/') && (await readIndex(user))[name.slice(4)]?.deleted) {
    socket.write('HTTP/1.1 410 Gone\r\n\r\n'); socket.destroy(); return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, user, name));
});

async function shutdown() {
  for (const d of docs.values()) if (d.timer) await persist(d);
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, HOST, () => log(`listening on http://${HOST}:${PORT}, data in ${DATA}${DEV_USER ? `, dev user ${DEV_USER}` : ''}`));
