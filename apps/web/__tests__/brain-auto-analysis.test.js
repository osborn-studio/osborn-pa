// __tests__/brain-auto-analysis.test.js — standing owner authorization for new IMA articles
// (owner decision 2026-09-28): each article newly imported by the IMA connector is enqueued for
// cloud analysis without a Reader click. Off unless BRAIN_AUTO_ANALYSIS=ima.
import { describe, expect, it, vi } from "vitest";
import { autoAnalysisAuthorizationId, autoAnalysisEnabled, autoAnalyzeSaved, captureAutoAnalysisEnabled, CAPTURE_AUTO_ANALYSIS_CHANNELS, analyzeCaptureAfterExtraction } from "../app/api/lib/brain-cloud/auto-analysis.js";

const OWNER = "00000000-0000-4000-8000-00000000000a";
const SAVED = "11111111-1111-4111-8111-111111111111";
const PINS = { saved_id: SAVED, workspace_id: null, item_id: "22222222-2222-4222-8222-222222222222",
  revision_id: "33333333-3333-4333-8333-333333333333", body_hash: "a".repeat(64), capture_epoch: 1 };

function db(replies) {
  return { rpc: vi.fn(async (_name, { p_action }) => ({ data: replies[p_action], error: null })) };
}

describe("autoAnalysisEnabled", () => {
  const OTHER = "00000000-0000-4000-8000-00000000000b";
  const grants = new Set([`${OWNER}:brain_auto_analysis`]);
  const hasFeature = vi.fn(async (user, feature) => grants.has(`${user}:${feature}`));
  const on = { BRAIN_AUTO_ANALYSIS: "ima", OWNER_USER_ID: OWNER };
  it("needs the explicit IMA standing authorization AND the user's brain_auto_analysis grant (P0-c §3.3)", async () => {
    expect(await autoAnalysisEnabled(OWNER, on, { hasFeature })).toBe(true);
    expect(hasFeature).toHaveBeenCalledWith(OWNER, "brain_auto_analysis");
    expect(await autoAnalysisEnabled(OWNER, { ...on, BRAIN_AUTO_ANALYSIS: undefined }, { hasFeature })).toBe(false);
    expect(await autoAnalysisEnabled(OWNER, { ...on, BRAIN_AUTO_ANALYSIS: "all" }, { hasFeature })).toBe(false);
  });
  it("another user is off until granted; the owner's env flag never covers them", async () => {
    expect(await autoAnalysisEnabled(OTHER, on, { hasFeature })).toBe(false);
    grants.add(`${OTHER}:brain_auto_analysis`);
    expect(await autoAnalysisEnabled(OTHER, on, { hasFeature })).toBe(true);
    grants.delete(`${OTHER}:brain_auto_analysis`);
  });
  it("fails closed on a missing user, a lookup error or a non-boolean answer", async () => {
    expect(await autoAnalysisEnabled(null, on, { hasFeature })).toBe(false);
    expect(await autoAnalysisEnabled("not-a-uuid", on, { hasFeature })).toBe(false);
    expect(await autoAnalysisEnabled(OWNER, on, { hasFeature: async () => { throw new Error("db"); } })).toBe(false);
    expect(await autoAnalysisEnabled(OWNER, on, { hasFeature: async () => "yes" })).toBe(false);
  });
  it("the env flag is checked before any grant lookup", async () => {
    const probe = vi.fn(async () => true);
    expect(await autoAnalysisEnabled(OWNER, { BRAIN_AUTO_ANALYSIS: "owner" }, { hasFeature: probe })).toBe(false);
    expect(probe).not.toHaveBeenCalled();
  });
});

describe("captureAutoAnalysisEnabled", () => {
  const hasFeature = vi.fn(async (user, feature) => user === OWNER && feature === "brain_auto_analysis");
  const on = { BRAIN_AUTO_ANALYSIS_CAPTURES: "on" };
  it("covers exactly the deliberate capture channels", () => {
    expect([...CAPTURE_AUTO_ANALYSIS_CHANNELS].sort()).toEqual(["chrome_clipper", "mobile_clip", "safari_clipper", "telegram"]);
  });
  it("needs the switch, a capture channel and the grant", async () => {
    expect(await captureAutoAnalysisEnabled(OWNER, "telegram", on, { hasFeature })).toBe(true);
    expect(await captureAutoAnalysisEnabled(OWNER, "ima", on, { hasFeature })).toBe(false);
    expect(await captureAutoAnalysisEnabled(OWNER, "manual", on, { hasFeature })).toBe(false);
    expect(await captureAutoAnalysisEnabled(OWNER, "telegram", { BRAIN_AUTO_ANALYSIS_CAPTURES: "true" }, { hasFeature })).toBe(false);
    expect(await captureAutoAnalysisEnabled("00000000-0000-4000-8000-00000000000b", "telegram", on, { hasFeature })).toBe(false);
  });
  it("checks the switch and channel before any grant lookup, and fails closed", async () => {
    const probe = vi.fn(async () => true);
    await captureAutoAnalysisEnabled(OWNER, "telegram", {}, { hasFeature: probe });
    await captureAutoAnalysisEnabled(OWNER, "wechat", on, { hasFeature: probe });
    expect(probe).not.toHaveBeenCalled();
    expect(await captureAutoAnalysisEnabled(OWNER, "telegram", on, { hasFeature: async () => { throw new Error("db"); } })).toBe(false);
  });
});

describe("analyzeCaptureAfterExtraction", () => {
  const JOB = "44444444-4444-4444-8444-444444444444";
  function fakeDb({ channel = "telegram", enqueue = { ok: true, job: { id: "job-9" } }, prior = [], savedAt = "2026-10-11T01:00:00Z", jobAt = "2026-10-11T01:00:02Z" } = {}) {
    const rows = { knowledge_job: { user_id: OWNER, item_id: PINS.item_id, created_at: jobAt }, content_item: { saved_url_id: SAVED }, saved_urls: { channel, created_at: savedAt } };
    const from = table => { const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: rows[table], error: null }) }; return q; };
    const rpc = vi.fn(async (name, { p_action } = {}) => {
      if (name === "has_feature") return { data: true, error: null };
      if (name === "brain_machine_article_status") return { data: prior, error: null };
      if (p_action === "source") return { data: { ok: true, pins: PINS }, error: null };
      if (p_action === "enqueue") return { data: enqueue, error: null };
      return { data: null, error: null };
    });
    return { from, rpc };
  }
  const on = { BRAIN_AUTO_ANALYSIS_CAPTURES: "on" };
  it("enqueues once the extracted body exists for a qualifying capture", async () => {
    const db = fakeDb();
    expect(await analyzeCaptureAfterExtraction({ db, jobId: JOB, env: on })).toMatchObject({ state: "queued", job_id: "job-9" });
    const enqueue = db.rpc.mock.calls.find(([, p]) => p?.p_action === "enqueue")[1];
    expect(enqueue).toMatchObject({ p_user: OWNER, p_input: { saved_id: SAVED, authorize_external_processing: true, authorization_id: autoAnalysisAuthorizationId(PINS.revision_id) } });
  });
  it("never adds a second analysis, and never analyzes a later duplicate capture", async () => {
    const analyzed = fakeDb({ prior: [{ saved_id: SAVED, state: "published" }] });
    expect(await analyzeCaptureAfterExtraction({ db: analyzed, jobId: JOB, env: on })).toEqual({ state: "skipped", code: "already_analyzed" });
    expect(analyzed.rpc.mock.calls.some(([, p]) => p?.p_action === "enqueue")).toBe(false);
    const late = fakeDb({ savedAt: "2026-09-01T00:00:00Z", jobAt: "2026-10-11T01:00:00Z" });
    expect(await analyzeCaptureAfterExtraction({ db: late, jobId: JOB, env: on })).toEqual({ state: "skipped", code: "not_a_new_capture" });
    expect(late.rpc.mock.calls.some(([, p]) => p?.p_action === "enqueue")).toBe(false);
  });
  it("does nothing for other channels, without the switch, or when the lookup fails", async () => {
    expect(await analyzeCaptureAfterExtraction({ db: fakeDb({ channel: "ima" }), jobId: JOB, env: on })).toEqual({ state: "off" });
    expect(await analyzeCaptureAfterExtraction({ db: fakeDb(), jobId: JOB, env: {} })).toEqual({ state: "off" });
    expect(await analyzeCaptureAfterExtraction({ db: { from: () => { throw new Error("db"); }, rpc: vi.fn() }, jobId: JOB, env: on })).toEqual({ state: "error", code: "lookup_failed" });
  });
});

describe("autoAnalysisAuthorizationId", () => {
  it("is a stable UUID per content revision, so retries replay one authorization", () => {
    const id = autoAnalysisAuthorizationId(PINS.revision_id);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(autoAnalysisAuthorizationId(PINS.revision_id)).toBe(id);
    expect(autoAnalysisAuthorizationId("44444444-4444-4444-8444-444444444444")).not.toBe(id);
  });
});

describe("autoAnalyzeSaved", () => {
  it("reads the source pins and enqueues deepseek-flash with the standing authorization", async () => {
    const client = db({ source: { ok: true, pins: PINS }, enqueue: { ok: true, job: { id: "job-1", state: "pending" } } });
    const out = await autoAnalyzeSaved({ db: client, userId: OWNER, savedId: SAVED });
    expect(out).toEqual({ state: "queued", job_id: "job-1" });
    expect(client.rpc).toHaveBeenNthCalledWith(1, "brain_machine_access", { p_user: OWNER, p_action: "source", p_input: { saved_id: SAVED } });
    // No model report yet: the default model (item 10 reads the reported model first).
    expect(client.rpc).toHaveBeenNthCalledWith(2, "brain_machine_model", { p_user: OWNER, p_action: "get", p_input: { authorization_id: autoAnalysisAuthorizationId(PINS.revision_id) } });
    expect(client.rpc).toHaveBeenNthCalledWith(3, "brain_machine_access", {
      p_user: OWNER, p_action: "enqueue",
      p_input: { saved_id: SAVED, pins: PINS, model: "deepseek-flash", authorize_external_processing: true,
        authorization_id: autoAnalysisAuthorizationId(PINS.revision_id) },
    });
  });

  it("reports an ineligible source without enqueueing", async () => {
    const client = db({ source: { ok: false, code: "BRAIN_NO_BODY" } });
    expect(await autoAnalyzeSaved({ db: client, userId: OWNER, savedId: SAVED })).toEqual({ state: "skipped", code: "BRAIN_NO_BODY" });
    expect(client.rpc).toHaveBeenCalledTimes(1);
  });

  it("reports refusals and unavailability instead of throwing", async () => {
    expect(await autoAnalyzeSaved({ db: db({ source: { ok: true, pins: PINS }, enqueue: { ok: false, code: "BRAIN_SOURCE_OR_GRANT_HELD" } }), userId: OWNER, savedId: SAVED }))
      .toEqual({ state: "skipped", code: "BRAIN_SOURCE_OR_GRANT_HELD" });
    const broken = { rpc: vi.fn(async () => ({ data: null, error: { message: "timeout" } })) };
    expect(await autoAnalyzeSaved({ db: broken, userId: OWNER, savedId: SAVED })).toEqual({ state: "error", code: "machine_unavailable" });
    const throwing = { rpc: vi.fn(async () => { throw new Error("fetch failed"); }) };
    expect(await autoAnalyzeSaved({ db: throwing, userId: OWNER, savedId: SAVED })).toEqual({ state: "error", code: "machine_unavailable" });
  });
});
