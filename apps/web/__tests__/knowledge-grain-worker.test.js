// Grain worker (knowledge loop item 7): claims due jobs within the time budget, extracts strict
// grains, embeds them, and completes or fails each job. The SQL contract is proven by
// scripts/test-knowledge-grain-jobs-db.mjs.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { runGrainWorker } from "../app/api/lib/knowledge/grain-worker.js";

const vec = () => Array.from({ length: 1024 }, () => 0.01);
const body = "正文内容足够长，可以抽取事实。".repeat(10);
const jobOf = (n) => ({ user_id: "u", item_id: `i${n}`, revision_id: `r${n}`, lease_token: `t${n}`, title: `T${n}`, body });

function fakeDb(jobs, { cap = 100 } = {}) {
  const queue = [...jobs];
  const calls = [];
  const rpc = vi.fn(async (name, args) => {
    calls.push([name, args]);
    if (name === "knowledge_grain_jobs_claim") return { data: { jobs: queue.splice(0, args.p_limit), used_today: 0, cap }, error: null };
    if (name === "knowledge_grain_job_complete") return { data: { ok: true, state: args.p_outcome, grains: args.p_grains.length }, error: null };
    if (name === "knowledge_grain_job_fail") return { data: { ok: true, state: "queued" }, error: null };
    throw new Error(`unexpected ${name}`);
  });
  return { rpc, calls };
}
const grains = [{ ordinal: 0, kind: "claim", text: "事实一", quote: null }, { ordinal: 1, kind: "data", text: "事实二", quote: "原文" }];
const deps = (over = {}) => ({
  extract: vi.fn(async () => grains),
  embed: vi.fn(async (texts) => texts.map(vec)),
  makeUsage: () => ({ add: vi.fn() }),
  budgetMs: 50_000, concurrency: 3, dailyCap: 500,
  ...over,
});

describe("runGrainWorker", () => {
  it("claims, extracts, embeds and completes each job with its grains", async () => {
    const db = fakeDb([jobOf(1), jobOf(2)]);
    const d = deps();
    const out = await runGrainWorker(db, d);
    expect(out).toEqual({ claimed: 2, done: 2, skipped: 0, retried: 0, deferred: 0, lost: 0 });
    const claim = db.calls.find(([n]) => n === "knowledge_grain_jobs_claim")[1];
    expect(claim).toMatchObject({ p_limit: 3, p_daily_cap: 500 });
    expect(claim.p_lease_seconds).toBeGreaterThanOrEqual(60);
    const done = db.calls.filter(([n]) => n === "knowledge_grain_job_complete").map(([, a]) => a);
    expect(done[0]).toEqual({ p_user: "u", p_item: "i1", p_token: "t1", p_outcome: "done",
      p_grains: [{ kind: "claim", text: "事实一", quote: null, embedding: vec() }, { kind: "data", text: "事实二", quote: "原文", embedding: vec() }] });
    // The job's owner is the billed tenant for extraction and embedding (second-user design §3.5).
    expect(d.extract).toHaveBeenCalledWith({ title: "T1", content: body }, expect.objectContaining({ usage: expect.any(Object), signal: expect.any(AbortSignal), userId: "u" }));
    expect(d.embed).toHaveBeenCalledWith(["事实一", "事实二"], expect.objectContaining({ usage: expect.any(Object), signal: expect.any(AbortSignal), userId: "u" }));
  });

  it("records a short body as skipped without calling the model", async () => {
    const db = fakeDb([{ ...jobOf(1), body: "太短" }]);
    const d = deps({ extract: vi.fn(async () => []) });
    expect(await runGrainWorker(db, d)).toMatchObject({ done: 0, skipped: 1 });
    expect(db.calls.find(([n]) => n === "knowledge_grain_job_complete")[1]).toMatchObject({ p_outcome: "skipped", p_grains: [] });
    expect(d.embed).not.toHaveBeenCalled();
  });

  it("fails the job (retry) on extraction errors, missing vectors and deadline", async () => {
    const db = fakeDb([jobOf(1), jobOf(2), jobOf(3)]);
    const extract = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error("x"), { code: "GRAIN_LLM_FAILED" }))
      .mockResolvedValueOnce(grains)
      .mockRejectedValueOnce(new DOMException("t", "TimeoutError"));
    const embed = vi.fn(async (texts) => texts.map((_, i) => (i === 0 ? vec() : null)));
    expect(await runGrainWorker(db, deps({ extract, embed, concurrency: 1 }))).toMatchObject({ claimed: 3, done: 0, retried: 3 });
    expect(db.calls.filter(([n]) => n === "knowledge_grain_job_fail").map(([, a]) => a.p_code))
      .toEqual(["GRAIN_LLM_FAILED", "GRAIN_EMBEDDING_FAILED", "GRAIN_DEADLINE"]);
  });

  it("counts a lost lease and keeps going", async () => {
    const db = fakeDb([jobOf(1)]);
    db.rpc.mockImplementation(async (name, args) => {
      if (name === "knowledge_grain_jobs_claim") return { data: { jobs: args.p_limit && db.claimed++ === 0 ? [jobOf(1)] : [] }, error: null };
      return { data: { ok: false, code: "GRAIN_LEASE_LOST" }, error: null };
    });
    db.claimed = 0;
    expect(await runGrainWorker(db, deps())).toMatchObject({ claimed: 1, lost: 1 });
  });

  it("keeps at most `concurrency` jobs in flight and refills as slots free", async () => {
    const db = fakeDb([1, 2, 3, 4, 5].map(jobOf));
    let inFlight = 0, peak = 0;
    const extract = vi.fn(async () => { inFlight++; peak = Math.max(peak, inFlight); await new Promise(r => setTimeout(r, 5)); inFlight--; return grains; });
    expect(await runGrainWorker(db, deps({ extract, concurrency: 2 }))).toMatchObject({ claimed: 5, done: 5 });
    expect(peak).toBe(2);
    expect(db.calls.filter(([n]) => n === "knowledge_grain_jobs_claim").every(([, a]) => a.p_limit <= 2)).toBe(true);
  });

  it("keeps claiming when a batch held only discarded candidates", async () => {
    const db = fakeDb([]);
    const answers = [{ jobs: [], discarded: 4 }, { jobs: [jobOf(1)], discarded: 0 }, { jobs: [], discarded: 0 }];
    db.rpc.mockImplementation(async (name, args) => {
      if (name === "knowledge_grain_jobs_claim") return { data: answers.shift(), error: null };
      return { data: { ok: true, state: args.p_outcome || "queued" }, error: null };
    });
    expect(await runGrainWorker(db, deps())).toMatchObject({ claimed: 1, done: 1 });
  });

  it("gives each article its own usage recorder so no paid attempt is dropped", async () => {
    const db = fakeDb([jobOf(1), jobOf(2)]);
    const recorders = [];
    const d = deps({ usage: undefined, makeUsage: () => { const r = { add: vi.fn() }; recorders.push(r); return r; } });
    await runGrainWorker(db, d);
    expect(recorders).toHaveLength(2);
    expect(d.extract.mock.calls.map(([, o]) => o.usage)).toEqual(recorders);
    expect(d.embed.mock.calls.map(([, o]) => o.usage)).toEqual(recorders);
  });

  it("does not claim when the remaining budget cannot fit an article", async () => {
    const db = fakeDb([jobOf(1)]);
    expect(await runGrainWorker(db, deps({ budgetMs: 5_000 }))).toMatchObject({ claimed: 0 });
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("surfaces a claim error", async () => {
    const db = { rpc: vi.fn(async () => ({ data: null, error: { code: "57014" } })) };
    await expect(runGrainWorker(db, deps())).rejects.toMatchObject({ code: "57014" });
  });
});

describe("knowledge-grain-worker route and schedule", () => {
  const route = readFileSync(new URL("../app/api/knowledge-grain-worker/route.js", import.meta.url), "utf8");
  const vercel = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  it("is cron-only, switchable, capped, and refuses without an embedding key", () => {
    expect(route).toMatch(/cronAuth\(request\)/);
    expect(route).toMatch(/KNOWLEDGE_GRAIN_JOBS === "off"/);
    expect(route).toMatch(/KNOWLEDGE_GRAIN_DAILY_CAP/);
    expect(route).toMatch(/providerKey\("openai"\)/);
    expect(route).toMatch(/export const maxDuration = 60/);
  });
  it("runs once per hour on the Hobby plan's daily-cron slots", () => {
    const slots = vercel.crons.filter(c => c.path.startsWith("/api/knowledge-grain-worker"));
    expect(slots).toHaveLength(24);
    expect(new Set(slots.map(c => c.schedule.split(" ")[1])).size).toBe(24);
    expect(slots.every(c => /^\d{1,2} \d{1,2} \* \* \*$/.test(c.schedule))).toBe(true);
  });
});

describe("single grain writer", () => {
  it("saves no longer generate grains inline; the job worker is the only writer", () => {
    const composition = readFileSync(new URL("../app/api/lib/runtime/composition.js", import.meta.url), "utf8");
    expect(composition).not.toMatch(/enrichGrains|extractAndStoreGrains/);
  });
});
