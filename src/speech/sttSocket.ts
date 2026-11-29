// A WebSocket to the Whisper server, opened when the app starts and kept open, so a
// press-and-hold never waits on a connection. Audio streams while you hold; on release
// the server only has to transcribe. Protocol: server/stt_server.py.
//
// It reconnects with backoff, and again when the app returns to the foreground (iOS
// drops sockets in the background). While it's down, callers fall back to HTTP.

type Pending = { resolve: (text: string) => void; reject: (err: Error) => void; timer: number };

let ws: WebSocket | null = null;
let ready = false;
let wanted = false;
let backoff = 1000;
let retryTimer: number | undefined;
let nextId = 1;
const pending = new Map<number, Pending>();

function url(): string {
  return `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/stt`;
}

function connect(): void {
  if (!wanted || (ws && ws.readyState <= WebSocket.OPEN)) return;
  clearTimeout(retryTimer);
  const sock = new WebSocket(url());
  sock.binaryType = 'arraybuffer';
  ws = sock;
  sock.onmessage = (e) => {
    let m: any;
    try { m = JSON.parse(String(e.data)); } catch { return; }
    if (m.t === 'ready') { ready = true; backoff = 1000; return; }
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.t === 'error') p.reject(new Error(m.message || 'server error'));
    else p.resolve(String(m.text ?? '').trim());
  };
  sock.onclose = () => {
    if (ws !== sock) return;
    ws = null;
    ready = false;
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error('disconnected')); }
    pending.clear();
    if (wanted) {
      retryTimer = window.setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 30000);
    }
  };
}

/** Keep the connection open (on) or close it (off). */
export function keepSttConnected(on: boolean): void {
  wanted = on;
  if (on) connect();
  else { clearTimeout(retryTimer); ws?.close(); ws = null; ready = false; }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && wanted) { backoff = 1000; connect(); }
});

export function sttReady(): boolean { return ready && ws?.readyState === WebSocket.OPEN; }

function request(id: number, msg: object, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!sttReady()) { reject(new Error('not connected')); return; }
    const timer = window.setTimeout(() => { pending.delete(id); reject(new Error('timeout')); }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    ws!.send(JSON.stringify(msg));
  });
}

/** Begin streaming an utterance at `rate` Hz. Returns its id, or null when not connected. */
export function sttStart(rate: number): number | null {
  if (!sttReady()) return null;
  const id = nextId++;
  ws!.send(JSON.stringify({ t: 'start', id, rate }));
  return id;
}

/** Send a block of float32 PCM for the current utterance. */
export function sttSend(frames: Float32Array): void {
  if (sttReady()) ws!.send(frames);
}

/** Finish utterance `id` and wait for its text. */
export function sttEnd(id: number): Promise<string> {
  return request(id, { t: 'end', id }, 20000);
}

export function sttCancel(id: number): void {
  if (sttReady()) ws!.send(JSON.stringify({ t: 'cancel', id }));
}

/** Copy-edit dictated prose (quotes + punctuation) on the server. */
export function sttPolish(text: string): Promise<string> {
  const id = nextId++;
  return request(id, { t: 'polish', id, text }, 180000);
}
