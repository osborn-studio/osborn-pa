// /api/knowledge-outcome (knowledge loop item 9): session or private-integration auth, same-origin
// for sessions, bounded JSON, validated actions, and stable error codes.
import { describe, expect, it, vi } from "vitest";
import { createOutcomeHandler } from "../app/api/lib/knowledge/outcome-api.js";

const OWNER = "00000000-0000-4000-8000-00000000000a";
const SAVED = "00000000-0000-4000-8000-0000000000b1";
const post = (body, { origin = "https://pa.example", type = "application/json" } = {}) => new Request("https://pa.example/api/knowledge-outcome", {
  method: "POST", headers: { "content-type": type, ...(origin ? { origin } : {}) }, body: typeof body === "string" ? body : JSON.stringify(body),
});
const handler = (rpcResult, identity = { userId: OWNER, source: "session" }) => {
  const rpc = vi.fn(async () => rpcResult);
  return { rpc, run: createOutcomeHandler({ resolveUser: async () => identity, getDatabase: () => ({ rpc }) }) };
};

describe("knowledge-outcome API", () => {
  it("records a blind before label through the service RPC", async () => {
    const { rpc, run } = handler({ data: { ok: true, outcome: { before_label: "skim" }, counts: { before: 1 } }, error: null });
    const res = await run(post({ action: "before", saved_id: SAVED, label: "skim", blind: true }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, outcome: { before_label: "skim" }, counts: { before: 1 } });
    expect(rpc).toHaveBeenCalledWith("knowledge_reading_outcome", { p_user: OWNER, p_action: "before", p_input: { saved_id: SAVED, label: "skim", blind: true } });
    expect(res.headers.get("cache-control")).toMatch(/no-store/);
  });

  it("records an after outcome with flags", async () => {
    const { rpc, run } = handler({ data: { ok: true, outcome: {}, counts: {} }, error: null });
    await run(post({ action: "after", saved_id: SAVED, label: "useful", flags: ["action_taken"] }));
    expect(rpc.mock.calls[0][1]).toEqual({ p_user: OWNER, p_action: "after", p_input: { saved_id: SAVED, label: "useful", flags: ["action_taken"] } });
  });

  it("builds the report from the listed labels", async () => {
    const rows = [{ before_label: "worth_reading", before_blind: true, before_verdict: { state: "published", conclusion: "read", values: [3, 3, 3, 3, 3, 3, 3, 3] }, after_label: "useful", after_flags: [] }];
    const { rpc, run } = handler({ data: rows, error: null });
    const body = await (await run(post({ action: "report" }))).json();
    expect(rpc).toHaveBeenCalledWith("knowledge_reading_outcome", { p_user: OWNER, p_action: "list", p_input: {} });
    expect(body.report.progress).toMatchObject({ paired_blind: 1, target: 20 });
    expect(body.report.byVerdict.read).toEqual({ n: 1, positive: 1, rate: 1 });
  });

  it("maps refusals and RPC states to stable codes", async () => {
    const cases = [
      [{ data: { ok: false, code: "NOT_FOUND" }, error: null }, 404, "NOT_FOUND"],
      [{ data: { ok: false, code: "OUTCOME_BEFORE_IMMUTABLE" }, error: null }, 409, "OUTCOME_BEFORE_IMMUTABLE"],
      [{ data: null, error: { code: "22023" } }, 400, "INVALID_INPUT"],
      [{ data: null, error: { code: "PGRST202" } }, 503, "OUTCOME_UNAVAILABLE"],
      [{ data: null, error: { code: "57014" } }, 503, "OUTCOME_UNAVAILABLE"],
    ];
    for (const [result, status, code] of cases) {
      const res = await handler(result).run(post({ action: "get", saved_id: SAVED }));
      expect(res.status).toBe(status);
      expect((await res.json()).error.code).toBe(code);
    }
  });

  it("rejects unauthenticated, cross-origin and malformed requests before any RPC", async () => {
    const anon = handler({ data: {}, error: null }, { userId: null });
    expect((await anon.run(post({ action: "get", saved_id: SAVED }))).status).toBe(401);
    const cross = handler({ data: {}, error: null });
    expect((await cross.run(post({ action: "get", saved_id: SAVED }, { origin: "https://evil.example" }))).status).toBe(403);
    expect((await cross.run(post({ action: "get", saved_id: SAVED }, { origin: null }))).status).toBe(403);
    for (const bad of [{ action: "drop" }, { action: "get", saved_id: "nope" }, { action: "before", saved_id: SAVED, label: "maybe", blind: true },
      { action: "before", saved_id: SAVED, label: "skim" }, { action: "after", saved_id: SAVED, label: "useful", flags: ["liked"] },
      { action: "after", saved_id: SAVED, label: "great" }]) {
      expect((await cross.run(post(bad))).status).toBe(400);
    }
    expect((await cross.run(post("{", {}))).status).toBe(400);
    expect((await cross.run(post({ action: "get", saved_id: SAVED }, { type: "text/plain" }))).status).toBe(400);
    expect((await cross.run(post({ action: "get", saved_id: SAVED, pad: "x".repeat(5000) }))).status).toBe(413);
    expect(cross.rpc).not.toHaveBeenCalled();
  });

  it("accepts only a session or the private integration token, never the public inbox token or cron", async () => {
    for (const source of ["inbox_token", "cron", "owner_fallback"]) {
      const h = handler({ data: { ok: true, outcome: null, counts: {} }, error: null }, { userId: OWNER, source });
      expect((await h.run(post({ action: "get", saved_id: SAVED }))).status).toBe(401);
      expect(h.rpc).not.toHaveBeenCalled();
    }
  });

  it("lets the private integration token call without an Origin header", async () => {
    const { rpc, run } = handler({ data: { ok: true, outcome: null, counts: {} }, error: null }, { userId: OWNER, source: "integration_token" });
    expect((await run(post({ action: "get", saved_id: SAVED }, { origin: null }))).status).toBe(200);
    expect(rpc).toHaveBeenCalled();
  });
});
