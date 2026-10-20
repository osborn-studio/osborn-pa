// app/api/notion-goals/route.js
// osbornpa.com — Goal Board API
//
// Phase C compatibility shim. When LOCAL_FIRST_CANONICAL=enabled, this route
// reads/writes Supabase canonical tables (Phase C) and best-effort mirrors
// every write into the Notion read-only mirror (ADR-015). When the flag is
// off, the original Notion-only path runs unchanged.
//
// GET  /api/notion-goals           — return all goals (incl. archived)
// POST /api/notion-goals           — create a goal
// PATCH /api/notion-goals?id=xxx   — partial update (id may be Supabase
//                                    uuid OR notion page id)
//
// Auth: ownerAdmin (admin session, INTEGRATION_TOKEN, service_principal:owner_integration with admin role); the
// canonical path acts for resolveUserOrReject's user (401 unresolved, 409 conflict; no owner fallback).

import { NextResponse } from "next/server";
import { waitUntil } from "@vercel/functions";
import { adminGate, getNotion, validateSchema, unauthorized, notionUnavailable } from "../lib/notion";
import { createGoalPatchPayload, createGoalPayload } from "@osborn-pa/sdk";
import { GOALS_REQUIRED_SCHEMA } from "../lib/repositories/notion-goals.js";
import { createGoalService } from "../lib/runtime/composition.js";
import {
  listGoals as listGoalsCanonical,
  createGoal as createGoalCanonical,
  updateGoal as updateGoalCanonical,
  setGoalNotionPageId,
} from "../lib/services/canonical-goals.js";
import { getSupabase } from "../lib/knowledge/supabase.js";
import { isCanonicalEnabled } from "../life/_canonical-flag.js";
import { resolveUserOrReject, rejectResolution, buildScope } from "../lib/auth/resolve-user.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ── Notion mirror (background + 2s timeout) ─────────────────────────────────
const NOTION_MIRROR_TIMEOUT_MS = 2_000;

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => {
      console.warn(`[notion-goals] mirror ${label} timed out after ${ms}ms`);
      resolve(null);
    }, ms)),
  ]);
}

async function mirrorToNotionCreate(payload, supabaseId) {
  await withTimeout((async () => {
    try {
      const n = getNotion("NOTION_GOALS_DATABASE_ID");
      if (!n) return;
      const service = createGoalService();
      const created = await service.create(payload);
      const notionPageId = created?.id;
      if (notionPageId) await setGoalNotionPageId(supabaseId, notionPageId);
    } catch (e) {
      console.warn("[notion-goals] mirror create failed:", e?.message || e);
    }
  })(), NOTION_MIRROR_TIMEOUT_MS, "create");
}

async function mirrorToNotionUpdate(notionPageId, patch) {
  if (!notionPageId) return;
  await withTimeout((async () => {
    try {
      const n = getNotion("NOTION_GOALS_DATABASE_ID");
      if (!n) return;
      const service = createGoalService();
      await service.update(notionPageId, patch);
    } catch (e) {
      console.warn("[notion-goals] mirror update failed:", e?.message || e);
    }
  })(), NOTION_MIRROR_TIMEOUT_MS, "update");
}

// Resolve a request id (which may be Supabase UUID or Notion page ID) into
// the Supabase row's `id` and `notion_page_id`.
async function resolveCanonicalId(reqId) {
  if (!reqId) return null;
  const sb = getSupabase();
  if (UUID_RE.test(reqId)) {
    const { data } = await sb.from("goals").select("id, notion_page_id").eq("id", reqId).maybeSingle();
    if (data) return data;
  }
  // Fall back to lookup by notion_page_id (covers stale frontends still
  // using Notion ids cached pre-cutover).
  const { data } = await sb.from("goals").select("id, notion_page_id").eq("notion_page_id", reqId).maybeSingle();
  return data || null;
}

// ── GET ─────────────────────────────────────────────────────────────────────
export async function GET(request) {
  const gate = await adminGate(request);
  if (!gate.ok) return unauthorized(gate);

  if (isCanonicalEnabled()) {
    const caller = await resolveUserOrReject(request);
    const refused = rejectResolution(caller, unauthorized);
    if (refused) return refused;
    const { userId } = caller;
    try {
      return NextResponse.json(await listGoalsCanonical(buildScope({ userId })));
    } catch (err) {
      console.error("[notion-goals] canonical GET error:", err.message);
      return NextResponse.json({ error: "internal_error", message: err.message }, { status: 500 });
    }
  }

  const n = getNotion("NOTION_GOALS_DATABASE_ID");
  if (!n) return notionUnavailable("Notion 未配置，请检查环境变量");
  const service = createGoalService();

  const missing = await validateSchema(n.client, n.dbId, GOALS_REQUIRED_SCHEMA);
  if (missing.length > 0) {
    console.error("[notion-goals] schema invalid:", missing);
    return NextResponse.json(
      { error: "notion_schema_invalid", message: `Notion 数据库字段不匹配: ${missing.join(", ")}` },
      { status: 503 }
    );
  }

  try {
    return NextResponse.json(await service.list());
  } catch (err) {
    console.error("[notion-goals] GET error:", err.message);
    if (err.status === 401) {
      return NextResponse.json({ error: "notion_unauthorized", message: "Notion token 无效" }, { status: 401 });
    }
    return notionUnavailable();
  }
}

// ── POST ────────────────────────────────────────────────────────────────────
export async function POST(request) {
  const gate = await adminGate(request);
  if (!gate.ok) return unauthorized(gate);

  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体不是合法 JSON" }, { status: 400 });
  }

  let payload;
  try {
    payload = createGoalPayload(body);
  } catch (err) {
    return NextResponse.json({ error: "validation_error", message: err.message }, { status: 400 });
  }

  if (isCanonicalEnabled()) {
    const caller = await resolveUserOrReject(request);
    const refused = rejectResolution(caller, unauthorized);
    if (refused) return refused;
    const { userId } = caller;
    try {
      const wire = {
        text: payload.text,
        column: payload.column,
        clientColumnIntent: body.clientColumnIntent,
        status: payload.status,
        source: payload.source,
        note: payload.note,
      };
      const created = await createGoalCanonical(wire, buildScope({ userId }));
      // Best-effort Notion mirror (ADR-015 — keep Notion as a read-only mirror).
      waitUntil(mirrorToNotionCreate(payload, created.id));
      return NextResponse.json(created, { status: 201 });
    } catch (err) {
      console.error("[notion-goals] canonical POST error:", err.message);
      return NextResponse.json(
        { error: "internal_error", message: err.message },
        { status: err.statusCode || 500 },
      );
    }
  }

  // Legacy Notion-only path.
  const n = getNotion("NOTION_GOALS_DATABASE_ID");
  if (!n) return notionUnavailable("Notion 未配置，请检查环境变量");
  const service = createGoalService();

  try {
    return NextResponse.json(await service.create(payload), { status: 201 });
  } catch (err) {
    console.error("[notion-goals] POST error:", err.message);
    return notionUnavailable("保存失败，请重试");
  }
}

// ── PATCH ───────────────────────────────────────────────────────────────────
export async function PATCH(request) {
  const gate = await adminGate(request);
  if (!gate.ok) return unauthorized(gate);

  const { searchParams } = new URL(request.url);
  const reqId = searchParams.get("id");
  if (!reqId) {
    return NextResponse.json({ error: "validation_error", message: "缺少 id 参数" }, { status: 400 });
  }

  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体不是合法 JSON" }, { status: 400 });
  }

  let payload;
  try {
    payload = createGoalPatchPayload(body);
  } catch (err) {
    return NextResponse.json({ error: "validation_error", message: err.message }, { status: 400 });
  }

  if (isCanonicalEnabled()) {
    const caller = await resolveUserOrReject(request);
    const refused = rejectResolution(caller, unauthorized);
    if (refused) return refused;
    const { userId } = caller;
    try {
      const resolved = await resolveCanonicalId(reqId);
      if (!resolved) {
        return NextResponse.json({ error: "not_found", message: "目标不存在" }, { status: 404 });
      }
      const updated = await updateGoalCanonical(resolved.id, body, buildScope({ userId }));
      // Best-effort Notion mirror.
      waitUntil(mirrorToNotionUpdate(resolved.notion_page_id, payload));
      return NextResponse.json(updated);
    } catch (err) {
      console.error("[notion-goals] canonical PATCH error:", err.message, "id:", reqId);
      return NextResponse.json(
        { error: "internal_error", message: err.message },
        { status: err.statusCode || 500 },
      );
    }
  }

  // Legacy Notion-only path.
  const n = getNotion("NOTION_GOALS_DATABASE_ID");
  if (!n) return notionUnavailable("Notion 未配置，请检查环境变量");
  const service = createGoalService();

  try {
    const result = await service.update(reqId, payload);
    if (result?.statusCode === 400) {
      return NextResponse.json({ error: "validation_error", message: result.error }, { status: 400 });
    }
    return NextResponse.json(result);
  } catch (err) {
    console.error("[notion-goals] PATCH error:", err.message, "pageId:", reqId);
    if (err.status === 404) {
      return NextResponse.json({ error: "not_found", message: "目标不存在" }, { status: 404 });
    }
    return notionUnavailable("更新失败，请重试");
  }
}
