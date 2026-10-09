// components/knowledge/workspaces.js
//
// Enterprise-view (M4) frontend logic, kept separate from JSX so it is unit-
// testable in the node vitest env (the repo has no jsdom). Thin wrappers over
// the OSBORN Knowledge API workspace endpoints + active-workspace persistence.

import { scopedGetItem, scopedSetItem, scopedRemoveItem } from "../../lib/local/scope.js";
const ACTIVE_KEY = "osborn.activeWorkspaceId";

/** Fetch the caller's workspaces (personal + org) with role. */
export async function loadWorkspaces(hdrs, fetchFn = globalThis.fetch) {
  const res = await fetchFn("/api/knowledge/workspaces", { headers: hdrs });
  if (!res.ok) throw new Error(`workspaces load failed: HTTP ${res.status}`);
  const json = await res.json();
  return Array.isArray(json.workspaces) ? json.workspaces : [];
}

/** Create an org workspace. */
export async function createOrgWorkspace(name, hdrs, fetchFn = globalThis.fetch) {
  const trimmed = String(name || "").trim();
  if (!trimmed) throw new Error("workspace name is required");
  const res = await fetchFn("/api/knowledge/workspaces", {
    method: "POST",
    headers: hdrs,
    body: JSON.stringify({ name: trimmed, kind: "org" }),
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(j.error || `create failed: HTTP ${res.status}`);
  }
  return (await res.json()).workspace;
}

/**
 * Assign an article to a workspace. The article is a saved_urls row, so we
 * send url/title and let the API resolve-or-create the content_item (falling
 * back to a known content_item_id when present).
 */
export async function assignArticleToWorkspace({ article, workspaceId }, hdrs, fetchFn = globalThis.fetch) {
  if (!workspaceId) throw new Error("workspaceId is required");
  const body = article?.content_item_id
    ? { workspaceId, contentItemId: article.content_item_id }
    // savedUrlId links the resolved content_item back to this saved_urls row so
    // the knowledge list can later filter by workspace.
    : { workspaceId, url: article?.url || null, title: article?.title || null, savedUrlId: article?.id || null };
  const res = await fetchFn("/api/knowledge/workspaces/assign", {
    method: "POST",
    headers: hdrs,
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(j.error || `assign failed: HTTP ${res.status}`);
  }
  return res.json();
}

// ── active-workspace persistence (survives reloads; SSR-safe) ──────────────
// Stored per signed-in user (`osborn.activeWorkspaceId:<uid>`, design §3.7); without a
// session user nothing is read and the default workspace applies.
export function getActiveWorkspaceId() {
  if (typeof window === "undefined") return null;
  return scopedGetItem(ACTIVE_KEY);
}
export function setActiveWorkspaceId(id) {
  if (typeof window === "undefined") return;
  // Private mode / disabled storage — active workspace just won't persist.
  if (id) scopedSetItem(ACTIVE_KEY, id);
  else scopedRemoveItem(ACTIVE_KEY);
}

/**
 * Resolve which workspace is active given the loaded list and the stored id.
 * Defaults to the personal workspace, then the first, then null.
 */
export function resolveActiveWorkspace(workspaces, storedId) {
  if (!Array.isArray(workspaces) || workspaces.length === 0) return null;
  if (storedId) {
    const found = workspaces.find((w) => w.id === storedId);
    if (found) return found;
  }
  return workspaces.find((w) => w.kind === "personal") || workspaces[0];
}

/** Short label for a role. */
export function roleLabel(role) {
  return { admin: "管理", writer: "可写", reader: "只读" }[role] || role || "";
}

/** Whether the caller can share content into this workspace. */
export function canShareInto(workspace) {
  return !!workspace && (workspace.role === "writer" || workspace.role === "admin");
}
