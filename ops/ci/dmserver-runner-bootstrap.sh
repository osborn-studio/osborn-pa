#!/usr/bin/env bash
# One-time root bootstrap for the self-hosted GitHub Actions runner on dmserver (Ubuntu 22.04).
# Run as a sudo-capable user:  sudo bash ops/ci/dmserver-runner-bootstrap.sh
# It creates a dedicated runner account, lets it use Docker (workflow `services:` need it) and sudo without a
# password (the workflows run `sudo apt-get` / `sudo tar` themselves), and lets the `osborn` operator account
# run commands as that user so the runner can be installed and maintained over ssh without further root.
set -euo pipefail
RUNNER_USER=${RUNNER_USER:-ghrunner}
OPERATOR=${OPERATOR:-osborn}
RUNNER_HOME=/opt/actions-runner
[ "$(id -u)" = 0 ] || { echo "run with sudo" >&2; exit 2; }
id "$RUNNER_USER" >/dev/null 2>&1 || useradd --system --create-home --home-dir "/home/$RUNNER_USER" --shell /bin/bash "$RUNNER_USER"
getent group docker >/dev/null || groupadd docker
usermod -aG docker "$RUNNER_USER"
mkdir -p "$RUNNER_HOME" && chown "$RUNNER_USER:$RUNNER_USER" "$RUNNER_HOME"
cat > /etc/sudoers.d/90-github-runner <<SUDO
# GitHub Actions self-hosted runner: workflows install packages with sudo; the operator manages the runner account.
$RUNNER_USER ALL=(ALL) NOPASSWD: ALL
$OPERATOR ALL=($RUNNER_USER) NOPASSWD: ALL
SUDO
chmod 0440 /etc/sudoers.d/90-github-runner && visudo -cf /etc/sudoers.d/90-github-runner
# Packages the PA workflow expects on the host (the rest it installs itself via sudo apt-get at job time).
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl jq git tar xz-utils ca-certificates xvfb postgresql-client >/dev/null
systemctl is-active --quiet docker || systemctl enable --now docker
echo "bootstrap done: user=$RUNNER_USER home=$RUNNER_HOME docker=$(docker --version | cut -d, -f1)"
