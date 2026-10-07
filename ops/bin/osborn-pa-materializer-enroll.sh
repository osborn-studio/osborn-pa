#!/bin/bash
# osborn-pa-materializer-enroll.sh — run by the OWNER on the Mac mini.
#
# Creates this device's materializer identity:
#   - a random bearer token (stored only in the env file, never printed),
#   - a device id, and the empty vault folder for the first binding,
#   - ~/.config/osborn-pa/materializer.env (mode 600; refuses to overwrite).
# Prints only what the operator needs to enroll the grant: the token's SHA-256,
# device id, user, epoch and the grant window (unix seconds, <= 90 days).
#
# Usage:
#   OSBORN_PA_USER_ID=<owner uuid> OSBORN_PA_EPOCH=<capture epoch> \
#     ops/bin/osborn-pa-materializer-enroll.sh
# Optional: OSBORN_PA_MATERIALIZER_VAULT (default below), OSBORN_PA_ORIGIN,
#           OSBORN_PA_GRANT_DAYS (1-90, default 90), OSBORN_PA_MATERIALIZER_ENV.

set -u
set +x
umask 077

ENV_FILE="${OSBORN_PA_MATERIALIZER_ENV:-$HOME/.config/osborn-pa/materializer.env}"
VAULT="${OSBORN_PA_MATERIALIZER_VAULT:-/Volumes/AIMATE_WORK/osborn knowledge/PA-Canonical}"
ORIGIN="${OSBORN_PA_ORIGIN:-https://www.osbornpa.com}"
DAYS="${OSBORN_PA_GRANT_DAYS:-90}"
USER_ID="${OSBORN_PA_USER_ID:-}"
EPOCH="${OSBORN_PA_EPOCH:-}"

fail() { echo "enroll: $*" >&2; exit 1; }
[[ "$USER_ID" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || fail "OSBORN_PA_USER_ID must be a lowercase UUID"
[[ "$EPOCH" =~ ^(0|[1-9][0-9]{0,15})$ ]] || fail "OSBORN_PA_EPOCH must be a non-negative integer"
[[ "$DAYS" =~ ^[1-9][0-9]?$ ]] && [ "$DAYS" -le 90 ] || fail "OSBORN_PA_GRANT_DAYS must be 1-90"
[[ "$ORIGIN" =~ ^https://[A-Za-z0-9.-]+$ ]] || fail "OSBORN_PA_ORIGIN must be an https origin"
[[ "$VAULT" = /* ]] || fail "vault path must be absolute"
[ -e "$ENV_FILE" ] || [ -L "$ENV_FILE" ] && fail "env file already exists; revoke the old grant and remove it first"
[ -d "$(dirname "$VAULT")" ] || fail "vault parent does not exist (is the SSD mounted?)"
if [ -e "$VAULT" ]; then
  [ -d "$VAULT" ] && [ ! -L "$VAULT" ] || fail "vault path exists and is not a directory"
  [ -z "$(ls -A "$VAULT")" ] || fail "vault folder must be empty for the first binding"
else
  mkdir -m 700 "$VAULT" || fail "cannot create vault folder"
fi
mkdir -p -m 700 "$(dirname "$ENV_FILE")"

OSBORN_ENROLL_ENV="$ENV_FILE" OSBORN_ENROLL_VAULT="$VAULT" OSBORN_ENROLL_ORIGIN="$ORIGIN" OSBORN_ENROLL_USER="$USER_ID" \
OSBORN_ENROLL_EPOCH="$EPOCH" OSBORN_ENROLL_DAYS="$DAYS" /usr/bin/env python3 - <<'PY'
import hashlib, os, secrets, time, uuid
token = secrets.token_urlsafe(32)
device = str(uuid.uuid4())
lines = [
    f"KNOWLEDGE_MATERIALIZER_VAULT={os.environ['OSBORN_ENROLL_VAULT']}",
    f"KNOWLEDGE_MATERIALIZER_USER_ID={os.environ['OSBORN_ENROLL_USER']}",
    f"KNOWLEDGE_MATERIALIZER_DEVICE_ID={device}",
    f"KNOWLEDGE_MATERIALIZER_EPOCH={os.environ['OSBORN_ENROLL_EPOCH']}",
    f"PA_MATERIALIZER_ORIGIN={os.environ['OSBORN_ENROLL_ORIGIN']}",
    f"PA_MATERIALIZER_TOKEN={token}",
]
fd = os.open(os.environ['OSBORN_ENROLL_ENV'], os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
with os.fdopen(fd, 'w') as f:
    f.write('\n'.join(lines) + '\n')
    f.flush(); os.fsync(f.fileno())
not_before = int(time.time()) - 60
expires_at = not_before + int(os.environ['OSBORN_ENROLL_DAYS']) * 86400
print(f"TOKEN_SHA256={hashlib.sha256(token.encode()).hexdigest()}")
print(f"DEVICE_ID={device}")
print(f"USER_ID={os.environ['OSBORN_ENROLL_USER']}")
print(f"EPOCH={os.environ['OSBORN_ENROLL_EPOCH']}")
print(f"NOT_BEFORE={not_before}")
print(f"EXPIRES_AT={expires_at}")
PY
