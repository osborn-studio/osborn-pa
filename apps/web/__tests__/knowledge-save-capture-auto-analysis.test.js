// Owner decision 2026-10-11: the owner's deliberate captures (Telegram, bookmarklet, Chrome/Safari
// clipper) are analyzed by Brain without a Reader click, like IMA imports. Explicit and revocable:
// BRAIN_AUTO_ANALYSIS_CAPTURES=on AND the user's brain_auto_analysis grant. Duplicates never re-run.
import { beforeEach, describe, expect, it, vi } from "vitest";

const save = vi.fn();
const rpc = vi.fn();
vi.mock("../app/api/lib/runtime/composition.js", () => ({ createKnowledgeService: vi.fn(() => ({ save })) }));
vi.mock("../app/api/lib/knowledge/supabase.js", () => ({ getServiceSupabase: vi.fn(() => ({ rpc })) }));

import { POST } from "../app/api/knowledge-save/route.js";
import { __resetFeatureCache } from "../app/api/lib/auth/feature-grant.js";

const OWNER = "00000000-0000-4000-8000-00000000000a";
const SAVED = "11111111-1111-4111-8111-111111111111";
const PINS = { saved_id: SAVED, revision_id: "33333333-3333-4333-8333-333333333333" };
let granted = true;

const request = (channel) => new Request("http://localhost:3000/api/knowledge-save", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: "Bearer synthetic-private-writer" },
  body: JSON.stringify({ type: "url", content: "https://x.com/someone/status/1", channel }),
});
const saved = (status = "saved") => save.mockResolvedValue({ result: { ok: true, status, title: "T", canonical: { id: SAVED, content_item_id: "i1" } } });
const brainCalls = () => rpc.mock.calls.filter(([name]) => name === "brain_machine_access").map(([, p]) => [p.p_action, p.p_input?.saved_id]);

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  __resetFeatureCache();
  vi.stubEnv("INTEGRATION_TOKEN", "synthetic-private-writer");
  vi.stubEnv("INBOX_TOKEN", "synthetic-public-inbox");
  vi.stubEnv("OWNER_USER_ID", OWNER);
  vi.stubEnv("BRAIN_MACHINE_ENABLED", "owner");
  vi.stubEnv("BRAIN_AUTO_ANALYSIS_CAPTURES", "on");
  granted = true;
  rpc.mockImplementation(async (name, { p_action } = {}) => {
    if (name === "has_feature") return { data: granted, error: null };
    if (p_action === "source") return { data: { ok: true, pins: PINS }, error: null };
    if (p_action === "enqueue") return { data: { ok: true, job: { id: "job-1" } }, error: null };
    return { data: null, error: { message: `unexpected ${name}` } };
  });
});

describe("auto-analysis of the owner's deliberate captures", () => {
  for (const channel of ["telegram", "mobile_clip", "chrome_clipper", "safari_clipper"]) {
    it(`enqueues a new ${channel} capture`, async () => {
      saved();
      const res = await POST(request(channel));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ status: "saved", analysis: { state: "queued", job_id: "job-1" } });
      expect(brainCalls()).toEqual([["source", SAVED], ["enqueue", SAVED]]);
    });
  }

  it("treats a queued (pending materialization) capture as new too", async () => {
    saved("queued");
    expect(await (await POST(request("telegram"))).json()).toMatchObject({ analysis: { state: "queued" } });
  });

  it("never re-analyzes a duplicate", async () => {
    saved("duplicate");
    expect(await (await POST(request("telegram"))).json()).not.toHaveProperty("analysis");
    expect(brainCalls()).toEqual([]);
  });

  it("leaves other channels to the Reader authorization", async () => {
    saved();
    for (const channel of ["manual", "wechat", "webhook", "feishu", "discord"]) {
      expect(await (await POST(request(channel))).json()).not.toHaveProperty("analysis");
    }
    expect(brainCalls()).toEqual([]);
  });

  it("is off without the explicit switch or without the user's grant", async () => {
    saved();
    vi.stubEnv("BRAIN_AUTO_ANALYSIS_CAPTURES", "");
    expect(await (await POST(request("telegram"))).json()).not.toHaveProperty("analysis");
    vi.stubEnv("BRAIN_AUTO_ANALYSIS_CAPTURES", "on");
    granted = false;
    expect(await (await POST(request("telegram"))).json()).not.toHaveProperty("analysis");
    expect(brainCalls()).toEqual([]);
  });

  it("keeps the save result when the analysis cannot be enqueued", async () => {
    saved();
    rpc.mockImplementation(async (name, { p_action } = {}) => {
      if (name === "has_feature") return { data: true, error: null };
      if (p_action === "source") return { data: { ok: false, code: "BRAIN_SOURCE_UNAVAILABLE" }, error: null };
      return { data: null, error: { message: "x" } };
    });
    const res = await POST(request("mobile_clip"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, status: "saved", analysis: { state: "skipped", code: "BRAIN_SOURCE_UNAVAILABLE" } });
  });

  it("reports canonical-ingest captures as skipped (body arrives later), never enqueueing", async () => {
    vi.stubEnv("KNOWLEDGE_LEGACY_INGEST_V2", "owner");
    saved("queued");
    expect(await (await POST(request("telegram"))).json()).toMatchObject({ analysis: { state: "skipped", code: "BODY_PENDING" } });
    expect(brainCalls()).toEqual([]);
  });

  it("skips quietly when the save carries no saved id", async () => {
    save.mockResolvedValue({ result: { ok: true, status: "saved", canonical: { id: null } } });
    expect(await (await POST(request("telegram"))).json()).not.toHaveProperty("analysis");
    expect(brainCalls()).toEqual([]);
  });
});
