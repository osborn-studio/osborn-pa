// app/api/notion-schedule/route.js
// osbornpa.com — Schedule API
//
// Phase C compatibility shim. When LOCAL_FIRST_CANONICAL=enabled, this route
// reads/writes Supabase canonical `calendar_events` and best-effort mirrors
// every write into the Notion read-only mirror (ADR-015). When the flag is
// off, the original Notion-only path runs unchanged.
//
// GET   /api/notion-schedule?date=YYYY-MM-DD
// GET   /api/notion-schedule?from=YYYY-MM-DD&to=YYYY-MM-DD
// POST  /api/notion-schedule
// PATCH /api/notion-schedule?id=xxx  — id may be Supabase uuid OR Notion page id
//
// Auth: ownerAdmin (admin session, INTEGRATION_TOKEN, service_principal:owner_integration with admin role); the
// canonical path acts for resolveUserOrReject's user (401 unresolved, 409 conflict; no owner fallback).

import { NextResponse } from "next/server";
import { adminGate, getNotion, validateSchema, unauthorized, notionUnavailable } from "../lib/notion";
import { createSchedulePatchPayload, createSchedulePayload } from "@osborn-pa/sdk";
import { SCHEDULE_REQUIRED_SCHEMA } from "../lib/repositories/notion-schedule.js";
import { createScheduleService } from "../lib/runtime/composition.js";
import {
  listScheduleItems as listScheduleCanonical,
  createScheduleItem as createScheduleCanonical,
  updateScheduleItem as updateScheduleCanonical,
  setScheduleNotionPageId,
  deleteScheduleItem as deleteScheduleCanonical,
  getScheduleNotionPageId,
} from "../lib/services/canonical-schedule.js";
import { getSupabase } from "../lib/knowledge/supabase.js";
import { isCanonicalEnabled } from "../life/_canonical-flag.js";
import { resolveUserOrReject, rejectResolution, buildScope } from "../lib/auth/resolve-user.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Synchronous mirror with 2s timeout — Vercel serverless kills fire-and-forget.
const NOTION_MIRROR_TIMEOUT_MS = 2_000;

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => {
      console.warn(`[notion-schedule] mirror ${label} timed out after ${ms}ms`);
      resolve(null);
    }, ms)),
  ]);
}

async function mirrorScheduleCreate(payload, supabaseId) {
  await withTimeout((async () => {
    try {
      const n = getNotion("NOTION_SCHEDULE_DATABASE_ID");
      if (!n) return;
      const service = createScheduleService();
      const created = await service.create(payload);
      const notionPageId = created?.id;
      if (notionPageId) await setScheduleNotionPageId(supabaseId, notionPageId);
    } catch (e) {
      console.warn("[notion-schedule] mirror create failed:", e?.message || e);
    }
  })(), NOTION_MIRROR_TIMEOUT_MS, "create");
}

async function mirrorScheduleUpdate(notionPageId, patch) {
  if (!notionPageId) return;
  await withTimeout((async () => {
    try {
      const n = getNotion("NOTION_SCHEDULE_DATABASE_ID");
      if (!n) return;
      const service = createScheduleService();
      await service.update(notionPageId, patch);
    } catch (e) {
      console.warn("[notion-schedule] mirror update failed:", e?.message || e);
    }
  })(), NOTION_MIRROR_TIMEOUT_MS, "update");
}

async function resolveCanonicalScheduleId(reqId) {
  if (!reqId) return null;
  const sb = getSupabase();
  if (UUID_RE.test(reqId)) {
    const { data } = await sb
      .from("calendar_events")
      .select("id, notion_page_id")
      .eq("id", reqId)
      .maybeSingle();
    if (data) return data;
  }
  const { data } = await sb
    .from("calendar_events")
    .select("id, notion_page_id")
    .eq("notion_page_id", reqId)
    .maybeSingle();
  return data || null;
}

// ── GET ─────────────────────────────────────────────────────────────────────
export async function GET(request) {
  const gate = await adminGate(request);
  if (!gate.ok) return unauthorized(gate);
  const { searchParams } = new URL(request.url);
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  const date = searchParams.get("date");

  if (isCanonicalEnabled()) {
    const caller = await resolveUserOrReject(request);
    const refused = rejectResolution(caller, unauthorized);
    if (refused) return refused;
    const { userId } = caller;
    try {
      return NextResponse.json(await listScheduleCanonical({ date, from, to }, buildScope({ userId })));
    } catch (err) {
      console.error("[notion-schedule] canonical GET error:", err.message);
      return NextResponse.json({ error: "internal_error", message: err.message }, { status: 500 });
    }
  }

  const n = getNotion("NOTION_SCHEDULE_DATABASE_ID");
  if (!n) return notionUnavailable("Notion Schedule DB 未配置，请检查 NOTION_SCHEDULE_DATABASE_ID");
  const service = createScheduleService();

  const missing = await validateSchema(n.client, n.dbId, SCHEDULE_REQUIRED_SCHEMA);
  if (missing.length > 0) {
    console.error("[notion-schedule] schema invalid:", missing);
    return NextResponse.json(
      { error: "notion_schema_invalid", message: `Notion Schedule DB 字段不匹配: ${missing.join(", ")}` },
      { status: 503 }
    );
  }

  try {
    return NextResponse.json(await service.list({ date, from, to }));
  } catch (err) {
    console.error("[notion-schedule] GET error:", err.message);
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
    payload = createSchedulePayload(body);
  } catch (err) {
    return NextResponse.json({ error: "validation_error", message: err.message }, { status: 400 });
  }

  if (isCanonicalEnabled()) {
    const caller = await resolveUserOrReject(request);
    const refused = rejectResolution(caller, unauthorized);
    if (refused) return refused;
    const { userId } = caller;
    try {
      const created = await createScheduleCanonical(body, buildScope({ userId }));
      await mirrorScheduleCreate(payload, created.id);
      return NextResponse.json(created, { status: 201 });
    } catch (err) {
      console.error("[notion-schedule] canonical POST error:", err.message);
      return NextResponse.json(
        { error: "internal_error", message: err.message },
        { status: err.statusCode || 500 },
      );
    }
  }

  const n = getNotion("NOTION_SCHEDULE_DATABASE_ID");
  if (!n) return notionUnavailable("Notion Schedule DB 未配置");
  const service = createScheduleService();

  try {
    return NextResponse.json(await service.create(payload), { status: 201 });
  } catch (err) {
    console.error("[notion-schedule] POST error:", err.message);
    return notionUnavailable("保存日程失败，请重试");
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
    payload = createSchedulePatchPayload(body);
  } catch (err) {
    return NextResponse.json({ error: "validation_error", message: err.message }, { status: 400 });
  }

  if (isCanonicalEnabled()) {
    const caller = await resolveUserOrReject(request);
    const refused = rejectResolution(caller, unauthorized);
    if (refused) return refused;
    const { userId } = caller;
    try {
      const resolved = await resolveCanonicalScheduleId(reqId);
      if (!resolved) {
        return NextResponse.json({ error: "not_found", message: "日程不存在" }, { status: 404 });
      }
      const updated = await updateScheduleCanonical(resolved.id, body, buildScope({ userId }));
      await mirrorScheduleUpdate(resolved.notion_page_id, payload);
      return NextResponse.json(updated);
    } catch (err) {
      console.error("[notion-schedule] canonical PATCH error:", err.message, "id:", reqId);
      return NextResponse.json(
        { error: "internal_error", message: err.message },
        { status: err.statusCode || 500 },
      );
    }
  }

  const n = getNotion("NOTION_SCHEDULE_DATABASE_ID");
  if (!n) return notionUnavailable("Notion Schedule DB 未配置");
  const service = createScheduleService();

  try {
    const result = await service.update(reqId, payload);
    if (result?.statusCode === 400) {
      return NextResponse.json({ error: "validation_error", message: result.error }, { status: 400 });
    }
    return NextResponse.json(result);
  } catch (err) {
    console.error("[notion-schedule] PATCH error:", err.message, "pageId:", reqId);
    if (err.status === 404) {
      return NextResponse.json({ error: "not_found", message: "日程不存在" }, { status: 404 });
    }
    return notionUnavailable("更新失败，请重试");
  }
}

// ── DELETE — 2026-05-13 added for the "schedule event overflow menu" ─────────
// Behaviour:
//   * If LOCAL_FIRST_CANONICAL=enabled → hard-delete from Supabase
//     calendar_events, then best-effort archive the Notion mirror page.
//   * Otherwise → archive the Notion page directly via repo.remove().
//   * Returns 404 when the row/page is unknown.
//   * Auth: same as the rest of the route.
export async function DELETE(request) {
  const gate = await adminGate(request);
  if (!gate.ok) return unauthorized(gate);
  const { searchParams } = new URL(request.url);
  const reqId = searchParams.get("id");
  if (!reqId) {
    return NextResponse.json({ error: "missing_id" }, { status: 400 });
  }

  if (isCanonicalEnabled()) {
    const caller = await resolveUserOrReject(request);
    const refused = rejectResolution(caller, unauthorized);
    if (refused) return refused;
    const { userId } = caller;
    try {
      const resolved = await resolveCanonicalScheduleId(reqId);
      const supabaseId = resolved?.id || (UUID_RE.test(reqId) ? reqId : null);
      if (!supabaseId) {
        return NextResponse.json({ error: "not_found" }, { status: 404 });
      }
      const notionPageId = resolved?.notion_page_id
        || (UUID_RE.test(reqId) ? await getScheduleNotionPageId(supabaseId) : reqId);
      await deleteScheduleCanonical(supabaseId, buildScope({ userId }));
      if (notionPageId) {
        await withTimeout((async () => {
          try {
            const n = getNotion("NOTION_SCHEDULE_DATABASE_ID");
            if (!n) return;
            await n.client.pages.update({ page_id: notionPageId, archived: true });
          } catch (e) {
            console.warn("[notion-schedule] mirror archive failed:", e?.message || e);
          }
        })(), NOTION_MIRROR_TIMEOUT_MS, "archive");
      }
      return NextResponse.json({ ok: true });
    } catch (err) {
      console.error("[notion-schedule] canonical DELETE error:", err.message, "id:", reqId);
      return NextResponse.json(
        { error: "internal_error", message: err.message },
        { status: err.statusCode || 500 },
      );
    }
  }

  // Notion-only fallback path (flag off).
  const n = getNotion("NOTION_SCHEDULE_DATABASE_ID");
  if (!n) return notionUnavailable("Notion Schedule DB 未配置");
  try {
    await n.client.pages.update({ page_id: reqId, archived: true });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[notion-schedule] DELETE error:", err.message, "pageId:", reqId);
    if (err.status === 404) {
      return NextResponse.json({ error: "not_found", message: "日程不存在" }, { status: 404 });
    }
    return notionUnavailable("删除失败，请重试");
  }
}
