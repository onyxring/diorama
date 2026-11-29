import { getSettings } from '../settings';

// ─────────────────────────────────────────────────────────────────────────────
// Microphone capture: always on while the app is open.
//
// The mic feeds an AudioWorklet that posts small PCM blocks at the context's native rate
// into a short ring buffer on the device. A press doesn't start anything; it marks a point
// in audio that is already flowing, and can reach back to include speech from before the
// press registered (the canvas hold, for instance, only fires after 450 ms). Audio leaves
// the device only for an active capture.
//
// Trade-off: iOS shows the "mic in use" indicator while the app is open.
// ─────────────────────────────────────────────────────────────────────────────

const RING_SECONDS = 2;
const DEFAULT_PREROLL_MS = 250;
const LEAD_MS = 100;                  // extra reach before the press, for the first syllable

let stream: MediaStream | null = null;
let ctx: AudioContext | null = null;
let node: AudioWorkletNode | null = null;
let starting: Promise<void> | null = null;

let ring = new Float32Array(0);
let openedWith = '';                  // micId the current stream was opened with
let written = 0;                      // total samples ever written to the ring
let lastBlockAt = 0;                  // performance.now() when the latest block arrived

type FrameSink = (frames: Float32Array) => void;
let capture: { parts: Float32Array[]; sink?: FrameSink } | null = null;
let flushWaiter: (() => void) | null = null;

export function isRecordingSupported(): boolean {
  return typeof navigator !== 'undefined'
    && !!navigator.mediaDevices?.getUserMedia
    && typeof (window as any).AudioWorkletNode !== 'undefined';
}

function healthy(): boolean {
  return openedWith === getSettings().micId && !!ctx && ctx.state === 'running'
    && !!stream && stream.getAudioTracks().some((t) => t.readyState === 'live');
}

/** True once the mic is live and a press will capture instantly. */
export function micReady(): boolean { return healthy(); }

/** Sample rate of captured audio (the AudioContext's native rate). */
export function captureRate(): number { return ctx?.sampleRate ?? 48000; }

/** Acquire the mic and start the capture graph, or revive it after iOS suspended it.
 *  Cheap when already running, so call it from every user gesture. */
export function ensureMic(): Promise<void> {
  if (healthy()) return Promise.resolve();
  if (!starting) starting = start().finally(() => { starting = null; });
  return starting;
}

async function start(): Promise<void> {
  if (openedWith === getSettings().micId && ctx && stream
      && stream.getAudioTracks().some((t) => t.readyState === 'live')) {
    await ctx.resume();               // suspended or interrupted (backgrounded), graph intact
    if (ctx.state === 'running') return;
  }
  teardown();
  const micId = getSettings().micId;
  // Create and resume the context before the first await: iOS only lets audio start
  // synchronously inside the user gesture.
  const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
  ctx = new AudioCtx();
  const resumed = ctx.resume();
  const base = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: micId ? { ...base, deviceId: { exact: micId } } : base });
  } catch (err) {
    if (!micId) throw err;            // the chosen mic is gone or busy: use the default instead
    stream = await navigator.mediaDevices.getUserMedia({ audio: base });
  }
  openedWith = micId;
  await ctx.audioWorklet.addModule('/capture-worklet.js');
  node = new AudioWorkletNode(ctx, 'capture');
  node.port.onmessage = (e) => onBlock(e.data);
  ctx.createMediaStreamSource(stream).connect(node);
  node.connect(ctx.destination);      // the worklet outputs silence; Safari skips unconnected nodes
  ring = new Float32Array(Math.ceil(ctx.sampleRate * RING_SECONDS));
  written = 0;
  await resumed;
}

function teardown(): void {
  try { node?.disconnect(); } catch { /* ignore */ }
  stream?.getTracks().forEach((t) => t.stop());
  void ctx?.close().catch(() => {});
  node = null; stream = null; ctx = null;
}

function onBlock(data: Float32Array | { flushed: true }): void {
  if (!(data instanceof Float32Array)) { flushWaiter?.(); flushWaiter = null; return; }
  lastBlockAt = performance.now();
  for (let i = 0; i < data.length; i++) ring[(written + i) % ring.length] = data[i];
  written += data.length;
  if (capture) { capture.parts.push(data); capture.sink?.(data); }
}

/** Copy the last `n` samples out of the ring. */
function tail(n: number): Float32Array {
  n = Math.min(n, written, ring.length);
  const out = new Float32Array(n);
  const from = written - n;
  for (let i = 0; i < n; i++) out[i] = ring[(from + i) % ring.length];
  return out;
}

/** Start a capture. `sinceMs` (a performance.now()/event.timeStamp time) reaches back to
 *  include audio from that moment; otherwise a short default pre-roll is included. `sink`
 *  receives the pre-roll immediately, then every block until endCapture. */
export function beginCapture(sinceMs?: number, sink?: FrameSink): void {
  if (!ctx) return;
  const backMs = sinceMs !== undefined ? lastBlockAt - sinceMs + LEAD_MS : DEFAULT_PREROLL_MS;
  const pre = tail(Math.round(Math.max(0, backMs) / 1000 * ctx.sampleRate));
  capture = { parts: [pre], sink };
  if (pre.length) sink?.(pre);
}

/** Stop capturing and return everything captured, at captureRate(). */
export async function endCapture(): Promise<Float32Array> {
  if (!capture) return new Float32Array(0);
  if (node) {
    await Promise.race([
      new Promise<void>((r) => { flushWaiter = r; node!.port.postMessage('flush'); }),
      new Promise<void>((r) => setTimeout(r, 150)),
    ]);
  }
  const parts = capture.parts;
  capture = null;
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** Drop the current capture, if any. */
export function cancelCapture(): void { capture = null; }

/** Audio inputs the browser offers. Labels are blank until mic permission is granted. */
export async function listMics(): Promise<{ id: string; label: string }[]> {
  const devs = await navigator.mediaDevices.enumerateDevices();
  return devs.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default')
    .map((d, i) => ({ id: d.deviceId, label: d.label || `Microphone ${i + 1}` }));
}

/** Label of the device the open stream is using, if any. */
export function activeMicLabel(): string {
  return stream?.getAudioTracks()[0]?.label ?? '';
}

/** Release the mic entirely (stops the "in use" indicator). */
export function releaseMic(): void {
  capture = null;
  teardown();
}

/** Resample mono PCM to 16 kHz with the browser's own resampler. */
export async function to16k(pcm: Float32Array, rate: number): Promise<Float32Array> {
  if (rate === 16000 || !pcm.length) return pcm;
  const frames = Math.max(1, Math.ceil(pcm.length * 16000 / rate));
  const offline = new OfflineAudioContext(1, frames, 16000);
  const buf = offline.createBuffer(1, pcm.length, rate);
  buf.copyToChannel(pcm as Float32Array<ArrayBuffer>, 0);
  const src = offline.createBufferSource();
  src.buffer = buf;
  src.connect(offline.destination);
  src.start();
  return (await offline.startRendering()).getChannelData(0);
}
