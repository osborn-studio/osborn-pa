// __tests__/ima-connector-token.test.js — the IMA connector's scoped bearer on /api/knowledge-save.
// The Mac connector must not hold the all-powerful INTEGRATION_TOKEN: IMA_CONNECTOR_TOKEN may only
// create or dedupe `channel: "ima"` items identified by an IMA media id, as the owner, through the
// canonical IMA import (never the legacy save path).
import { beforeEach, describe, expect, it, vi } from "vitest";

const save = vi.fn();
const rpc = vi.fn();
vi.mock("../app/api/lib/runtime/composition.js", () => ({
  createKnowledgeService: vi.fn(() => ({ save })),
}));
vi.mock("../app/api/lib/knowledge/supabase.js", () => ({
  getServiceSupabase: vi.fn(() => ({ rpc })),
}));

import { POST } from "../app/api/knowledge-save/route.js";
import { __setPrincipalObservationForTests } from "../app/api/lib/auth/principal-observation.js";

const SCOPED = "synthetic-ima-connector-token";
const OWNER = "00000000-0000-4000-8000-00000000000a";
const MEDIA_ID = "wechatarticle_de82146f39362de666cd25168adaa6d0_001d1f2fbef6fc4048efd3790d21e0b3";

function request(body, token = SCOPED) {
  return new Request("http://localhost:3000/api/knowledge-save", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

function imaBody(overrides = {}) {
  return {
    type: "url",
    content: "https://mp.weixin.qq.com/s/example",
    channel: "ima",
    extracted: { title: "Title", content: "A long enough markdown body for the article." },
    external: { id: MEDIA_ID, source_name: "IMA", imported_at: "2026-09-27T18:04:23.767Z" },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv("INTEGRATION_TOKEN", "synthetic-private-writer");
  vi.stubEnv("INBOX_TOKEN", "synthetic-public-inbox");
  vi.stubEnv("IMA_CONNECTOR_TOKEN", SCOPED);
  vi.stubEnv("OWNER_USER_ID", OWNER);
  save.mockResolvedValue({ result: { ok: true, status: "queued" } });
  rpc.mockResolvedValue({ data: { ok: true, status: "queued", saved_id: "s1", item_id: "i1", revision_id: "r1" }, error: null });
});

describe("IMA connector scoped token", () => {
  it("is observed as legacy_ima for the credential retirement statistics (P0-b1), content-free", async () => {
    const sink = vi.fn(async () => {}), scheduled = [];
    __setPrincipalObservationForTests({ sink, schedule: (fn) => scheduled.push(fn), now: () => 7_000_000 });
    try {
      expect((await POST(request(imaBody()))).status).toBe(200);
      expect((await POST(request(imaBody()))).status).toBe(200); // throttled: one row per (route, provenance) per minute
      expect((await POST(request(imaBody({ channel: "telegram" }), "synthetic-private-writer"))).status).toBe(200);
      while (scheduled.length) await scheduled.shift()();
      // One legacy_ima row for the two connector imports; the private writer is observed by the resolver itself.
      expect(sink.mock.calls.map(([row]) => row)).toEqual([
        { route: "/api/knowledge-save", method: "POST", provenance: "legacy_ima", had_bearer: true, had_cookie: false },
        { route: "/api/knowledge-save", method: "POST", provenance: "legacy_integration", had_bearer: true, had_cookie: false },
      ]);
      expect(JSON.stringify(sink.mock.calls)).not.toMatch(new RegExp(`${SCOPED}|synthetic-private-writer`));
    } finally {
      __setPrincipalObservationForTests({ sink: async () => {}, schedule: () => {} });
    }
  });
  it("imports an IMA item canonically as the owner, never through the legacy save", async () => {
    const res = await POST(request(imaBody()));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "queued", id: "s1", canonical: { item_id: "i1" } });
    expect(save).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledTimes(1);
    const [name, params] = rpc.mock.calls[0];
    expect(name).toBe("knowledge_ima_import");
    expect(params).toMatchObject({ p_user: OWNER, p_article: { external_id: MEDIA_ID, body: imaBody().extracted.content } });
  });

  it("passes the import's refusal through with its status", async () => {
    rpc.mockResolvedValue({ data: { ok: false, code: "LEGACY_IDENTITY_REVIEW_REQUIRED" }, error: null });
    const res = await POST(request(imaBody()));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("IDENTITY_REVIEW_REQUIRED");
  });

  it.each([
    ["another channel", imaBody({ channel: "telegram" })],
    ["no external identity", imaBody({ external: undefined })],
    ["an external id that is not an IMA media id", imaBody({ external: { id: "../../etc/passwd" } })],
    ["an overwrite strategy", imaBody({ strategy: "overwrite" })],
    ["an ask strategy", imaBody({ strategy: "ask" })],
    ["an unexpected top-level field", { ...imaBody(), folder: "Secret/Path" }],
  ])("refuses %s with 403 before any save", async (_, body) => {
    const res = await POST(request(body));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("IMA_CONNECTOR_SCOPE");
    expect(save).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("allows the idempotent strategies", async () => {
    for (const strategy of ["auto", "skip"]) {
      const res = await POST(request(imaBody({ strategy })));
      expect(res.status).toBe(200);
    }
  });

  it("fails closed when the owner is not configured", async () => {
    vi.stubEnv("OWNER_USER_ID", "");
    const res = await POST(request(imaBody()));
    expect(res.status).toBe(503);
    expect(save).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("is not a credential when unset", async () => {
    vi.stubEnv("IMA_CONNECTOR_TOKEN", "");
    const res = await POST(request(imaBody()));
    expect(res.status).toBe(401);
  });

  describe("standing auto-analysis (BRAIN_AUTO_ANALYSIS=ima)", () => {
    const PINS = { saved_id: "s1", revision_id: "33333333-3333-4333-8333-333333333333" };
    function brain(enqueue = { ok: true, job: { id: "job-1" } }) {
      rpc.mockImplementation(async (name, { p_action } = {}) => {
        if (name === "has_feature") return { data: true, error: null }; // P0-c: the owner's brain_auto_analysis grant
        if (name === "knowledge_ima_import") return { data: { ok: true, status: "queued", saved_id: "s1", item_id: "i1", canonical_id: "c1", revision_id: "r1" }, error: null };
        if (p_action === "source") return { data: { ok: true, pins: PINS }, error: null };
        return { data: enqueue, error: null };
      });
    }
    const brainCalls = () => rpc.mock.calls.filter(([name]) => name === "brain_machine_access").map(([, p]) => p.p_action);

    it("enqueues cloud analysis for a newly imported article", async () => {
      vi.stubEnv("BRAIN_MACHINE_ENABLED", "owner");
      vi.stubEnv("BRAIN_AUTO_ANALYSIS", "ima");
      brain();
      const res = await POST(request(imaBody()));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ status: "queued", analysis: { state: "queued", job_id: "job-1" } });
      expect(brainCalls()).toEqual(["source", "enqueue"]);
    });

    it("never analyzes duplicates, and never without the standing authorization", async () => {
      vi.stubEnv("BRAIN_MACHINE_ENABLED", "owner");
      vi.stubEnv("BRAIN_AUTO_ANALYSIS", "ima");
      rpc.mockResolvedValue({ data: { ok: true, status: "duplicate", reason: "external_id", saved_id: "s0", item_id: "i0" }, error: null });
      expect(await (await POST(request(imaBody()))).json()).not.toHaveProperty("analysis");
      vi.stubEnv("BRAIN_AUTO_ANALYSIS", "");
      brain();
      expect(await (await POST(request(imaBody()))).json()).not.toHaveProperty("analysis");
      expect(brainCalls()).toEqual([]);
    });

    it("keeps the import result when the analysis cannot be enqueued", async () => {
      vi.stubEnv("BRAIN_MACHINE_ENABLED", "owner");
      vi.stubEnv("BRAIN_AUTO_ANALYSIS", "ima");
      brain({ ok: false, code: "BRAIN_SOURCE_OR_GRANT_HELD" });
      const res = await POST(request(imaBody()));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ status: "queued", analysis: { state: "skipped", code: "BRAIN_SOURCE_OR_GRANT_HELD" } });
    });
  });

  it("leaves the existing tokens unchanged", async () => {
    const res = await POST(request(imaBody({ channel: "telegram" }), "synthetic-private-writer"));
    expect(res.status).toBe(200);
    expect(save).toHaveBeenCalledTimes(1);
    expect(rpc).not.toHaveBeenCalled();
  });
});
