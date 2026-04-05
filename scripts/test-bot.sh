#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BOT_DIR="$ROOT_DIR/apps/bot-telegram"
LOCAL_VENV_PYTHON="$BOT_DIR/.venv/bin/python"
LEGACY_VENV_PYTHON="/Users/osborn/Developer/ClaudeCode/01_active/tidecalendar-bot/.venv/bin/python"

resolve_python() {
  if [[ -x "$LOCAL_VENV_PYTHON" ]]; then
    echo "$LOCAL_VENV_PYTHON"
    return
  fi

  if [[ -x "$LEGACY_VENV_PYTHON" ]]; then
    echo "$LEGACY_VENV_PYTHON"
    return
  fi

  if command -v python3 >/dev/null 2>&1; then
    echo "python3"
    return
  fi

  echo "missing bot test interpreter: tried $LOCAL_VENV_PYTHON, $LEGACY_VENV_PYTHON, and python3" >&2
  exit 1
}

PYTHON_BIN="$(resolve_python)"

cd "$BOT_DIR"
"$PYTHON_BIN" -m pytest -q test_knowledge.py
