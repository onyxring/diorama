"""Light LLM copy-edit for dictated prose: quotes + punctuation, never the wording."""
import os
import re
import json
import urllib.request

LLM_BASE = os.environ.get("DIORAMA_LLM_URL", "http://127.0.0.1:11434/v1").rstrip("/")
LLM_MODEL = os.environ.get("DIORAMA_LLM_MODEL", "")
LLM_KEEP_ALIVE = os.environ.get("DIORAMA_LLM_KEEP_ALIVE", "15m")

# Firm, conservative instructions: add quotes + punctuation, never touch the wording.
# Learned from testing: quote EVERY spoken line — including first-person replies with trailing
# attribution ("…, I responded"), which models otherwise miss — but never quote plain narration.
# The one-shot example teaches the trailing-attribution case. "prose" (not "room descriptions")
# keeps it genre-neutral.
POLISH_SYSTEM = (
    "You are a careful copy editor for interactive-fiction prose. The text came from "
    "speech-to-text, so it lacks punctuation and quotation marks. Add punctuation and "
    "capitalization — including commas where they belong: before or after a dialogue tag "
    "(he said, she asked), after an introductory phrase, between items in a series, and "
    "around parenthetical asides. Put DOUBLE quotation marks around EVERY line of spoken dialogue — "
    "including first-person replies, whether the attribution comes BEFORE or AFTER the spoken "
    "words (e.g. 'I said X', 'X, I responded', 'he asked X', 'X, she whispered'). Keep every "
    "word in its original order; do not add, remove, reorder, or paraphrase any words, and do "
    "not put quotes around narration that is not spoken aloud. If nothing is spoken, add no "
    "quotes. Do not add commentary, labels, or markdown. Return only the corrected text.\n"
    "Example input: she called out who goes there nobody i lied quietly\n"
    "Example output: She called out, \"Who goes there?\" \"Nobody,\" I lied quietly."
)


def _http_json(url, payload=None, timeout=60):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(
        url, data=data,
        headers={"content-type": "application/json"},
        method="POST" if data is not None else "GET",
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode())


# When the model isn't pinned, prefer a capable general instruct model — and DON'T grab
# whatever happens to be first (that box may host embedding or specialized models for other
# projects). For THIS task, non-reasoning instruct models win: reasoning models (qwen3, …)
# burn minutes "thinking" on CPU, so they rank below qwen2.5/llama/gemma instruct families.
# Among a family, a ~7-8B model is the sweet spot (faithful yet fast); tiny models drop/mangle
# words and huge ones are slow, so both are penalized. Embedding models are excluded outright.
PREFERRED = ("qwen2.5", "llama3.3", "llama3.2", "llama3.1", "gemma3", "gemma2",
             "qwen3", "mistral", "phi", "gemma", "llama3", "qwen2")


def _size_b(name):
    m = re.search(r"(\d+(?:\.\d+)?)\s*b", name.lower())
    return float(m.group(1)) if m else 8.0     # unknown → assume mid-size


def _rank(name):
    low = name.lower()
    fam = next((i for i, p in enumerate(PREFERRED) if p in low), len(PREFERRED))
    return (fam, abs(_size_b(low) - 8.0))       # prefer family, then ~8B


def detect_model():
    """Pick a sensible non-reasoning instruct model if none was configured."""
    global LLM_MODEL
    if LLM_MODEL:
        return LLM_MODEL
    try:
        d = _http_json(LLM_BASE + "/models", timeout=3)
        ids = [m.get("id") for m in d.get("data", []) if m.get("id") and "embed" not in m.get("id").lower()]
        ids.sort(key=_rank)
        LLM_MODEL = ids[0] if ids else ""
    except Exception:
        LLM_MODEL = ""
    return LLM_MODEL


_THINK_RE = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)
_OPENERS = "([{<—–-/"


def _smarten(s):
    """Educate straight quotes/apostrophes into curly ones (SmartyPants-style).

    Normalizes any existing curly quotes back to straight first, so the result is consistent
    regardless of what the model emitted."""
    s = s.replace("“", '"').replace("”", '"').replace("‘", "'").replace("’", "'")
    out = []
    for i, ch in enumerate(s):
        prev = s[i - 1] if i > 0 else ""
        opening = prev == "" or prev.isspace() or prev in _OPENERS
        if ch == '"':
            out.append("“" if opening else "”")
        elif ch == "'":
            if prev.isalnum():
                out.append("’")            # contraction / possessive (don't, cats')
            else:
                out.append("‘" if opening else "’")
        else:
            out.append(ch)
    return "".join(out)


def _strip_wrapping(s):
    s = _THINK_RE.sub("", s).strip()              # drop reasoning models' <think>…</think>
    if s.startswith("```"):                       # drop an accidental code fence
        s = s.strip("`").strip()
        if "\n" in s:                             # ```lang\n...\n```
            first, rest = s.split("\n", 1)
            if len(first) <= 12 and " " not in first:
                s = rest.strip()
    return s


def _is_ollama():
    return LLM_BASE.endswith(":11434/v1")


def polish_text(text):
    if not text or not LLM_MODEL:
        return text
    messages = [{"role": "system", "content": POLISH_SYSTEM}, {"role": "user", "content": text}]
    try:
        if _is_ollama():
            # Ollama's native API takes a per-request keep_alive (the model unloads after
            # LLM_KEEP_ALIVE idle, whatever the server-wide default) and can switch
            # reasoning off outright, which `/no_think` in the prompt doesn't reliably do.
            d = _http_json(LLM_BASE[:-3] + "/api/chat", {
                "model": LLM_MODEL, "messages": messages, "stream": False, "think": False,
                "keep_alive": LLM_KEEP_ALIVE, "options": {"temperature": 0},
            }, timeout=180)
            out = d.get("message", {}).get("content") or ""
        else:
            if LLM_MODEL.lower().startswith("qwen3"):
                messages[0]["content"] += " /no_think"
            d = _http_json(LLM_BASE + "/chat/completions", {
                "model": LLM_MODEL, "messages": messages, "temperature": 0, "stream": False,
            }, timeout=180)
            out = d.get("choices", [{}])[0].get("message", {}).get("content") or ""
        out = _strip_wrapping(out)
        return _smarten(out) if out else text
    except Exception as err:
        print(f"[diorama-stt] polish error: {err}", flush=True)
        return text
