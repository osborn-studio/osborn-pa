// app/api/api-token/whoami/route.js — GET: who does this personal api_token belong to?
// Second-user phase 2 §3.1/§4: the IMA connector binds its profile to the tenant with this call.
// Accepts ONLY an `Authorization: Bearer <api_token>` (any kind); a session, a legacy bearer or no
// credential is 401. Returns exactly { user_id, kind, label, token_id } — nothing else.
import { NextResponse } from "next/server";
import { isTokenShape, resolveApiToken } from "../../lib/auth/api-token.js";
import { getServiceSupabase } from "../../lib/knowledge/supabase.js";

export const dynamic = "force-dynamic";

const HEADERS = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const unauthorized = () => NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: HEADERS });

export async function GET(request) {
  const m = (request.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i);
  const tok = m ? m[1].trim() : null;
  if (!isTokenShape(tok)) return unauthorized();
  let db;
  let token;
  try {
    db = getServiceSupabase();
    token = await resolveApiToken(db, tok);
  } catch {
    return unauthorized();
  }
  if (!token.ok) return unauthorized();
  let label = null;
  try {
    const { data } = (await db.from("api_tokens").select("label, name").eq("id", token.id).maybeSingle()) ?? {};
    label = data?.label ?? data?.name ?? null;
  } catch { /* label is best effort */ }
  return NextResponse.json({ user_id: token.userId, kind: token.kind, label, token_id: token.id }, { headers: HEADERS });
}
