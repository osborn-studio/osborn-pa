# CI runner switch (GitHub-hosted ↔ dmserver)

Workflows run on `${{ vars.CI_RUNS_ON || 'ubuntu-latest' }}`. With no variable set they use GitHub-hosted
runners. When GitHub Actions billing blocks jobs ("job was not started because recent account payments have
failed or your spending limit needs to be increased"), set the org variable and jobs move to our Linux server:

    gh api -X POST orgs/osborn-studio/actions/variables -f name=CI_RUNS_ON -f value=dmserver -f visibility=all
    # back to GitHub-hosted:
    gh api -X DELETE orgs/osborn-studio/actions/variables/CI_RUNS_ON

dmserver (Ubuntu 22.04, 88 cores, 251 GB, Docker) hosts an org-level self-hosted runner labelled `dmserver`:

1. One-time root bootstrap (operator runs with sudo): `sudo bash ops/ci/dmserver-runner-bootstrap.sh`
   — creates `ghrunner` (docker group, passwordless sudo because the workflows call `sudo apt-get`), lets
   `osborn` run commands as `ghrunner`, installs host prerequisites.
2. Install + register one runner: `ops/ci/dmserver-runner-install.sh` (see header for the token command).
   One runner = one job at a time; the PA DB job publishes Postgres on 127.0.0.1:55439, so do not register a
   second runner on the same host without changing that port.
3. macOS jobs (osborn-brain `runtime (macos-14, verify)`) cannot move to dmserver; they stay GitHub-hosted.

Runner service: `sudo /opt/actions-runner/svc.sh {status|stop|start}` as `ghrunner`. Logs: `_diag/` under
`/opt/actions-runner`.
