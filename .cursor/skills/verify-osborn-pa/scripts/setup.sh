#!/usr/bin/env bash
# One-time deps (needs network): `npm ci`, Playwright chromium, PostgreSQL 17 + pgvector, PostgREST,
# a python venv with playwright for drive.py. Idempotent.
set -euo pipefail
source "$(dirname "$0")/env.sh"
node -e 'process.exit(Number(process.versions.node.split(".")[0])>=22?0:1)' || { echo "Node >= 22 required (have $(node --version))" >&2; exit 1; }
for t in curl psql python3 uv unshare sha256sum dpkg; do command -v "$t" >/dev/null || { echo "missing tool: $t" >&2; exit 1; }; done
mkdir -p "$CACHE_DIR" "$LOG_DIR" "$BIN_DIR"
cd "$REPO_ROOT"
[[ -d node_modules/next ]] || npm ci >"$LOG_DIR/npm-ci.log" 2>&1 || { echo "npm ci failed; see $LOG_DIR/npm-ci.log" >&2; exit 1; }
ls -d "$PLAYWRIGHT_BROWSERS_PATH"/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell >/dev/null 2>&1 \
  || npx playwright install chromium >"$LOG_DIR/playwright-install.log" 2>&1 || { echo "playwright install failed; see $LOG_DIR/playwright-install.log" >&2; exit 1; }
if [[ ! -x "$PG_BIN/postgres" ]]; then
  npm i --silent --no-audit --no-fund --prefix "$PG_PKG_DIR" @embedded-postgres/linux-x64@17.12.0-beta.19 >"$LOG_DIR/pg-install.log" 2>&1 || { echo "postgres install failed; see $LOG_DIR/pg-install.log" >&2; exit 1; }
fi
if [[ ! -f "$PG_NATIVE/share/postgresql/extension/vector.control" ]]; then
  deb="postgresql-17-pgvector_0.8.0-1_amd64.deb"
  curl -fsSL -o "$CACHE_DIR/pgvector.deb" "https://deb.debian.org/debian/pool/main/p/pgvector/$deb" || { echo "pgvector download failed" >&2; exit 1; }
  echo "6e8a457eb252617b66cf7b2908c736127eae43703fffec94492ac131ca921515  $CACHE_DIR/pgvector.deb" | sha256sum -c - >/dev/null || { echo "pgvector hash mismatch" >&2; exit 1; }
  rm -rf "$CACHE_DIR/pgvector-x"; dpkg -x "$CACHE_DIR/pgvector.deb" "$CACHE_DIR/pgvector-x"
  cp "$CACHE_DIR"/pgvector-x/usr/share/postgresql/17/extension/vector* "$PG_NATIVE/share/postgresql/extension/"
  cp "$CACHE_DIR/pgvector-x/usr/lib/postgresql/17/lib/vector.so" "$PG_NATIVE/lib/postgresql/"
fi
if [[ ! -x "$BIN_DIR/postgrest" ]]; then
  curl -fsSL -o "$CACHE_DIR/postgrest.tar.xz" "https://github.com/PostgREST/postgrest/releases/download/v13.0.4/postgrest-v13.0.4-linux-static-x86-64.tar.xz" || { echo "postgrest download failed" >&2; exit 1; }
  echo "a0052c8d4726f52349e0298f98da51140ef4941855548590ee88331afa617811  $CACHE_DIR/postgrest.tar.xz" | sha256sum -c - >/dev/null || { echo "postgrest hash mismatch" >&2; exit 1; }
  python3 -c 'import sys,tarfile;tarfile.open(sys.argv[1]).extract("postgrest",sys.argv[2],filter="data")' "$CACHE_DIR/postgrest.tar.xz" "$BIN_DIR"
  chmod +x "$BIN_DIR/postgrest"
fi
if ! "$PY" -c 'import playwright, pytest, functions_framework' 2>/dev/null; then
  [[ -x "$PY" ]] || uv venv -q --python 3.12 "$VERIFY_TOOLS_VENV"
  VIRTUAL_ENV="$VERIFY_TOOLS_VENV" uv pip install -q playwright==1.55.0 pytest -r "$REPO_ROOT/apps/bot-telegram/requirements.txt"   # pytest + bot deps: the Monorepo Health job runs the bot tests
fi
echo "deps ok: node $(node --version), postgres $("$PG_BIN/postgres" --version | awk '{print $3}') + pgvector, $("$BIN_DIR/postgrest" --version), playwright(py) $("$PY" -c 'import importlib.metadata as m;print(m.version("playwright"))')"
