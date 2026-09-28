// __tests__/ima-connector.test.js — the Mac-side IMA → PA connector (migration M5).
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classifyResponse,
  nextAttemptAt,
  parseImaMarkdown,
  readToken,
  runConnector,
  seedLedger,
  selectCandidates,
} from "../scripts/ima-connector.mjs";

const NOW = Date.parse("2026-09-28T12:00:00Z");
const SINCE = "2026-09-21T00:00:00Z";
const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function article({ id, title = `Title ${id}`, url = `https://mp.weixin.qq.com/s/${id}`, body = `Body of ${id} with enough words.` }) {
  return [
    "---",
    `media_id: ${id}`,
    "type: knowledge-item",
    "source: ima",
    "kb_name: 陈斌的知识库",
    `title: ${title}`,
    "tags: []",
    `synced_at: "2026-09-27T18:04:23.767Z"`,
    `source_url: "${url}"`,
    "---",
    "",
    body,
    "",
  ].join("\n");
}

function fixture(items) {
  const root = mkdtempSync(join(tmpdir(), "ima-connector-"));
  dirs.push(root);
  const syncDir = join(root, "IMA-KB-陈斌的知识库");
  const stateDir = join(root, "state");
  mkdirSync(syncDir);
  const state = { kb_id: "kb", kb_name: "陈斌的知识库", items: {}, last_run: "2026-09-27T18:00:05.526Z" };
  for (const item of items) {
    const filename = `${item.id}.md`;
    writeFileSync(join(syncDir, filename), article(item));
    const old = (NOW - 3600_000) / 1000;
    utimesSync(join(syncDir, filename), old, old);
    state.items[item.id] = {
      type: "knowledge-item",
      title: item.title ?? `Title ${item.id}`,
      filename,
      content_hash: "h",
      written: item.written ?? true,
      synced_at: item.synced_at ?? "2026-09-27T18:04:23.767Z",
    };
  }
  writeFileSync(join(syncDir, "_ima-kb-sync.json"), JSON.stringify(state));
  return { root, syncDir, stateDir };
}

function paResponse(status, body) {
  return { status, ok: status >= 200 && status < 300, json: async () => body };
}

function run(f, fetchImpl, extra = {}) {
  return runConnector({
    syncDir: f.syncDir,
    stateDir: f.stateDir,
    endpoint: "https://pa.example/api/knowledge-save",
    token: "synthetic-scoped-token",
    since: SINCE,
    limit: 20,
    now: () => NOW,
    fetchImpl,
    ...extra,
  });
}

function ledger(f) {
  return JSON.parse(readFileSync(join(f.stateDir, "ledger.json"), "utf8"));
}

describe("parseImaMarkdown", () => {
  it("reads the frontmatter and keeps the body", () => {
    const { meta, body } = parseImaMarkdown(article({ id: "wechatarticle_a" }));
    expect(meta).toMatchObject({ media_id: "wechatarticle_a", title: "Title wechatarticle_a", tags: "[]" });
    expect(meta.source_url).toBe("https://mp.weixin.qq.com/s/wechatarticle_a");
    expect(meta.synced_at).toBe("2026-09-27T18:04:23.767Z");
    expect(body.trim()).toBe("Body of wechatarticle_a with enough words.");
  });

  it("refuses a file without frontmatter", () => {
    expect(() => parseImaMarkdown("just text")).toThrow("frontmatter_missing");
  });
});

describe("classifyResponse", () => {
  it.each([
    [200, { status: "queued", canonical: { id: 7 } }, "ingested"],
    [200, { status: "saved" }, "ingested"],
    [200, { status: "duplicate" }, "duplicate"],
    [200, { status: "duplicate_skipped" }, "duplicate"],
    [200, { status: "something_new" }, "review"],
    [400, { error: "bad" }, "review"],
    [409, { code: "IDENTITY_REVIEW_REQUIRED" }, "review"],
    [413, { code: "CAPTURE_TOO_LARGE" }, "review"],
    [403, { code: "IMA_CONNECTOR_SCOPE" }, "stop"],
    [401, { error: "Unauthorized" }, "stop"],
    [503, { code: "KNOWLEDGE_INGEST_PAUSED" }, "retry"],
    [500, { error: "boom" }, "retry"],
    [null, null, "retry"],
  ])("HTTP %s %j → %s", (status, body, outcome) => {
    expect(classifyResponse(status, body).outcome).toBe(outcome);
  });
});

describe("nextAttemptAt", () => {
  it("backs off exponentially and caps at a day", () => {
    expect(nextAttemptAt(1, NOW) - NOW).toBe(10 * 60_000);
    expect(nextAttemptAt(2, NOW) - NOW).toBe(20 * 60_000);
    expect(nextAttemptAt(20, NOW) - NOW).toBe(24 * 3600_000);
  });
});

describe("selectCandidates", () => {
  const state = {
    items: {
      old: { filename: "old.md", written: true, synced_at: "2026-09-20T00:00:00Z" },
      a: { filename: "a.md", written: true, synced_at: "2026-09-25T00:00:00Z" },
      b: { filename: "b.md", written: true, synced_at: "2026-09-24T00:00:00Z" },
      unwritten: { filename: "u.md", written: false, synced_at: "2026-09-26T00:00:00Z" },
      done: { filename: "d.md", written: true, synced_at: "2026-09-26T00:00:00Z" },
      waiting: { filename: "w.md", written: true, synced_at: "2026-09-26T00:00:00Z" },
      due: { filename: "due.md", written: true, synced_at: "2026-09-26T01:00:00Z" },
    },
  };
  const book = {
    done: { status: "ingested" },
    waiting: { status: "retry", next_attempt_at: NOW + 60_000 },
    due: { status: "retry", next_attempt_at: NOW - 60_000 },
  };

  it("takes written items after the boundary, oldest first, skipping settled and waiting ones", () => {
    const picked = selectCandidates({ state, ledger: book, since: SINCE, limit: 10, now: NOW }).map((c) => c.mediaId);
    expect(picked).toEqual(["b", "a", "due"]);
  });

  it("applies no time boundary when none is given", () => {
    const picked = selectCandidates({ state, ledger: book, since: null, limit: 10, now: NOW }).map((c) => c.mediaId);
    expect(picked).toEqual(["old", "b", "a", "due"]);
  });

  it("respects the per-run limit", () => {
    expect(selectCandidates({ state, ledger: book, since: SINCE, limit: 1, now: NOW })).toHaveLength(1);
  });
});

describe("runConnector", () => {
  it("posts new IMA articles with the media id as external identity and records receipts", async () => {
    const f = fixture([{ id: "wechatarticle_one" }, { id: "wechatarticle_two" }]);
    const fetchImpl = vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      return paResponse(200, { status: body.external.id.endsWith("two") ? "duplicate" : "queued", canonical: { id: 42 } });
    });
    const summary = await run(f, fetchImpl);
    expect(summary).toMatchObject({ posted: 2, ingested: 1, duplicate: 1, retry: 0, review: 0, stopped: false });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://pa.example/api/knowledge-save");
    expect(init.headers.authorization).toBe("Bearer synthetic-scoped-token");
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ type: "url", channel: "ima", external: { id: "wechatarticle_one", source_name: "IMA" } });
    expect(body.extracted.content).toContain("Body of wechatarticle_one");
    expect(body.external.source_path).toBe("IMA-KB-陈斌的知识库/wechatarticle_one.md");
    expect(body).not.toHaveProperty("strategy");
    const book = ledger(f);
    expect(book.wechatarticle_one).toMatchObject({ status: "ingested", pa_status: "queued", pa_id: 42 });
    expect(book.wechatarticle_two.status).toBe("duplicate");
    expect(book.wechatarticle_one.sha256).toMatch(/^[0-9a-f]{64}$/);

    fetchImpl.mockClear();
    const again = await run(f, fetchImpl);
    expect(again.posted).toBe(0);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("retries transient failures later, sends reviews aside, and stops on auth failure", async () => {
    const f = fixture([{ id: "wechatarticle_a" }, { id: "wechatarticle_b" }, { id: "wechatarticle_c" }]);
    const replies = { wechatarticle_a: paResponse(503, { code: "CAPTURE_UNAVAILABLE" }), wechatarticle_b: paResponse(409, { code: "IDENTITY_REVIEW_REQUIRED" }) };
    const fetchImpl = vi.fn(async (_url, init) => replies[JSON.parse(init.body).external.id] ?? paResponse(401, {}));
    const summary = await run(f, fetchImpl);
    expect(summary).toMatchObject({ retry: 1, review: 1, stopped: true, stop_reason: "http_401" });
    const book = ledger(f);
    expect(book.wechatarticle_a).toMatchObject({ status: "retry", attempts: 1, next_attempt_at: NOW + 10 * 60_000 });
    expect(book.wechatarticle_b).toMatchObject({ status: "review", pa_code: "IDENTITY_REVIEW_REQUIRED" });
    expect(book.wechatarticle_c).toBeUndefined();
    expect(summary.review_items).toEqual([{ id: "wechatarticle_b", code: "IDENTITY_REVIEW_REQUIRED" }]);
  });

  it("names each article set aside for review, also in a dry run", async () => {
    const f = fixture([{ id: "wechatarticle_a" }, { id: "wechatarticle_b" }]);
    const bad = join(f.syncDir, "wechatarticle_b.md");
    writeFileSync(bad, "no frontmatter here\n");
    const old = (NOW - 3600_000) / 1000;
    utimesSync(bad, old, old);
    const summary = await run(f, vi.fn(), { dryRun: true });
    expect(summary.would_post).toEqual(["wechatarticle_a"]);
    expect(summary.review_items).toEqual([{ id: "wechatarticle_b", code: "frontmatter_missing" }]);
  });

  it("retries when a 2xx response body cannot be read, since PA dedupes the resend", async () => {
    const f = fixture([{ id: "wechatarticle_a" }]);
    const fetchImpl = vi.fn(async () => ({ status: 200, ok: true, json: async () => { throw new TypeError("terminated"); } }));
    const summary = await run(f, fetchImpl);
    expect(summary).toMatchObject({ retry: 1, review: 0 });
    expect(ledger(f).wechatarticle_a).toMatchObject({ status: "retry", attempts: 1, last_error: "terminated" });
  });

  it("gives up after the maximum attempts", async () => {
    const f = fixture([{ id: "wechatarticle_a" }]);
    const fetchImpl = vi.fn(async () => paResponse(500, {}));
    let now = NOW;
    for (let i = 0; i < 8; i++) {
      await run(f, fetchImpl, { now: () => now });
      now += 25 * 3600_000;
    }
    expect(ledger(f).wechatarticle_a).toMatchObject({ status: "failed", attempts: 8 });
    const calls = fetchImpl.mock.calls.length;
    await run(f, fetchImpl, { now: () => now });
    expect(fetchImpl.mock.calls.length).toBe(calls);
  });

  it("treats a network error as transient", async () => {
    const f = fixture([{ id: "wechatarticle_a" }]);
    const summary = await run(f, vi.fn(async () => { throw new Error("ECONNRESET"); }));
    expect(summary.retry).toBe(1);
    expect(ledger(f).wechatarticle_a.last_error).toContain("ECONNRESET");
  });

  it("dry run posts nothing and writes no ledger", async () => {
    const f = fixture([{ id: "wechatarticle_a" }]);
    const fetchImpl = vi.fn();
    const summary = await run(f, fetchImpl, { dryRun: true });
    expect(summary).toMatchObject({ dry_run: true, would_post: ["wechatarticle_a"], posted: 0 });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(() => ledger(f)).toThrow();
  });

  it("waits for files that were modified within the stability window", async () => {
    const f = fixture([{ id: "wechatarticle_a" }]);
    const fresh = (NOW - 3_000) / 1000;
    utimesSync(join(f.syncDir, "wechatarticle_a.md"), fresh, fresh);
    const fetchImpl = vi.fn();
    const summary = await run(f, fetchImpl);
    expect(summary.unstable).toEqual(["wechatarticle_a"]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("reports an article whose content changed after it was ingested, without reposting", async () => {
    const f = fixture([{ id: "wechatarticle_a" }]);
    await run(f, vi.fn(async () => paResponse(200, { status: "queued" })));
    writeFileSync(join(f.syncDir, "wechatarticle_a.md"), article({ id: "wechatarticle_a", body: "Edited body." }));
    const old = (NOW - 3600_000) / 1000;
    utimesSync(join(f.syncDir, "wechatarticle_a.md"), old, old);
    const fetchImpl = vi.fn();
    const summary = await run(f, fetchImpl, { recheckIngested: true });
    expect(summary.changed_after_ingest).toEqual(["wechatarticle_a"]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses to run twice at once", async () => {
    const f = fixture([{ id: "wechatarticle_a" }]);
    let release;
    const slow = vi.fn(() => new Promise((resolve) => { release = () => resolve(paResponse(200, { status: "queued" })); }));
    const first = run(f, slow);
    await vi.waitFor(() => expect(slow).toHaveBeenCalled());
    await expect(run(f, vi.fn())).rejects.toThrow("connector_already_running");
    release();
    await first;
  });

  it("skips a missing article file without failing the run", async () => {
    const f = fixture([{ id: "wechatarticle_a" }, { id: "wechatarticle_b" }]);
    rmSync(join(f.syncDir, "wechatarticle_a.md"));
    const summary = await run(f, vi.fn(async () => paResponse(200, { status: "queued" })));
    expect(summary).toMatchObject({ missing: ["wechatarticle_a"], ingested: 1 });
  });
});

describe("batch limit", () => {
  it("does not let missing or still-changing files use up the batch", async () => {
    const f = fixture([
      { id: "wechatarticle_gone", synced_at: "2026-09-27T01:00:00Z" },
      { id: "wechatarticle_busy", synced_at: "2026-09-27T02:00:00Z" },
      { id: "wechatarticle_ready", synced_at: "2026-09-27T03:00:00Z" },
    ]);
    rmSync(join(f.syncDir, "wechatarticle_gone.md"));
    const busy = join(f.syncDir, "wechatarticle_busy.md");
    utimesSync(busy, NOW / 1000, NOW / 1000);
    const summary = await run(f, vi.fn(), { dryRun: true, limit: 1 });
    expect(summary.would_post).toEqual(["wechatarticle_ready"]);
    expect(summary.missing).toEqual(["wechatarticle_gone"]);
    expect(summary.unstable).toEqual(["wechatarticle_busy"]);
  });
});

describe("recheck", () => {
  it("does not report seeded entries, which have no recorded hash, as changed", async () => {
    const f = fixture([{ id: "wechatarticle_a" }]);
    seedLedger({ stateDir: f.stateDir, ids: ["wechatarticle_a"], now: () => NOW });
    const summary = await run(f, vi.fn(), { dryRun: true, recheckIngested: true });
    expect(summary.changed_after_ingest).toEqual([]);
  });
});

describe("seed guard", () => {
  it("refuses a real run on an empty ledger when seeding is required, but allows a dry run", async () => {
    const f = fixture([{ id: "wechatarticle_a" }]);
    const fetchImpl = vi.fn();
    await expect(run(f, fetchImpl, { since: null, requireSeed: true })).rejects.toThrow("ledger_not_seeded");
    expect(fetchImpl).not.toHaveBeenCalled();
    const dry = await run(f, fetchImpl, { since: null, requireSeed: true, dryRun: true });
    expect(dry.would_post).toEqual(["wechatarticle_a"]);
  });
});

describe("seedLedger", () => {
  it("marks ids PA already holds, keeps existing entries, and leaves only new articles to post", async () => {
    const f = fixture([{ id: "wechatarticle_old" }, { id: "wechatarticle_sent" }, { id: "wechatarticle_new" }]);
    await run(f, vi.fn(async () => paResponse(200, { status: "queued", canonical: { id: 9 } })), { limit: 1 });
    const sentId = Object.keys(ledger(f))[0];
    const result = seedLedger({ stateDir: f.stateDir, ids: ["wechatarticle_old", sentId], now: () => NOW });
    expect(result).toEqual({ seeded: 1, kept: 1 });
    const book = ledger(f);
    expect(book.wechatarticle_old).toMatchObject({ status: "duplicate", pa_status: "seeded" });
    expect(book[sentId]).toMatchObject({ status: "ingested", pa_id: 9 });
    const fetchImpl = vi.fn(async () => paResponse(200, { status: "queued" }));
    const summary = await run(f, fetchImpl);
    expect(summary.posted).toBe(1);
    const remaining = ["wechatarticle_old", "wechatarticle_sent", "wechatarticle_new"].filter(
      (id) => id !== "wechatarticle_old" && id !== sentId,
    );
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).external.id).toBe(remaining[0]);
  });

  it("refuses ids that are not IMA media ids", () => {
    const f = fixture([]);
    expect(() => seedLedger({ stateDir: f.stateDir, ids: ["ok_id", "../bad"], now: () => NOW })).toThrow("seed_id_invalid");
  });
});

describe("readToken", () => {
  it("reads a private token file and refuses one readable by others", () => {
    const root = mkdtempSync(join(tmpdir(), "ima-token-"));
    dirs.push(root);
    const file = join(root, "token");
    writeFileSync(file, "synthetic-token\n", { mode: 0o600 });
    expect(readToken(file)).toBe("synthetic-token");
    chmodSync(file, 0o644);
    expect(() => readToken(file)).toThrow("token_file_not_private");
  });
});
