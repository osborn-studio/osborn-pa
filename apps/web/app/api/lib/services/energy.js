// app/api/lib/services/energy.js — Phase 2 Energy 模块数据服务
// （blueprint v2 §6/§7）。表：energy_entries（migration 20260704090000）。
//
// 与 canonical-goals/schedule 的 scope 约定不同：这是 greenfield 模块，
// 没有单租户过渡包袱 — 读写一律要求 userId，无全局读路径。

import { getSupabase } from "../knowledge/supabase.js";

import { isEnergyValue } from "../../../../lib/data-domains.js";

export const ENERGY_KINDS = ["energy", "mood", "focus"];

function requireUserId(scope) {
  if (!scope?.userId) {
    const err = new Error("userId required");
    err.statusCode = 401;
    throw err;
  }
  return scope.userId;
}

export function rowToWireFormat(row) {
  return {
    id: row.id,
    date: row.date,
    slot: row.slot,
    kind: row.kind,
    value: row.value,
    note: row.note || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** GET — entries for a single date or a from/to range (inclusive). */
export async function listEnergyEntries({ date, from, to } = {}, scope = {}) {
  const userId = requireUserId(scope);
  const sb = getSupabase();
  let q = sb.from("energy_entries").select("*").eq("user_id", userId);
  if (date) q = q.eq("date", date);
  else if (from && to) q = q.gte("date", from).lte("date", to);
  q = q.order("date", { ascending: true }).order("slot", { ascending: true });
  const { data, error } = await q;
  if (error) throw new Error(`supabase: ${error.message}`);
  return (data || []).map(rowToWireFormat);
}

/**
 * POST — upsert one reading on the (user_id, date, slot, kind) key.
 * Payload: { date, slot?, kind, value, note? }, value 0–10.
 */
export async function upsertEnergyEntry(payload, scope = {}) {
  const userId = requireUserId(scope);
  const { date, slot = "day", kind, value, note } = payload || {};
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const err = new Error("date (YYYY-MM-DD) is required");
    err.statusCode = 400;
    throw err;
  }
  if (!ENERGY_KINDS.includes(kind)) {
    const err = new Error(`kind must be one of: ${ENERGY_KINDS.join(", ")}`);
    err.statusCode = 400;
    throw err;
  }
  const v = value;
  if (!isEnergyValue(v)) {
    const err = new Error("value must be an integer 0–10");
    err.statusCode = 400;
    throw err;
  }
  const sb = getSupabase();
  const { data, error } = await sb
    .from("energy_entries")
    .upsert(
      { user_id: userId, date, slot, kind, value: v, note: note || null, updated_at: new Date().toISOString() },
      { onConflict: "user_id,date,slot,kind" },
    )
    .select("*")
    .single();
  if (error) throw new Error(`supabase: ${error.message}`);
  return rowToWireFormat(data);
}

/** DELETE — remove one reading by id (scoped). */
export async function deleteEnergyEntry(id, scope = {}) {
  const userId = requireUserId(scope);
  if (!id) {
    const err = new Error("id required");
    err.statusCode = 400;
    throw err;
  }
  const sb = getSupabase();
  const { error } = await sb.from("energy_entries").delete().eq("id", id).eq("user_id", userId);
  if (error) throw new Error(`supabase: ${error.message}`);
  return { ok: true };
}
