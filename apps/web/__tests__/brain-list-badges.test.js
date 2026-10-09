// __tests__/brain-list-badges.test.js — Reader list score/verdict badges. Never fails the list.
import { describe, expect, it, vi } from "vitest";
import { attachMachineBadges } from "../app/api/lib/brain-cloud/list-badges.js";

const OWNER = "00000000-0000-4000-8000-00000000000a";
const env = { BRAIN_MACHINE_ENABLED: "owner", OWNER_USER_ID: OWNER };
const articles = () => [{ id: "a1", title: "A" }, { id: "a2", title: "B" }, { id: "a3", title: "C" }];

describe("attachMachineBadges", () => {
  it("adds one badge per article that has a live analysis", async () => {
    const db = { rpc: vi.fn(async () => ({ data: [
      { saved_id: "a1", state: "published", conclusion: "read", values: [3, 2, 2, 3, 2, 1, 2, 3] },
      { saved_id: "a2", state: "pending", conclusion: null, values: null },
      { saved_id: "a3", state: "stale", conclusion: null, values: null },
    ], error: null })) };
    const out = await attachMachineBadges(articles(), { db, userId: OWNER, env });
    expect(db.rpc).toHaveBeenCalledWith("brain_machine_article_status", { p_user: OWNER, p_saved_ids: ["a1", "a2", "a3"] });
    expect(out[0].machine).toEqual({ state: "published", score: 75, verdict: "read", label: "值得精读" });
    expect(out[1].machine).toMatchObject({ verdict: "pending" });
    expect(out[2]).not.toHaveProperty("machine");
  });

  it("does nothing when the machine is off, for no articles, without a user, or for a user outside the flag", async () => {
    const db = { rpc: vi.fn() };
    expect(await attachMachineBadges(articles(), { db, userId: OWNER, env: {} })).toEqual(articles());
    expect(await attachMachineBadges([], { db, userId: OWNER, env })).toEqual([]);
    expect(await attachMachineBadges(articles(), { db, userId: null, env })).toEqual(articles());
    // The flag is per user (feature-flag.js): value owner admits only OWNER_USER_ID.
    expect(await attachMachineBadges(articles(), { db, userId: "00000000-0000-4000-8000-00000000000b", env })).toEqual(articles());
    expect(await attachMachineBadges(articles(), { db, userId: OWNER, env: { BRAIN_MACHINE_ENABLED: "owner" } })).toEqual(articles());
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("resolves the service client lazily, only when it will be used", async () => {
    const getDb = vi.fn(() => ({ rpc: vi.fn(async () => ({ data: [], error: null })) }));
    await attachMachineBadges(articles(), { getDb, userId: OWNER, env: {} });
    expect(getDb).not.toHaveBeenCalled();
    await attachMachineBadges(articles(), { getDb, userId: OWNER, env });
    expect(getDb).toHaveBeenCalledTimes(1);
    const throwing = () => { throw new Error("SUPABASE_SERVICE_ROLE_KEY missing"); };
    expect(await attachMachineBadges(articles(), { getDb: throwing, userId: OWNER, env })).toEqual(articles());
  });

  it("gives up on a stalled status read and returns the list unchanged", async () => {
    const db = { rpc: vi.fn(() => new Promise(() => {})) };
    const started = Date.now();
    expect(await attachMachineBadges(articles(), { db, userId: OWNER, env, timeoutMs: 20 })).toEqual(articles());
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("passes an abort deadline to the Supabase request when supported", async () => {
    const abortSignal = vi.fn(function () { return Promise.resolve({ data: [], error: null }); });
    const db = { rpc: vi.fn(() => ({ abortSignal })) };
    await attachMachineBadges(articles(), { db, userId: OWNER, env });
    expect(abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
  });

  it("returns the articles unchanged when the status read fails", async () => {
    for (const db of [
      { rpc: vi.fn(async () => ({ data: null, error: { message: "boom" } })) },
      { rpc: vi.fn(async () => { throw new Error("fetch failed"); }) },
      { rpc: vi.fn(async () => ({ data: { not: "an array" }, error: null })) },
    ]) expect(await attachMachineBadges(articles(), { db, userId: OWNER, env })).toEqual(articles());
  });
});
