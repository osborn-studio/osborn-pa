// GET /api/knowledge-grain-worker — cron-only grain + embedding job worker (knowledge loop item 7).
// Off switch: KNOWLEDGE_GRAIN_JOBS=off. Daily attempt cap: KNOWLEDGE_GRAIN_DAILY_CAP (default 500);
// per-user daily cap: KNOWLEDGE_GRAIN_USER_DAILY_CAP (default 200), claims round-robin across users.
// Runs on 24 daily slots from vercel.json (the Hobby plan allows one run per cron per day).
import { cronAuth } from "../lib/notion.js";
import { getServiceSupabase } from "../lib/knowledge/supabase.js";
import { providerKey } from "../lib/llm/providers.js";
import { runGrainWorker } from "../lib/knowledge/grain-worker.js";

export const maxDuration = 60;
const reply = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

function dailyCap(value, fallback = 500) {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 && n <= 5000 ? n : null;
}

export async function GET(request) {
  if (!cronAuth(request)) return reply({ error: "unauthorized" }, 401);
  if (process.env.KNOWLEDGE_GRAIN_JOBS === "off") return reply({ ok: true, status: "disabled" });
  const cap = dailyCap(process.env.KNOWLEDGE_GRAIN_DAILY_CAP);
  const userCap = dailyCap(process.env.KNOWLEDGE_GRAIN_USER_DAILY_CAP, 200);
  if (cap === null || userCap === null) return reply({ ok: false, error: "grain_cap_invalid" }, 503);
  // Without the embedding key every article would fail after a paid extraction: do not claim.
  if (!providerKey("openai")) return reply({ ok: false, error: "embedding_unconfigured" }, 503);
  try {
    const stats = await runGrainWorker(getServiceSupabase(), { dailyCap: cap, userDailyCap: userCap, budgetMs: 50_000, concurrency: 3 });
    return reply({ ok: true, ...stats });
  } catch {
    return reply({ ok: false, error: "grain_worker_unavailable" }, 503);
  }
}
