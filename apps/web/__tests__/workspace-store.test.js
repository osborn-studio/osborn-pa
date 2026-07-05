// workspace-store.js — workspace + membership CRUD and content assignment.
// The DB-level permission enforcement (RLS) is proven separately in the live
// e2e; these tests lock the query shapes with an in-memory fake client.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { canRead, canWrite } from "../app/api/lib/knowledge/workspace-store.js";

const state = vi.hoisted(() => ({ calls: [], results: {} }));

vi.mock("../app/api/lib/knowledge/supabase.js", () => {
  function chain(table) {
    const ctx = { table, op: "select", payload: null, filters: {} };
    const result = () => state.results[`${ctx.table}:${ctx.op}`] ?? { data: null, error: null };
    const api = {
      insert(p) { ctx.op = "insert"; ctx.payload = p; return api; },
      upsert(p, o) { ctx.op = "upsert"; ctx.payload = p; ctx.opts = o; return api; },
      update(p) { ctx.op = "update"; ctx.payload = p; return api; },
      select() { return api; },
      eq(c, v) { ctx.filters[c] = v; return api; },
      limit() { return api; },
      maybeSingle() { state.calls.push({ ...ctx }); return Promise.resolve(result()); },
      single() { state.calls.push({ ...ctx }); return Promise.resolve(result()); },
      then(res) { state.calls.push({ ...ctx }); return res(result()); },
    };
    return api;
  }
  return { getSupabase: () => ({ from: (t) => chain(t) }), applyReadScope: (q) => q };
});

import {
  ensurePersonalWorkspace,
  createWorkspace,
  addMember,
  assignContentToWorkspace,
} from "../app/api/lib/knowledge/workspace-store.js";

beforeEach(() => {
  state.calls = [];
  state.results = {};
});

describe("role helpers", () => {
  it("canRead is true for any known role", () => {
    for (const r of ["reader", "writer", "admin"]) expect(canRead(r)).toBe(true);
    expect(canRead("stranger")).toBe(false);
    expect(canRead(null)).toBe(false);
  });
  it("canWrite is true only for writer/admin", () => {
    expect(canWrite("reader")).toBe(false);
    expect(canWrite("writer")).toBe(true);
    expect(canWrite("admin")).toBe(true);
  });
});

describe("ensurePersonalWorkspace", () => {
  it("returns the existing personal workspace when present (no insert)", async () => {
    state.results["workspace:select"] = { data: { id: "ws-personal", kind: "personal" }, error: null };
    const ws = await ensurePersonalWorkspace({ userId: "user-9" });
    expect(ws.id).toBe("ws-personal");
    expect(state.calls.every((c) => c.op !== "insert")).toBe(true);
  });

  it("creates the personal workspace + an admin membership when absent", async () => {
    state.results["workspace:select"] = { data: null, error: null };
    state.results["workspace:insert"] = { data: { id: "ws-new", kind: "personal" }, error: null };
    state.results["workspace_member:insert"] = { data: { workspace_id: "ws-new" }, error: null };

    const ws = await ensurePersonalWorkspace({ userId: "user-9" });
    expect(ws.id).toBe("ws-new");
    const wsInsert = state.calls.find((c) => c.table === "workspace" && c.op === "insert");
    expect(wsInsert.payload).toMatchObject({ kind: "personal", owner_id: "user-9" });
    const memberInsert = state.calls.find((c) => c.table === "workspace_member" && c.op === "insert");
    expect(memberInsert.payload).toMatchObject({ workspace_id: "ws-new", user_id: "user-9", role: "admin" });
  });

  it("no-ops without a user id", async () => {
    const ws = await ensurePersonalWorkspace({});
    expect(ws).toBeNull();
    expect(state.calls).toHaveLength(0);
  });
});

describe("createWorkspace", () => {
  it("creates an org workspace owned by the caller and self-enrols as admin", async () => {
    state.results["workspace:insert"] = { data: { id: "ws-org", kind: "org" }, error: null };
    state.results["workspace_member:insert"] = { data: {}, error: null };
    const ws = await createWorkspace({ name: "Acme", kind: "org" }, { userId: "user-9" });
    expect(ws.id).toBe("ws-org");
    const wsInsert = state.calls.find((c) => c.table === "workspace" && c.op === "insert");
    expect(wsInsert.payload).toMatchObject({ name: "Acme", kind: "org", owner_id: "user-9" });
    const memberInsert = state.calls.find((c) => c.table === "workspace_member" && c.op === "insert");
    expect(memberInsert.payload).toMatchObject({ user_id: "user-9", role: "admin" });
  });
});

describe("addMember", () => {
  it("upserts a membership row with the given role on (workspace_id,user_id)", async () => {
    state.results["workspace_member:upsert"] = { data: { workspace_id: "ws-1" }, error: null };
    await addMember("ws-1", "user-2", "writer", { userId: "owner-1" });
    const call = state.calls.find((c) => c.op === "upsert");
    expect(call.table).toBe("workspace_member");
    expect(call.payload).toMatchObject({ workspace_id: "ws-1", user_id: "user-2", role: "writer" });
    expect(call.opts.onConflict).toBe("workspace_id,user_id");
  });

  it("rejects an unknown role without a DB call", async () => {
    await expect(addMember("ws-1", "u2", "superuser", { userId: "o1" })).rejects.toThrow(/role/i);
    expect(state.calls).toHaveLength(0);
  });
});

describe("assignContentToWorkspace", () => {
  it("stamps workspace_id on the content_item and its grains", async () => {
    state.results["content_item:update"] = { data: null, error: null };
    state.results["grain:update"] = { data: null, error: null };
    await assignContentToWorkspace("ci-1", "ws-1", { userId: "user-9" });

    const ciUpdate = state.calls.find((c) => c.table === "content_item" && c.op === "update");
    expect(ciUpdate.payload).toEqual({ workspace_id: "ws-1" });
    expect(ciUpdate.filters.id).toBe("ci-1");
    const grainUpdate = state.calls.find((c) => c.table === "grain" && c.op === "update");
    expect(grainUpdate.payload).toEqual({ workspace_id: "ws-1" });
    expect(grainUpdate.filters.content_item_id).toBe("ci-1");
  });
});
