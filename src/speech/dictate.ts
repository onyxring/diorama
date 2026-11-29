import { ensureMic, beginCapture, endCapture, micReady, isRecordingSupported, captureRate, to16k } from './recorder';
import { activeTranscriber } from './transcriber';
import { sttStart, sttSend, sttEnd } from './sttSocket';
import { setStatus } from '../editor/status';

// Shared one-shot dictation: begin on press, end on release. Used by the panel's
// dictatable fields and by the canvas's press-and-hold-to-name gesture, so the mic
// handling, status, and text cleanup live in one place.
//
// With the Whisper server engine and its socket up, audio streams to the server while
// you hold. Otherwise (or if the socket drops mid-utterance) the captured audio is
// transcribed in one piece on release.

let active = false;
let streamId: number | null = null;

/** Begin capturing. `sinceMs` (an event timeStamp) includes audio from that moment, for
 *  gestures that only register after a delay. Returns false (with a status message) if
 *  the mic can't be used. */
export async function beginDictation(listeningMsg = 'Listening… release to transcribe', sinceMs?: number): Promise<boolean> {
  if (active) return false;
  if (!isRecordingSupported()) {
    setStatus(window.isSecureContext ? 'Mic capture unavailable — use the keyboard 🎤'
                                     : 'In-app dictation needs https — using keyboard 🎤', 3000);
    return false;
  }
  if (!micReady()) {
    setStatus('Enabling mic…');
    try { await ensureMic(); } catch { setStatus('Microphone blocked', 2500); return false; }
  }
  streamId = activeTranscriber().id === 'local' ? sttStart(captureRate()) : null;
  beginCapture(sinceMs, streamId !== null ? sttSend : undefined);
  active = true;
  setStatus(listeningMsg);
  return true;
}

/** Stop capturing and transcribe (always raw). `stripTrailingPunct` for name-like fields.
 *  Long-form copy-editing (quotes + punctuation) is a separate, async step — see polish.ts. */
export async function endDictation(stripTrailingPunct = false): Promise<string> {
  if (!active) return '';
  active = false;
  const pcm = await endCapture();
  const id = streamId;
  streamId = null;
  const t = activeTranscriber();
  setStatus(t.isLoaded ? 'Transcribing…' : 'Loading speech model…');
  try {
    let text: string | null = null;
    if (id !== null) {
      try { text = await sttEnd(id); } catch { /* socket dropped: fall back below */ }
    }
    if (text === null) {
      text = await t.transcribe(await to16k(pcm, captureRate()), (f, m) =>
        setStatus(f < 1 ? `${m} ${Math.round(f * 100)}%` : `${m}…`));
    }
    if (stripTrailingPunct) text = text.replace(/[.,;:!?…\s]+$/u, '');
    setStatus(text ? null : 'Didn’t catch that', text ? undefined : 1800);
    return text;
  } catch {
    setStatus('Transcription failed', 2500);
    return '';
  }
}

export function dictationActive(): boolean { return active; }
