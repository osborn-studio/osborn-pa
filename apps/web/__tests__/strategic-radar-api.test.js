// __tests__/strategic-radar-api.test.js
// Task 7 — read / history / decision services + browser route auth
// (design doc §7; gap report P4 strict resolveUserId, no owner fallback).

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { createRepository } from "../app/api/lib/strategic-radar/repository.js";
import {
  getCurrentRadar,
  getRadarHistory,
  recordRadarDecision,
  QUADRANT_KEYS,
} from "../app/api/lib/strategic-radar/current.js";

const A = "aaaaaaaa-0000-0000-0000-000000000001";
const B = "bbbbbbbb-0000-0000-0000-000000000002";

// In-memory Supabase double (same shape as the ingest test).
function makeDb() {
  const tables = {
    strategic_radar_runs: [],
    strategic_radar_snapshots: [],
    strategic_radar_signals: [],
    strategic_radar_insights: [],
    strategic_radar_decisions: [],
  };
  let idc = 0;
  function from(name) {
    const rows = tables[name];
    let mode = null;
    let payload = null;
    const filters = [];
    let orderBy = null;
    let limitN = null;
    const match = (r) => filters.every(([c, v]) => r[c] === v);
    const api = {
      select() { return api; },
      insert(p) { mode = "insert"; payload = p; return api; },
      update(p) { mode = "update"; payload = p; return api; },
      eq(c, v) { filters.push([c, v]); return api; },
      order(c, o) { orderBy = [c, o]; return api; },
      limit(n) { limitN = n; return api; },
      _run() {
        if (mode === "insert") {
          const arr = Array.isArray(payload) ? payload : [payload];
          return arr.map((p) => { const row = { id: `row_${++idc}`, ...p }; rows.push(row); return row; });
        }
        let sel = rows.filter(match);
        if (mode === "update") { sel.forEach((r) => Object.assign(r, payload)); return sel; }
        if (orderBy) {
          const [c, o] = orderBy;
          const dir = o?.ascending === false ? -1 : 1;
          sel = [...sel].sort((a, b) => (a[c] > b[c] ? 1 : a[c] < b[c] ? -1 : 0) * dir);
        }
        if (limitN != null) sel = sel.slice(0, limitN);
        return sel;
      },
      single() { const rs = api._run(); return Promise.resolve({ data: rs[0] ?? null, error: null }); },
      maybeSingle() { const rs = api._run(); return Promise.resolve({ data: rs[0] ?? null, error: null }); },
      then(res) { const rs = api._run(); return res({ data: rs, error: null }); },
    };
    return api;
  }
  return { from, _tables: tables };
}

function seedSnapshot(db, userId, over = {}) {
  const snap = {
    id: `snap_row_${Math.random()}`,
    user_id: userId,
    workspace_id: "personal",
    snapshot_id: over.snapshot_id || "snap_1",
    cadence: over.cadence || "weekly",
    period_start: "2026-07-06T00:00:00Z",
    period_end: "2026-07-12T23:59:59Z",
    generated_at: over.generated_at || "2026-07-12T10:00:00Z",
    source_coverage: over.source_coverage || { codex_session: { count: 3 } },
    payload: over.payload || { migrations: [] },
  };
  db._tables.strategic_radar_snapshots.push(snap);
  return snap;
}

function seedInsight(db, userId, over = {}) {
  const ins = {
    id: `ins_row_${Math.random()}`,
    user_id: userId,
    workspace_id: "personal",
    insight_id: over.insight_id || "ins_1",
    snapshot_id: over.snapshot_id || "snap_1",
    title: over.title || "占位洞察",
    quadrant: over.quadrant || "known_unknown",
    epistemic_status: over.epistemic_status || "inference",
    classification: over.classification || "add",
    rationale: "理由",
    signal_ids: over.signal_ids || ["sig_1"],
    confidence: 0.8,
    first_seen_at: "2026-06-01T00:00:00Z",
    last_seen_at: "2026-07-12T00:00:00Z",
  };
  db._tables.strategic_radar_insights.push(ins);
  return ins;
}

function seedDecision(db, userId, over = {}) {
  const dec = {
    id: `dec_row_${Math.random()}`,
    user_id: userId,
    workspace_id: "personal",
    decision_id: over.decision_id || `dec_${Math.random()}`,
    insight_id: over.insight_id || "ins_1",
    action: over.action || "observe",
    reason: over.reason ?? null,
    review_at: over.review_at ?? null,
    decided_at: over.decided_at || "2026-07-12T10:00:00Z",
  };
  db._tables.strategic_radar_decisions.push(dec);
  return dec;
}

let db;
let repo;
beforeEach(() => {
  db = makeDb();
  repo = createRepository(db);
});

describe("QUADRANT_KEYS", () => {
  it("exposes the four quadrants", () => {
    expect(QUADRANT_KEYS).toEqual(["known_known", "known_unknown", "unknown_known", "unknown_unknown"]);
  });
});

describe("getCurrentRadar", () => {
  it("returns latest snapshot, insights grouped by quadrant, coverage", async () => {
    seedSnapshot(db, A, { snapshot_id: "snap_old", generated_at: "2026-07-05T10:00:00Z" });
    seedSnapshot(db, A, { snapshot_id: "snap_new", generated_at: "2026-07-12T10:00:00Z" });
    seedInsight(db, A, { snapshot_id: "snap_new", insight_id: "i1", quadrant: "known_unknown" });
    seedInsight(db, A, { snapshot_id: "snap_new", insight_id: "i2", quadrant: "unknown_unknown" });

    const res = await getCurrentRadar({ userId: A, workspaceId: "personal" }, repo, { now: "2026-07-12T12:00:00Z" });
    expect(res.snapshot.snapshot_id).toBe("snap_new");
    expect(res.quadrants.known_unknown.map((i) => i.insight_id)).toEqual(["i1"]);
    expect(res.quadrants.unknown_unknown.map((i) => i.insight_id)).toEqual(["i2"]);
    expect(res.quadrants.known_known).toEqual([]);
    expect(res.source_coverage).toEqual({ codex_session: { count: 3 } });
  });

  it("resolves the LATEST decision per insight (append-only, latest wins)", async () => {
    seedSnapshot(db, A, { snapshot_id: "s", generated_at: "2026-07-12T10:00:00Z" });
    seedInsight(db, A, { snapshot_id: "s", insight_id: "i1" });
    seedDecision(db, A, { insight_id: "i1", action: "observe", review_at: "2026-08-01T00:00:00Z", decided_at: "2026-07-10T00:00:00Z" });
    seedDecision(db, A, { insight_id: "i1", action: "reject", reason: "no", decided_at: "2026-07-12T09:00:00Z" });

    const res = await getCurrentRadar({ userId: A, workspaceId: "personal" }, repo, { now: "2026-07-12T12:00:00Z" });
    expect(res.decisions.i1.action).toBe("reject"); // newest decided_at wins
  });

  it("flags a stale snapshot past the cadence window", async () => {
    seedSnapshot(db, A, { snapshot_id: "s", cadence: "weekly", generated_at: "2026-07-01T10:00:00Z" });
    const res = await getCurrentRadar({ userId: A, workspaceId: "personal" }, repo, { now: "2026-07-20T10:00:00Z" });
    expect(res.staleness_warnings.some((w) => w.type === "stale_snapshot")).toBe(true);
  });

  it("flags a partial source failure recorded in coverage", async () => {
    seedSnapshot(db, A, {
      snapshot_id: "s",
      generated_at: "2026-07-12T10:00:00Z",
      source_coverage: { codex_session: { count: 3 }, claude_session: { count: 0, status: "failed" } },
    });
    const res = await getCurrentRadar({ userId: A, workspaceId: "personal" }, repo, { now: "2026-07-12T12:00:00Z" });
    const partial = res.staleness_warnings.find((w) => w.type === "partial_source");
    expect(partial).toBeTruthy();
    expect(partial.source).toBe("claude_session");
  });

  it("returns an empty shape + no_snapshot warning when there is none", async () => {
    const res = await getCurrentRadar({ userId: A, workspaceId: "personal" }, repo, { now: "2026-07-12T12:00:00Z" });
    expect(res.snapshot).toBeNull();
    expect(res.quadrants.known_known).toEqual([]);
    expect(res.staleness_warnings.some((w) => w.type === "no_snapshot")).toBe(true);
  });

  it("user A never sees user B rows", async () => {
    seedSnapshot(db, B, { snapshot_id: "b_snap", generated_at: "2026-07-12T10:00:00Z" });
    seedInsight(db, B, { snapshot_id: "b_snap", insight_id: "b_ins" });
    const res = await getCurrentRadar({ userId: A, workspaceId: "personal" }, repo, { now: "2026-07-12T12:00:00Z" });
    expect(res.snapshot).toBeNull();
  });
});

describe("getRadarHistory", () => {
  it("returns snapshot summaries + quadrant migrations, honoring the limit", async () => {
    for (let i = 0; i < 15; i++) {
      seedSnapshot(db, A, {
        snapshot_id: `s${i}`,
        generated_at: `2026-07-${String(i + 1).padStart(2, "0")}T10:00:00Z`,
        payload: { migrations: i === 14 ? [{ insight_id: "i1", from: "known_unknown", to: "known_known" }] : [] },
      });
    }
    const res = await getRadarHistory({ userId: A, workspaceId: "personal" }, repo, {});
    expect(res.snapshots).toHaveLength(12); // default limit
    // newest first
    expect(res.snapshots[0].snapshot_id).toBe("s14");
    expect(res.migrations).toHaveLength(1);
    expect(res.migrations[0]).toMatchObject({ snapshot_id: "s14", from: "known_unknown", to: "known_known" });
  });

  it("respects an explicit limit param", async () => {
    for (let i = 0; i < 5; i++) seedSnapshot(db, A, { snapshot_id: `s${i}`, generated_at: `2026-07-0${i + 1}T10:00:00Z` });
    const res = await getRadarHistory({ userId: A, workspaceId: "personal" }, repo, { limit: 3 });
    expect(res.snapshots).toHaveLength(3);
  });

  it("scopes to the requesting user", async () => {
    seedSnapshot(db, B, { snapshot_id: "b", generated_at: "2026-07-12T10:00:00Z" });
    const res = await getRadarHistory({ userId: A, workspaceId: "personal" }, repo, {});
    expect(res.snapshots).toEqual([]);
  });
});

describe("recordRadarDecision", () => {
  it("rejects an observe with no review_at", async () => {
    await expect(
      recordRadarDecision({ insight_id: "i1", action: "observe" }, { userId: A, workspaceId: "personal" }, repo),
    ).rejects.toThrow(/review_at/);
  });

  it("rejects a reject with no reason", async () => {
    await expect(
      recordRadarDecision({ insight_id: "i1", action: "reject" }, { userId: A, workspaceId: "personal" }, repo),
    ).rejects.toThrow(/reason/);
  });

  it("appends a new row per decision (never mutates prior)", async () => {
    await recordRadarDecision(
      { insight_id: "i1", action: "observe", review_at: "2026-08-01T00:00:00Z" },
      { userId: A, workspaceId: "personal" },
      repo,
    );
    await recordRadarDecision(
      { insight_id: "i1", action: "accept" },
      { userId: A, workspaceId: "personal" },
      repo,
    );
    const rows = db._tables.strategic_radar_decisions;
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.decision_id)).size).toBe(2);
    for (const r of rows) {
      expect(r.user_id).toBe(A);
      expect(r.workspace_id).toBe("personal");
    }
  });
});

// ── Browser route auth (design doc §4; gap report P4) ────────────────────
// Security ruling 2026-07-11: NEXT_PUBLIC_INBOX_TOKEN ships INBOX_TOKEN in
// the public client bundle, so the shared-token and cron branches of
// resolveUserId are publicly reachable. This feature must be stricter than
// the rest of the app: browser routes are SESSION-ONLY via sessionAuth
// (resolveUserId with inboxToken/cronSecret disabled).
const here = dirname(fileURLToPath(import.meta.url));
const routeSrc = (p) => readFileSync(resolve(here, "..", p), "utf8");

describe("browser routes are session-only via sessionAuth (no token, no owner fallback)", () => {
  for (const p of [
    "app/api/strategic-radar/current/route.js",
    "app/api/strategic-radar/history/route.js",
    "app/api/strategic-radar/decisions/route.js",
    "app/api/strategic-radar/run/route.js",
  ]) {
    it(`${p} uses sessionAuth and NOT resolveUserIdOrOwner`, () => {
      const src = routeSrc(p);
      expect(src).toMatch(/sessionAuth/);
      expect(src).not.toMatch(/resolveUserIdOrOwner/);
      expect(src).toMatch(/401/);
    });
  }
});

// sessionAuth unit behaviour: the shared-token and cron branches of
// resolveUserId must be dead ends here even when the env is configured.
describe("sessionAuth", () => {
  const OWNER = "9f250d89-20be-47bc-9e69-2d8e64ee88e9";
  const saved = {};
  beforeEach(() => {
    saved.INBOX_TOKEN = process.env.INBOX_TOKEN;
    saved.CRON_SECRET = process.env.CRON_SECRET;
    saved.OWNER_USER_ID = process.env.OWNER_USER_ID;
    process.env.INBOX_TOKEN = "public-inbox-token";
    process.env.CRON_SECRET = "cron-secret";
    process.env.OWNER_USER_ID = OWNER;
  });
  afterEach(() => {
    for (const k of ["INBOX_TOKEN", "CRON_SECRET", "OWNER_USER_ID"]) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  const noSession = async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } });
  const liveSession = (id) => async () => ({ auth: { getUser: async () => ({ data: { user: { id } } }) } });

  it("rejects the (publicly bundled) INBOX_TOKEN bearer without a session", async () => {
    const { sessionAuth } = await import("../app/api/lib/strategic-radar/auth.js");
    const req = {
      url: "http://localhost/api/strategic-radar/current",
      headers: { get: (h) => (h === "authorization" ? "Bearer public-inbox-token" : null) },
    };
    expect(await sessionAuth(req, { getServerSupabaseImpl: noSession })).toBeNull();
  });

  it("rejects the CRON_SECRET query param without a session", async () => {
    const { sessionAuth } = await import("../app/api/lib/strategic-radar/auth.js");
    const req = {
      url: "http://localhost/api/strategic-radar/current?secret=cron-secret",
      headers: { get: () => null },
    };
    expect(await sessionAuth(req, { getServerSupabaseImpl: noSession })).toBeNull();
  });

  it("accepts a live authenticated session", async () => {
    const { sessionAuth } = await import("../app/api/lib/strategic-radar/auth.js");
    const req = { url: "http://localhost/api/strategic-radar/current", headers: { get: () => null } };
    expect(await sessionAuth(req, { getServerSupabaseImpl: liveSession(OWNER) })).toBe(OWNER);
  });
});

describe("current route rejects token-only requests (session required)", () => {
  const OWNER = "9f250d89-20be-47bc-9e69-2d8e64ee88e9";
  const saved = {};
  beforeEach(() => {
    vi.resetModules();
    saved.INBOX_TOKEN = process.env.INBOX_TOKEN;
    saved.CRON_SECRET = process.env.CRON_SECRET;
    saved.OWNER_USER_ID = process.env.OWNER_USER_ID;
    process.env.INBOX_TOKEN = "public-inbox-token";
    process.env.CRON_SECRET = "cron-secret";
    process.env.OWNER_USER_ID = OWNER;
  });
  afterEach(() => {
    for (const k of ["INBOX_TOKEN", "CRON_SECRET", "OWNER_USER_ID"]) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  // No request/cookie context in vitest → the session branch of
  // resolveUserId falls through; only the (disabled) token branches remain.
  it("GET with Bearer INBOX_TOKEN and no session → 401", async () => {
    const { GET } = await import("../app/api/strategic-radar/current/route.js");
    const req = {
      url: "http://localhost/api/strategic-radar/current",
      headers: { get: (h) => (h === "authorization" ? "Bearer public-inbox-token" : null) },
    };
    const res = await GET(req);
    expect(res.status).toBe(401);
  });

  it("GET with ?secret=CRON_SECRET and no session → 401", async () => {
    const { GET } = await import("../app/api/strategic-radar/current/route.js");
    const req = {
      url: "http://localhost/api/strategic-radar/current?secret=cron-secret",
      headers: { get: () => null },
    };
    const res = await GET(req);
    expect(res.status).toBe(401);
  });

  it("responds 401 with a null session and no token", async () => {
    vi.doMock("../app/api/lib/auth/resolve-user.js", () => ({
      resolveUserId: async () => ({ userId: null, source: null }),
      getOwnerUserId: () => null,
    }));
    const { GET } = await import("../app/api/strategic-radar/current/route.js");
    const req = { url: "http://localhost/api/strategic-radar/current", headers: { get: () => null } };
    const res = await GET(req);
    expect(res.status).toBe(401);
    vi.doUnmock("../app/api/lib/auth/resolve-user.js");
  });
});

// ── machineAuth: dedicated token ONLY (INBOX_TOKEN is public via
//    NEXT_PUBLIC_INBOX_TOKEN, so it can never gate a machine route) ───────
describe("machineAuth requires STRATEGIC_RADAR_TOKEN only", () => {
  const OWNER = "9f250d89-20be-47bc-9e69-2d8e64ee88e9";
  const saved = {};
  beforeEach(() => {
    saved.INBOX_TOKEN = process.env.INBOX_TOKEN;
    process.env.INBOX_TOKEN = "public-inbox-token";
  });
  afterEach(() => {
    if (saved.INBOX_TOKEN === undefined) delete process.env.INBOX_TOKEN;
    else process.env.INBOX_TOKEN = saved.INBOX_TOKEN;
  });
  const reqWith = (tok) => ({ headers: { get: (h) => (h === "authorization" ? `Bearer ${tok}` : null) } });

  it("rejects when only INBOX_TOKEN is configured (no fallback)", async () => {
    const { machineAuth } = await import("../app/api/lib/strategic-radar/auth.js");
    const res = machineAuth(reqWith("public-inbox-token"), { strategicToken: null, ownerUserId: OWNER });
    expect(res.ok).toBe(false);
  });

  it("accepts the dedicated STRATEGIC_RADAR_TOKEN", async () => {
    const { machineAuth } = await import("../app/api/lib/strategic-radar/auth.js");
    const res = machineAuth(reqWith("dedicated-tok"), { strategicToken: "dedicated-tok", ownerUserId: OWNER });
    expect(res).toEqual({ ok: true, userId: OWNER });
  });

  it("rejects a wrong bearer even with the dedicated token configured", async () => {
    const { machineAuth } = await import("../app/api/lib/strategic-radar/auth.js");
    const res = machineAuth(reqWith("public-inbox-token"), { strategicToken: "dedicated-tok", ownerUserId: OWNER });
    expect(res.ok).toBe(false);
  });

  it("the auth module never reads INBOX_TOKEN", () => {
    const src = routeSrc("app/api/lib/strategic-radar/auth.js");
    // Comments may reference NEXT_PUBLIC_INBOX_TOKEN to explain the bundle
    // exposure; any other INBOX_TOKEN occurrence (i.e. actual use) is banned.
    expect(src).not.toMatch(/(?<!NEXT_PUBLIC_)INBOX_TOKEN/);
    expect(src).not.toMatch(/process\.env\.INBOX_TOKEN/);
  });
});
