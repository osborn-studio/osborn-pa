// Grain job worker (knowledge loop item 7). Drains knowledge_grain_job within a time budget:
// at most `concurrency` articles in flight, claiming as slots free; each article is extracted in
// strict mode, embedded, and completed under its lease, or failed (the database backs off and
// retries). Every paid attempt was counted against the daily cap when it was claimed.
// Spend admission (second-user design §3.5): job.user_id is the billed tenant for extraction
// (llm_text) and embedding. A quota refusal is not a failure: the job is deferred to the next UTC
// day (knowledge_grain_job_defer) and never becomes `failed` for it. A refusal before any paid call
// is recorded as SPEND_DEFERRED (ignored by the daily caps); a refusal after one (a billed
// extraction attempt, or the embedding step) keeps the attempt counted. Either way the article gets
// its retry back and the user's turn in the claim rotation advances.
import { extractGrainsStrict } from "./grain-extract.js";
import { embedBatch } from "./embed.js";
import { usageRecorder } from "../llm/usage.js";

const SPEND_DEFER_CODES = new Set(["SPEND_LIMIT", "SPEND_LIMIT_MISSING"]);
/** Start of the next UTC day: when a 'day' spend window resets. */
export function nextUtcDay(ms) {
  const d = new Date(ms);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)).toISOString();
}

const MIN_START_MS = 20_000;   // do not start an article that cannot finish (LLM + embedding)
const RESERVE_MS = 4_000;      // keep time for the completion/failure RPC

const rpcData = async (db, name, args) => {
  const { data, error } = await db.rpc(name, args);
  if (error) throw error;
  return data;
};

export async function runGrainWorker(db, {
  extract = extractGrainsStrict, embed = embedBatch, makeUsage = usageRecorder, budgetMs = 50_000, concurrency = 3, dailyCap = 500, userDailyCap = null, now = Date.now,
} = {}) {
  const deadline = now() + budgetMs;
  const stats = { claimed: 0, done: 0, skipped: 0, retried: 0, deferred: 0, lost: 0 };
  const active = new Set();
  let exhausted = false;

  const settle = async (job, name, extra) => {
    const result = await rpcData(db, name, { p_user: job.user_id, p_item: job.item_id, p_token: job.lease_token, ...extra });
    if (result?.ok !== true) { stats.lost++; return null; }
    return result;
  };
  const fail = async (job, code) => { if (await settle(job, "knowledge_grain_job_fail", { p_code: code })) stats.retried++; };
  const defer = async (job, paid) => { if (await settle(job, "knowledge_grain_job_defer", { p_until: nextUtcDay(now()), p_paid: paid })) stats.deferred++; };

  async function work(job) {
    // One recorder per article (a few rows) so the recorder's row bound can never drop a paid attempt.
    const usage = makeUsage();
    const signal = AbortSignal.timeout(Math.max(1_000, deadline - now() - RESERVE_MS));
    let grains;
    try {
      grains = await extract({ title: job.title, content: job.body }, { signal, usage, userId: job.user_id });
    } catch (error) {
      if (SPEND_DEFER_CODES.has(error?.code)) return defer(job, error.paid === true);
      const timedOut = signal.aborted || error?.name === "TimeoutError" || error?.name === "AbortError";
      return fail(job, timedOut ? "GRAIN_DEADLINE" : /^GRAIN_[A-Z_]+$/.test(error?.code || "") ? error.code : "GRAIN_EXTRACT_FAILED");
    }
    if (grains.length === 0) {
      if (await settle(job, "knowledge_grain_job_complete", { p_outcome: "skipped", p_grains: [] })) stats.skipped++;
      return;
    }
    let vectors;
    try { vectors = await embed(grains.map((g) => g.text), { signal, usage, userId: job.user_id }); }
    catch (error) { return SPEND_DEFER_CODES.has(error?.code) ? defer(job, true) : fail(job, "GRAIN_EMBEDDING_FAILED"); }
    if (!Array.isArray(vectors) || vectors.length !== grains.length || vectors.some((v) => !Array.isArray(v))) {
      return fail(job, signal.aborted ? "GRAIN_DEADLINE" : "GRAIN_EMBEDDING_FAILED");
    }
    const payload = grains.map((g, i) => ({ kind: g.kind, text: g.text, quote: g.quote ?? null, embedding: vectors[i] }));
    if (await settle(job, "knowledge_grain_job_complete", { p_outcome: "done", p_grains: payload })) stats.done++;
  }

  async function fill() {
    while (!exhausted && active.size < concurrency && deadline - now() > MIN_START_MS) {
      const remaining = deadline - now();
      const claimed = await rpcData(db, "knowledge_grain_jobs_claim", {
        p_limit: concurrency - active.size,
        p_lease_seconds: Math.min(300, Math.max(60, Math.ceil(remaining / 1000) + 30)),
        p_daily_cap: dailyCap,
        ...(Number.isSafeInteger(userDailyCap) ? { p_user_daily_cap: userDailyCap } : {}),
      });
      const jobs = Array.isArray(claimed?.jobs) ? claimed.jobs : [];
      if (jobs.length === 0) {
        if (claimed?.discarded > 0) continue;   // only discarded candidates: the queue may still hold work
        exhausted = true; break;
      }
      stats.claimed += jobs.length;
      for (const job of jobs) {
        const task = work(job).catch((error) => { console.error("[grain-worker] settle failed", error?.code || "GRAIN_SETTLE_FAILED"); })
          .finally(() => active.delete(task));
        active.add(task);
      }
    }
  }

  // A claim error stops new work; articles already in flight still settle before it surfaces.
  let claimError = null;
  const refill = () => fill().catch((error) => { claimError ||= error; exhausted = true; });
  await refill();
  while (active.size) {
    await Promise.race(active);
    await refill();
  }
  if (claimError) throw claimError;
  return stats;
}
