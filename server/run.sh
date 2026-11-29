#!/usr/bin/env bash
# Start diorama's speech-to-text server (Apple silicon). First run creates a venv and
# installs mlx-whisper; the model downloads on first start and is cached afterwards.
#
#   ./run.sh                  # large-v3-turbo (default), port 8760
#   ./run.sh large-v3         # slower, marginally more accurate
#   ./run.sh small            # faster, less accurate
set -e
cd "$(dirname "$0")"

if [ ! -d .venv ]; then
  echo "[diorama-stt] creating venv + installing (one-time)…"
  uv venv --python 3.12 .venv -q
  uv pip install -q --python .venv/bin/python -r requirements.txt
fi

# Polish model: the 27B quotes dialogue correctly where qwen3:8b misses cases (2026-11-28).
export DIORAMA_LLM_MODEL="${DIORAMA_LLM_MODEL:-qwen3.8:27b}"

exec ./.venv/bin/python stt_server.py "${1:-large-v3-turbo}" "${2:-8760}"
