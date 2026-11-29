import type { Transcriber } from './transcriber';

// Transcribe on the Whisper server on Odin (server/), so the model runs there, not on the
// iPad. Dictation normally streams over the socket in sttSocket.ts; this one-shot POST of
// 16 kHz float32 PCM to the same-origin `/stt` is the fallback while the socket is down.
export const localServerTranscriber: Transcriber = {
  id: 'local',
  label: 'Whisper server (Odin)',
  get isLoaded() { return true; },
  load: async () => {},

  async transcribe(pcm16k) {
    let res: Response;
    try {
      res = await fetch('/stt', {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: pcm16k.buffer as ArrayBuffer,   // raw float32 bytes (fresh full-buffer array)
      });
    } catch {
      throw new Error('Local server unreachable — is it running (server/run.sh)?');
    }
    if (!res.ok) throw new Error(`Local server error ${res.status}`);
    const data = await res.json();
    return String(data?.text ?? '').trim();
  },
};
