#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# Prefer existing project venv, fallback to Nuty venv when run locally, else bootstrap via uv
PY=""
if [ -x "$SCRIPT_DIR/.venv/bin/python" ]; then
    PY="$SCRIPT_DIR/.venv/bin/python"
elif [ -x "/home/user/scripts/nuty_app/.venv/bin/python" ]; then
    PY="/home/user/scripts/nuty_app/.venv/bin/python"
elif command -v uv >/dev/null 2>&1; then
    echo "Tworzę środowisko Python przez uv..."
    uv sync
    PY="$SCRIPT_DIR/.venv/bin/python"
else
    PY="$(command -v python3 || true)"
fi

if [ -z "$PY" ]; then
    echo "Błąd: nie znaleziono Pythona ani uv. Zainstaluj uv: https://docs.astral.sh/uv/" >&2
    exit 1
fi

PORT="${DRUM_STUDIO_PORT:-8770}"
URL="http://127.0.0.1:${PORT}"

if [ "${1:-}" = "--no-browser" ]; then
    shift
else
    (sleep 1.2; command -v xdg-open >/dev/null 2>&1 && xdg-open "$URL" >/dev/null 2>&1 || true) &
fi

exec "$PY" -m backend.server "$@" --port "$PORT"
