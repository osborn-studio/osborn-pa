// app/api/lib/knowledge/workspace-store.js
//
// OSBORN Knowledge Layer M4 — workspace + membership CRUD and content
// assignment. The workspace is the sharing/permission boundary above the
// per-user owner: a personal cockpit is a single-member personal workspace,
// an enterprise space is a multi-member org workspace referencing the SAME
// content_item / grain rows with different permissions.
//
// Access enforcement itself lives in the DB (RLS, migration 0024). This module
// is the write surface; it stamps owner_id / user_id from scope like the rest
// of the canonical layer.

import { getServiceSupabase } from "./supabase.js";

export const ROLES = ["reader", "writer", "admin"];

/** Any member can read. */
export function canRead(role) {
  return ROLES.includes(role);
}

/** Only writer / admin can write. */
export function canWrite(role) {
  return role === "writer" || role === "admin";
}

function requireUser(scope) {
  if (!scope.userId) throw new Error("Workspace access requires an authenticated user");
  return scope.userId;
}

async function requireOwnedWorkspace(sb, workspaceId, scope) {
  const ownerId = requireUser(scope);
  const { data, error } = await sb
    .from("workspace")
    .select("id")
    .eq("id", workspaceId)
    .eq("owner_id", ownerId)
    .maybeSingle();
  if (error) throw error;
  if (!data?.id) throw new Error("Workspace access denied");
}

/**
 * Get-or-create the caller's personal workspace (kind='personal'), enrolling
 * them as its admin. Relies on the unique(owner_id) where kind='personal'
 * index for idempotency.
 *
 * @returns {Promise<{ id: string, kind: string } | null>}
 */
export async function ensurePersonalWorkspace(scope = {}) {
  if (!scope.userId) return null;
  const sb = getServiceSupabase();

  const { data: existing, error: readError } = await sb
    .from("workspace")
    .select("id, kind, name")
    .eq("owner_id", scope.userId)
    .eq("kind", "personal")
    .limit(1)
    .maybeSingle();
  if (readError) throw readError;
  if (existing?.id) return existing;

  const { data: created, error } = await sb
    .from("workspace")
    .insert({ kind: "personal", name: "Personal", owner_id: scope.userId })
    .select("id, kind, name")
    .single();
  if (error) throw error;

  const { error: memberError } = await sb
    .from("workspace_member")
    .insert({ workspace_id: created.id, user_id: scope.userId, role: "admin" });
  if (memberError) throw memberError;
  return created;
}

/**
 * Create a workspace owned by the caller and self-enrol them as admin.
 *
 * @param {{ name: string, kind?: 'personal'|'org' }} input
 */
export async function createWorkspace(input, scope = {}) {
  if (!scope.userId) return null;
  const name = typeof input?.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 120) throw new Error("Invalid workspace name");
  const sb = getServiceSupabase();
  const { data: created, error } = await sb
    .from("workspace")
    .insert({ name, kind: "org", owner_id: scope.userId })
    .select("id, kind, name")
    .single();
  if (error) throw error;
  const { error: memberError } = await sb
    .from("workspace_member")
    .insert({ workspace_id: created.id, user_id: scope.userId, role: "admin" });
  if (memberError) throw memberError;
  return created;
}

/**
 * Add (or update) a member's role in a workspace. RLS restricts this to the
 * workspace owner; this function just performs the write.
 */
export async function addMember(workspaceId, userId, role, scope = {}) {
  if (!ROLES.includes(role)) throw new Error(`Unknown workspace role: ${role}`);
  const sb = getServiceSupabase();
  await requireOwnedWorkspace(sb, workspaceId, scope);
  const { data, error } = await sb
    .from("workspace_member")
    .upsert({ workspace_id: workspaceId, user_id: userId, role }, { onConflict: "workspace_id,user_id" })
    .select("workspace_id, user_id, role")
    .single();
  if (error) throw error;
  return data;
}

/**
 * List the workspaces the caller belongs to (owner is auto-enrolled as a
 * member), flattened to { id, kind, name, role }.
 */
export async function listWorkspaces(scope = {}) {
  if (!scope.userId) return [];
  const sb = getServiceSupabase();
  const { data, error } = await sb
    .from("workspace_member")
    .select("role, workspace:workspace_id(id, kind, name)")
    .eq("user_id", scope.userId);
  if (error) throw error;
  return (data || [])
    .filter((r) => r.workspace)
    .map((r) => ({ id: r.workspace.id, kind: r.workspace.kind, name: r.workspace.name, role: r.role }));
}

/**
 * Stamp a content_item with the caller's personal workspace, but ONLY where
 * it is still unassigned — so a later deliberate assignment to an org
 * workspace is never clobbered by a re-save. Best-effort; grains stay null
 * (owner-visible via user_id RLS) until the item is explicitly shared.
 *
 * @returns {Promise<string|null>} the personal workspace id, or null.
 */
export async function stampPersonalWorkspaceIfUnassigned(contentItemId, scope = {}) {
  if (!contentItemId || !scope.userId) return null;
  const ws = await ensurePersonalWorkspace(scope);
  if (!ws?.id) return null;
  const sb = getServiceSupabase();
  const { error } = await sb
    .from("content_item")
    .update({ workspace_id: ws.id })
    .eq("id", contentItemId)
    .eq("user_id", scope.userId)
    .is("workspace_id", null);
  if (error) throw error;
  return ws.id;
}

/**
 * Assign a content_item (and all its grains) to a workspace, so workspace
 * members inherit access via RLS. Grains are stamped too because their
 * workspace-read policy checks grain.workspace_id directly.
 */
export async function assignContentToWorkspace(contentItemId, workspaceId, scope = {}) {
  if (!contentItemId || !workspaceId) return { ok: false };
  const sb = getServiceSupabase();
  await requireOwnedWorkspace(sb, workspaceId, scope);
  const { error: ciErr } = await sb
    .from("content_item")
    .update({ workspace_id: workspaceId })
    .eq("id", contentItemId)
    .eq("user_id", scope.userId);
  if (ciErr) throw ciErr;
  const { error: gErr } = await sb
    .from("grain")
    .update({ workspace_id: workspaceId })
    .eq("content_item_id", contentItemId)
    .eq("user_id", scope.userId);
  if (gErr) throw gErr;
  return { ok: true };
}

/**
 * Resolve the saved_urls ids of articles shared into a workspace, so the
 * knowledge list can filter to a workspace's content. Guarded: returns
 * member=false (→ caller shows nothing) unless the scoped user actually
 * belongs to the workspace, so an arbitrary workspace id can't leak content.
 *
 * @returns {Promise<{ member: boolean, savedUrlIds: string[] }>}
 */
export async function workspaceSavedUrlIds(workspaceId, scope = {}) {
  if (!workspaceId || !scope.userId) return { member: false, savedUrlIds: [] };
  const sb = getServiceSupabase();
  const { data: mem, error: memberError } = await sb
    .from("workspace_member")
    .select("workspace_id")
    .eq("workspace_id", workspaceId)
    .eq("user_id", scope.userId)
    .maybeSingle();
  if (memberError) throw memberError;
  if (!mem) return { member: false, savedUrlIds: [] };

  const { data: rows, error: contentError } = await sb
    .from("content_item")
    .select("saved_url_id")
    .eq("workspace_id", workspaceId)
    .not("saved_url_id", "is", null);
  if (contentError) throw contentError;
  return { member: true, savedUrlIds: (rows || []).map((r) => r.saved_url_id).filter(Boolean) };
}
