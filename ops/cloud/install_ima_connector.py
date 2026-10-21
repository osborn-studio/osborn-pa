#!/usr/bin/env python3
"""Install, check, activate and deactivate one profile of the IMA -> PA connector (second-user phase 2, P2-b).

    install_ima_connector.py --profile <name> --ima-profile <name> --token-file <~/.config/osborn-pa/…>
        --expected-user-id <uuid> (--release-version <v> | --release-dir <dir>) [--self-check]
        [--scrape-mjs <path>] [--limit N] [--pa-url URL] [--home DIR] [--node PATH]
    install_ima_connector.py activate   --profile <name>
    install_ima_connector.py deactivate --profile <name>

A default install ONLY writes things down: the profile env (~/.osborn/ima-connector/profiles/<name>.env,
0600), the registry entry (profiles/index.json), the state dir (0700) and the rendered launchd plist in
~/Library/LaunchAgents. It never calls launchctl; `activate` does (bootout if loaded, then bootstrap), so
the operator chooses when a job starts (spec §6 ordering). `--self-check` runs the connector once with
--dry-run (no ledger write, no upload) and fails the command if that run fails.

SYNC_DIR and EXPECTED_KB_ID are never typed in: EXPECTED_KB_ID is IMA_KB_ID from the IMA profile
(~/.config/ima-profiles/<ima-profile>.env) and SYNC_DIR is what `scrape.mjs --print-sync-dir` prints for
that profile, so Python never re-implements the folder-name sanitising. Token and credential directories get
0700/0600 and a Time Machine exclusion that is verified. The token itself is never printed.
"""
from __future__ import annotations

import argparse
import json
import os
import plistlib
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from xml.sax.saxutils import escape

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "release"))
import build_ima_release  # noqa: E402

DEFAULT_TEMPLATE = Path(__file__).resolve().parents[1] / "launchd" / "com.osborn.ima-connector.PROFILE.plist.tmpl"
PROFILE_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
DEFAULT_PA_URL = "https://osbornpa.com"


class InstallError(Exception):
    def __init__(self, message, code=1):
        super().__init__(message)
        self.code = code


# ── helpers ─────────────────────────────────────────────────────────────────

def check_profile(name: str) -> str:
    if not PROFILE_RE.match(name or ""):
        raise InstallError("invalid profile name %r" % (name,), 2)
    return name


def ensure_dir(path: Path, mode: int = 0o700) -> None:
    path.mkdir(parents=True, exist_ok=True)
    os.chmod(path, mode)


def atomic_write(path: Path, text: str, mode: int = 0o600) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(dir=str(path.parent), prefix="." + path.name + ".")
    try:
        with os.fdopen(fd, "w") as handle:
            handle.write(text)
        os.chmod(temp, mode)
        os.replace(temp, path)
    except BaseException:
        if os.path.exists(temp):
            os.unlink(temp)
        raise


def parse_env(text: str) -> dict:
    out = {}
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        parts = shlex.split(value) if value.strip() else [""]
        key = key.strip()
        if key.startswith("export "):
            key = key[len("export "):].strip()
        out[key] = parts[0] if parts else ""
    return out


def norm(path) -> str:
    return os.path.normpath(str(path))


def run_tmutil(tmutil: str, path: Path) -> None:
    add = subprocess.run([tmutil, "addexclusion", str(path)], capture_output=True, text=True)
    if add.returncode != 0:
        raise InstallError("tmutil addexclusion failed for %s" % path)
    check = subprocess.run([tmutil, "isexcluded", str(path)], capture_output=True, text=True)
    if check.returncode != 0 or "[Excluded]" not in check.stdout:
        raise InstallError("backup exclusion could not be verified for %s" % path)


def render_plist(template: str, *, profile: str, release_dir: Path, log_dir: Path, pa_url: str, node) -> str:
    extra = ""
    if node:
        extra = "\n        <key>NODE</key>\n        <string>%s</string>" % escape(str(node))
    values = {
        "LABEL": "com.osborn.ima-connector." + profile,
        "PROFILE": profile,
        "RELEASE_DIR": str(release_dir),
        "LOG_DIR": str(log_dir),
        "PA_URL": pa_url,
    }
    out = template
    for key, value in values.items():
        out = out.replace("{{%s}}" % key, escape(value))
    out = out.replace("{{EXTRA_ENV}}", extra)
    plistlib.loads(out.encode())  # must be a valid plist
    return out


class Paths:
    def __init__(self, home: Path):
        self.home = home
        self.root = home / ".osborn/ima-connector"
        self.profiles = self.root / "profiles"
        self.index = self.profiles / "index.json"
        self.agents = home / "Library/LaunchAgents"
        self.logs = home / "Library/Logs"
        self.token_dir = home / ".config/osborn-pa"
        self.ima_profiles = home / ".config/ima-profiles"

    def env_file(self, profile): return self.profiles / ("%s.env" % profile)
    def state_dir(self, profile): return self.root / "state" / profile
    def plist(self, profile): return self.agents / ("com.osborn.ima-connector.%s.plist" % profile)
    def log(self, profile): return self.logs / ("osborn-ima-connector.%s.log" % profile)


def load_index(paths: Paths) -> dict:
    if not paths.index.exists():
        return {}
    try:
        data = json.loads(paths.index.read_text())
    except ValueError:
        raise InstallError("profiles/index.json is not valid JSON; fix it by hand")
    if not isinstance(data, dict):
        raise InstallError("profiles/index.json has an unexpected shape")
    return data


def resolve_release(paths: Paths, version, release_dir) -> Path:
    if release_dir:
        release = Path(os.path.abspath(release_dir))  # launchd does not run from our cwd
    elif version:
        if not re.match(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$", version):
            raise InstallError("invalid release version", 2)
        release = paths.home / ".osborn/releases" / version
    else:
        raise InstallError("--release-version or --release-dir is required", 2)
    if not release.is_dir():
        raise InstallError("release directory not found: %s" % release)
    for name in ("osborn-ima-connector.sh", "ima-connector.mjs", "MANIFEST.json"):
        if not (release / name).is_file():
            raise InstallError("release is missing %s" % name)
    problems = build_ima_release.verify_manifest(release)
    if problems:
        raise InstallError("release does not match its MANIFEST.json: " + "; ".join(problems[:5]))
    return release


def derive_sync_dir(node: str, scrape: Path, ima_profile: str, home: Path) -> str:
    if not scrape.is_file():
        raise InstallError("scrape.mjs not found: %s" % scrape)
    env = dict(os.environ, HOME=str(home), IMA_PROFILE=ima_profile)
    result = subprocess.run([node, str(scrape), "--print-sync-dir"], capture_output=True, text=True, env=env, timeout=60)
    lines = [l for l in result.stdout.splitlines() if l.strip()]
    if result.returncode != 0 or not lines or not lines[-1].startswith("/"):
        raise InstallError("scrape.mjs --print-sync-dir failed (rc=%s)" % result.returncode)
    return lines[-1]


# ── commands ────────────────────────────────────────────────────────────────

def cmd_install(argv) -> int:
    p = argparse.ArgumentParser(prog="install_ima_connector.py")
    p.add_argument("--profile", required=True)
    p.add_argument("--ima-profile", required=True)
    p.add_argument("--token-file", required=True)
    p.add_argument("--expected-user-id", required=True)
    p.add_argument("--release-version")
    p.add_argument("--release-dir")
    p.add_argument("--scrape-mjs")
    p.add_argument("--limit", type=int)
    p.add_argument("--pa-url", default=DEFAULT_PA_URL)
    p.add_argument("--home", default=str(Path.home()))
    p.add_argument("--node")
    p.add_argument("--tmutil", default="tmutil")
    p.add_argument("--launchctl", default="launchctl")  # accepted for symmetry with activate; install never calls it
    p.add_argument("--template", default=str(DEFAULT_TEMPLATE))
    p.add_argument("--self-check", action="store_true")
    a = p.parse_args(argv)

    profile = check_profile(a.profile)
    check_profile(a.ima_profile)
    if not re.match(r"^[0-9a-fA-F-]{32,40}$", a.expected_user_id):
        raise InstallError("--expected-user-id must be a UUID", 2)
    if a.limit is not None and not 1 <= a.limit <= 200:
        raise InstallError("--limit must be 1..200", 2)
    paths = Paths(Path(a.home))
    release = resolve_release(paths, a.release_version, a.release_dir)

    # The token lives in one fixed directory so backups can exclude it (spec §7).
    token = Path(a.token_file)
    if token.parent != paths.token_dir:
        raise InstallError("token file must live in %s" % paths.token_dir)
    if not token.is_file() or token.stat().st_size == 0:
        raise InstallError("token file missing or empty: %s" % token)

    ima_env_path = paths.ima_profiles / ("%s.env" % a.ima_profile)
    if not ima_env_path.is_file():
        raise InstallError("IMA profile not found: %s (run install_ima_profile.py first)" % ima_env_path)
    kb_id = parse_env(ima_env_path.read_text()).get("IMA_KB_ID", "")
    if not kb_id:
        raise InstallError("IMA profile has no IMA_KB_ID")

    node = a.node or shutil.which("node") or "/opt/homebrew/bin/node"
    scrape = Path(a.scrape_mjs) if a.scrape_mjs else release / "scrape.mjs"
    sync_dir = derive_sync_dir(node, scrape, a.ima_profile, paths.home)
    state_dir = paths.state_dir(profile)

    index = load_index(paths)
    entry = {"sync_dir": sync_dir, "state_dir": str(state_dir), "token_file": str(token)}
    existing = index.get(profile)
    if existing and (norm(existing.get("sync_dir")) != norm(sync_dir) or norm(existing.get("state_dir")) != norm(state_dir)):
        raise InstallError("profile '%s' is registered with a different SYNC_DIR/STATE_DIR; a new directory must not inherit its ledger" % profile)
    for other, other_entry in index.items():
        if other == profile:
            continue
        for key in ("sync_dir", "state_dir", "token_file"):
            if norm(other_entry.get(key)) == norm(entry[key]):
                raise InstallError("%s is already used by profile '%s'" % (key, other))

    # Permissions and backup exclusion before anything sensitive is relied on.
    ensure_dir(paths.root, 0o700)
    ensure_dir(paths.profiles, 0o700)
    ensure_dir(paths.token_dir, 0o700)
    os.chmod(token, 0o600)
    cred_dir = paths.ima_profiles / a.ima_profile
    ensure_dir(paths.ima_profiles, 0o700)
    ensure_dir(cred_dir, 0o700)
    ensure_dir(paths.root / "state", 0o700)
    ensure_dir(state_dir, 0o700)
    run_tmutil(a.tmutil, paths.token_dir)
    run_tmutil(a.tmutil, cred_dir)

    lines = ["# %s — written by install_ima_connector.py; do not put the token here" % profile]
    values = {
        "SYNC_DIR": sync_dir,
        "STATE_DIR": str(state_dir),
        "TOKEN_FILE": str(token),
        "LOG": str(paths.log(profile)),
        "EXPECTED_USER_ID": a.expected_user_id,
        "EXPECTED_KB_ID": kb_id,
    }
    if a.limit is not None:
        values["LIMIT"] = str(a.limit)
    lines += ["%s=%s" % (k, shlex.quote(v)) for k, v in values.items()]
    template = Path(a.template).read_text()
    plist_node = a.node if a.node and a.node.startswith("/") else None
    rendered = render_plist(template, profile=profile, release_dir=release, log_dir=paths.logs, pa_url=a.pa_url, node=plist_node)
    ensure_dir(paths.logs, 0o755)
    atomic_write(paths.env_file(profile), "\n".join(lines) + "\n", 0o600)
    paths.agents.mkdir(parents=True, exist_ok=True)
    atomic_write(paths.plist(profile), rendered, 0o644)
    index[profile] = entry
    atomic_write(paths.index, json.dumps(index, indent=1, ensure_ascii=False, sort_keys=True) + "\n", 0o600)

    print("installed profile '%s' (not activated)" % profile)
    print("  sync dir : %s" % sync_dir)
    print("  release  : %s" % release)
    print("  plist    : %s" % paths.plist(profile))
    if not Path(sync_dir).is_dir():
        print("  note: the sync dir does not exist yet; it appears after the first IMA sync")

    if a.self_check:
        # STRICT: a skipped run (sync folder or state file absent) is a failure here, not a success.
        env = dict(os.environ, HOME=str(paths.home), OSBORN_PA_URL=a.pa_url, OSBORN_IMA_STRICT="1")
        if plist_node:  # check against the same runtime the launchd job will use
            env["NODE"] = plist_node
        check = subprocess.run(["/bin/bash", str(release / "osborn-ima-connector.sh"), profile, "--dry-run"],
                               capture_output=True, text=True, env=env, timeout=300)
        if check.returncode != 0:
            raise InstallError("self-check (dry run) failed with exit %d: %s" % (check.returncode, check.stderr.strip()[-200:]))
        print("self-check: dry run ok")
    return 0


def _load_installed(argv, prog):
    p = argparse.ArgumentParser(prog=prog)
    p.add_argument("--profile", required=True)
    p.add_argument("--home", default=str(Path.home()))
    p.add_argument("--launchctl", default="launchctl")
    a = p.parse_args(argv)
    profile = check_profile(a.profile)
    return a, profile, Paths(Path(a.home))


def cmd_activate(argv) -> int:
    a, profile, paths = _load_installed(argv, "install_ima_connector.py activate")
    if profile not in load_index(paths) or not paths.plist(profile).is_file():
        raise InstallError("profile '%s' is not installed" % profile)
    data = plistlib.loads(paths.plist(profile).read_bytes())
    release = Path(data["ProgramArguments"][1]).parent
    problems = build_ima_release.verify_manifest(release)
    if problems:
        raise InstallError("release does not match its MANIFEST.json: " + "; ".join(problems[:5]))
    domain = "gui/%d" % os.getuid()
    label = data["Label"]
    subprocess.run([a.launchctl, "bootout", "%s/%s" % (domain, label)], capture_output=True, text=True)  # not loaded is fine
    boot = subprocess.run([a.launchctl, "bootstrap", domain, str(paths.plist(profile))], capture_output=True, text=True)
    if boot.returncode != 0:
        raise InstallError("launchctl bootstrap failed (rc=%d): %s" % (boot.returncode, boot.stderr.strip()[-200:]))
    print("activated %s" % label)
    return 0


def cmd_deactivate(argv) -> int:
    a, profile, paths = _load_installed(argv, "install_ima_connector.py deactivate")
    label = "com.osborn.ima-connector.%s" % profile
    result = subprocess.run([a.launchctl, "bootout", "gui/%d/%s" % (os.getuid(), label)], capture_output=True, text=True)
    print("deactivated %s%s" % (label, "" if result.returncode == 0 else " (was not loaded)"))
    return 0


def main(argv=None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    try:
        if argv and argv[0] == "activate":
            return cmd_activate(argv[1:])
        if argv and argv[0] == "deactivate":
            return cmd_deactivate(argv[1:])
        if argv and argv[0] == "install":
            argv = argv[1:]
        return cmd_install(argv)
    except InstallError as error:
        print("install_ima_connector: %s" % error, file=sys.stderr)
        return error.code
    except SystemExit as error:
        return int(error.code or 0) if isinstance(error.code, int) or error.code is None else 2


if __name__ == "__main__":
    sys.exit(main())
