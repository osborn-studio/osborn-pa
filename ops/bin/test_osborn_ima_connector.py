"""pytest ops/bin/test_osborn_ima_connector.py — the per-profile launchd wrapper (P2-b)."""
import json
import os
import shutil
import stat
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
WRAPPER = REPO / "ops/bin/osborn-ima-connector.sh"
CONNECTOR = REPO / "apps/web/scripts/ima-connector.mjs"
IMPORT_NOTE = REPO / "apps/web/scripts/import-ima-note.mjs"
USER = "11111111-1111-4111-8111-111111111111"
KB = "kb-b-1="


class FakePa:
    def __init__(self):
        self.calls = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                outer.calls.append(self.path)
                body = json.dumps({"user_id": USER, "kind": "ima_connector", "label": "m", "token_id": "t"}).encode()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.end_headers()
                self.wfile.write(body)

            def do_POST(self):
                outer.calls.append(self.path)
                self.rfile.read(int(self.headers.get("content-length", "0")))
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.end_headers()
                self.wfile.write(b'{"status":"queued","canonical":{"id":3}}')

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        self.url = "http://127.0.0.1:%d" % self.server.server_port
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()


@pytest.fixture
def pa():
    server = FakePa()
    yield server
    server.close()


def make_world(tmp_path, *, with_state=True, with_token=True, drop_key=None, entry="real"):
    home = tmp_path / "home"
    release = tmp_path / "release"
    release.mkdir(parents=True)
    shutil.copy(WRAPPER, release / "osborn-ima-connector.sh")
    if entry == "real":
        shutil.copy(CONNECTOR, release / "ima-connector.mjs")
        shutil.copy(IMPORT_NOTE, release / "import-ima-note.mjs")
    else:
        (release / "ima-connector.mjs").write_text(
            "console.log(JSON.stringify({entry: import.meta.url, argv: process.argv.slice(2)}));\n"
        )
    sync = tmp_path / "vault" / "IMA-KB-她的 知识库"
    sync.mkdir(parents=True)
    token = home / ".config/osborn-pa/ima-connector.bee.token"
    token.parent.mkdir(parents=True)
    if with_token:
        token.write_text("synthetic-token\n")
        token.chmod(0o600)
    if with_state:
        (sync / "_ima-kb-sync.json").write_text(json.dumps({"kb_id": KB, "kb_name": "她的 知识库", "profile": "bee", "items": {}}))
    log = home / "Library/Logs/osborn-ima-connector.bee.log"
    state = home / ".osborn/ima-connector/state/bee"
    values = {
        "SYNC_DIR": str(sync),
        "STATE_DIR": str(state),
        "TOKEN_FILE": str(token),
        "LOG": str(log),
        "EXPECTED_USER_ID": USER,
        "EXPECTED_KB_ID": KB,
        "LIMIT": "5",
    }
    values.pop(drop_key, None)
    prof = home / ".osborn/ima-connector/profiles"
    prof.mkdir(parents=True)
    env = prof / "bee.env"
    env.write_text("".join("%s='%s'\n" % (k, v) for k, v in values.items()))
    env.chmod(0o600)
    return {"home": home, "release": release, "log": log, "state": state, "sync": sync}


def run(world, args, pa_url="http://127.0.0.1:1"):
    env = {"PATH": os.environ["PATH"], "HOME": str(world["home"]), "OSBORN_PA_URL": pa_url}
    return subprocess.run(
        ["/bin/bash", str(world["release"] / "osborn-ima-connector.sh"), *args],
        env=env, capture_output=True, text=True, timeout=60,
    )


def test_profile_argument_is_required(tmp_path):
    w = make_world(tmp_path)
    r = run(w, [])
    assert r.returncode == 2
    assert "profile" in r.stderr


@pytest.mark.parametrize("bad", ["../bee", "Bee", "bee/x", "-x"])
def test_rejects_unsafe_profile_names(tmp_path, bad):
    w = make_world(tmp_path)
    assert run(w, [bad]).returncode == 2


def test_missing_profile_file_exits_2(tmp_path):
    w = make_world(tmp_path)
    assert run(w, ["other"]).returncode == 2


@pytest.mark.parametrize("key", ["SYNC_DIR", "STATE_DIR", "TOKEN_FILE", "LOG", "EXPECTED_USER_ID", "EXPECTED_KB_ID"])
def test_every_required_key_is_enforced(tmp_path, key):
    w = make_world(tmp_path, drop_key=key)
    r = run(w, ["bee"])
    assert r.returncode == 2
    assert key in r.stderr


def test_group_writable_profile_is_refused(tmp_path):
    w = make_world(tmp_path)
    env = w["home"] / ".osborn/ima-connector/profiles/bee.env"
    env.chmod(env.stat().st_mode | stat.S_IWGRP)
    assert run(w, ["bee"]).returncode == 2


def test_skips_quietly_when_the_sync_folder_is_unavailable(tmp_path):
    w = make_world(tmp_path, with_state=False)
    r = run(w, ["bee"])
    assert r.returncode == 0
    assert "not available" in w["log"].read_text()


def test_token_file_missing_exits_1(tmp_path):
    w = make_world(tmp_path, with_token=False)
    r = run(w, ["bee"])
    assert r.returncode == 1
    assert "token file missing" in w["log"].read_text()


def test_entry_is_resolved_from_the_wrappers_own_directory(tmp_path):
    w = make_world(tmp_path, entry="stub")
    r = run(w, ["bee", "--dry-run"])
    assert r.returncode == 0
    out = json.loads([l for l in w["log"].read_text().splitlines() if l.startswith("{")][-1])
    assert out["entry"] == (w["release"] / "ima-connector.mjs").as_uri()
    assert out["argv"] == ["--profile", "bee", "--dry-run"]


def test_runs_the_connector_end_to_end_and_logs_only_the_report(tmp_path, pa):
    w = make_world(tmp_path)
    assert run(w, ["bee", "init", "--empty"], pa.url).returncode == 0
    article = w["sync"] / "wechatarticle_one.md"
    article.write_text('---\nmedia_id: wechatarticle_one\ntitle: T1\nsynced_at: "2026-09-27T18:04:23.767Z"\nsource_url: "https://x.example/a"\n---\n\nBody\n')
    os.utime(article, (1_700_000_000, 1_700_000_000))
    state = json.loads((w["sync"] / "_ima-kb-sync.json").read_text())
    state["items"] = {"wechatarticle_one": {"title": "T1", "filename": "wechatarticle_one.md", "written": True, "synced_at": "2026-09-27T18:04:23.767Z"}}
    (w["sync"] / "_ima-kb-sync.json").write_text(json.dumps(state))
    r = run(w, ["bee"], pa.url)
    assert r.returncode == 0
    log = w["log"].read_text()
    report = json.loads([l for l in log.splitlines() if l.startswith("{") and '"run_id"' in l][-1])
    assert report["inserted"] == ["wechatarticle_one"] and report["profile"] == "bee"
    assert "synthetic-token" not in log
    assert "connector exited rc=0" in log


def test_connector_exit_status_is_propagated(tmp_path, pa):
    w = make_world(tmp_path)
    r = run(w, ["bee"], pa.url)  # no ledger yet → ledger_not_seeded
    assert r.returncode == 2
    assert "ledger_not_seeded" in w["log"].read_text()


def test_strict_mode_turns_a_skipped_run_into_a_failure(tmp_path):
    w = make_world(tmp_path, with_state=False)
    env = {"PATH": os.environ["PATH"], "HOME": str(w["home"]), "OSBORN_PA_URL": "http://127.0.0.1:1", "OSBORN_IMA_STRICT": "1"}
    r = subprocess.run(["/bin/bash", str(w["release"] / "osborn-ima-connector.sh"), "bee", "--dry-run"], env=env, capture_output=True, text=True)
    assert r.returncode == 4
