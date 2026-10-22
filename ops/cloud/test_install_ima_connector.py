"""pytest ops/cloud/test_install_ima_connector.py — per-profile connector installer (P2-b)."""
import hashlib
import json
import os
import plistlib
import shlex
import shutil
import stat
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import install_ima_connector as inst  # noqa: E402

USER = "11111111-1111-4111-8111-111111111111"
KB = "kb-b-1="
SYNC_NAME = "IMA-KB-她的 知识/库 全角"


def sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


class World:
    def __init__(self, tmp_path, monkeypatch):
        self.tmp = tmp_path
        self.home = tmp_path / "home"
        self.home.mkdir()
        self.release = self.home / ".osborn/releases/v1"
        self.release.mkdir(parents=True)
        self.sync_dir = tmp_path / "vault" / SYNC_NAME
        self.calls = tmp_path / "calls.log"
        files = {
            "osborn-ima-connector.sh": '#!/bin/bash\necho "$@" > "%s/selfcheck.args"\nexit ${SELF_CHECK_RC:-0}\n' % tmp_path,
            "ima-connector.mjs": "// entry\n",
            "scrape.mjs": (
                "if (!process.env.IMA_PROFILE) process.exit(2);\n"
                "if (!process.argv.includes('--print-sync-dir')) process.exit(2);\n"
                "console.log(process.env.FAKE_SYNC_DIR);\n"
            ),
        }
        manifest = {"version": "v1", "files": {}, "symlinks": {}}
        for name, text in files.items():
            (self.release / name).write_text(text)
            manifest["files"][name] = {"sha256": sha(text.encode()), "size": len(text)}
        (self.release / "MANIFEST.json").write_text(json.dumps(manifest))
        # IMA profile created by install_ima_profile.py (P2-c)
        cfg = self.home / ".config/ima-profiles"
        cfg.mkdir(parents=True)
        (cfg / "bee.env").write_text("IMA_KB_ID=%s\nIMA_KB_NAME='她的 知识库'\n" % shlex.quote(KB))
        self.token = self.home / ".config/osborn-pa/ima-connector.bee.token"
        self.token.parent.mkdir(parents=True)
        self.token.write_text("synthetic-token\n")
        self.token.chmod(0o644)
        self.tmutil = self._script("tmutil", 'echo "$@" >> "%s"\ncase "$1" in isexcluded) echo "[Excluded] $2";; esac\n' % self.calls)
        self.launchctl = self._script("launchctl", 'echo "launchctl $@" >> "%s"\n' % self.calls)
        monkeypatch.setenv("FAKE_SYNC_DIR", str(self.sync_dir))
        monkeypatch.setenv("SELF_CHECK_RC", "0")

    def _script(self, name, body):
        path = self.tmp / name
        path.write_text("#!/bin/bash\n" + body)
        path.chmod(0o755)
        return path

    def args(self, *extra, profile="bee"):
        return [
            "--profile", profile, "--ima-profile", "bee", "--token-file", str(self.token), "--expected-user-id", USER,
            "--release-version", "v1", "--home", str(self.home), "--tmutil", str(self.tmutil), "--launchctl", str(self.launchctl),
            "--node", "node", *extra,
        ]

    @property
    def env_file(self):
        return self.home / ".osborn/ima-connector/profiles/bee.env"

    @property
    def plist(self):
        return self.home / "Library/LaunchAgents/com.osborn.ima-connector.bee.plist"

    @property
    def index(self):
        return self.home / ".osborn/ima-connector/profiles/index.json"

    def launchctl_calls(self):
        if not self.calls.exists():
            return []
        return [l for l in self.calls.read_text().splitlines() if l.startswith("launchctl")]


@pytest.fixture
def w(tmp_path, monkeypatch):
    return World(tmp_path, monkeypatch)


def parse_env(path):
    out = {}
    for line in path.read_text().splitlines():
        key, _, value = line.partition("=")
        out[key] = shlex.split(value)[0] if value else ""
    return out


def test_install_writes_private_env_with_values_derived_from_the_ima_profile(w, capsys):
    assert inst.main(w.args()) == 0
    env = parse_env(w.env_file)
    assert env["SYNC_DIR"] == str(w.sync_dir)  # from `scrape.mjs --print-sync-dir`, spaces/slash/CJK verbatim
    assert env["EXPECTED_KB_ID"] == KB
    assert env["EXPECTED_USER_ID"] == USER
    assert env["TOKEN_FILE"] == str(w.token)
    assert env["STATE_DIR"] == str(w.home / ".osborn/ima-connector/state/bee")
    assert env["LOG"] == str(w.home / "Library/Logs/osborn-ima-connector.bee.log")
    assert stat.S_IMODE(w.env_file.stat().st_mode) == 0o600
    assert stat.S_IMODE((w.home / ".osborn/ima-connector/state/bee").stat().st_mode) == 0o700
    out = capsys.readouterr()
    assert "synthetic-token" not in out.out + out.err


def test_default_install_renders_the_plist_but_never_bootstraps(w):
    assert inst.main(w.args()) == 0
    data = plistlib.loads(w.plist.read_bytes())
    assert data["Label"] == "com.osborn.ima-connector.bee"
    assert data["ProgramArguments"] == ["/bin/bash", str(w.release / "osborn-ima-connector.sh"), "bee"]
    assert data["StartInterval"] == 3600 and "StartCalendarInterval" not in data
    assert data["EnvironmentVariables"]["OSBORN_PA_URL"] == "https://osbornpa.com"
    assert "synthetic-token" not in w.plist.read_text()
    assert w.launchctl_calls() == []


def test_registry_records_the_profile_paths(w):
    inst.main(w.args())
    index = json.loads(w.index.read_text())
    assert index["bee"] == {
        "sync_dir": str(w.sync_dir),
        "state_dir": str(w.home / ".osborn/ima-connector/state/bee"),
        "token_file": str(w.token),
    }
    assert stat.S_IMODE(w.index.stat().st_mode) == 0o600


def test_token_file_and_dir_permissions_are_tightened_and_excluded_from_backup(w):
    inst.main(w.args())
    assert stat.S_IMODE(w.token.stat().st_mode) == 0o600
    assert stat.S_IMODE(w.token.parent.stat().st_mode) == 0o700
    cred = w.home / ".config/ima-profiles/bee"
    assert cred.is_dir() and stat.S_IMODE(cred.stat().st_mode) == 0o700
    log = w.calls.read_text().splitlines()
    for target in (w.token.parent, cred):
        assert "addexclusion %s" % target in log
        assert "isexcluded %s" % target in log


def test_backup_exclusion_that_cannot_be_verified_fails_the_install(w):
    w.tmutil.write_text('#!/bin/bash\ncase "$1" in isexcluded) echo "[Included] $2";; esac\n')
    assert inst.main(w.args()) == 1
    assert not w.env_file.exists() and not w.plist.exists()


def test_token_file_must_exist_and_live_in_the_fixed_directory(w):
    w.token.unlink()
    assert inst.main(w.args()) == 1
    w.token.write_text("t\n")
    other = w.home / "elsewhere.token"
    other.write_text("t\n")
    argv = w.args()
    argv[argv.index("--token-file") + 1] = str(other)
    assert inst.main(argv) == 1


def test_registry_rejects_a_second_profile_using_the_same_paths(w, monkeypatch):
    assert inst.main(w.args()) == 0
    # another profile resolving to the same sync dir
    cfg = w.home / ".config/ima-profiles"
    (cfg / "other.env").write_text("IMA_KB_ID=kb-other\n")
    other_token = w.token.parent / "ima-connector.other.token"
    other_token.write_text("t\n")
    argv = w.args(profile="other")
    argv[argv.index("--ima-profile") + 1] = "other"
    argv[argv.index("--token-file") + 1] = str(other_token)
    assert inst.main(argv) == 1  # same FAKE_SYNC_DIR
    # same token file under a different sync dir
    monkeypatch.setenv("FAKE_SYNC_DIR", str(w.tmp / "vault2" / "x"))
    argv[argv.index("--token-file") + 1] = str(w.token)
    assert inst.main(argv) == 1
    assert "other" not in json.loads(w.index.read_text())


def test_reinstall_overwrites_env_but_refuses_a_changed_sync_dir(w, monkeypatch):
    assert inst.main(w.args()) == 0
    assert inst.main(w.args("--limit", "7")) == 0
    assert parse_env(w.env_file)["LIMIT"] == "7"
    before = w.env_file.read_text()
    monkeypatch.setenv("FAKE_SYNC_DIR", str(w.tmp / "vault" / "different"))
    assert inst.main(w.args("--limit", "9")) == 1
    assert w.env_file.read_text() == before


def test_release_must_match_its_manifest(w):
    (w.release / "ima-connector.mjs").write_text("// tampered\n")
    assert inst.main(w.args()) == 1
    assert not w.env_file.exists()


def test_unknown_release_is_refused(w):
    argv = w.args()
    argv[argv.index("--release-version") + 1] = "nope"
    assert inst.main(argv) == 1


def test_self_check_runs_one_dry_run_and_never_bootstraps(w):
    assert inst.main(w.args("--self-check")) == 0
    assert (w.tmp / "selfcheck.args").read_text().split() == ["bee", "--dry-run"]
    assert w.launchctl_calls() == []


def test_self_check_runs_in_strict_mode_so_a_skipped_run_cannot_pass(w):
    w.release.joinpath("osborn-ima-connector.sh").write_text('#!/bin/bash\necho "$OSBORN_IMA_STRICT" > "%s/strict"\n' % w.tmp)
    manifest = json.loads((w.release / "MANIFEST.json").read_text())
    manifest["files"]["osborn-ima-connector.sh"]["sha256"] = sha((w.release / "osborn-ima-connector.sh").read_bytes())
    (w.release / "MANIFEST.json").write_text(json.dumps(manifest))
    assert inst.main(w.args("--self-check")) == 0
    assert (w.tmp / "strict").read_text().strip() == "1"


def test_relative_release_dir_is_written_to_the_plist_as_an_absolute_path(w, monkeypatch):
    monkeypatch.chdir(w.release.parent)
    argv = w.args()
    i = argv.index("--release-version")
    argv[i:i + 2] = ["--release-dir", "v1"]
    assert inst.main(argv) == 0
    assert plistlib.loads(w.plist.read_bytes())["ProgramArguments"][1] == str(w.release / "osborn-ima-connector.sh")


def test_self_check_uses_the_same_node_as_the_rendered_job(w, tmp_path):
    node = shutil.which("node")
    w.release.joinpath("osborn-ima-connector.sh").write_text('#!/bin/bash\necho "$NODE" > "%s/node-used"\n' % w.tmp)
    manifest = json.loads((w.release / "MANIFEST.json").read_text())
    manifest["files"]["osborn-ima-connector.sh"]["sha256"] = sha((w.release / "osborn-ima-connector.sh").read_bytes())
    (w.release / "MANIFEST.json").write_text(json.dumps(manifest))
    argv = w.args("--self-check")
    argv[argv.index("--node") + 1] = node
    assert inst.main(argv) == 0
    assert (w.tmp / "node-used").read_text().strip() == node
    assert plistlib.loads(w.plist.read_bytes())["EnvironmentVariables"]["NODE"] == node


def test_failed_self_check_fails_the_install_command(w, monkeypatch):
    monkeypatch.setenv("SELF_CHECK_RC", "3")
    assert inst.main(w.args("--self-check")) == 1
    assert w.launchctl_calls() == []


def test_activate_boots_out_then_bootstraps_and_deactivate_boots_out(w):
    inst.main(w.args())
    assert inst.main(["activate", "--profile", "bee", "--home", str(w.home), "--launchctl", str(w.launchctl)]) == 0
    calls = w.launchctl_calls()
    uid = os.getuid()
    assert calls == [
        "launchctl bootout gui/%d/com.osborn.ima-connector.bee" % uid,
        "launchctl bootstrap gui/%d %s" % (uid, w.plist),
    ]
    assert inst.main(["activate", "--profile", "bee", "--home", str(w.home), "--launchctl", str(w.launchctl)]) == 0  # idempotent
    assert inst.main(["deactivate", "--profile", "bee", "--home", str(w.home), "--launchctl", str(w.launchctl)]) == 0
    assert w.launchctl_calls()[-1] == "launchctl bootout gui/%d/com.osborn.ima-connector.bee" % uid


def test_activate_requires_an_installed_profile_and_an_intact_release(w):
    assert inst.main(["activate", "--profile", "bee", "--home", str(w.home), "--launchctl", str(w.launchctl)]) == 1
    inst.main(w.args())
    (w.release / "scrape.mjs").write_text("// tampered\n")
    assert inst.main(["activate", "--profile", "bee", "--home", str(w.home), "--launchctl", str(w.launchctl)]) == 1
    assert w.launchctl_calls() == []


def test_rejects_unsafe_profile_names(w):
    for bad in ("../x", "Bee", "a b"):
        assert inst.main(w.args(profile=bad)) == 2
    assert not w.env_file.exists()


def test_xml_special_characters_in_paths_are_escaped(w):
    rendered = inst.render_plist(
        inst.DEFAULT_TEMPLATE.read_text(), profile="bee", release_dir=Path("/a&b/<c>"), log_dir=Path("/l"), pa_url="https://x/?a=1&b=2", node=None
    )
    data = plistlib.loads(rendered.encode())
    assert data["ProgramArguments"][1] == "/a&b/<c>/osborn-ima-connector.sh"
    assert data["EnvironmentVariables"]["OSBORN_PA_URL"] == "https://x/?a=1&b=2"
