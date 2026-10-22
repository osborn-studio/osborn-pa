"""pytest ops/release/test_build_ima_release.py — versioned release builder for both IMA pipelines (P2-b)."""
import hashlib
import json
import os
import shutil
import stat
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_ima_release as bir  # noqa: E402

REPO = Path(__file__).resolve().parents[2]


def write(path: Path, text: str, mode=None):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    if mode:
        path.chmod(mode)
    return path


def make_checkouts(tmp_path, *, scrape_extra="", deps=None):
    pa = tmp_path / "pa"
    for rel in ("apps/web/scripts/ima-connector.mjs", "apps/web/scripts/import-ima-note.mjs", "ops/bin/osborn-ima-connector.sh"):
        (pa / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(REPO / rel, pa / rel)
    # Files next to the entries that nothing imports must not ship.
    write(pa / "apps/web/scripts/test-ima-connector-profile.mjs", "// test only\n")
    write(pa / "ops/bin/osborn-db-export.sh", "#!/bin/bash\n")

    ima = tmp_path / "ima"
    ks = ima / "knowledge-scrape"
    write(ks / "scrape.mjs", (
        "import { recordFailure } from './retry-policy.mjs';\n"
        "import fs from 'node:fs';\n"
        "import { readState } from \"./sync-safety.mjs\";\n"
        "export * from './naming.mjs';\n"
        "// import './commented-out.mjs';\n"
        "const lazy = () => import('./lazy.mjs');\n"
        + scrape_extra
    ))
    write(ks / "retry-policy.mjs", "import path from 'path';\nexport const recordFailure = () => path.sep;\n")
    write(ks / "sync-safety.mjs", "import crypto from 'node:crypto';\nimport { helper } from './sync-helper.mjs';\nexport const readState = () => [crypto, helper];\n")
    write(ks / "sync-helper.mjs", "export const helper = 1;\n")
    write(ks / "naming.mjs", "export const n = 1;\n")
    write(ks / "lazy.mjs", "export const l = 1;\n")
    write(ks / "naming.test.mjs", "// test\n")
    write(ks / "repair-backups" / "old.md", "old")
    write(ks / "daily-sync.sh", "#!/bin/bash\npython3 \"$SCRIPT_DIR/run-sync.py\" \"$@\"\n", 0o755)
    write(ks / "run-sync.py", "import json\nimport profile_helper\nprint(1)\n", 0o755)
    write(ks / "profile_helper.py", "X = 1\n")
    write(ks / "configure-auth.py", "print('auth')\n")
    write(ks / "package.json", json.dumps({"name": "x", "private": True, "type": "module", "dependencies": deps or {}}))
    write(ks / "package-lock.json", json.dumps({"name": "x", "lockfileVersion": 3, "requires": True, "packages": {"": {"name": "x"}}}))
    api = tmp_path / "hermes-ima-skill"
    write(api / "ima_api.cjs", "const fs = require('fs');\nconst path = require('path');\nmodule.exports = {};\n")
    write(api / "meta.json", json.dumps({"version": "1.1.10"}))
    return pa, ima, api


def stub_npm(tmp_path, packages=("cheerio",)):
    """A fake npm that records its arguments and creates node_modules like `npm ci` would."""
    script = tmp_path / "fake-npm"
    lines = ['#!/bin/bash', 'echo "$@" > "$PWD/.npm-args"']
    for pkg in packages:
        lines.append(f'mkdir -p "$PWD/node_modules/{pkg}" && echo \'{{"name":"{pkg}","version":"1.0.0"}}\' > "$PWD/node_modules/{pkg}/package.json" && echo "module.exports={{}}" > "$PWD/node_modules/{pkg}/index.js"')
    lines.append('mkdir -p "$PWD/node_modules/.bin" && ln -sf ../cheerio/index.js "$PWD/node_modules/.bin/cheerio"')
    script.write_text("\n".join(lines) + "\n")
    script.chmod(0o755)
    return script


def build(tmp_path, pa, ima, api, version="2026.10.21-1", **kw):
    kw.setdefault("npm", str(stub_npm(tmp_path)))
    return bir.build_release(pa, ima, version, tmp_path / "releases", ima_api_dir=api, **kw)


def sha(path: Path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_flat_release_has_both_pipelines_and_only_what_they_import(tmp_path):
    pa, ima, api = make_checkouts(tmp_path)
    out = build(tmp_path, pa, ima, api)
    names = {p.name for p in out.iterdir()}
    assert {"ima-connector.mjs", "import-ima-note.mjs", "osborn-ima-connector.sh", "scrape.mjs", "retry-policy.mjs",
            "sync-safety.mjs", "sync-helper.mjs", "naming.mjs", "lazy.mjs", "daily-sync.sh", "run-sync.py",
            "profile_helper.py", "configure-auth.py", "ima_api.cjs", "meta.json", "package.json", "package-lock.json",
            "node_modules", "MANIFEST.json"} <= names
    assert "naming.test.mjs" not in names and "test-ima-connector-profile.mjs" not in names
    assert "osborn-db-export.sh" not in names and "repair-backups" not in names
    assert "commented-out.mjs" not in names
    assert os.access(out / "daily-sync.sh", os.X_OK)


def test_manifest_lists_every_file_with_sha256_and_starts_extra_files_with_meta_json(tmp_path):
    pa, ima, api = make_checkouts(tmp_path)
    out = build(tmp_path, pa, ima, api)
    manifest = json.loads((out / "MANIFEST.json").read_text())
    assert manifest["version"] == "2026.10.21-1"
    assert manifest["extra_files"][0] == "meta.json"
    assert manifest["files"]["meta.json"]["sha256"] == sha(out / "meta.json")
    assert manifest["files"]["ima-connector.mjs"]["sha256"] == sha(out / "ima-connector.mjs")
    assert "MANIFEST.json" not in manifest["files"]
    assert "node_modules/cheerio/package.json" in manifest["files"]
    assert manifest["symlinks"]["node_modules/.bin/cheerio"] == "../cheerio/index.js"
    assert bir.verify_manifest(out) == []


def test_npm_ci_runs_omit_dev_in_the_release_dir(tmp_path):
    pa, ima, api = make_checkouts(tmp_path, scrape_extra="import * as cheerio from 'cheerio';\n", deps={"cheerio": "^1.0.0"})
    out = build(tmp_path, pa, ima, api)
    assert (out / ".npm-args").read_text().split()[:2] == ["ci", "--omit=dev"]
    assert "--ignore-scripts" in (out / ".npm-args").read_text()


def test_undeclared_bare_import_fails_the_build_and_leaves_nothing(tmp_path):
    pa, ima, api = make_checkouts(tmp_path, scrape_extra="import left from 'left-pad';\n")
    with pytest.raises(bir.ReleaseError, match="left-pad"):
        build(tmp_path, pa, ima, api)
    assert not (tmp_path / "releases" / "2026.10.21-1").exists()


def test_missing_relative_import_fails(tmp_path):
    pa, ima, api = make_checkouts(tmp_path, scrape_extra="import './does-not-exist.mjs';\n")
    with pytest.raises(bir.ReleaseError, match="does-not-exist"):
        build(tmp_path, pa, ima, api)


def test_refuses_an_existing_version_and_unsafe_versions(tmp_path):
    pa, ima, api = make_checkouts(tmp_path)
    build(tmp_path, pa, ima, api)
    with pytest.raises(bir.ReleaseError, match="exists"):
        build(tmp_path, pa, ima, api)
    for bad in ("../x", "a/b", "", ".hidden"):
        with pytest.raises(bir.ReleaseError, match="version"):
            build(tmp_path, pa, ima, api, version=bad)


def test_name_collision_between_pipelines_is_an_error(tmp_path):
    pa, ima, api = make_checkouts(tmp_path)
    write(pa / "apps/web/scripts/import-ima-note.mjs", "export const different = 1;\n")
    write(ima / "knowledge-scrape/scrape.mjs", "import './import-ima-note.mjs';\n")
    write(ima / "knowledge-scrape/import-ima-note.mjs", "export const other = 2;\n")
    with pytest.raises(bir.ReleaseError, match="collision"):
        build(tmp_path, pa, ima, api)


def test_missing_required_entry_or_api_files_fail(tmp_path):
    pa, ima, api = make_checkouts(tmp_path)
    (ima / "knowledge-scrape/run-sync.py").unlink()
    with pytest.raises(bir.ReleaseError, match="run-sync.py"):
        build(tmp_path, pa, ima, api)
    pa, ima, api = make_checkouts(tmp_path / "again")
    (api / "meta.json").unlink()
    with pytest.raises(bir.ReleaseError, match="meta.json"):
        build(tmp_path / "again", pa, ima, api)


def test_verify_manifest_reports_tampering_missing_and_extra_files_but_ignores_pycache(tmp_path):
    pa, ima, api = make_checkouts(tmp_path)
    out = build(tmp_path, pa, ima, api)
    (out / "__pycache__").mkdir()
    (out / "__pycache__" / "x.pyc").write_bytes(b"1")
    assert bir.verify_manifest(out) == []
    (out / "scrape.mjs").write_text("// tampered\n")
    (out / "naming.mjs").unlink()
    (out / "stray.txt").write_text("x")
    problems = " ".join(bir.verify_manifest(out))
    assert "scrape.mjs" in problems and "naming.mjs" in problems and "stray.txt" in problems


def test_verify_release_runs_the_connector_dry_run_from_an_isolated_copy(tmp_path):
    pa, ima, api = make_checkouts(tmp_path)
    out = build(tmp_path, pa, ima, api)
    assert bir.verify_release(out) == []
    # A release that cannot start on its own (an import left out) is reported, even with a matching manifest.
    (out / "import-ima-note.mjs").unlink()
    manifest = json.loads((out / "MANIFEST.json").read_text())
    del manifest["files"]["import-ima-note.mjs"]
    (out / "MANIFEST.json").write_text(json.dumps(manifest))
    problems = bir.verify_release(out)
    assert problems and any("import-ima-note" in p or "dry-run" in p for p in problems)


def test_build_fails_when_the_isolated_dry_run_fails(tmp_path, monkeypatch):
    pa, ima, api = make_checkouts(tmp_path)
    monkeypatch.setattr(bir, "verify_release", lambda *a, **k: ["dry-run failed"])
    with pytest.raises(bir.ReleaseError, match="dry-run failed"):
        build(tmp_path, pa, ima, api)
    assert not (tmp_path / "releases" / "2026.10.21-1").exists()


def test_cli_returns_nonzero_on_error_and_prints_the_release_dir_on_success(tmp_path, capsys):
    pa, ima, api = make_checkouts(tmp_path)
    npm = stub_npm(tmp_path)
    args = ["--pa-checkout", str(pa), "--ima-checkout", str(ima), "--version", "v1", "--out-root", str(tmp_path / "releases"),
            "--ima-api-dir", str(api), "--npm", str(npm)]
    assert bir.main(args) == 0
    assert capsys.readouterr().out.strip() == str(tmp_path / "releases" / "v1")
    assert bir.main(args) == 1


def test_verify_manifest_rejects_symlinks_that_are_not_in_the_manifest(tmp_path):
    pa, ima, api = make_checkouts(tmp_path)
    out = build(tmp_path, pa, ima, api)
    (out / "node_modules" / "evil").symlink_to("/tmp")
    (out / "shadow.mjs").symlink_to(out / "naming.mjs")
    problems = " ".join(bir.verify_manifest(out))
    assert "unexpected symlink: node_modules/evil" in problems and "unexpected symlink: shadow.mjs" in problems
