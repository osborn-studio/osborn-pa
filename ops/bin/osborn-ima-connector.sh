#!/bin/bash
# osborn-ima-connector.sh <profile> [connector args] — per-profile launchd wrapper for the IMA → PA
# connector (second-user phase 2, P2-b).
#
# The profile argument is required (no default profile, no fallback). It selects
# ~/.osborn/ima-connector/profiles/<profile>.env, which must define SYNC_DIR, STATE_DIR, TOKEN_FILE, LOG,
# EXPECTED_USER_ID and EXPECTED_KB_ID (LIMIT optional). The connector entry is resolved from this script's
# own directory, so each release directory ~/.osborn/releases/<version>/ is self-contained.
#
# Behaviour:
#   - Missing/unsafe profile argument or env, missing key → message on stderr, exit 2.
#   - Sync folder state file absent (SSD unplugged, first sync pending) → one log line, exit 0
#     (exit 4 when OSBORN_IMA_STRICT=1, used by the installer's --self-check).
#   - Token file missing → one log line, exit 1 (not provisioned).
#   - Otherwise runs the connector; its JSON report is appended to LOG. Exit 3 = binding refused or 401/403.
# Extra arguments are passed through (--dry-run, init --empty, --seed-ledger <file>, whoami …).

set -u

PROFILE="${1:-}"
if [ -z "$PROFILE" ]; then
  echo "usage: osborn-ima-connector.sh <profile> [connector args]  (profile required)" >&2
  exit 2
fi
shift
if ! [[ "$PROFILE" =~ ^[a-z0-9][a-z0-9_-]{0,31}$ ]]; then
  echo "invalid profile name" >&2
  exit 2
fi

HERE="$(cd "$(dirname "$0")" && pwd)"
ENTRY="$HERE/ima-connector.mjs"
ENV_FILE="${HOME:?}/.osborn/ima-connector/profiles/$PROFILE.env"
if [ ! -f "$ENV_FILE" ]; then
  echo "profile env not found for '$PROFILE'" >&2
  exit 2
fi
mode="$(stat -f%Lp "$ENV_FILE")"
if [ $(( 8#$mode & 8#022 )) -ne 0 ]; then
  echo "profile env must not be group/other writable" >&2
  exit 2
fi

SYNC_DIR="" STATE_DIR="" TOKEN_FILE="" LOG="" EXPECTED_USER_ID="" EXPECTED_KB_ID="" LIMIT=""
# shellcheck disable=SC1090
. "$ENV_FILE"
for key in SYNC_DIR STATE_DIR TOKEN_FILE LOG EXPECTED_USER_ID EXPECTED_KB_ID; do
  if [ -z "${!key}" ]; then
    echo "profile '$PROFILE' is missing $key" >&2
    exit 2
  fi
done
if [ ! -f "$ENTRY" ]; then
  echo "connector entry not found next to the wrapper" >&2
  exit 2
fi

NODE="${NODE:-$(command -v node || echo /opt/homebrew/bin/node)}"

ts() { date -u "+%Y-%m-%dT%H:%M:%SZ"; }
mkdir -p "$(dirname "$LOG")"
if [ -f "$LOG" ] && [ "$(stat -f%z "$LOG")" -gt 5242880 ]; then
  mv "$LOG" "$LOG.1"
fi

if [ ! -f "$SYNC_DIR/_ima-kb-sync.json" ]; then
  echo "[$(ts)] [$PROFILE] IMA sync folder not available — skipping" >> "$LOG"
  echo "IMA sync folder not available — skipping" >&2
  # OSBORN_IMA_STRICT=1 (installer --self-check) turns a skip into a failure: nothing was verified.
  [ "${OSBORN_IMA_STRICT:-}" = "1" ] && exit 4
  exit 0
fi

if [ ! -f "$TOKEN_FILE" ]; then
  echo "[$(ts)] [$PROFILE] token file missing ($TOKEN_FILE) — connector not provisioned" >> "$LOG"
  echo "token file missing" >&2
  exit 1
fi

"$NODE" "$ENTRY" --profile "$PROFILE" "$@" >> "$LOG" 2>&1
rc=$?
echo "[$(ts)] [$PROFILE] connector exited rc=$rc" >> "$LOG"
exit "$rc"
