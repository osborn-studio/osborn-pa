#!/usr/bin/env bash
# Full proof run: setup (network, once) -> inside a no-network namespace:
# launch (Postgres + stand-in + build + next), doctor, drive, cleanup.
# Takes ~25-40 minutes with the repo gates; run it in the background and poll.
# Usage: session.sh [feature ...]   (default: every feature)
# Exit codes (see SKILL.md "Exit codes"):
#   0  no FAIL, and every BLOCKED item is on the known list in drive.py (KNOWN_BLOCKED); the BLOCKED items are listed
#   1  at least one FAIL
#   2  setup / launch / doctor failed, an unknown feature, or a BLOCKED item that is not on the known list
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
"$HERE/setup.sh" || { echo "session: SETUP FAILED -> exit 2" >&2; exit 2; }
# unshare -rn: own user+net namespace, so no external service is reachable by construction.
# A veth pair that leads nowhere gives the namespace a non-loopback interface that is UP, so Chromium reports
# navigator.onLine=true (loopback alone makes it report offline) while nothing outside is reachable.
# The nested --map-user namespace makes us non-root again because postgres refuses to run as uid 0.
exec unshare -rn bash -c 'ip link set lo up && ip link add vonline0 type veth peer name vonline1 && ip link set vonline0 up && ip link set vonline1 up && ip addr add 10.255.255.1/30 dev vonline0 && ip route add default via 10.255.255.1 dev vonline0 || { echo "session: could not set up the isolated namespace -> exit 2" >&2; exit 2; }; exec unshare --user --map-user="$1" --map-group="$2" bash -s -- "${@:3}"' \
  _ "$(id -u)" "$(id -g)" "$HERE" "$@" <<'INNER'
set -uo pipefail
HERE="$1"; shift
trap '"$HERE/cleanup.sh"' EXIT
"$HERE/launch.sh" || { echo "session: LAUNCH FAILED -> exit 2" >&2; exit 2; }
"$HERE/doctor.sh" || { echo "session: DOCTOR FAILED -> exit 2" >&2; exit 2; }
source "$HERE/env.sh"
"$PY" "$HERE/drive.py" "$@"
rc=$?
"$HERE/doctor.sh" | tail -2 || true
exit $rc
INNER
