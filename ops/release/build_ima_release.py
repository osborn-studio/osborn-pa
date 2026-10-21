#!/usr/bin/env python3
"""Build a versioned, self-contained release of both IMA pipelines (second-user phase 2, P2-b).

    build_ima_release.py --pa-checkout <Osborn-PA> --ima-checkout <ima-to-obsidian> --version <v>
        [--out-root ~/.osborn/releases] [--ima-api-dir <dir with ima_api.cjs + meta.json>] [--npm npm] [--node node]

Produces <out-root>/<version>/, a flat directory holding the PA connector (ima-connector.mjs,
osborn-ima-connector.sh, import-ima-note.mjs) and the IMA pipeline (daily-sync.sh, run-sync.py, scrape.mjs,
configure-auth.py, ima_api.cjs, ...), the static import graph of every entry, an explicit list of files the
code reads at runtime (`meta.json` first), `node_modules` from `npm ci --omit=dev`, and MANIFEST.json
(relative path + sha256 per file). Wrappers resolve their entry from their own directory, so a release can
be copied anywhere and still run. Every profile's launchd job points at its own version directory.

The build then proves the release stands on its own: it copies the directory to an empty location, verifies
the manifest, re-resolves every import there, and starts the connector with --dry-run.

    build_ima_release.py verify --release-dir <dir>      # manifest + isolated-copy check of an existing release
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

PA_ENTRIES = [
    "apps/web/scripts/ima-connector.mjs",
    "ops/bin/osborn-ima-connector.sh",
]
IMA_REQUIRED = ["daily-sync.sh", "run-sync.py", "scrape.mjs"]
IMA_OPTIONAL = ["configure-auth.py", "profile.py", "profile.sh"]
# Files the code reads at runtime beside itself; ima_api.cjs reads meta.json (static scans cannot see it).
EXTRA_FILES = ["meta.json"]
API_FILES = ["ima_api.cjs"]
IGNORED_PARTS = {"__pycache__"}
VERSION_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")

JS_EXT = {".mjs", ".cjs", ".js"}
_JS_PATTERNS = [
    re.compile(r"""\bimport\s+(?:[\w$*\s{},]+?\s+from\s+)?['"]([^'"]+)['"]"""),
    re.compile(r"""\bexport\s+(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s+from\s+['"]([^'"]+)['"]"""),
    re.compile(r"""\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)"""),
    re.compile(r"""\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)"""),
]
_BLOCK_COMMENT = re.compile(r"/\*.*?\*/", re.S)
_LINE_COMMENT = re.compile(r"^\s*//.*$", re.M)
_SH_TOKEN = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]*\.(?:py|mjs|cjs|js|sh)\b")
_PY_IMPORT = re.compile(r"^\s*(?:from\s+([A-Za-z_][\w]*)\s+import|import\s+([A-Za-z_][\w]*(?:\s*,\s*[A-Za-z_][\w]*)*))", re.M)


class ReleaseError(Exception):
    pass


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def node_builtins(node: str = "node") -> set:
    out = subprocess.run([node, "--print", "require('module').builtinModules.join(',')"], capture_output=True, text=True, timeout=30)
    if out.returncode != 0:
        raise ReleaseError("cannot run node: " + out.stderr.strip()[:200])
    return set(out.stdout.strip().split(","))


def _package_name(spec: str) -> str:
    parts = spec.split("/")
    return "/".join(parts[:2]) if spec.startswith("@") else parts[0]


def _resolve_relative(base: Path, spec: str):
    target = (base.parent / spec)
    candidates = [target] + [Path(str(target) + ext) for ext in (".mjs", ".js", ".cjs", ".json")] + [target / "index.js", target / "index.mjs"]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def _js_specifiers(text: str) -> list:
    text = _BLOCK_COMMENT.sub("", text)
    text = _LINE_COMMENT.sub("", text)
    found = []
    for pattern in _JS_PATTERNS:
        found.extend(pattern.findall(text))
    return found


class Graph:
    """Static import closure of the release entries (relative files and bare package names)."""

    def __init__(self, builtins: set):
        self.builtins = builtins
        self.files = {}  # absolute source Path -> source root (release path is relative to this root)
        self.packages = set()

    def add(self, path: Path, root: Path) -> None:
        path = path.resolve()
        if path in self.files:
            return
        if root.resolve() not in path.parents:
            raise ReleaseError("import escapes its source directory: %s" % path)
        self.files[path] = root.resolve()
        suffix = path.suffix
        text = path.read_text(errors="replace") if suffix in JS_EXT | {".py", ".sh"} else ""
        if suffix in JS_EXT:
            for spec in _js_specifiers(text):
                if spec.startswith("node:") or spec in self.builtins or spec.split("/")[0] in self.builtins:
                    continue
                if spec.startswith("."):
                    resolved = _resolve_relative(path, spec)
                    if resolved is None:
                        raise ReleaseError("unresolved import '%s' in %s" % (spec, path.name))
                    self.add(resolved, root)
                else:
                    self.packages.add(_package_name(spec))
        elif suffix == ".py":
            for single, multi in _PY_IMPORT.findall(text):
                for name in ([single] if single else [n.strip() for n in multi.split(",")]):
                    sibling = path.parent / (name + ".py")
                    if sibling.is_file():
                        self.add(sibling, root)
        elif suffix == ".sh":
            for token in set(_SH_TOKEN.findall(text)):
                sibling = path.parent / token
                if sibling.is_file() and sibling != path:
                    self.add(sibling, root)


def _check_version(version: str) -> None:
    if not VERSION_RE.match(version or ""):
        raise ReleaseError("invalid version %r" % (version,))


def _manifest_files(release: Path):
    files, links = {}, {}
    for current, dirs, names in os.walk(release):
        dirs[:] = [d for d in dirs if d not in IGNORED_PARTS]
        for name in sorted(names):
            path = Path(current) / name
            rel = path.relative_to(release).as_posix()
            if rel == "MANIFEST.json" or path.suffix == ".pyc":
                continue
            if path.is_symlink():
                links[rel] = os.readlink(path)
            elif path.is_file():
                files[rel] = {"sha256": sha256_file(path), "size": path.stat().st_size}
        for d in list(dirs):
            if (Path(current) / d).is_symlink():
                links[(Path(current) / d).relative_to(release).as_posix()] = os.readlink(Path(current) / d)
                dirs.remove(d)
    return dict(sorted(files.items())), dict(sorted(links.items()))


def verify_manifest(release_dir) -> list:
    """Per-file sha256 check against MANIFEST.json; returns human-readable problems (empty = intact)."""
    release = Path(release_dir)
    try:
        manifest = json.loads((release / "MANIFEST.json").read_text())
    except (OSError, ValueError):
        return ["MANIFEST.json missing or unreadable"]
    expected = manifest.get("files", {})
    actual, links = _manifest_files(release)
    problems = []
    for rel, info in expected.items():
        if rel not in actual:
            problems.append("missing: " + rel)
        elif actual[rel]["sha256"] != info.get("sha256"):
            problems.append("modified: " + rel)
    for rel in actual:
        if rel not in expected:
            problems.append("unexpected: " + rel)
    expected_links = manifest.get("symlinks", {})
    for rel, target in expected_links.items():
        if links.get(rel) != target:
            problems.append("symlink changed: " + rel)
    for rel in links:
        if rel not in expected_links:
            problems.append("unexpected symlink: " + rel)
    return problems


def verify_release(release_dir, node: str = "node") -> list:
    """Copy the release to an empty directory and prove it runs there: manifest, imports, connector --dry-run."""
    release = Path(release_dir)
    problems = verify_manifest(release)
    if problems:
        return problems
    with tempfile.TemporaryDirectory(prefix="ima-release-verify-") as tmp:
        copy = Path(tmp) / "release"
        shutil.copytree(release, copy, symlinks=True)
        graph = Graph(node_builtins(node))
        try:
            for path in sorted(copy.iterdir()):
                if path.is_file() and path.suffix in JS_EXT | {".py", ".sh"}:
                    graph.add(path, copy)
        except ReleaseError as error:
            return ["isolated copy: " + str(error)]
        for pkg in sorted(graph.packages):
            if not (copy / "node_modules" / pkg / "package.json").is_file():
                problems.append("isolated copy: package not installed: " + pkg)
        for path in sorted(copy.iterdir()):
            if path.suffix in {".mjs", ".cjs"} and path.is_file():
                check = subprocess.run([node, "--check", str(path)], capture_output=True, text=True, timeout=60)
                if check.returncode != 0:
                    problems.append("syntax error in " + path.name)
        sync = Path(tmp) / "sync"
        sync.mkdir()
        (sync / "_ima-kb-sync.json").write_text('{"items":{}}')
        env = {"PATH": os.environ.get("PATH", ""), "HOME": tmp}
        run = subprocess.run(
            [node, str(copy / "ima-connector.mjs"), "--dry-run", "--sync-dir", str(sync), "--state-dir", str(Path(tmp) / "state"), "--endpoint", "http://127.0.0.1:9/x"],
            capture_output=True, text=True, cwd=tmp, env=env, timeout=60,
        )
        if run.returncode != 0 or '"dry_run":true' not in run.stdout.replace(" ", ""):
            problems.append("dry-run failed in isolated copy (rc=%s): %s" % (run.returncode, run.stderr.strip()[:200]))
    return problems


def build_release(pa_checkout, ima_checkout, version, out_root, *, ima_api_dir=None, npm="npm", node="node", verify=True) -> Path:
    _check_version(version)
    pa, ima = Path(pa_checkout).resolve(), Path(ima_checkout).resolve()
    scrape_dir = ima / "knowledge-scrape"
    out_root = Path(out_root)
    final = out_root / version
    if final.exists():
        raise ReleaseError("release %s exists; releases are immutable" % version)
    api_dir = Path(ima_api_dir) if ima_api_dir else None
    if api_dir is None:
        for candidate in (scrape_dir, Path.home() / ".hermes/skills/productivity/ima-skill"):
            if (candidate / "ima_api.cjs").is_file():
                api_dir = candidate
                break
    if api_dir is None:
        raise ReleaseError("ima_api.cjs not found; pass --ima-api-dir")
    graph = Graph(node_builtins(node))
    entries = []
    for rel in PA_ENTRIES:
        if not (pa / rel).is_file():
            raise ReleaseError("missing entry in PA checkout: " + rel)
        graph.add(pa / rel, (pa / rel).parent)
        entries.append(rel)
    for name in IMA_REQUIRED:
        if not (scrape_dir / name).is_file():
            raise ReleaseError("missing required file in IMA checkout: " + name)
    for name in IMA_REQUIRED + [n for n in IMA_OPTIONAL if (scrape_dir / n).is_file()]:
        graph.add(scrape_dir / name, scrape_dir)
        entries.append("knowledge-scrape/" + name)
    for name in API_FILES + EXTRA_FILES:
        if not (api_dir / name).is_file():
            raise ReleaseError("missing %s in %s" % (name, api_dir))
    for name in API_FILES:
        graph.add(api_dir / name, api_dir)

    package_json = scrape_dir / "package.json"
    declared = {}
    if package_json.is_file():
        declared = json.loads(package_json.read_text()).get("dependencies", {})
    undeclared = sorted(p for p in graph.packages if p not in declared)
    if undeclared:
        raise ReleaseError("imports not declared in package.json dependencies: " + ", ".join(undeclared))
    if package_json.is_file() and not (scrape_dir / "package-lock.json").is_file():
        raise ReleaseError("package-lock.json required for npm ci")

    out_root.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=".%s." % version, dir=out_root))
    try:
        placed = {}
        for src, root in graph.files.items():
            rel = src.relative_to(root).as_posix()
            if rel in placed and sha256_file(placed[rel]) != sha256_file(src):
                raise ReleaseError("name collision with different content: " + rel)
            placed[rel] = src
        for name in EXTRA_FILES:
            placed[name] = api_dir / name
        for name in ("package.json", "package-lock.json"):
            if (scrape_dir / name).is_file():
                placed[name] = scrape_dir / name
        for rel, src in sorted(placed.items()):
            dest = staging / rel
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dest)
        if package_json.is_file():
            result = subprocess.run([npm, "ci", "--omit=dev", "--ignore-scripts"], cwd=staging, capture_output=True, text=True, timeout=900)
            if result.returncode != 0:
                raise ReleaseError("npm ci failed: " + result.stderr.strip()[-300:])
            for pkg in sorted(graph.packages):
                if not (staging / "node_modules" / pkg / "package.json").is_file():
                    raise ReleaseError("package not installed by npm ci: " + pkg)
        files, links = _manifest_files(staging)
        manifest = {
            "version": version,
            "built_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "entries": entries,
            "extra_files": EXTRA_FILES,
            "files": files,
            "symlinks": links,
        }
        (staging / "MANIFEST.json").write_text(json.dumps(manifest, indent=1, ensure_ascii=False) + "\n")
        if verify:
            problems = verify_release(staging, node)
            if problems:
                raise ReleaseError("verification failed: " + "; ".join(problems))
        os.rename(staging, final)
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    return final


def main(argv=None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if argv and argv[0] == "verify":
        parser = argparse.ArgumentParser(prog="build_ima_release.py verify")
        parser.add_argument("--release-dir", required=True)
        parser.add_argument("--node", default="node")
        ns = parser.parse_args(argv[1:])
        problems = verify_release(ns.release_dir, ns.node)
        for problem in problems:
            print(problem, file=sys.stderr)
        return 1 if problems else 0
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--pa-checkout", required=True)
    parser.add_argument("--ima-checkout", required=True)
    parser.add_argument("--version", required=True)
    parser.add_argument("--out-root", default=str(Path.home() / ".osborn/releases"))
    parser.add_argument("--ima-api-dir")
    parser.add_argument("--npm", default="npm")
    parser.add_argument("--node", default="node")
    ns = parser.parse_args(argv)
    try:
        out = build_release(ns.pa_checkout, ns.ima_checkout, ns.version, ns.out_root, ima_api_dir=ns.ima_api_dir, npm=ns.npm, node=ns.node)
    except ReleaseError as error:
        print("release build failed: %s" % error, file=sys.stderr)
        return 1
    print(out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
