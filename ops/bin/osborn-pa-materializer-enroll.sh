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
#
# Renewal before expiry (keeps vault, user, device, epoch, origin; new token only):
#   OSBORN_PA_RENEW=1 ops/bin/osborn-pa-materializer-enroll.sh
# The existing vault binding must name the same user and device. Then the operator
# enrolls the new grant + Vercel values and revokes the old grant.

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

if [ "${OSBORN_PA_RENEW:-}" = "1" ]; then
  [[ "$DAYS" =~ ^[1-9][0-9]?$ ]] && [ "$DAYS" -le 90 ] || fail "OSBORN_PA_GRANT_DAYS must be 1-90"
  [ -f "$ENV_FILE" ] && [ ! -L "$ENV_FILE" ] || fail "renewal needs the existing env file"
  OSBORN_ENROLL_ENV="$ENV_FILE" OSBORN_ENROLL_DAYS="$DAYS" /usr/bin/env python3 - <<'PY' || exit 1
import hashlib, json, os, re, secrets, sys, time
path = os.environ['OSBORN_ENROLL_ENV']
fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
with os.fdopen(fd) as f:
    lines = [line.rstrip('\n') for line in f if line.strip()]
values = dict(line.split('=', 1) for line in lines)
required = ['KNOWLEDGE_MATERIALIZER_VAULT', 'KNOWLEDGE_MATERIALIZER_USER_ID', 'KNOWLEDGE_MATERIALIZER_DEVICE_ID',
            'KNOWLEDGE_MATERIALIZER_EPOCH', 'PA_MATERIALIZER_ORIGIN', 'PA_MATERIALIZER_TOKEN']
if sorted(values) != sorted(required):
    sys.exit('enroll: env file has unexpected keys')
binding_path = os.path.join(values['KNOWLEDGE_MATERIALIZER_VAULT'], '.pa-materializer-binding.json')
if os.path.exists(binding_path):
    with open(binding_path, 'rb') as f:
        binding = json.loads(f.read())
    if binding.get('user_id') != values['KNOWLEDGE_MATERIALIZER_USER_ID'] or binding.get('device_id') != values['KNOWLEDGE_MATERIALIZER_DEVICE_ID']:
        sys.exit('enroll: vault binding names another user or device')
token = secrets.token_urlsafe(32)
values['PA_MATERIALIZER_TOKEN'] = token
temp = path + '.renew'
fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
with os.fdopen(fd, 'w') as f:
    f.write('\n'.join(f'{k}={values[k]}' for k in required) + '\n')
    f.flush(); os.fsync(f.fileno())
os.replace(temp, path)
not_before = int(time.time()) - 60
expires_at = not_before + int(os.environ['OSBORN_ENROLL_DAYS']) * 86400
print(f"TOKEN_SHA256={hashlib.sha256(token.encode()).hexdigest()}")
print(f"DEVICE_ID={values['KNOWLEDGE_MATERIALIZER_DEVICE_ID']}")
print(f"USER_ID={values['KNOWLEDGE_MATERIALIZER_USER_ID']}")
print(f"EPOCH={values['KNOWLEDGE_MATERIALIZER_EPOCH']}")
print(f"NOT_BEFORE={not_before}")
print(f"EXPIRES_AT={expires_at}")
PY
  exit 0
fi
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
