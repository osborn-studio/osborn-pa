import { afterEach, describe, expect, it, vi } from "vitest";
import { _resetClient, getServiceSupabase } from "../app/api/lib/knowledge/supabase.js";

afterEach(() => {
  vi.unstubAllEnvs();
  _resetClient();
});

describe("PA Cloud service Supabase client", () => {
  it("refuses to fall back to the anonymous key for RLS-protected writes", () => {
    vi.stubEnv("SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    vi.stubEnv("SUPABASE_ANON_KEY", "anon-key");
    expect(() => getServiceSupabase()).toThrow("SUPABASE_SERVICE_ROLE_KEY");
  });

  it("creates a server-only client when the service role is configured", () => {
    vi.stubEnv("SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-key");
    expect(getServiceSupabase()).toBe(getServiceSupabase());
  });
});
