#!/usr/bin/env bash
# Full proof run: setup (network, once) -> inside a no-network namespace:
# launch (Postgres + stand-in + build + next), doctor, drive, cleanup.
# Takes ~25-40 minutes with `repo-gates`; run it in the background and poll.
# Usage: session.sh [feature ...]   (default: every feature)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
"$HERE/setup.sh"
# unshare -rn: own user+net namespace, loopback only, so no external service is reachable by construction.
# The nested --map-user namespace makes us non-root again because postgres refuses to run as uid 0.
exec unshare -rn bash -c 'ip link set lo up && exec unshare --user --map-user="$1" --map-group="$2" bash -s -- "${@:3}"' \
  _ "$(id -u)" "$(id -g)" "$HERE" "$@" <<'INNER'
set -uo pipefail
HERE="$1"; shift
trap '"$HERE/cleanup.sh"' EXIT
"$HERE/launch.sh" || exit 1
"$HERE/doctor.sh" || exit 1
source "$HERE/env.sh"
"$PY" "$HERE/drive.py" "$@"
rc=$?
"$HERE/doctor.sh" | tail -2
exit $rc
INNER
