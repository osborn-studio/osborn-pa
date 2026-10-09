// __tests__/brain-auto-analysis.test.js — standing owner authorization for new IMA articles
// (owner decision 2026-09-28): each article newly imported by the IMA connector is enqueued for
// cloud analysis without a Reader click. Off unless BRAIN_AUTO_ANALYSIS=ima.
import { describe, expect, it, vi } from "vitest";
import { autoAnalysisAuthorizationId, autoAnalysisEnabled, autoAnalyzeSaved } from "../app/api/lib/brain-cloud/auto-analysis.js";

const OWNER = "00000000-0000-4000-8000-00000000000a";
const SAVED = "11111111-1111-4111-8111-111111111111";
const PINS = { saved_id: SAVED, workspace_id: null, item_id: "22222222-2222-4222-8222-222222222222",
  revision_id: "33333333-3333-4333-8333-333333333333", body_hash: "a".repeat(64), capture_epoch: 1 };

function db(replies) {
  return { rpc: vi.fn(async (_name, { p_action }) => ({ data: replies[p_action], error: null })) };
}

describe("autoAnalysisEnabled", () => {
  it("needs both the machine and the explicit IMA standing authorization, for the owner", async () => {
    const on = { BRAIN_MACHINE_ENABLED: "owner", BRAIN_AUTO_ANALYSIS: "ima", OWNER_USER_ID: OWNER };
    expect(await autoAnalysisEnabled(OWNER, on)).toBe(true);
    expect(await autoAnalysisEnabled(OWNER, { ...on, BRAIN_AUTO_ANALYSIS: undefined })).toBe(false);
    expect(await autoAnalysisEnabled(OWNER, { ...on, BRAIN_AUTO_ANALYSIS: "all" })).toBe(false);
    expect(await autoAnalysisEnabled(OWNER, { ...on, BRAIN_MACHINE_ENABLED: undefined })).toBe(false);
    // Per-user flags (feature-flag.js): another user is not covered by the owner's standing authorization.
    expect(await autoAnalysisEnabled("00000000-0000-4000-8000-00000000000b", on)).toBe(false);
    expect(await autoAnalysisEnabled(null, on)).toBe(false);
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
