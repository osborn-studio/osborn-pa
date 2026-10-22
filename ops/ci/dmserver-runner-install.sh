#!/usr/bin/env bash
# Download, verify, register and start one GitHub Actions runner for the osborn-studio org on dmserver.
# Run on dmserver as the runner account (after dmserver-runner-bootstrap.sh):
#   sudo -u ghrunner -H env RUNNER_TOKEN=<org registration token> bash ops/ci/dmserver-runner-install.sh
# RUNNER_TOKEN comes from:  gh api -X POST orgs/osborn-studio/actions/runners/registration-token -q .token
# (valid for one hour; it is never written to disk by this script).
set -euo pipefail
VERSION=${RUNNER_VERSION:-2.338.0}
# sha256 of actions-runner-linux-x64-2.338.0.tar.gz from the v2.338.0 release notes; override with RUNNER_SHA256 when bumping VERSION.
SHA256=${RUNNER_SHA256:-af4b794c1bc41d73d40535e3fe092a39f9679cd8d965954c2aca25a05ca41d32}
ORG_URL=${ORG_URL:-https://github.com/osborn-studio}
NAME=${RUNNER_NAME:-dmserver-1}
LABELS=${RUNNER_LABELS:-dmserver,linux,x64}
HOME_DIR=${RUNNER_HOME:-/opt/actions-runner}
: "${RUNNER_TOKEN:?RUNNER_TOKEN (org registration token) is required}"
cd "$HOME_DIR"
if [ ! -x ./config.sh ]; then
  curl -fsSL -o "/tmp/actions-runner-$VERSION.tar.gz" "https://github.com/actions/runner/releases/download/v$VERSION/actions-runner-linux-x64-$VERSION.tar.gz"
  echo "$SHA256  /tmp/actions-runner-$VERSION.tar.gz" | sha256sum -c -
  tar xzf "/tmp/actions-runner-$VERSION.tar.gz" && rm -f "/tmp/actions-runner-$VERSION.tar.gz"
fi
./config.sh --unattended --url "$ORG_URL" --token "$RUNNER_TOKEN" --name "$NAME" --labels "$LABELS" --work _work --replace
sudo ./svc.sh install "$(id -un)"
sudo ./svc.sh start
sudo ./svc.sh status | head -5
