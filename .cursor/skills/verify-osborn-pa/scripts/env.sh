# Sourced by the verify-osborn-pa helpers. Paths and ports only. No secrets here.
SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$SKILL_DIR/../../.." && pwd)"
CACHE_DIR="${VERIFY_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/verify-osborn-pa}"
VERIFY_ROOT="${VERIFY_ROOT:-${TMPDIR:-/tmp}/verify-osborn-pa}"
VERIFY_PORT="${VERIFY_PORT:-18830}"          # the web app (next start), loopback only
PG_PORT=55439                                 # pinned: the repo's own DB harnesses and trust-boundary lib require 127.0.0.1:55439
BASE_URL="http://127.0.0.1:$VERIFY_PORT"
# Tools outside the repo: PostgreSQL 17 (npm @embedded-postgres, pinned) + pgvector 0.8.0 (Debian .deb, hash-checked),
# PostgREST 13.0.4 (the release CI pins, hash-checked), a python venv with playwright.
PG_PKG_DIR="$CACHE_DIR/pg"
PG_NATIVE="$PG_PKG_DIR/node_modules/@embedded-postgres/linux-x64/native"
PG_BIN="$PG_NATIVE/bin"
BIN_DIR="$CACHE_DIR/bin"
PG_SERVER_DIR="$CACHE_DIR/pgserver"             # Debian postgresql-17 server .deb extracted with dpkg -x (pg_controldata)
PG_TOOLS="$CACHE_DIR/pgtools"                    # bindir: embedded initdb/pg_ctl/postgres + psql + pg_controldata
VERIFY_TOOLS_VENV="${VERIFY_TOOLS_VENV:-$CACHE_DIR/tools}"
PY="$VERIFY_TOOLS_VENV/bin/python"
export PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}"
RUN_DIR="$VERIFY_ROOT/run"
LOG_DIR="$VERIFY_ROOT/logs"
EVIDENCE_ROOT="$VERIFY_ROOT/evidence"
STACK_FILE="$RUN_DIR/stack.json"
CHILD_PATH="$BIN_DIR:$PG_TOOLS:$PG_BIN:$(dirname "$(command -v node)"):/usr/local/bin:/usr/bin:/bin"
