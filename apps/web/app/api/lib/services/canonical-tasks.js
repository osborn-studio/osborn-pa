import { getSupabase } from "../knowledge/supabase.js";

const TASK_STATUSES = new Set(["todo", "scheduled", "done", "archived", "cancelled"]);

function requireUser(scope) {
  if (!scope?.userId) {
    const err = new Error("userId required");
    err.statusCode = 401;
    throw err;
  }
  return scope.userId;
}

function invalid(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

export function taskRowToWireFormat(row) {
  return {
    id: row.id,
    title: row.title,
    description: row.description || "",
    dueAt: row.due_at || null,
    scheduledStartAt: row.scheduled_start_at || null,
    scheduledEndAt: row.scheduled_end_at || null,
    status: row.status || "todo",
    source: row.source_channel || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listTasks(query = {}, scope = {}) {
  const userId = requireUser(scope);
  let request = getSupabase().from("tasks").select("*").eq("user_id", userId);
  if (query.status) request = request.eq("status", query.status);
  if (query.from) request = request.gte("due_at", query.from);
  if (query.to) request = request.lte("due_at", query.to);
  const { data, error } = await request.order("due_at", { ascending: true, nullsFirst: false });
  if (error) throw new Error(`supabase: ${error.message}`);
  return (data || []).map(taskRowToWireFormat);
}

export async function createTask(payload, scope = {}) {
  const userId = requireUser(scope);
  if (!payload?.title?.trim()) throw invalid("title is required");
  const status = payload.status || "todo";
  if (!TASK_STATUSES.has(status)) throw invalid("invalid status");
  const { data, error } = await getSupabase()
    .from("tasks")
    .insert({
      user_id: userId,
      title: payload.title.trim(),
      description: payload.description || null,
      due_at: payload.dueAt || null,
      scheduled_start_at: payload.scheduledStartAt || null,
      scheduled_end_at: payload.scheduledEndAt || null,
      status,
      source_channel: payload.source || "web",
    })
    .select("*")
    .single();
  if (error) throw new Error(`supabase: ${error.message}`);
  return taskRowToWireFormat(data);
}

export async function updateTask(id, patch, scope = {}) {
  const userId = requireUser(scope);
  if (!id) throw invalid("id required");
  const row = {};
  if (patch.title !== undefined) {
    if (!patch.title?.trim()) throw invalid("title is required");
    row.title = patch.title.trim();
  }
  if (patch.description !== undefined) row.description = patch.description || null;
  if (patch.dueAt !== undefined) row.due_at = patch.dueAt || null;
  if (patch.scheduledStartAt !== undefined) row.scheduled_start_at = patch.scheduledStartAt || null;
  if (patch.scheduledEndAt !== undefined) row.scheduled_end_at = patch.scheduledEndAt || null;
  if (patch.status !== undefined) {
    if (!TASK_STATUSES.has(patch.status)) throw invalid("invalid status");
    row.status = patch.status;
  }
  if (Object.keys(row).length === 0) throw invalid("no recognized fields to update");

  const { data, error } = await getSupabase()
    .from("tasks")
    .update(row)
    .eq("id", id)
    .eq("user_id", userId)
    .select("*")
    .single();
  if (error?.code === "PGRST116") {
    const err = new Error("not found");
    err.statusCode = 404;
    throw err;
  }
  if (error) throw new Error(`supabase: ${error.message}`);
  return taskRowToWireFormat(data);
}
