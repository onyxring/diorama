# diorama speech-to-text server

Runs Whisper on Odin's GPU (mlx-whisper, Apple silicon) so dictation is accurate, private,
and doesn't tax the iPad. diorama keeps a WebSocket to it open and streams audio while you
hold; on release the server only has to transcribe (about 0.25 s for a short clip with
large-v3-turbo).

## Run

```bash
cd server
./run.sh             # large-v3-turbo (default), http://127.0.0.1:8760
./run.sh large-v3    # slower, marginally more accurate
./run.sh small       # faster, less accurate
```

First run creates a `.venv` (Python 3.12 through `uv`), installs `mlx-whisper`, and downloads
the model (cached afterwards). The model loads at startup, so the first dictation is fast too.

### Accuracy

Short, context-free clips (a one-word name) are the hardest case — a small model will guess
a more common similar-sounding word ("foyer" → "fire", "dining room" → "Daniel"). Countering
that, without assuming any particular genre:

- **A bigger model** — the default is `large-v3-turbo`. Each utterance is decoded independently (`condition_on_previous_text=
  False`) so names don't bleed into each other. This is the generic accuracy lever.
- **Optional vocabulary priming** — `DIORAMA_STT_PROMPT` seeds the decoder with words it should
  favor. It's **empty by default** (a hardcoded room list would mis-bias a game set on a
  starship or a moor). Set it to your own setting's vocabulary if you like:

  ```bash
  DIORAMA_STT_PROMPT="Ship compartments: airlock, bridge, engineering, medbay, cargo hold." ./run.sh
  ```

## How diorama reaches it

diorama's dev server proxies `/stt` (HTTP and WebSocket) → `http://127.0.0.1:8760` (see `vite.config.ts`),
so the browser only ever calls diorama's own https origin — no CORS, no mixed content,
and this server stays bound to localhost. In the app: **Settings → Whisper server (Odin)**.

## Optional: description polish (local LLM)

For long-form dictation (room descriptions), diorama can ask for a light copy-edit —
quotation marks around dialogue and basic punctuation — **without changing your words**.
Toggle it in **Settings → Description polish** (Local-server engine only).

It runs **asynchronously**: transcription returns raw text instantly, then diorama sends
just that text to `POST /polish`, and the polished version swaps in when the LLM finishes.
So a slow model never blocks dictation — you keep building while it catches up.

It talks to any OpenAI-compatible endpoint. Defaults to [Ollama](https://ollama.com):

```bash
ollama serve                    # exposes http://127.0.0.1:11434/v1
ollama pull qwen2.5:7b-instruct # recommended — see "Which model" below
```

The server auto-detects a capable model on startup — preferring **non-reasoning** instruct
families (qwen2.5 / llama / gemma) at ~7-8B, and skipping embedding + reasoning models.
Override either default:

```bash
DIORAMA_LLM_URL=http://127.0.0.1:1234/v1 \   # e.g. LM Studio / llama.cpp, or another host
DIORAMA_LLM_MODEL=qwen2.5:7b-instruct \
  ./run.sh
```

### Which model

**On Odin (M4 Max, 2026-11-28):** `run.sh` defaults to **qwen3.8:27b**. It quoted dialogue correctly in
all five test sentences, where qwen3:8b quoted reported speech and once hung for three minutes.
With reasoning switched off through Ollama's native API, it takes about 1 s once loaded and about
6 s cold. Polish passes `keep_alive` (`DIORAMA_LLM_KEEP_ALIVE`, default `15m`) so the 17 GB model
unloads when idle, whatever Ollama's server-wide default is.

The older CPU benchmark below is from Mimir.

Benchmarked on a CPU-only box (~5-9 tok/s), polishing room descriptions:

| Model | Speed | Quality |
|-------|-------|---------|
| **qwen2.5:7b-instruct** | **~4 s** | ✅ Quotes only the dialogue, keeps words verbatim — the sweet spot |
| qwen3:8b | ~90 s | ✅ Faithful, but it's a reasoning model → burns minutes "thinking" on CPU |
| qwen3:4b | timeouts | ❌ Reasoning can't be disabled reliably here; rambles past any timeout |
| qwen2.5:3b-instruct | ~1.5 s | ⚠️ Fast but wraps the whole line in quotes and can drop words |
| llama3.2:1b | ~1 s | ❌ Quotes the entire description indiscriminately |

Takeaway: pick a **non-reasoning** instruct model (avoid qwen3/“thinking” models — `/no_think`
is unreliable), around 7-8B. On Apple Silicon even the 8B is a few seconds; on CPU stick to
7B. If your only fast box is elsewhere on the LAN, point `DIORAMA_LLM_URL` at it.

If no LLM is reachable, polish requests return the raw transcription — dictation never
fails because the editor is down. Whisper transcription and the LLM are **separate**
(Ollama has no speech-to-text; mlx-whisper handles the audio).

## Protocol

- `GET /stt` (WebSocket): the streaming path the app normally uses. The full message list is in
  the docstring at the top of `stt_server.py`. In short: send `start` (with the capture's
  sample rate), then binary float32 PCM frames, then `end`; the server replies with `text`.
  `polish` copy-edits text over the same socket.
- `POST /stt`: body = raw little-endian **float32, 16 kHz, mono** PCM. Returns
  `{"text": "..."}`. The app's fallback while the socket is down.
- `POST /polish`: `{"text": "..."}` → `{"text": "..."}`.
- `GET /health`: `{"ok": true, "model": "..."}`.

The server binds to `127.0.0.1` by default. `DIORAMA_STT_HOST=0.0.0.0` serves the LAN, and
then only the IPs in `DIORAMA_STT_ALLOW` (localhost and baldur by default) are accepted.
