// __tests__/supabase-client-key.test.js
// Blueprint v2 PR4 follow-up — the server data client must prefer
// SUPABASE_SERVICE_ROLE_KEY over the anon key. Every server-side query
// runs on this singleton with no user JWT attached, so once RLS is
// enabled (migration 0013) an anon-key client would see auth.uid() = null
// and every read/write would be rejected. The service-role key bypasses
// RLS; per-user isolation stays enforced app-side via { userId, scopeReads }
// (see resolve-user.js + applyReadScope), which is the pattern this
// repo's scoping tests already lock down.

import { describe, it, expect, vi, beforeEach } from "vitest";

const captured = { args: null };

vi.mock("@supabase/supabase-js", () => ({
  createClient: (...args) => {
    captured.args = args;
    return { __client: true };
  },
}));

let getSupabase, _resetClient;

beforeEach(async () => {
  vi.unstubAllEnvs();
  vi.stubEnv("SUPABASE_URL", "http://localhost");
  ({ getSupabase, _resetClient } = await import("../app/api/lib/knowledge/supabase.js"));
  _resetClient();
  captured.args = null;
});

describe("getSupabase key selection", () => {
  it("prefers SUPABASE_SERVICE_ROLE_KEY when set", () => {
    vi.stubEnv("SUPABASE_ANON_KEY", "anon-key");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
    getSupabase();
    expect(captured.args[1]).toBe("service-key");
  });

  it("falls back to SUPABASE_ANON_KEY when service key unset", () => {
    vi.stubEnv("SUPABASE_ANON_KEY", "anon-key");
    getSupabase();
    expect(captured.args[1]).toBe("anon-key");
  });

  it("throws when neither key is set", () => {
    expect(() => getSupabase()).toThrow(/SUPABASE_URL/);
  });

  it("disables session persistence on the server singleton", () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
    getSupabase();
    expect(captured.args[2]?.auth?.persistSession).toBe(false);
  });
});
