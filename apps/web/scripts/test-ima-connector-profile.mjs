// node --test apps/web/scripts/test-ima-connector-profile.mjs
// Profile-bound IMA connector (second-user phase 2, P2-b): binding checks, ledger v2, init --empty,
// result report and the log allowlist contract, against a fake PA endpoint over real HTTP.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { loadProfile, parseEnvFile } from "./ima-connector.mjs";

const CONNECTOR = fileURLToPath(new URL("./ima-connector.mjs", import.meta.url));
const USER_B = "11111111-1111-4111-8111-111111111111";
const USER_A = "00000000-0000-4000-8000-00000000000a";
const KB_ID = "kb-b-123=";
const SENTINEL = "SENTINEL_UPSTREAM_SECRET_9f3a";
const roots = [];

after(() => {
  for (const d of roots) rmSync(d, { recursive: true, force: true });
});

// ── fake PA ─────────────────────────────────────────────────────────────────

function startPa() {
  const pa = {
    whoami: { status: 200, body: { user_id: USER_B, kind: "ima_connector", label: "Mac", token_id: "t1" } },
    save: (payload) => ({ status: 200, body: { status: "queued", canonical: { id: 7 } } }),
    calls: [],
  };
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      pa.calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: raw });
      let reply;
      if (req.url === "/api/api-token/whoami") reply = pa.whoami;
      else if (req.url === "/api/knowledge-save") reply = pa.save(JSON.parse(raw));
      else reply = { status: 404, body: {} };
      res.writeHead(reply.status, { "content-type": "application/json" });
      res.end(typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      pa.url = `http://127.0.0.1:${server.address().port}`;
      pa.close = () => new Promise((r) => server.close(r));
      resolve(pa);
    });
  });
}

// ── fixtures ────────────────────────────────────────────────────────────────

function article(id, body = `Body of ${id} with enough words.`) {
  return `---\nmedia_id: ${id}\ntitle: Title ${id}\nsynced_at: "2026-09-27T18:04:23.767Z"\nsource_url: "https://mp.weixin.qq.com/s/${id}"\n---\n\n${body}\n`;
}

function setup(ids = ["wechatarticle_one", "wechatarticle_two"], { profile = "bee" } = {}) {
  const home = mkdtempSync(join(tmpdir(), "ima-prof-"));
  roots.push(home);
  const syncDir = join(home, "vault", "IMA-KB-她的 知识库");
  const stateDir = join(home, ".osborn/ima-connector/state", profile);
  mkdirSync(syncDir, { recursive: true });
  mkdirSync(join(home, ".config/osborn-pa"), { recursive: true });
  const tokenFile = join(home, ".config/osborn-pa", `ima-connector.${profile}.token`);
  writeFileSync(tokenFile, "synthetic-token\n", { mode: 0o600 });
  const items = {};
  const old = (Date.now() - 3600_000) / 1000;
  for (const id of ids) {
    writeFileSync(join(syncDir, `${id}.md`), article(id));
    utimesSync(join(syncDir, `${id}.md`), old, old);
    items[id] = { title: `Title ${id}`, filename: `${id}.md`, written: true, synced_at: "2026-09-27T18:04:23.767Z" };
  }
  writeFileSync(join(syncDir, "_ima-kb-sync.json"), JSON.stringify({ kb_id: KB_ID, kb_name: "她的 知识库", profile, items }));
  mkdirSync(join(home, ".osborn/ima-connector/profiles"), { recursive: true });
  const logFile = join(home, "Library/Logs", `c.${profile}.log`);
  const lines = [
    `SYNC_DIR='${syncDir}'`,
    `STATE_DIR='${stateDir}'`,
    `TOKEN_FILE='${tokenFile}'`,
    `LOG='${logFile}'`,
    `EXPECTED_USER_ID=${USER_B}`,
    `EXPECTED_KB_ID='${KB_ID}'`,
  ];
  writeFileSync(join(home, ".osborn/ima-connector/profiles", `${profile}.env`), `${lines.join("\n")}\n`, { mode: 0o600 });
  return { home, syncDir, stateDir, tokenFile, profile, ledgerPath: join(stateDir, "ledger.json") };
}

function cli(f, pa, args, extraEnv = {}) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [CONNECTOR, ...args],
      { env: { PATH: process.env.PATH, HOME: f.home, OSBORN_PA_URL: pa.url, ...extraEnv }, timeout: 30_000 },
      (error, stdout, stderr) => resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr }),
    );
  });
}

const lastJson = (s) => JSON.parse(s.trim().split("\n").pop());

// ── tests ───────────────────────────────────────────────────────────────────

describe("profile env", () => {
  it("parses shell-quoted values with spaces and CJK", () => {
    const env = parseEnvFile("# c\nA='x y 知识'\nB=\"q\"\nC=plain\n\nD='it'\"'\"'s'\n");
    assert.deepEqual(env, { A: "x y 知识", B: "q", C: "plain", D: "it's" });
  });

  it("loads a complete profile and refuses missing keys, bad names and path tricks", () => {
    const f = setup();
    const p = loadProfile("bee", { home: f.home });
    assert.equal(p.expectedUserId, USER_B);
    assert.equal(p.expectedKbId, KB_ID);
    assert.equal(p.syncDir, f.syncDir);
    assert.throws(() => loadProfile("../bee", { home: f.home }), /profile_invalid/);
    assert.throws(() => loadProfile("nope", { home: f.home }), /profile_missing/);
    const envPath = join(f.home, ".osborn/ima-connector/profiles/bee.env");
    writeFileSync(envPath, readFileSync(envPath, "utf8").replace(/^EXPECTED_KB_ID.*\n/m, ""));
    assert.throws(() => loadProfile("bee", { home: f.home }), /profile_key_missing/);
  });
});

describe("binding checks", () => {
  let pa;
  before(async () => (pa = await startPa()));
  after(() => pa.close());

  it("refuses a token of another user before any upload and leaves the ledger untouched", async () => {
    const f = setup();
    pa.calls.length = 0;
    pa.whoami = { status: 200, body: { user_id: USER_A, kind: "ima_connector", label: "x", token_id: "t" } };
    const r = await cli(f, pa, ["--profile", f.profile, "init", "--empty"]);
    assert.equal(r.code, 3);
    assert.equal(lastJson(r.stderr).error, "token_user_mismatch");
    assert.equal(existsSync(f.ledgerPath), false);
    assert.equal(pa.calls.filter((c) => c.url === "/api/knowledge-save").length, 0);
  });

  it("refuses a clipper token of the right user, keeps the ledger bytes, then imports the same batch with the right token", async () => {
    const f = setup();
    pa.whoami = { status: 200, body: { user_id: USER_B, kind: "ima_connector", label: "m", token_id: "t" } };
    assert.equal((await cli(f, pa, ["--profile", f.profile, "init", "--empty"])).code, 0);
    const before = readFileSync(f.ledgerPath);
    pa.whoami = { status: 200, body: { user_id: USER_B, kind: "clipper", label: "m", token_id: "t" } };
    pa.calls.length = 0;
    const bad = await cli(f, pa, ["--profile", f.profile]);
    assert.equal(bad.code, 3);
    assert.equal(lastJson(bad.stderr).error, "token_kind_mismatch");
    assert.deepEqual(readFileSync(f.ledgerPath), before);
    assert.equal(pa.calls.filter((c) => c.url === "/api/knowledge-save").length, 0);
    pa.whoami = { status: 200, body: { user_id: USER_B, kind: "ima_connector", label: "m", token_id: "t" } };
    const ok = await cli(f, pa, ["--profile", f.profile]);
    assert.equal(ok.code, 0);
    const report = lastJson(ok.stdout);
    assert.deepEqual(report.inserted.sort(), ["wechatarticle_one", "wechatarticle_two"]);
    assert.deepEqual(report.duplicate, []);
    assert.deepEqual(report.failed, []);
    assert.equal(report.counts.inserted, 2);
    assert.equal(report.profile, "bee");
    assert.match(report.run_id, /^[0-9a-f]{12}$/);
  });

  it("refuses a state file whose kb_id differs from EXPECTED_KB_ID", async () => {
    const f = setup();
    pa.whoami = { status: 200, body: { user_id: USER_B, kind: "ima_connector", label: "m", token_id: "t" } };
    const statePath = join(f.syncDir, "_ima-kb-sync.json");
    const s = JSON.parse(readFileSync(statePath, "utf8"));
    s.kb_id = "someone-elses-kb";
    writeFileSync(statePath, JSON.stringify(s));
    const r = await cli(f, pa, ["--profile", f.profile, "init", "--empty"]);
    assert.equal(r.code, 3);
    assert.equal(lastJson(r.stderr).error, "kb_mismatch");
    assert.equal(existsSync(f.ledgerPath), false);
  });

  it("checks the binding for --dry-run and --seed-ledger too", async () => {
    const f = setup();
    pa.whoami = { status: 401, body: { error: SENTINEL } };
    const dry = await cli(f, pa, ["--profile", f.profile, "--dry-run"]);
    assert.equal(dry.code, 3);
    assert.equal(lastJson(dry.stderr).error, "http_401");
    const ids = join(f.home, "ids.txt");
    writeFileSync(ids, "wechatarticle_one\n");
    const seed = await cli(f, pa, ["--profile", f.profile, "--seed-ledger", ids]);
    assert.equal(seed.code, 3);
    assert.equal(existsSync(f.ledgerPath), false);
    assert.ok(!dry.stderr.includes(SENTINEL) && !dry.stdout.includes(SENTINEL));
  });

  it("refuses a ledger bound to another user, another KB or another sync dir", async () => {
    pa.whoami = { status: 200, body: { user_id: USER_B, kind: "ima_connector", label: "m", token_id: "t" } };
    for (const field of ["bound_user_id", "bound_kb_id", "bound_sync_dir"]) {
      const f = setup();
      assert.equal((await cli(f, pa, ["--profile", f.profile, "init", "--empty"])).code, 0);
      const book = JSON.parse(readFileSync(f.ledgerPath, "utf8"));
      assert.equal(book.version, 2);
      assert.ok(book.bootstrapped_at);
      book[field] = "elsewhere";
      writeFileSync(f.ledgerPath, JSON.stringify(book));
      pa.calls.length = 0;
      const r = await cli(f, pa, ["--profile", f.profile]);
      assert.equal(r.code, 3, field);
      assert.equal(lastJson(r.stderr).error, "ledger_binding_mismatch");
      assert.equal(pa.calls.filter((c) => c.url === "/api/knowledge-save").length, 0);
    }
  });

  it("refuses a version-1 (flat) ledger in profile mode", async () => {
    const f = setup();
    mkdirSync(f.stateDir, { recursive: true });
    writeFileSync(f.ledgerPath, JSON.stringify({ wechatarticle_one: { status: "ingested" } }));
    pa.whoami = { status: 200, body: { user_id: USER_B, kind: "ima_connector", label: "m", token_id: "t" } };
    const r = await cli(f, pa, ["--profile", f.profile]);
    assert.equal(r.code, 3);
    assert.equal(lastJson(r.stderr).error, "ledger_binding_mismatch");
  });
});

describe("init --empty and seeding", () => {
  let pa;
  before(async () => (pa = await startPa()));
  after(() => pa.close());

  it("a normal run without a ledger is ledger_not_seeded; init --empty then lets everything through", async () => {
    const f = setup();
    const first = await cli(f, pa, ["--profile", f.profile]);
    assert.equal(first.code, 2);
    assert.equal(lastJson(first.stderr).error, "ledger_not_seeded");
    const init = await cli(f, pa, ["--profile", f.profile, "init", "--empty"]);
    assert.equal(init.code, 0);
    const book = JSON.parse(readFileSync(f.ledgerPath, "utf8"));
    assert.deepEqual(
      { version: book.version, user: book.bound_user_id, kb: book.bound_kb_id, dir: book.bound_sync_dir, entries: book.entries },
      { version: 2, user: USER_B, kb: KB_ID, dir: f.syncDir, entries: {} },
    );
    assert.equal(statSyncMode(f.ledgerPath), 0o600);
    const run = await cli(f, pa, ["--profile", f.profile]);
    assert.equal(run.code, 0);
    assert.equal(lastJson(run.stdout).counts.inserted, 2);
  });

  it("init --empty writes even with --dry-run, and refuses when a ledger already exists", async () => {
    const f = setup();
    const a = await cli(f, pa, ["--profile", f.profile, "--dry-run", "init", "--empty"]);
    assert.equal(a.code, 0);
    assert.equal(existsSync(f.ledgerPath), true);
    const b = await cli(f, pa, ["--profile", f.profile, "init", "--empty"]);
    assert.equal(b.code, 2);
    assert.equal(lastJson(b.stderr).error, "ledger_exists");
  });

  it("a dry run never writes, even without a ledger", async () => {
    const f = setup();
    const r = await cli(f, pa, ["--profile", f.profile, "--dry-run"]);
    assert.equal(r.code, 0);
    assert.deepEqual(lastJson(r.stdout).would_post.sort(), ["wechatarticle_one", "wechatarticle_two"]);
    assert.equal(existsSync(f.ledgerPath), false);
  });

  it("--seed-ledger writes a v2 ledger and the seeded ids are not posted", async () => {
    const f = setup();
    const ids = join(f.home, "ids.txt");
    writeFileSync(ids, "wechatarticle_one\n");
    assert.equal((await cli(f, pa, ["--profile", f.profile, "--seed-ledger", ids])).code, 0);
    const book = JSON.parse(readFileSync(f.ledgerPath, "utf8"));
    assert.equal(book.version, 2);
    assert.equal(book.entries.wechatarticle_one.status, "duplicate");
    pa.calls.length = 0;
    const run = await cli(f, pa, ["--profile", f.profile]);
    const report = lastJson(run.stdout);
    assert.deepEqual(report.inserted, ["wechatarticle_two"]);
  });

  it("refuses profile overrides on the command line (no fallback)", async () => {
    const f = setup();
    const r = await cli(f, pa, ["--profile", f.profile, "--sync-dir", "/tmp/elsewhere"]);
    assert.equal(r.code, 2);
    assert.equal(lastJson(r.stderr).error, "profile_override_forbidden");
  });
});

describe("report and log contract", () => {
  let pa;
  before(async () => (pa = await startPa()));
  after(() => pa.close());

  it("classifies inserted / duplicate / failed and records the result category in the ledger", async () => {
    const f = setup(["a_ok", "b_dup", "c_review", "d_retry"]);
    pa.whoami = { status: 200, body: { user_id: USER_B, kind: "ima_connector", label: "m", token_id: "t" } };
    pa.save = (p) => {
      const id = p.external.id;
      if (id === "a_ok") return { status: 200, body: { status: "queued", canonical: { id: 1 } } };
      if (id === "b_dup") return { status: 200, body: { status: "duplicate" } };
      if (id === "c_review") return { status: 409, body: { code: "IDENTITY_REVIEW_REQUIRED" } };
      return { status: 503, body: { code: "KNOWLEDGE_INGEST_PAUSED" } };
    };
    await cli(f, pa, ["--profile", f.profile, "init", "--empty"]);
    const r = await cli(f, pa, ["--profile", f.profile]);
    const report = lastJson(r.stdout);
    assert.deepEqual(report.inserted, ["a_ok"]);
    assert.deepEqual(report.duplicate, ["b_dup"]);
    assert.deepEqual(report.failed.sort(), ["IDENTITY_REVIEW_REQUIRED", "KNOWLEDGE_INGEST_PAUSED"]);
    assert.deepEqual(report.counts, { inserted: 1, duplicate: 1, failed: 2 });
    const entries = JSON.parse(readFileSync(f.ledgerPath, "utf8")).entries;
    assert.equal(entries.a_ok.result, "inserted");
    assert.equal(entries.b_dup.result, "duplicate");
    assert.equal(entries.c_review.result, "failed");
    assert.deepEqual(report.titles, ["Title a_ok"]);
  });

  it("never lets upstream content reach stdout, stderr or the ledger", async () => {
    const f = setup(["a_one", "b_two", "c_three", "d_four"]);
    pa.whoami = { status: 200, body: { user_id: USER_B, kind: "ima_connector", label: SENTINEL, token_id: "t" } };
    pa.save = (p) => {
      switch (p.external.id) {
        case "a_one":
          return { status: 200, body: { status: SENTINEL, canonical: { id: SENTINEL } } };
        case "b_two":
          return { status: 400, body: { code: SENTINEL, error: SENTINEL, message: SENTINEL } };
        case "c_three":
          return { status: 500, body: `not json ${SENTINEL}` };
        default:
          return { status: 200, body: { status: "queued", canonical: { id: SENTINEL }, code: SENTINEL } };
      }
    };
    await cli(f, pa, ["--profile", f.profile, "init", "--empty"]);
    const r = await cli(f, pa, ["--profile", f.profile]);
    const ledgerText = readFileSync(f.ledgerPath, "utf8");
    for (const text of [r.stdout, r.stderr, ledgerText]) assert.ok(!text.includes(SENTINEL), "sentinel leaked");
    assert.ok(!r.stdout.includes("synthetic-token") && !ledgerText.includes("synthetic-token"));
    const report = lastJson(r.stdout);
    assert.ok(report.failed.every((c) => /^(http_\d{3}|[A-Z_]{3,64}|other)$/.test(c)), JSON.stringify(report.failed));
  });

  it("truncates titles to 120 characters and strips control characters", async () => {
    const f = setup(["a_long"]);
    pa.whoami = { status: 200, body: { user_id: USER_B, kind: "ima_connector", label: "m", token_id: "t" } };
    pa.save = () => ({ status: 200, body: { status: "saved" } });
    const p = join(f.syncDir, "a_long.md");
    writeFileSync(p, article("a_long").replace("Title a_long", `${"长".repeat(200)}\u0007`));
    const old = (Date.now() - 3600_000) / 1000;
    utimesSync(p, old, old);
    await cli(f, pa, ["--profile", f.profile, "init", "--empty"]);
    const report = lastJson((await cli(f, pa, ["--profile", f.profile])).stdout);
    assert.equal(report.titles[0].length, 120);
    assert.ok(!report.titles[0].includes("\u0007"));
  });

  it("stops on 401 from the save endpoint with exit 3 and a code only", async () => {
    const f = setup(["a_one"]);
    pa.whoami = { status: 200, body: { user_id: USER_B, kind: "ima_connector", label: "m", token_id: "t" } };
    pa.save = () => ({ status: 401, body: { error: SENTINEL } });
    await cli(f, pa, ["--profile", f.profile, "init", "--empty"]);
    const r = await cli(f, pa, ["--profile", f.profile]);
    assert.equal(r.code, 3);
    const report = lastJson(r.stdout);
    assert.equal(report.stop_reason, "http_401");
    assert.ok(!r.stdout.includes(SENTINEL));
  });
});

describe("whoami subcommand", () => {
  let pa;
  before(async () => (pa = await startPa()));
  after(() => pa.close());

  it("prints the token identity and asserts the expected user and the ima_connector kind", async () => {
    const f = setup();
    pa.whoami = { status: 200, body: { user_id: USER_B, kind: "ima_connector", label: "Mac", token_id: "t1", extra: SENTINEL } };
    const ok = await cli(f, pa, ["whoami", "--token-file", f.tokenFile, "--expected-user-id", USER_B]);
    assert.equal(ok.code, 0);
    assert.deepEqual(lastJson(ok.stdout), { user_id: USER_B, kind: "ima_connector", label: "Mac", token_id: "t1" });
    const wrong = await cli(f, pa, ["whoami", "--token-file", f.tokenFile, "--expected-user-id", USER_A]);
    assert.equal(wrong.code, 3);
    assert.equal(lastJson(wrong.stderr).error, "token_user_mismatch");
    pa.whoami = { status: 200, body: { user_id: USER_B, kind: "clipper", label: "Mac", token_id: "t1" } };
    const kind = await cli(f, pa, ["whoami", "--token-file", f.tokenFile, "--expected-user-id", USER_B]);
    assert.equal(kind.code, 3);
    assert.equal(lastJson(kind.stderr).error, "token_kind_mismatch");
  });

  it("sends the bearer token to the whoami path only", async () => {
    const f = setup();
    pa.whoami = { status: 200, body: { user_id: USER_B, kind: "ima_connector", label: "m", token_id: "t" } };
    pa.calls.length = 0;
    await cli(f, pa, ["whoami", "--token-file", f.tokenFile]);
    assert.equal(pa.calls.length, 1);
    assert.equal(pa.calls[0].url, "/api/api-token/whoami");
    assert.equal(pa.calls[0].auth, "Bearer synthetic-token");
  });

  it("refuses a token file readable by others", async () => {
    const f = setup();
    chmodSync(f.tokenFile, 0o644);
    const r = await cli(f, pa, ["whoami", "--token-file", f.tokenFile]);
    assert.equal(r.code, 2);
    assert.equal(lastJson(r.stderr).error, "token_file_not_private");
  });
});

import { statSync } from "node:fs";
function statSyncMode(p) {
  return statSync(p).mode & 0o777;
}

describe("entry point", () => {
  it("runs when started through a symlinked path", async () => {
    const { symlinkSync } = await import("node:fs");
    const pa = await startPa();
    try {
      const f = setup();
      const link = join(f.home, "linked-scripts");
      symlinkSync(fileURLToPath(new URL(".", import.meta.url)), link);
      const out = await new Promise((resolve) =>
        execFile(process.execPath, [join(link, "ima-connector.mjs"), "whoami", "--token-file", f.tokenFile],
          { env: { PATH: process.env.PATH, HOME: f.home, OSBORN_PA_URL: pa.url } }, (e, so) => resolve(so)));
      assert.equal(lastJson(out).kind, "ima_connector");
    } finally {
      await pa.close();
    }
  });
});
