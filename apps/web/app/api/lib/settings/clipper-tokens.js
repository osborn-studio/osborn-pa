// app/api/lib/settings/clipper-tokens.js — personal clipper credentials handler (second-user design
// §3.1 api_tokens / §3.3 "/settings/clipper", plan P0-c).
//
// Session-only, same-origin. The database stores sha256(token); the plaintext exists only in the
// POST response that issued it (issue_api_token, SECURITY DEFINER, auth.uid() owns the row).
//   GET    → the signed-in user's active tokens of ?kind= (clipper by default, or ima_connector / agent),
//            metadata only (id, label, created, last used; agent tokens also scopes, expires_at and the
//            number of gateway calls in the last 7 days)
//   POST   → { label, kind? } issue one token (kind clipper|ima_connector|agent); returns the plaintext ONCE.
//            `agent` also needs { scopes: [...], expires_in_days: 1..90 } (agent gateway spec §3.1 / §5); the
//            other kinds refuse both fields.
//   DELETE → { id } revoke one token (revoke_api_token)
// A personal token never resolves to anyone but its owner, so nothing here takes a user id from
// the request body; the X-PA-Expected-Principal header only guards against a stale page acting for
// a different signed-in account.

import { resolveAuthorizedUser } from "../auth/resolve-user.js";
import { getServerSupabase } from "../../../../lib/supabase/server.js";
import { AGENT_SCOPES, issueApiToken } from "../auth/api-token.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const principalOf = (value) => (typeof value === "string" && UUID.test(value) ? value.toLowerCase() : null);
const MAX_BODY_BYTES = 4096;
/** The kinds this handler may issue and list (phase 2 §3.2; `agent` since the agent gateway); `bot` tokens are not issued here. */
export const MANAGED_KINDS = Object.freeze(['clipper', 'ima_connector', 'agent']);
const kindOf = (value) => (value === undefined || value === null ? 'clipper' : MANAGED_KINDS.includes(value) ? value : null);

function json(data, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
}
const failure = (code, status) => json({ ok: false, error: { code } }, status);

async function readJson(request) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") return null;
  const text = await request.text();
  if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) return null;
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function sameOrigin(request) {
  try { return request.headers.get("Origin") === new URL(request.url).origin; } catch { return false; }
}

/** The public app origin the bookmarklet loads /clipper.js from; configured, else the request's. */
export function clipperAppUrl(request, env = process.env) {
  const configured = env.APP_URL?.trim().replace(/\/$/, "");
  if (configured) return configured;
  try { return new URL(request.url).origin; } catch { return ""; }
}

/** Scopes + expiry for an agent token from the POST body, or null when anything about them is off. */
function agentIssueOptions(body) {
  const { scopes, expires_in_days: days } = body;
  if (!Array.isArray(scopes) || scopes.length < 1 || scopes.length > 16 || !scopes.every((scope) => AGENT_SCOPES.includes(scope))) return null;
  if (!Number.isInteger(days) || days < 1 || days > 90) return null;
  return { scopes: [...new Set(scopes)], expiresInSeconds: days * 86400 };
}

const defaultResolveUser = (request) => resolveAuthorizedUser(request, { integrationToken: null, checkSession: true });

export function createClipperTokensHandler({ resolveUser = defaultResolveUser, getSessionDb = getServerSupabase, env = () => process.env, now = () => Date.now() } = {}) {
  async function gate(request, mutation) {
    let identity;
    try { identity = await resolveUser(request); } catch { return { error: failure("UNAUTHORIZED", 401) }; }
    const user = identity?.source === "session" ? principalOf(identity.userId) : null;
    if (!user) return { error: failure("UNAUTHORIZED", 401) };
    if (mutation) {
      if (!sameOrigin(request)) return { error: failure("ORIGIN_REJECTED", 403) };
      if (principalOf(request.headers.get("X-PA-Expected-Principal")) !== user) return { error: failure("PRINCIPAL_MISMATCH", 409) };
    }
    return { user };
  }

  // Gateway calls per agent token in the last 7 days (own rows through RLS; a count that fails is null, never an error).
  async function callsLast7Days(db, user, tokenId) {
    try {
      const since = new Date(now() - 7 * 86400000).toISOString();
      const { count, error } = await db.from("agent_call_log").select("id", { count: "exact", head: true }).eq("user_id", user).eq("token_id", tokenId).gte("created_at", since);
      return error || !Number.isSafeInteger(count) ? null : count;
    } catch {
      return null;
    }
  }

  async function list(db, user, kind) {
    // Only agent tokens read scopes / expires_at: the other kinds keep their exact query and shape.
    const isAgent = kind === "agent";
    const { data, error } = await db
      .from("api_tokens")
      .select(isAgent ? "id, kind, name, label, created_at, last_used_at, scopes, expires_at" : "id, kind, name, label, created_at, last_used_at")
      .eq("user_id", user)
      .eq("kind", kind)
      .is("revoked_at", null)
      .order("created_at", { ascending: false });
    if (error) throw error;
    const rows = (data ?? []).map((row) => ({
      id: row.id, kind: row.kind, label: row.label ?? row.name ?? null, created_at: row.created_at, last_used_at: row.last_used_at ?? null,
      ...(isAgent ? { scopes: Array.isArray(row.scopes) ? row.scopes : [], expires_at: row.expires_at ?? null } : {}),
    }));
    if (!isAgent) return rows;
    return Promise.all(rows.map(async (row) => ({ ...row, calls_7d: await callsLast7Days(db, user, row.id) })));
  }

  return {
    GET: async (request) => {
      const { user, error } = await gate(request, false);
      if (error) return error;
      let kind;
      try { kind = kindOf(new URL(request.url).searchParams.get("kind")); } catch { kind = null; }
      if (!kind) return failure("INVALID_INPUT", 400);
      try {
        const tokens = await list(await getSessionDb(), user, kind);
        return json({ ok: true, principal: user, app_url: clipperAppUrl(request, env()), tokens });
      } catch {
        return failure("TEMPORARILY_UNAVAILABLE", 503);
      }
    },
    POST: async (request) => {
      const { user, error } = await gate(request, true);
      if (error) return error;
      const body = await readJson(request);
      if (!body || (body.label !== undefined && body.label !== null && typeof body.label !== "string")) return failure("INVALID_INPUT", 400);
      const kind = kindOf(body.kind);
      if (!kind) return failure("INVALID_INPUT", 400);
      let options;
      if (kind === "agent") {
        options = agentIssueOptions(body);
        if (!options) return failure("INVALID_INPUT", 400);
      } else if (body.scopes !== undefined || body.expires_in_days !== undefined) {
        return failure("INVALID_INPUT", 400);
      }
      const label = typeof body.label === "string" ? body.label.trim().slice(0, 80) || null : null;
      let issued;
      try { issued = await issueApiToken(await getSessionDb(), kind, label, options); } catch { return failure("TEMPORARILY_UNAVAILABLE", 503); }
      if (!issued.ok) return failure(issued.code, issued.code === "TOKEN_LIMIT" ? 409 : 503);
      // The only place the plaintext ever leaves the server.
      return json({ ok: true, principal: user, app_url: clipperAppUrl(request, env()),
        issued: { id: issued.id, kind: issued.kind, label: issued.label, created_at: issued.createdAt, token: issued.token,
          ...(kind === "agent" ? { scopes: issued.scopes, expires_at: issued.expiresAt } : {}) } });
    },
    DELETE: async (request) => {
      const { user, error } = await gate(request, true);
      if (error) return error;
      const body = await readJson(request);
      if (!body || !principalOf(body.id)) return failure("INVALID_INPUT", 400);
      try {
        const { data, error: rpcError } = await (await getSessionDb()).rpc("revoke_api_token", { p_id: body.id });
        if (rpcError || !data || typeof data !== "object") return failure("TEMPORARILY_UNAVAILABLE", 503);
        if (data.ok !== true) return failure(typeof data.code === "string" ? data.code : "NOT_FOUND", 404);
        return json({ ok: true, principal: user, revoked: { id: data.id, revoked_at: data.revoked_at ?? null } });
      } catch {
        return failure("TEMPORARILY_UNAVAILABLE", 503);
      }
    },
  };
}
