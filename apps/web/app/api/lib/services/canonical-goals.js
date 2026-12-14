// app/api/lib/services/canonical-goals.js
// Phase C — Supabase-backed Goal service. Used by both:
//   * /api/life/goals (canonical entry point)
//   * /api/notion-goals (legacy compatibility shim, when LOCAL_FIRST_CANONICAL=enabled)
//
// Wire format mirrors the existing /api/notion-goals output exactly so the
// web UI sees identical shapes regardless of which route serves the request.

import { getSupabase } from "../knowledge/supabase.js";
import { requireUserId } from "../auth/require-user-id.js";
import { GOAL_HORIZONS, GOAL_STATUSES, resolveGoalRollovers } from "@osborn-pa/domain";
import { syncLinkedCompletionInSupabase } from "./completion-sync.js";

const ROLLOVER_POLICIES = new Set(["automatic", "manual", "pinned"]);

/**
 * Trim env-var pollution (trailing whitespace / `\n`) that vercel env pull
 * sometimes leaves on values. The Supabase client otherwise accepts a URL
 * with a stray newline and silently fails.
 */
function getSupabaseClient() {
  return getSupabase();
}

/** Map a goals row from Supabase to the wire format the web UI expects. */
export function rowToWireFormat(row) {
  return {
    id: row.id,
    text: row.title,
    column: row.column_name || "today",
    done: !!row.done,
    doneAt: row.done_at,
    archived: !!row.archived,
    archivedAt: row.archived_at,
    status: row.status || "todo",
    note: row.notes || "",
    targetDate: row.target_date || null,
    dueAt: row.due_at || null,
    timezone: row.timezone || "Asia/Shanghai",
    rolloverPolicy: row.rollover_policy || "automatic",
    priorityScore: row.priority_score == null ? null : Number(row.priority_score),
    priorityReason: row.priority_reason || null,
    pinnedPriority: !!row.pinned_priority,
    parentGoalId: row.parent_goal_id || null,
    scheduledAt: row.scheduled_at || null,
    startAt: row.start_at || null,
    endAt: row.end_at || null,
    color: null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    notionPageId: row.notion_page_id || null,
  };
}

// Phase 3 (design doc 37): every read/write accepts an optional scope
//   { userId, scopeReads }
// - userId      → stamped on inserts so rows carry their owner.
// - scopeReads  → when true, reads + targeted updates add `.eq('user_id')`
//                 so a caller only sees/touches their own rows. buildScope
//                 sets it whenever a user was resolved (P0-b2).

const READ_PAGE_SIZE = 1000;

/**
 * Read-only goal list for callers that must not write (the agent gateway's read tools, spec r7 P1): the user's goals ordered
 * by updated_at desc, mapped through rowToWireFormat. Unlike listGoals it never persists a rollover (no CAS update), so a
 * read-only credential cannot change data by reading. A user is mandatory: this function has no unscoped mode.
 * Rows are fetched in pages (PostgREST caps one response at its max-rows, 1000 by default) so `limit` is honoured beyond it;
 * pagination is stable on (updated_at desc, id).
 * @param {{ userId: string, scopeReads?: boolean }} scope
 * @param {{ limit?: number }} [options] optional row cap (newest first); omitted = every row
 */
export async function listGoalsReadOnly(scope = {}, options = {}) {
  if (typeof scope?.userId !== "string" || !scope.userId) throw new Error("listGoalsReadOnly: userId required");
  const sb = getSupabaseClient();
  const cap = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : Infinity;
  // MCP gets this same ordered, user-scoped slice with the quota debit in one RPC.
  const rows = options.meter ? await options.meter({ limit: cap }) : [];
  let total = null;
  for (let from = 0; !options.meter && rows.length < cap; from = rows.length) {
    const size = Math.min(READ_PAGE_SIZE, cap - rows.length);
    const { data, error, count } = await sb
      .from("goals")
      .select("*", from === 0 ? { count: "exact" } : undefined)
      .eq("user_id", scope.userId)
      .order("updated_at", { ascending: false })
      .order("id", { ascending: true })
      .range(from, from + size - 1);
    if (error) throw new Error(`supabase: ${error.message}`);
    if (from === 0 && Number.isInteger(count)) total = count;
    const page = data || [];
    rows.push(...page);
    if (page.length === 0) break;
    // With a known total the server cap does not matter; without one a short page is the end.
    if (total !== null ? rows.length >= total : page.length < size) break;
  }
  const seen = new Set();
  return rows
    .filter((row) => row.user_id === scope.userId && !seen.has(row.id) && seen.add(row.id))
    .slice(0, cap === Infinity ? undefined : cap)
    .map(rowToWireFormat);
}

/** GET — list goals ordered by updated_at desc, optionally scoped to a user. */
export async function listGoals(scope = {}) {
  const sb = getSupabaseClient();
  let query = sb
    .from("goals")
    .select("*")
    .order("updated_at", { ascending: false });
  if (scope.scopeReads && scope.userId) query = query.eq("user_id", scope.userId);
  const { data, error } = await query;
  if (error) throw new Error(`supabase: ${error.message}`);
  const rows = data || [];
  // Legacy wide reads do not authorize automatic writes to other owners' rows.
  const ownedRows = scope.userId ? rows.filter((row) => row.user_id === scope.userId) : [];
  const originals = new Map(ownedRows.map((row) => [row.id, row]));
  const rollovers = resolveGoalRollovers(ownedRows);
  const refreshed = new Map();
  for (const rollover of rollovers) {
    const version = originals.get(rollover.id).updated_at;
    // Validate the DB timestamp, but pass the original string to CAS unchanged:
    // converting it to a Date/ISO string would discard Postgres microseconds.
    if (typeof version !== "string" ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(version) ||
        !Number.isFinite(Date.parse(version))) {
      throw new Error(`supabase rollover: invalid updated_at for goal ${rollover.id}`);
    }
    const { data: updated, error: rolloverError } = await sb
      .from("goals")
      .update({ column_name: rollover.to })
      .eq("id", rollover.id)
      .eq("user_id", scope.userId)
      .eq("updated_at", version)
      .select("*")
      .maybeSingle();
    if (rolloverError) throw new Error(`supabase rollover: ${rolloverError.message}`);
    if (updated) {
      refreshed.set(rollover.id, updated);
      continue;
    }
    // A zero-row update is a CAS miss. Respect the concurrent decision without
    // retrying rollover; deletion or loss of ownership removes it from this list.
    const { data: current, error: readError } = await sb
      .from("goals")
      .select("*")
      .eq("id", rollover.id)
      .eq("user_id", scope.userId)
      .maybeSingle();
    if (readError) throw new Error(`supabase rollover reread: ${readError.message}`);
    refreshed.set(rollover.id, current);
  }
  // Keep the initial SELECT order, replacing whole rows (including DB versions).
  return rows.flatMap((row) => {
    const current = refreshed.has(row.id) ? refreshed.get(row.id) : row;
    return current ? [rowToWireFormat(current)] : [];
  });
}

function validationError(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

export function normalizeGoalCreatePayload(payload) {
  if (!payload?.text) throw validationError("text is required");
  if (payload.source === "manual" && !payload.column) {
    throw validationError("column is required for manual goal creation");
  }
  const column = payload.column || "today";
  if (!GOAL_HORIZONS.includes(column)) throw validationError(`invalid column: ${column}`);
  if (payload.clientColumnIntent !== undefined) {
    if (!GOAL_HORIZONS.includes(payload.clientColumnIntent)) throw validationError("invalid column intent");
    if (payload.clientColumnIntent !== column) throw validationError("column intent mismatch");
  }
  if (payload.source === "manual" && !payload.clientColumnIntent) {
    throw validationError("column intent is required for manual goal creation");
  }
  if (payload.status && !GOAL_STATUSES.includes(payload.status)) throw validationError("invalid status");
  return { ...payload, column };
}

function applyOptionalGoalFields(target, payload) {
  if (payload.targetDate !== undefined) target.target_date = payload.targetDate || null;
  if (payload.dueAt !== undefined) target.due_at = payload.dueAt || null;
  if (payload.timezone !== undefined) target.timezone = payload.timezone || "Asia/Shanghai";
  if (payload.rolloverPolicy !== undefined) {
    if (!ROLLOVER_POLICIES.has(payload.rolloverPolicy)) throw validationError("invalid rolloverPolicy");
    target.rollover_policy = payload.rolloverPolicy;
  }
  if (payload.priorityScore !== undefined) {
    const score = Number(payload.priorityScore);
    if (!Number.isFinite(score)) throw validationError("priorityScore must be finite");
    target.priority_score = score;
  }
  if (payload.priorityReason !== undefined) target.priority_reason = payload.priorityReason || null;
  if (payload.pinnedPriority !== undefined) target.pinned_priority = !!payload.pinnedPriority;
  if (payload.parentGoalId !== undefined) target.parent_goal_id = payload.parentGoalId || null;
  if (payload.scheduledAt !== undefined) target.scheduled_at = payload.scheduledAt || null;
  if (payload.startAt !== undefined) target.start_at = payload.startAt || null;
  if (payload.endAt !== undefined) target.end_at = payload.endAt || null;
}

/** POST — create a new goal. Returns the wire-format row. */
export async function createGoal(payload, scope = {}) {
  const normalized = normalizeGoalCreatePayload(payload);
  const insert = {
    title: normalized.text,
    column_name: normalized.column,
    status: normalized.status || "todo",
    source_channel: normalized.source || "web",
    notes: normalized.note || null,
  };
  if (normalized.source === "manual" && normalized.clientColumnIntent) {
    insert.rollover_policy = "manual";
  }
  applyOptionalGoalFields(insert, normalized);
  // Ownership is always explicit; the goals.user_id column default is instrumented
  // (P0-a3) and scheduled for removal, so a missing user fails closed here.
  insert.user_id = requireUserId(scope.userId, "createGoal");
  const sb = getSupabaseClient();
  const { data, error } = await sb
    .from("goals")
    .insert(insert)
    .select("*")
    .single();
  if (error) throw new Error(`supabase: ${error.message}`);
  return rowToWireFormat(data);
}

/** PATCH — update a goal by id. Returns the wire-format row. */
export async function updateGoal(id, patch, scope = {}) {
  if (!id) {
    const err = new Error("id required");
    err.statusCode = 400;
    throw err;
  }
  const row = {};
  if (patch.text !== undefined) row.title = patch.text;
  if (patch.column !== undefined) {
    if (!GOAL_HORIZONS.includes(patch.column)) throw validationError("invalid column");
    if (!patch.ifUnmodifiedSince || typeof patch.ifUnmodifiedSince !== "string") {
      throw validationError("column patch precondition is required");
    }
    row.column_name = patch.column;
    if (patch.rolloverPolicy === undefined) row.rollover_policy = "manual";
  }
  if (patch.done !== undefined) {
    row.done = !!patch.done;
    // Mirror the Notion behavior — auto-stamp done_at when toggling.
    if (patch.done && patch.doneAt === undefined) {
      row.done_at = new Date().toISOString().slice(0, 10);
    }
    if (!patch.done && patch.doneAt === undefined) {
      row.done_at = null;
    }
  }
  if (patch.doneAt !== undefined) row.done_at = patch.doneAt;
  if (patch.archived !== undefined) {
    row.archived = !!patch.archived;
    if (patch.archived && patch.archivedAt === undefined) {
      row.archived_at = new Date().toISOString().slice(0, 10);
    }
    if (!patch.archived && patch.archivedAt === undefined) {
      row.archived_at = null;
    }
  }
  if (patch.archivedAt !== undefined) row.archived_at = patch.archivedAt;
  if (patch.status !== undefined) {
    if (!GOAL_STATUSES.includes(patch.status)) throw validationError("invalid status");
    row.status = patch.status;
  }
  if (patch.note !== undefined) row.notes = patch.note;
  applyOptionalGoalFields(row, patch);

  if (Object.keys(row).length === 0) {
    const err = new Error("no recognized fields to update");
    err.statusCode = 400;
    throw err;
  }

  const sb = getSupabaseClient();
  let query = sb.from("goals").update(row).eq("id", id);
  if (patch.ifUnmodifiedSince !== undefined) query = query.eq("updated_at", patch.ifUnmodifiedSince);
  // When scoping is active, a user can only patch rows they own.
  if (scope.scopeReads && scope.userId) query = query.eq("user_id", scope.userId);
  const { data, error } = await query.select("*").single();
  if (error?.code === "PGRST116") {
    const err = patch.ifUnmodifiedSince !== undefined
      ? new Error("stale goal update")
      : new Error("not found");
    err.statusCode = patch.ifUnmodifiedSince !== undefined ? 409 : 404;
    throw err;
  }
  if (error) throw new Error(`supabase: ${error.message}`);
  if (!data) {
    const err = new Error("not found");
    err.statusCode = 404;
    throw err;
  }
  if (patch.done !== undefined && scope.userId) {
    await syncLinkedCompletionInSupabase({ source: "goal", sourceId: id, done: !!patch.done, userId: scope.userId }, sb);
  }
  return rowToWireFormat(data);
}

/** Read the notion_page_id for a goal (used by the Notion mirror worker). */
export async function getGoalNotionPageId(id) {
  if (!id) return null;
  try {
    const sb = getSupabaseClient();
    const { data } = await sb.from("goals").select("notion_page_id").eq("id", id).single();
    return data?.notion_page_id || null;
  } catch { return null; }
}

/** Update only the notion_page_id field — used after a Notion-side create. */
export async function setGoalNotionPageId(id, notionPageId) {
  if (!id || !notionPageId) return;
  try {
    const sb = getSupabaseClient();
    await sb.from("goals").update({ notion_page_id: notionPageId }).eq("id", id);
  } catch { /* best-effort */ }
}
