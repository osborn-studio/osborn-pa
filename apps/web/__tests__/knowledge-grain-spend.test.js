// Grain pipeline under spend admission (second-user design §3.5): the worker bills job.user_id,
// a quota refusal defers the job to the next UTC day without counting an attempt, and strict
// extraction keeps the spend code so the worker can tell quota from a model failure.
import { describe, expect, it, vi } from "vitest";
import { runGrainWorker, nextUtcDay } from "../app/api/lib/knowledge/grain-worker.js";
import { extractGrainsStrict, extractGrains } from "../app/api/lib/knowledge/grain-extract.js";
import { spendRefusal } from "../app/api/lib/llm/admission.js";

const vec = () => Array.from({ length: 1024 }, () => 0.01);
const body = "正文内容足够长，可以抽取事实。".repeat(10);
const jobOf = (n, user = "u") => ({ user_id: user, item_id: `i${n}`, revision_id: `r${n}`, lease_token: `t${n}`, title: `T${n}`, body });
const grains = [{ ordinal: 0, kind: "claim", text: "事实一", quote: null }];
function fakeDb(jobs) {
  const queue = [...jobs];
  const calls = [];
  const rpc = vi.fn(async (name, args) => {
    calls.push([name, args]);
    if (name === "knowledge_grain_jobs_claim") return { data: { jobs: queue.splice(0, args.p_limit), used_today: 0, cap: 100 }, error: null };
    if (name === "knowledge_grain_job_complete") return { data: { ok: true, state: args.p_outcome, grains: args.p_grains.length }, error: null };
    if (name === "knowledge_grain_job_fail") return { data: { ok: true, state: "queued" }, error: null };
    if (name === "knowledge_grain_job_defer") return { data: { ok: true, state: "queued", attempts: 0 }, error: null };
    throw new Error(`unexpected ${name}`);
  });
  return { rpc, calls };
}
const NOW = Date.UTC(2026, 9, 11, 15, 30);   // 2026-10-11T15:30Z
const deps = (over = {}) => ({ extract: vi.fn(async () => grains), embed: vi.fn(async (texts) => texts.map(vec)), makeUsage: () => ({ add: vi.fn() }),
  budgetMs: 50_000, concurrency: 3, dailyCap: 500, userDailyCap: 200, now: () => NOW, ...over });

describe("nextUtcDay", () => {
  it("is the start of the following UTC day", () => {
    expect(nextUtcDay(NOW)).toBe("2026-10-12T00:00:00.000Z");
    expect(nextUtcDay(Date.UTC(2026, 11, 31, 23, 59, 59))).toBe("2027-01-01T00:00:00.000Z");
  });
});

describe("runGrainWorker — quota", () => {
  it("passes the job owner as tenant and the per-user cap to the claim", async () => {
    const db = fakeDb([jobOf(1, "owner-a")]);
    const d = deps();
    expect(await runGrainWorker(db, d)).toMatchObject({ claimed: 1, done: 1, deferred: 0 });
    expect(db.calls[0][1]).toMatchObject({ p_limit: 3, p_daily_cap: 500, p_user_daily_cap: 200 });
    expect(d.extract.mock.calls[0][1]).toMatchObject({ userId: "owner-a" });
    expect(d.embed.mock.calls[0][1]).toMatchObject({ userId: "owner-a" });
  });
  it("omits the per-user cap when none is configured (3-argument claim keeps working)", async () => {
    const db = fakeDb([]);
    await runGrainWorker(db, deps({ userDailyCap: null }));
    expect(db.calls[0][1]).toEqual({ p_limit: 3, p_lease_seconds: expect.any(Number), p_daily_cap: 500 });
  });
  it.each(["SPEND_LIMIT", "SPEND_LIMIT_MISSING"])("%s from extraction defers to the next UTC day instead of failing", async (code) => {
    const db = fakeDb([jobOf(1)]);
    const d = deps({ extract: vi.fn(async () => { throw Object.assign(new Error(code), { code }); }) });
    expect(await runGrainWorker(db, d)).toEqual({ claimed: 1, done: 0, skipped: 0, retried: 0, deferred: 1, lost: 0 });
    expect(db.calls.find(([n]) => n === "knowledge_grain_job_defer")[1]).toEqual({ p_user: "u", p_item: "i1", p_token: "t1", p_until: "2026-10-12T00:00:00.000Z", p_paid: false });
    expect(db.calls.some(([n]) => n === "knowledge_grain_job_fail")).toBe(false);
    expect(d.embed).not.toHaveBeenCalled();
  });
  it("a quota refusal after a billed extraction attempt keeps the paid attempt", async () => {
    const db = fakeDb([jobOf(1)]);
    const d = deps({ extract: vi.fn(async () => { throw Object.assign(new Error("SPEND_LIMIT"), { code: "SPEND_LIMIT", paid: true }); }) });
    expect(await runGrainWorker(db, d)).toMatchObject({ deferred: 1 });
    expect(db.calls.find(([n]) => n === "knowledge_grain_job_defer")[1]).toMatchObject({ p_item: "i1", p_paid: true });
  });
  it("a quota refusal from embedding defers too; other embedding throws fail the job (retry)", async () => {
    const db = fakeDb([jobOf(1), jobOf(2)]);
    const embed = vi.fn().mockRejectedValueOnce(spendRefusal("SPEND_LIMIT")).mockRejectedValueOnce(new Error("boom"));
    expect(await runGrainWorker(db, deps({ embed }))).toMatchObject({ deferred: 1, retried: 1, done: 0 });
    // Extraction was already paid: the defer keeps that attempt in the daily-cap ledger.
    expect(db.calls.find(([n]) => n === "knowledge_grain_job_defer")[1]).toMatchObject({ p_item: "i1", p_paid: true });
    expect(db.calls.find(([n]) => n === "knowledge_grain_job_fail")[1]).toMatchObject({ p_item: "i2", p_code: "GRAIN_EMBEDDING_FAILED" });
  });
  it("a lost lease on defer is counted as lost, not deferred", async () => {
    const db = fakeDb([jobOf(1)]);
    const base = db.rpc.getMockImplementation();
    db.rpc.mockImplementation(async (name, args) => name === "knowledge_grain_job_defer" ? { data: { ok: false, code: "GRAIN_LEASE_LOST" }, error: null } : base(name, args));
    const d = deps({ extract: vi.fn(async () => { throw spendRefusal("SPEND_LIMIT"); }) });
    expect(await runGrainWorker(db, d)).toMatchObject({ deferred: 0, lost: 1 });
  });
});

describe("extraction keeps spend codes", () => {
  const item = { title: "T", content: body };
  it("strict mode rethrows SPEND_* by code (with the paid flag) and wraps other failures as GRAIN_LLM_FAILED, billing opts.userId", async () => {
    const chatCompletion = vi.fn().mockRejectedValueOnce(spendRefusal("SPEND_LIMIT", { paid: true })).mockRejectedValueOnce(new Error("x")).mockRejectedValueOnce(spendRefusal("SPEND_LIMIT"));
    await expect(extractGrainsStrict(item, { chatCompletion, userId: "u1" })).rejects.toMatchObject({ code: "SPEND_LIMIT", paid: true });
    await expect(extractGrainsStrict(item, { chatCompletion, userId: "u1" })).rejects.toMatchObject({ code: "GRAIN_LLM_FAILED" });
    await expect(extractGrainsStrict(item, { chatCompletion, userId: "u1" })).rejects.toMatchObject({ code: "SPEND_LIMIT", paid: false });
    expect(chatCompletion.mock.calls[0][0]).toMatchObject({ task: "grain", userId: "u1" });
  });
  it("best-effort mode never stores paragraphs as facts on a quota refusal", async () => {
    const chatCompletion = vi.fn().mockRejectedValueOnce(spendRefusal("SPEND_LIMIT")).mockRejectedValueOnce(new Error("x"));
    await expect(extractGrains(item, { chatCompletion, userId: "u1" })).rejects.toMatchObject({ code: "SPEND_LIMIT" });
    expect((await extractGrains(item, { chatCompletion, userId: "u1" })).length).toBeGreaterThan(0);   // provider failure: paragraph fallback
    expect(chatCompletion.mock.calls[0][0]).toMatchObject({ userId: "u1" });
  });
});
