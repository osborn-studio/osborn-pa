// POST /api/knowledge-outcome (knowledge loop item 9): the owner's before/after reading labels and
// the calibration report. Only a signed-in session (same-origin) or the private integration token
// may act; the public inbox token, cron and owner fallback are refused. Bounded JSON, validated
// actions, stable error codes; all writes go through the service-only knowledge_reading_outcome RPC.
import { resolveAuthorizedUser } from "../auth/resolve-user.js";
import { getServiceSupabase } from "./supabase.js";
import { isUUID, readBoundedJson, readerError, readerResponse } from "./reader-api.js";
import { buildOutcomeReport } from "./outcome-report.js";

const ALLOWED_SOURCES = new Set(["session", "integration_token"]);
const BEFORE = new Set(["worth_reading", "skim", "skip"]);
const AFTER = new Set(["useful", "neutral", "not_useful"]);
const FLAGS = new Set(["changed_view", "action_taken"]);

function command(body) {
  const action = body?.action;
  if (action === "report") return { action: "list", input: {} };
  if (!["get", "before", "after"].includes(action) || !isUUID(body.saved_id)) return null;
  if (action === "get") return { action, input: { saved_id: body.saved_id } };
  if (action === "before") {
    if (!BEFORE.has(body.label) || typeof body.blind !== "boolean") return null;
    return { action, input: { saved_id: body.saved_id, label: body.label, blind: body.blind } };
  }
  const flags = body.flags ?? [];
  if (!AFTER.has(body.label) || !Array.isArray(flags) || flags.length > 2 || flags.some((f) => !FLAGS.has(f))) return null;
  return { action, input: { saved_id: body.saved_id, label: body.label, flags } };
}

export function createOutcomeHandler({ resolveUser = resolveAuthorizedUser, getDatabase = getServiceSupabase } = {}) {
  return async (request) => {
    const identity = await resolveUser(request).catch(() => ({ userId: null, source: null }));
    if (!identity?.userId || !ALLOWED_SOURCES.has(identity.source)) return readerError("UNAUTHORIZED", 401);
    if (identity.source === "session" && request.headers.get("origin") !== new URL(request.url).origin) {
      return readerError("ORIGIN_REJECTED", 403);
    }
    let body;
    try {
      body = await readBoundedJson(request, 4096);
    } catch (error) {
      return readerError(error?.status === 413 ? "BODY_TOO_LARGE" : "INVALID_JSON", error?.status === 413 ? 413 : 400);
    }
    const cmd = command(body);
    if (!cmd) return readerError("INVALID_INPUT", 400);
    let result;
    try {
      result = await getDatabase().rpc("knowledge_reading_outcome", { p_user: identity.userId, p_action: cmd.action, p_input: cmd.input });
    } catch {
      return readerError("OUTCOME_UNAVAILABLE", 503);
    }
    const { data, error } = result || {};
    if (error) return error.code === "22023" ? readerError("INVALID_INPUT", 400) : readerError("OUTCOME_UNAVAILABLE", 503);
    if (cmd.action === "list") return readerResponse({ report: buildOutcomeReport(Array.isArray(data) ? data : []) });
    if (data?.ok === false) {
      return data.code === "NOT_FOUND" ? readerError("NOT_FOUND", 404)
        : data.code === "OUTCOME_BEFORE_IMMUTABLE" ? readerError("OUTCOME_BEFORE_IMMUTABLE", 409)
        : readerError("OUTCOME_UNAVAILABLE", 503);
    }
    return readerResponse(data);
  };
}
