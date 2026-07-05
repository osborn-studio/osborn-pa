// __tests__/knowledge-workspaces-ui.test.js — enterprise-view frontend logic
// (components/knowledge/workspaces.js) + structural guards for the JSX and the
// assign-by-url backend bridge.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import {
  loadWorkspaces,
  createOrgWorkspace,
  assignArticleToWorkspace,
  resolveActiveWorkspace,
  canShareInto,
  roleLabel,
} from "../components/knowledge/workspaces.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, "..", rel), "utf-8");
const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const fail = (status, body) => ({ ok: false, status, json: async () => body });

describe("loadWorkspaces", () => {
  it("returns the workspaces array with the bearer header", async () => {
    const fetch = vi.fn().mockResolvedValue(ok({ workspaces: [{ id: "w1", kind: "personal", name: "Personal", role: "admin" }] }));
    const out = await loadWorkspaces({ Authorization: "Bearer t" }, fetch);
    expect(out).toHaveLength(1);
    expect(fetch).toHaveBeenCalledWith("/api/knowledge/workspaces", { headers: { Authorization: "Bearer t" } });
  });
  it("throws on a non-ok response", async () => {
    const fetch = vi.fn().mockResolvedValue(fail(401, {}));
    await expect(loadWorkspaces({}, fetch)).rejects.toThrow(/HTTP 401/);
  });
});

describe("createOrgWorkspace", () => {
  it("POSTs an org workspace and returns it", async () => {
    const fetch = vi.fn().mockResolvedValue(ok({ workspace: { id: "w2", kind: "org", name: "Acme" } }));
    const ws = await createOrgWorkspace("  Acme  ", { Authorization: "Bearer t" }, fetch);
    expect(ws.id).toBe("w2");
    const [, init] = fetch.mock.calls[0];
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ name: "Acme", kind: "org" });
  });
  it("rejects an empty name without calling fetch", async () => {
    const fetch = vi.fn();
    await expect(createOrgWorkspace("  ", {}, fetch)).rejects.toThrow(/name is required/);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("assignArticleToWorkspace", () => {
  it("sends url/title/savedUrlId when the article has no content_item_id", async () => {
    const fetch = vi.fn().mockResolvedValue(ok({ ok: true, contentItemId: "ci1", workspaceId: "w2" }));
    await assignArticleToWorkspace({ article: { id: "su9", url: "https://e.com/a", title: "A" }, workspaceId: "w2" }, { Authorization: "Bearer t" }, fetch);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("/api/knowledge/workspaces/assign");
    expect(JSON.parse(init.body)).toEqual({ workspaceId: "w2", url: "https://e.com/a", title: "A", savedUrlId: "su9" });
  });
  it("prefers a known content_item_id", async () => {
    const fetch = vi.fn().mockResolvedValue(ok({ ok: true }));
    await assignArticleToWorkspace({ article: { content_item_id: "ci9", url: "x", title: "y" }, workspaceId: "w2" }, {}, fetch);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ workspaceId: "w2", contentItemId: "ci9" });
  });
  it("surfaces the API error message", async () => {
    const fetch = vi.fn().mockResolvedValue(fail(422, { error: "could not resolve a content item for this article" }));
    await expect(assignArticleToWorkspace({ article: { title: "" }, workspaceId: "w2" }, {}, fetch)).rejects.toThrow(/could not resolve/);
  });
});

describe("resolveActiveWorkspace", () => {
  const list = [
    { id: "wp", kind: "personal", name: "Personal", role: "admin" },
    { id: "wo", kind: "org", name: "Acme", role: "reader" },
  ];
  it("uses the stored id when it still exists", () => {
    expect(resolveActiveWorkspace(list, "wo").id).toBe("wo");
  });
  it("falls back to the personal workspace when stored id is gone", () => {
    expect(resolveActiveWorkspace(list, "nope").id).toBe("wp");
  });
  it("returns null for an empty list", () => {
    expect(resolveActiveWorkspace([], "x")).toBeNull();
  });
});

describe("permission helpers", () => {
  it("canShareInto is true only for writer/admin", () => {
    expect(canShareInto({ role: "admin" })).toBe(true);
    expect(canShareInto({ role: "writer" })).toBe(true);
    expect(canShareInto({ role: "reader" })).toBe(false);
    expect(canShareInto(null)).toBe(false);
  });
  it("roleLabel maps known roles to Chinese labels", () => {
    expect(roleLabel("admin")).toBe("管理");
    expect(roleLabel("reader")).toBe("只读");
  });
});

describe("WorkspaceSwitcher JSX (structural)", () => {
  const SRC = read("components/knowledge/WorkspaceSwitcher.jsx");
  it("renders workspaces, switches active, and offers org creation", () => {
    expect(SRC).toMatch(/loadWorkspaces/);
    expect(SRC).toMatch(/setActiveWorkspaceId/);
    expect(SRC).toMatch(/createOrgWorkspace/);
    expect(SRC).toMatch(/roleLabel/);
  });
});

describe("assign route accepts url/title (backend bridge)", () => {
  const SRC = read("app/api/knowledge/workspaces/assign/route.js");
  it("resolves a content_item from url/title when no contentItemId is given", () => {
    expect(SRC).toMatch(/resolveOrCreateContentItem\(\{ title, url, content, savedUrlId \}, scope\)/);
    expect(SRC).toMatch(/provide contentItemId, or url\/title/);
  });
});
