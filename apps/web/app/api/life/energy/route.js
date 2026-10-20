// app/api/life/energy/route.js — Phase 2 Energy 模块 API（blueprint v2 §7）。
// GET  /api/life/energy?date=YYYY-MM-DD | ?from=&to=
// POST /api/life/energy { date, slot?, kind, value, note? }   (upsert)
// DELETE /api/life/energy?id=<uuid>
//
// Greenfield 模块：无 LOCAL_FIRST_CANONICAL 门（那是 legacy 迁移的保护），
// 私人 Life OS 数据只接受 owner session 或私有集成令牌。

import { NextResponse } from "next/server";
import { adminGate, unauthorized } from "../../lib/notion";
import { resolveUserIdOrOwner } from "../../lib/auth/resolve-user.js";
import { recordAudit } from "../../lib/audit.js";
import {
  listEnergyEntries,
  upsertEnergyEntry,
  deleteEnergyEntry,
} from "../../lib/services/energy.js";

function errResponse(err) {
  const status = err.statusCode || 500;
  return NextResponse.json(
    { error: status === 500 ? "internal_error" : "bad_request", message: err.message },
    { status },
  );
}

export async function GET(request) {
  const gate = await adminGate(request);
  if (!gate.ok) return unauthorized(gate);
  try {
    const { userId } = await resolveUserIdOrOwner(request);
    const { searchParams } = new URL(request.url);
    const entries = await listEnergyEntries(
      {
        date: searchParams.get("date") || undefined,
        from: searchParams.get("from") || undefined,
        to: searchParams.get("to") || undefined,
      },
      { userId },
    );
    return NextResponse.json(entries);
  } catch (err) {
    return errResponse(err);
  }
}

export async function POST(request) {
  const gate = await adminGate(request);
  if (!gate.ok) return unauthorized(gate);
  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  try {
    const { userId } = await resolveUserIdOrOwner(request);
    const entry = await upsertEnergyEntry(body, { userId });
    await recordAudit({ userId, event: "energy.upserted", payload: { id: entry.id, date: entry.date, kind: entry.kind } });
    return NextResponse.json(entry, { status: 201 });
  } catch (err) {
    return errResponse(err);
  }
}

export async function DELETE(request) {
  const gate = await adminGate(request);
  if (!gate.ok) return unauthorized(gate);
  try {
    const { userId } = await resolveUserIdOrOwner(request);
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    const out = await deleteEnergyEntry(id, { userId });
    await recordAudit({ userId, event: "energy.deleted", payload: { id } });
    return NextResponse.json(out);
  } catch (err) {
    return errResponse(err);
  }
}
