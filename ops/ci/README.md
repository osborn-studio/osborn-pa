# CI runner switch (GitHub-hosted ↔ dmserver)

Workflows run on `${{ vars.CI_RUNS_ON || 'ubuntu-latest' }}`. With no variable set they use GitHub-hosted
runners. When GitHub Actions billing blocks jobs ("job was not started because recent account payments have
failed or your spending limit needs to be increased"), set the org variable and jobs move to our Linux server:

    gh api -X POST orgs/osborn-studio/actions/variables -f name=CI_RUNS_ON -f value=dmserver -f visibility=all
    gh api -X POST orgs/osborn-studio/actions/variables -f name=CI_RUNS_ON_DB -f value=dmserver-db -f visibility=all
    # back to GitHub-hosted:
    gh api -X DELETE orgs/osborn-studio/actions/variables/CI_RUNS_ON
    gh api -X DELETE orgs/osborn-studio/actions/variables/CI_RUNS_ON_DB

dmserver (Ubuntu 22.04, 88 cores, 251 GB, Docker) hosts an org-level self-hosted runner labelled `dmserver`:

1. One-time root bootstrap (operator runs with sudo): `sudo bash ops/ci/dmserver-runner-bootstrap.sh`
   — creates `ghrunner` (docker group, passwordless sudo because the workflows call `sudo apt-get`), lets
   `osborn` run commands as `ghrunner`, installs host prerequisites.
2. Install + register one runner: `ops/ci/dmserver-runner-install.sh` (see header for the token command).
   Four runners are registered: `dmserver-1` (labels `dmserver`, `dmserver-db`) and `dmserver-2..4` (`dmserver`),
   each in its own `/opt/actions-runner[-N]` with its own systemd unit. Jobs that publish Postgres on the host's
   `127.0.0.1:55439` (PA `database-and-browser`, Brain `deletion-ledger`) run on `${{ vars.CI_RUNS_ON_DB || … }}`
   = the single `dmserver-db` runner, because ~30 DB harnesses pin that port (and some refuse any other port as a
   production guard); every other job fans out over the `dmserver` pool. Host has PostgreSQL 17 + pgvector + xvfb
   preinstalled so parallel jobs rarely contend for the apt lock.
3. macOS jobs (osborn-brain `runtime (macos-14, verify)`) cannot move to dmserver; they stay GitHub-hosted.

Runner service: `sudo /opt/actions-runner/svc.sh {status|stop|start}` as `ghrunner`. Logs: `_diag/` under
`/opt/actions-runner`.
