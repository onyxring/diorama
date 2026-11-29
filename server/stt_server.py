#!/usr/bin/env python3
"""diorama speech-to-text server: Whisper on Apple silicon (mlx-whisper), plus optional polish.

  ./run.sh                     # large-v3-turbo, port 8760
  ./run.sh medium 8760

Endpoints (one port):
  GET  /stt     WebSocket. The client opens it once at app start and keeps it open, so a
                press-and-hold never waits on a connection. Protocol (JSON text frames, plus
                binary frames of little-endian float32 mono PCM):
                  → {"t":"start","id":N,"rate":R}   begin utterance N at sample rate R
                  → <binary PCM>…                   audio for the current utterance
                  → {"t":"end","id":N}              transcribe it
                  → {"t":"cancel","id":N}           drop it
                  → {"t":"polish","id":N,"text":S}  copy-edit S (see polish.py)
                  → {"t":"ping"}
                  ← {"t":"ready","model":M}  {"t":"text","id":N,"text":S}
                  ← {"t":"polished","id":N,"text":S}  {"t":"pong"}  {"t":"error","id":N,"message":S}
  POST /stt     raw 16 kHz float32 PCM body → {"text": S}   (one-shot fallback)
  POST /polish  {"text": S} → {"text": S}
  GET  /health  {"ok": true, "model": M}

  DIORAMA_STT_HOST    bind address (default 127.0.0.1; 0.0.0.0 to serve the LAN)
  DIORAMA_STT_ALLOW   comma-separated client IPs allowed when bound beyond localhost
                      (default 127.0.0.1,::1,192.168.2.2 — localhost + baldur)
  DIORAMA_STT_PROMPT  optional vocabulary priming; empty by default so no genre is assumed
  DIORAMA_STT_IDLE    minutes without an utterance before the model is unloaded (default 15)
  DIORAMA_LLM_MODEL / DIORAMA_LLM_URL / DIORAMA_LLM_KEEP_ALIVE   polish LLM (see polish.py)

The model (~1.8 GB of GPU memory) loads lazily: when a client connects, and again when an
utterance starts, so a reload (0.4-1.3 s) overlaps the press instead of following it.
"""
import os
import sys
import json
import gc
import time
import asyncio
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import soxr
from aiohttp import web, WSMsgType
import mlx.core as mx
import mlx_whisper
from mlx_whisper.transcribe import ModelHolder

import polish

MODELS = {
    "large-v3-turbo": "mlx-community/whisper-large-v3-turbo",
    "large-v3": "mlx-community/whisper-large-v3-mlx",
    "medium": "mlx-community/whisper-medium-mlx",
    "small": "mlx-community/whisper-small-mlx",
    "base": "mlx-community/whisper-base-mlx",
}
NAME = sys.argv[1] if len(sys.argv) > 1 else "large-v3-turbo"
REPO = NAME if "/" in NAME else MODELS.get(NAME, NAME)
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 8760
HOST = os.environ.get("DIORAMA_STT_HOST", "127.0.0.1")
ALLOW = {a.strip() for a in os.environ.get("DIORAMA_STT_ALLOW", "127.0.0.1,::1,192.168.2.2").split(",") if a.strip()}
STT_PROMPT = os.environ.get("DIORAMA_STT_PROMPT", "")
RATE = 16000
MIN_SAMPLES = RATE // 10                  # under ~0.1 s is a stray tap, not speech
MAX_SAMPLES = RATE * 120                  # cap one utterance at two minutes
NO_SPEECH = float(os.environ.get("DIORAMA_STT_NO_SPEECH", "0.5"))
# Silence gate: Whisper invents "you" / "Thank you." on near-silence and doesn't flag it, so
# audio needs at least SPEECH_FRAMES 30 ms frames above SPEECH_RMS (about -40 dBFS) first.
SPEECH_RMS = float(os.environ.get("DIORAMA_STT_SPEECH_RMS", "0.01"))
SPEECH_FRAMES = int(os.environ.get("DIORAMA_STT_SPEECH_FRAMES", "5"))
IDLE_SECONDS = float(os.environ.get("DIORAMA_STT_IDLE", "15")) * 60
last_used = time.monotonic()

# MLX runs on the GPU and is not safe to drive from several threads, so every transcription
# goes through this single worker; LLM polish (network-bound) uses the default pool.
gpu = ThreadPoolExecutor(max_workers=1)


def log(msg):
    print(f"[diorama-stt] {msg}", flush=True)


def loaded():
    return ModelHolder.model is not None


def load():
    """Load the model if it isn't loaded (runs on the gpu worker)."""
    if not loaded():
        t = time.monotonic()
        transcribe(np.zeros(RATE, np.float32) + 1e-4, force=True)
        log(f"model loaded in {time.monotonic() - t:.1f}s")


def unload():
    if loaded():
        ModelHolder.model = None
        gc.collect()
        mx.clear_cache()
        log("model unloaded (idle)")


def touch():
    """Mark activity and start loading in the background, ahead of the transcription."""
    global last_used
    last_used = time.monotonic()
    if not loaded():
        asyncio.get_running_loop().run_in_executor(gpu, load)


async def idle_reaper(_app):
    async def loop():
        while True:
            await asyncio.sleep(60)
            if loaded() and time.monotonic() - last_used > IDLE_SECONDS:
                await asyncio.get_running_loop().run_in_executor(gpu, unload)
    task = asyncio.create_task(loop())
    yield
    task.cancel()


def has_speech(audio):
    """Enough loud-ish 30 ms frames to be speech, not room noise or a tap."""
    n = audio.size // 480
    if n == 0:
        return False
    rms = np.sqrt((audio[: n * 480].reshape(n, 480) ** 2).mean(axis=1))
    return int((rms > SPEECH_RMS).sum()) >= SPEECH_FRAMES


def transcribe(audio, force=False):
    if not force and (audio.size < MIN_SAMPLES or not has_speech(audio)):
        return ""
    r = mlx_whisper.transcribe(
        audio, path_or_hf_repo=REPO, language="en",
        initial_prompt=STT_PROMPT or None,
        condition_on_previous_text=False,     # each utterance stands alone (names!)
        temperature=0,
    )
    # On near-silence (an accidental press) Whisper invents "you" or "Thank you."; keep only
    # segments it doesn't itself rate as probably-not-speech.
    segs = [s for s in r.get("segments") or [] if s.get("no_speech_prob", 0) < NO_SPEECH]
    text = "".join(s.get("text", "") for s in segs).strip()
    return text if any(c.isalnum() for c in text) else ""


def to_16k(pcm, rate):
    return pcm if rate == RATE else soxr.resample(pcm, rate, RATE).astype(np.float32)


@web.middleware
async def allowlist(request, handler):
    if HOST not in ("127.0.0.1", "localhost", "::1") and request.remote not in ALLOW:
        raise web.HTTPForbidden()
    return await handler(request)


async def ws_stt(request):
    ws = web.WebSocketResponse(heartbeat=20, max_msg_size=8 * 1024 * 1024)
    await ws.prepare(request)
    loop = asyncio.get_running_loop()
    touch()
    await ws.send_json({"t": "ready", "model": NAME})

    cur_id, rate, parts, size = None, RATE, [], 0

    async def send(obj):
        if not ws.closed:
            await ws.send_json(obj)

    async def finish(uid, chunks, r):
        try:
            audio = to_16k(np.concatenate(chunks) if chunks else np.zeros(0, np.float32), r)
            text = await loop.run_in_executor(gpu, transcribe, audio)
            touch()
            await send({"t": "text", "id": uid, "text": text})
        except Exception as err:
            log(f"transcribe error: {err}")
            await send({"t": "error", "id": uid, "message": "transcription failed"})

    async def do_polish(uid, text):
        out = await loop.run_in_executor(None, polish.polish_text, text)
        await send({"t": "polished", "id": uid, "text": out})

    async for msg in ws:
        if msg.type == WSMsgType.BINARY:
            if cur_id is not None and size < MAX_SAMPLES:
                chunk = np.frombuffer(msg.data, dtype="<f4")
                parts.append(chunk)
                size += chunk.size
        elif msg.type == WSMsgType.TEXT:
            try:
                m = json.loads(msg.data)
            except ValueError:
                continue
            t = m.get("t")
            if t == "start":
                touch()
                cur_id, rate, parts, size = m.get("id"), int(m.get("rate") or RATE), [], 0
            elif t == "end" and cur_id is not None and m.get("id") == cur_id:
                asyncio.create_task(finish(cur_id, parts, rate))
                cur_id, parts, size = None, [], 0
            elif t == "cancel" and m.get("id") == cur_id:
                cur_id, parts, size = None, [], 0
            elif t == "polish":
                asyncio.create_task(do_polish(m.get("id"), str(m.get("text") or "")))
            elif t == "ping":
                await send({"t": "pong"})
        elif msg.type == WSMsgType.ERROR:
            break
    return ws


async def http_stt(request):
    if request.headers.get("Upgrade", "").lower() == "websocket":
        return await ws_stt(request)
    raw = await request.read()
    touch()
    text = ""
    try:
        audio = np.frombuffer(raw, dtype="<f4").copy()
        text = await asyncio.get_running_loop().run_in_executor(gpu, transcribe, audio)
    except Exception as err:
        log(f"transcribe error: {err}")
    return web.json_response({"text": text})


async def http_polish(request):
    try:
        text = str((await request.json()).get("text") or "")
    except Exception:
        text = ""
    out = await asyncio.get_running_loop().run_in_executor(None, polish.polish_text, text)
    return web.json_response({"text": out})


async def health(_request):
    return web.json_response({"ok": True, "model": NAME, "loaded": loaded()})


def main():
    polish.detect_model()
    log(f"polish LLM: {polish.LLM_MODEL or 'none reachable'} @ {polish.LLM_BASE}")
    app = web.Application(middlewares=[allowlist], client_max_size=64 * 1024 * 1024)
    app.cleanup_ctx.append(idle_reaper)
    app.add_routes([
        web.get("/stt", ws_stt),
        web.post("/stt", http_stt),
        web.post("/polish", http_polish),
        web.get("/health", health),
    ])
    log(f"ready on http://{HOST}:{PORT} ({REPO}, loads on first use, unloads after {IDLE_SECONDS / 60:g} min idle)")
    web.run_app(app, host=HOST, port=PORT, print=None)


if __name__ == "__main__":
    main()
